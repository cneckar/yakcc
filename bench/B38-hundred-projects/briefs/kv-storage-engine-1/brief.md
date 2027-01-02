# Core logic of an embedded key-value store: log, memtable, reads, compaction, index

Implement the pure logic at the heart of a small storage engine with a write-ahead log, sorted tables and compaction. There is no file or network access: every function takes values and returns values.

**Files to create:** `Cargo.toml` (package name `project`, edition 2021, no dependencies) and `src/lib.rs`. Other modules under `src/` are allowed, but every item below must be public at the crate root. Only the Rust standard library may be used.

## Shared types

All fields are public. Every type below derives `Debug, Clone, PartialEq, Eq`; `StopReason` and `StoreError` also derive `Copy`.

- `enum Op { Put { key: Vec<u8>, value: Vec<u8> }, Delete { key: Vec<u8> } }`
- `struct Record { seq: u64, op: Op }`: one logged operation.
- `struct Entry { key: Vec<u8>, seq: u64, value: Option<Vec<u8>> }`: one table entry. `value: None` is a *tombstone* (the key was deleted). `Some(vec![])` is a real, empty value, not a tombstone.
- `enum StopReason { Clean, Truncated, BadChecksum, Malformed }`
- `struct Replay { records: Vec<Record>, valid_len: usize, stop: StopReason }`
- `enum StoreError { ZeroSegmentSize, ZeroInterval, BadPolicy }`

Keys are compared as raw bytes, lexicographically (a proper prefix sorts first). Empty keys are legal everywhere.

A **segment** (or **layer**) is a `Vec<Entry>` sorted by key in ascending order with no repeated key. Functions that take segments may assume this. When several layers hold the same key, the **winner** is the entry with the highest `seq`, wherever its layer sits in the list; if two have the same `seq`, the one in the earlier layer wins.

In the examples, `"a"` means the bytes of that text.

## 1. Encoding a log record

`fn encode_record(record: &Record) -> Vec<u8>`

A frame is laid out as follows, with all integers little-endian:

1. checksum, `u32`, computed over the body only;
2. body length in bytes, `u32`;
3. the body: `seq` (`u64`), a kind byte (`1` = put, `2` = delete), key length (`u32`), the key bytes, and then, **for puts only**, value length (`u32`) and the value bytes.

Checksum: start with `h = 2166136261`. For each body byte `b` in order, set `h = (h XOR b) * 16777619`, keeping only the low 32 bits. The final `h` is the checksum.

You may assume all lengths fit in a `u32`.

Examples:

- `Record { seq: 1, op: Put { key: "a", value: "xy" } }` gives these 28 bytes:
  `[116,241,158,168, 20,0,0,0, 1,0,0,0,0,0,0,0, 1, 1,0,0,0, 97, 2,0,0,0, 120,121]`
- `Record { seq: 2, op: Delete { key: "a" } }` gives these 22 bytes:
  `[109,219,204,7, 14,0,0,0, 2,0,0,0,0,0,0,0, 2, 1,0,0,0, 97]`

## 2. Replaying the log

`fn replay(log: &[u8]) -> Replay`

Decode frames from the start of `log`, one after another, until the log ends or a frame is bad. It never fails or panics, whatever the input. At each frame position, check in this order:

1. no bytes left: stop with `Clean`;
2. fewer than 8 bytes left (incomplete header): `Truncated`;
3. the header's body length exceeds the bytes remaining after the header: `Truncated`;
4. the checksum does not match the body: `BadChecksum`;
5. the body is not exactly one well-formed record (unknown kind byte, body too short for its fields, a key or value length running past the body, or unused bytes left over in the body): `Malformed`.

`records` holds all frames decoded before the stop, in log order. `valid_len` is the number of bytes those good frames occupy. Nothing after the first bad frame is read, even if it is valid. Sequence numbers are not checked for order or uniqueness.

Examples, where `A` and `B` are the two frames above:

- `replay(A ++ B)` → both records, `valid_len: 50`, `stop: Clean`.
- `replay(A ++ first 5 bytes of B)` → the first record only, `valid_len: 28`, `stop: Truncated`.

## 3. Building a memtable

`fn build_memtable(records: &[Record]) -> Vec<Entry>`

Turn records into a segment: one entry per distinct key, sorted by key. For each key the record with the highest `seq` wins; among equal `seq`, the one later in the slice wins. A winning delete is kept as a tombstone.

Examples (entries written as `{key, seq, value}`):

- `[seq 1 put "b"="1", seq 2 put "a"="2", seq 3 delete "b"]` → `[{"a", 2, Some("2")}, {"b", 3, None}]`
- `[seq 5 put "k"="new", seq 4 put "k"="old"]` → `[{"k", 5, Some("new")}]`

## 4. Point lookup

`fn get(layers: &[Vec<Entry>], key: &[u8]) -> Option<Vec<u8>>`

Return the value of the winning entry for `key` across all layers. Return `None` if no layer has the key or the winner is a tombstone.

Examples with `layers = [[{"a",3,None}], [{"a",1,Some("x")}, {"b",2,Some("y")}]]`:

- `get(layers, "b")` → `Some("y")`
- `get(layers, "a")` → `None`

## 5. Range scan

`fn scan(layers: &[Vec<Entry>], start: &[u8], end: Option<&[u8]>, limit: usize) -> Vec<(Vec<u8>, Vec<u8>)>`

Return `(key, value)` pairs in ascending key order for keys `>= start` and `< end` (`end: None` means no upper bound) whose winning entry is not a tombstone. Return at most `limit` pairs; tombstoned keys do not count towards the limit. If `end <= start`, or `limit` is 0, the result is empty.

Examples with `layers = [[{"b",4,None}], [{"a",1,Some("1")}, {"b",2,Some("2")}, {"c",3,Some("3")}]]`:

- `scan(layers, "", None, 10)` → `[("a","1"), ("c","3")]`
- `scan(layers, "a", Some("c"), 10)` → `[("a","1")]`

## 6. Compaction

`fn compact(layers: &[Vec<Entry>], drop_tombstones: bool, max_entries: usize) -> Result<Vec<Vec<Entry>>, StoreError>`

Merge the layers into the winning entry per key, in key order, keeping each winner's `seq`. If `drop_tombstones` is true, remove keys whose winner is a tombstone (an older value must not reappear). Split the result into consecutive segments of exactly `max_entries` entries, except that the last may be shorter. If nothing remains, return an empty list (no empty segments). `max_entries == 0` returns `Err(StoreError::ZeroSegmentSize)`, even when there is no input.

Examples with the same `layers` as in section 5:

- `compact(layers, false, 2)` → `Ok([[{"a",1,Some("1")}, {"b",4,None}], [{"c",3,Some("3")}]])`
- `compact(layers, true, 2)` → `Ok([[{"a",1,Some("1")}, {"c",3,Some("3")}]])`

## 7. Sparse index

`fn build_index(segment: &[Entry], interval: usize) -> Result<Vec<(Vec<u8>, usize)>, StoreError>`

Return `(key, position)` for the entries at positions `0, interval, 2*interval, …` of the segment (tombstones included). No extra item is added for the last entry. An empty segment gives an empty index. `interval == 0` returns `Err(StoreError::ZeroInterval)`.

Examples, for a segment with keys `"b","d","f","h","j"`:

- `build_index(segment, 2)` → `Ok([("b",0), ("f",2), ("j",4)])`
- `build_index(segment, 10)` → `Ok([("b",0)])`

`fn index_range(index: &[(Vec<u8>, usize)], segment_len: usize, key: &[u8]) -> Option<(usize, usize)>`

Given an index built as above and the segment's length, return the half-open range `(from, to)` of positions that could contain `key`. `from` is the position of the last index item whose key is `<= key`; `to` is the position of the following index item, or `segment_len` if there is none. Return `None` if the index is empty or `key` is smaller than its first key. A key larger than every segment key still gets the last range.

Examples with `index = [("b",0), ("f",2), ("j",4)]` and `segment_len = 5`:

- `index_range(index, 5, "f")` → `Some((2,4))`
- `index_range(index, 5, "a")` → `None`

## 8. Choosing files to compact

`fn pick_compaction(sizes: &[u64], min_files: usize, max_files: usize) -> Result<Option<(usize, usize)>, StoreError>`

`sizes` lists file sizes from oldest to newest. A **run** is a contiguous group of files in which the largest size is at most twice the smallest (compare without overflow; a size of 0 is therefore only compatible with other zeros).

Try each starting position from left to right. At each, take the longest run beginning there, capped at `max_files` files. The first starting position whose capped run has at least `min_files` files is the answer: return `Ok(Some((from, to)))`, a half-open range of positions. A longer run further right is not preferred. If no position qualifies, return `Ok(None)`.

If `min_files < 2` or `max_files < min_files`, return `Err(StoreError::BadPolicy)`, whatever `sizes` is.

Examples:

- `pick_compaction(&[1000, 100, 150, 200, 900], 3, 10)` → `Ok(Some((1,4)))`
- `pick_compaction(&[10, 100, 1000], 2, 4)` → `Ok(None)`
