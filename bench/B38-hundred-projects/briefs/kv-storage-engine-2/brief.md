# Storage engine internals: blocks, filters, versions, manifest and compaction

Implement the core logic of an embedded key-value storage engine as a Rust library. All functions are pure: they take values and return values, with no file, network or clock access.

Create `Cargo.toml` (package name `project`, edition 2021, no dependencies) and `src/lib.rs`. Other modules under `src/` are allowed. Only the standard library may be used. Everything listed below must be `pub` and reachable from the crate root. All listed types derive `Debug, Clone, PartialEq, Eq`.

Keys and values are byte strings. Keys are ordered lexicographically by bytes (a proper prefix sorts first). Empty keys and values are valid.

```rust
pub enum BlockError { ZeroInterval, Unsorted, Corrupt }
pub struct Version { pub key: Vec<u8>, pub seq: u64, pub value: Option<Vec<u8>> }
pub enum Edit { Add { level: usize, id: u64 }, Remove { level: usize, id: u64 }, Commit }
pub enum ManifestError { DuplicateFile(u64), MissingFile(u64) }
pub struct FileMeta { pub id: u64, pub level: usize, pub smallest: Vec<u8>, pub largest: Vec<u8> }

pub fn encode_block(entries: &[(Vec<u8>, Vec<u8>)], restart_interval: usize) -> Result<Vec<u8>, BlockError>
pub fn decode_block(bytes: &[u8]) -> Result<Vec<(Vec<u8>, Vec<u8>)>, BlockError>
pub fn build_filter(keys: &[Vec<u8>], bits_per_key: usize) -> Vec<u8>
pub fn may_contain(filter: &[u8], key: &[u8]) -> bool
pub fn gc_versions(versions: &[Version], snapshots: &[u64], bottommost: bool) -> Vec<Version>
pub fn replay_manifest(edits: &[Edit]) -> Result<Vec<Vec<u64>>, ManifestError>
pub fn files_for_key(files: &[FileMeta], key: &[u8]) -> Vec<u64>
pub fn pick_tiered(sizes: &[u64], min_files: usize, max_files: usize, ratio_percent: u32) -> Option<(usize, usize)>
```

In the examples, `"abc"` stands for the bytes of that string.

## 1. Data block encoding (`encode_block`)

A block is the entry data followed by a trailer.

Each entry is, in order: `shared`, `unshared`, `value_len` (each a varint), then `unshared` key bytes, then `value_len` value bytes. The full key is the first `shared` bytes of the previous key followed by the `unshared` bytes.

A varint is unsigned LEB128: 7 bits per byte, least significant group first, high bit set on every byte except the last. The encoder writes the shortest form. Inputs to the encoder never have lengths above `u32::MAX`.

Entries at index 0, `restart_interval`, `2 * restart_interval`, … are *restart points* and have `shared = 0`. Every other entry uses the longest common prefix with the immediately preceding key.

The trailer is the byte offset (from the start of the block) of each restart entry, in order, as 4-byte little-endian integers, followed by the number of restart points as a 4-byte little-endian integer. An empty entry list produces just a count of zero.

Errors, checked in this order: `restart_interval == 0` gives `ZeroInterval`; keys not strictly increasing (including duplicates) gives `Unsorted`.

Examples:
- `encode_block(&[], 4)` → `Ok([0,0,0,0])`
- `encode_block(&[("app","1"), ("apple","2"), ("apply","")], 2)` → `Ok` of:
  `0,3,1,'a','p','p','1',  3,2,1,'l','e','2',  0,5,0,'a','p','p','l','y',  0,0,0,0, 13,0,0,0, 2,0,0,0`

## 2. Data block decoding (`decode_block`)

Returns the entries in order. Returns `Err(Corrupt)` if any of these hold:
- the input is shorter than 4 bytes, or too short to hold the number of restart offsets it declares;
- the entry data (everything before the restart offsets) ends in the middle of an entry;
- a varint is longer than 5 bytes or its value exceeds `u32::MAX` (non-shortest forms within those limits are accepted);
- `shared` exceeds the length of the previous key (for the first entry, 0);
- the keys are not strictly increasing;
- the restart offsets are not a strictly increasing list of positions at which entries start, or an entry at a listed offset has `shared != 0`;
- there is at least one entry and the first entry's offset (0) is not listed. A block with no entry data must declare zero restarts.

The decoder does not require restart points to be evenly spaced.

Examples:
- `decode_block(&[0,0,0,0])` → `Ok([])`
- `decode_block(&[0x80,0,1,0,'a', 0,0,0,0, 1,0,0,0])` → `Ok([("a","")])`
- `decode_block(&[5,0,0,0])` → `Err(Corrupt)`
- `decode_block(&[0,1,0,'a', 0,0,0,0])` → `Err(Corrupt)` (an entry but no restarts)

## 3. Bloom filter (`build_filter`, `may_contain`)

**Building.** With `n = keys.len()` (duplicates count), the number of bits `m` is `n * bits_per_key`, raised to at least 64, then rounded up to a multiple of 8. The probe count `k` is `bits_per_key * 69 / 100` (integer division), clamped to `1..=30`. The result is `m / 8` bytes of bits followed by one byte holding `k`. Inputs are small enough that `n * bits_per_key` does not overflow.

**Hashing.** For a key, `h` is its 32-bit FNV-1a hash (offset basis 2166136261, prime 16777619; for each byte, XOR then wrapping multiply). `d` is `h` rotated right by 17 bits. Probe `i` (for `i` in `0..k`) uses bit position `(h + i * d) mod m`, where `h + i * d` is computed with wrapping 32-bit arithmetic before taking `mod m`. Bit position `p` is the bit with value `1 << (p % 8)` in byte `p / 8`.

**Querying.** `m` is 8 times the number of bytes before the last one, and `k` is the last byte. Return `true` only if all `k` probed bits are set. A filter that cannot be interpreted — fewer than 2 bytes, `k == 0`, or `k > 30` — returns `true`.

Examples:
- `build_filter(&[], 10)` → `[0,0,0,0,0,0,0,0,6]`
- `build_filter(&["a"], 10)` → `[16,4,0,0,0,16,4,65,6]`
- `build_filter(&["cat","dog"], 1)` → `[128,2,0,0,0,0,0,0,1]`
- `may_contain(&[16,4,0,0,0,16,4,65,6], "a")` → `true`
- `may_contain(&[16,4,0,0,0,16,4,65,6], "b")` → `false`
- `may_contain(&[], "a")` → `true`

## 4. Version garbage collection (`gc_versions`)

During compaction, old versions of keys are discarded. Each `Version` is a write with a sequence number; `value: None` is a deletion marker (tombstone). The input may be in any order and never contains two versions with the same key and `seq`. `snapshots` are sequence numbers of open snapshots, in any order, possibly with duplicates.

For each key, keep:
- its newest version (highest `seq`), and
- for each snapshot `s`, the newest version with `seq <= s`, if there is one.

Then, only if `bottommost` is true (no older data exists below): while the oldest kept version of a key is a tombstone, drop it. This may remove every version of the key, including the newest.

The result is ordered by key ascending, then `seq` descending.

Examples, writing versions as `(key, seq, value)`, with input `[("b",1,Some("x")), ("a",2,Some("2")), ("a",9,Some("9")), ("a",5,None)]`:
- `gc_versions(input, &[], false)` → `[("a",9,Some("9")), ("b",1,Some("x"))]`
- `gc_versions(input, &[6,3], false)` → `[("a",9,Some("9")), ("a",5,None), ("a",2,Some("2")), ("b",1,Some("x"))]`
- `gc_versions(input, &[5], true)` → `[("a",9,Some("9")), ("b",1,Some("x"))]`

## 5. Manifest replay (`replay_manifest`)

The manifest is a log of changes to the set of live files. `Add` and `Remove` edits form a group that takes effect atomically at the next `Commit`. Edits after the last `Commit` were never committed: they are ignored completely, even if they would be invalid.

Apply committed edits one at a time, in order:
- `Add { level, id }`: if `id` is already live at any level, fail with `DuplicateFile(id)`; otherwise it becomes live at `level`.
- `Remove { level, id }`: if `id` is not live at exactly that level, fail with `MissingFile(id)`; otherwise it is no longer live.

The first failure is returned. A removed id may be added again, which is how a file moves between levels.

On success, return one list per level, from level 0 up to the highest level that has a live file, each sorted by id ascending. Empty levels in between are empty lists. With no live files, return an empty outer list.

Examples (`A(level,id)`, `R(level,id)`, `C`):
- `[A(0,2), A(0,1), C, R(0,1), A(2,1), C, A(5,9), R(0,77)]` → `Ok([[2], [], [1]])`
- `[A(1,4), C, R(1,4), C]` → `Ok([])`
- `[A(0,1), A(1,1), C]` → `Err(DuplicateFile(1))`
- `[R(0,3), A(0,3), C]` → `Err(MissingFile(3))`

## 6. Read path file selection (`files_for_key`)

Return the ids of the files that might hold `key`, in the order they should be searched. A file qualifies if `smallest <= key <= largest` (both ends inclusive). Order by level ascending. Within level 0, where ranges may overlap, order by id descending (newest first). At levels 1 and above, ranges within one level never overlap, so at most one file per level qualifies. The input list may be in any order.

Examples, writing files as `(id, level, smallest, largest)`, with `files = [(10,2,"a","z"), (3,0,"c","m"), (7,1,"n","p"), (5,0,"a","d"), (8,1,"a","d")]`:
- `files_for_key(files, "d")` → `[5,3,8,10]`
- `files_for_key(files, "da")` → `[3,10]`
- `files_for_key(files, "zz")` → `[]`

## 7. Size-tiered compaction picking (`pick_tiered`)

`sizes` lists file sizes from oldest to newest. Choose a contiguous run of files to merge and return it as `(start, end)` with `end` exclusive, or `None`.

For a given `start`, the run begins with that one file and grows one following file at a time. The next file, of size `s`, may join if it is similar to the average `avg` of the files **already in the run**: `s <= avg * ratio_percent / 100` and `s >= avg * 100 / ratio_percent`. Both bounds are inclusive and use exact arithmetic (no rounding of the average or the bounds). Growth stops at the first file that does not qualify, when the run has `max_files` files, or at the end of the list.

Try `start = 0, 1, 2, …` and return the first run with at least `min_files` files (not necessarily the longest one anywhere).

Return `None` for invalid parameters: `min_files < 2`, `max_files < min_files`, or `ratio_percent < 100`. Sizes can be as large as `u64::MAX` and must not cause overflow.

Examples:
- `pick_tiered(&[1000,100,110,90,5], 3, 10, 150)` → `Some((1,4))`
- `pick_tiered(&[10,10,10,10,10], 2, 3, 100)` → `Some((0,3))`
- `pick_tiered(&[100,150,187], 3, 4, 150)` → `Some((0,3))`
- `pick_tiered(&[100,151], 2, 4, 150)` → `None`
