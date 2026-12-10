# DEC-DUC-V8-VALUES-001: switching the native lowering to V8's values, in stages

**Status:** Proposed (2026-12-03). This is #1563's design step. The direction itself is decided in
[DEC-DUC-V8-OBJECT-MODEL-001](DEC-DUC-V8-OBJECT-MODEL-001.md); this record decides how to get there.

**Issues:**
- https://github.com/cneckar/yakcc/issues/1563 (the lowering on V8's object model)
- https://github.com/cneckar/yakcc/issues/1516 (retire the hand-written runtime)
- https://github.com/cneckar/yakcc/issues/1369 (typed specialization)

## Where things stand

All file references are under `packages/duc`, checked on 2026-12-03.

**A value is a NaN-boxed 64-bit word** (`runtime/yk.c:130-167`).
- Numbers are doubles, stored as their own bits.
- Every other value has a 16-bit tag (`T_SPECIAL` … `T_BIGINT`) and a 48-bit pointer.
- There is no small-integer form.

**Heap objects are C structs, with no common header and no Map** (`yk.c:52-128`).
- `yk_string` is `{len, hash, units[]}`.
- `yk_object` is a dictionary of parallel key and value arrays, a prototype and side tables.
- `yk_closure` holds its code pointer and its captures inline.
- The runtime's object model is 2,213 lines (`runtime-inventory.ts`, kind `object-model`).

**Lowered functions** are `i64 (ptr %closure, i64 %this, i64 %argc, ptr %argv)`
(`emit-llvm-boxed.ts:6939`).
- Clones keep values unboxed in registers: `.num` (doubles) and `.int` (ranged integers), entered
  through a checked dispatch (#1369).

**Shaved code already runs on V8 layouts, but only in two places.**
- V8's BigInt digit routines and number conversions (`native-runtime-atoms.ts`) are lowered by the
  same boxed lowering. `yk.c` calls them through `yk_get_named` and `yk_call`. Addresses and
  integers cross the boundary as boxed doubles (`yk.c:862-900`).
- V8's 557 Torque and CSA built-ins (#1646, `src/atoms/v8-torque.ts`) take and return V8's tagged
  words (`raise-turbofan.ts:13-40`). They are not linked into any program yet.
  - They need the runtime to supply roots, allocation, a write barrier and call-outs:
    `yk_v8_root_*`, `yk_v8_allocate`, `yk_v8_write_barrier`, `yk_v8_call_code_<n>` and others.
  - Nothing defines those yet.

**V8's layouts** come from two places.
- Torque classes (Map, FixedArray, JSObject, JSFunction, SharedFunctionInfo and most others) have
  generated `k...Offset` constants (`vendor/v8/gen/torque-generated`). Offsets there are relative
  to each class's parent header (`P::kHeaderSize`), so they are computed and never read off one
  file.
- In V8 12.4, Name, String and its kinds, HeapNumber, Oddball and BigInt are plain C++ layouts
  (`V8_OBJECT` classes), whose offsets are their fields' `offsetof`.

## The question

The value representation cannot change in one step. Every runtime section, every leaf and the
lowering's tag tests read the NaN-boxed word, and the differential suites must stay equal to Node
throughout. What is the order, and how do lowered code and shaved V8 code call each other while
both representations exist?

## Decision

### 1. Layouts first, the word last

The change happens in three stages. Each one ends with the native suites equal to Node.

**Stage 0: V8's heap setup, shaved** (lane:c delivers it, lane:native links it).
- The read-only roots and their Maps are made by V8's own setup code over the memory leaves:
  `setup-heap-internal.cc`, `Heap::CreateInitialReadOnlyObjects` and what it reaches. That covers
  undefined, null, true and false as Oddballs, the empty string and fixed array, and a Map per
  instance type.
- That code allocates through `yk_v8_allocate`, which is an atom over the collector's allocation.
- The result is the isolate's roots table. `yk_v8_root_*` and `yk_v8_isolate_root` read it.
- **A layout module** (`src/v8-layout.ts`) is generated, not written. It holds instance types,
  header sizes, field offsets and tagging constants for Node v22's x86-64 build (no pointer
  compression, no sandbox). A probe program compiled against `vendor/v8`'s headers prints what the
  compiler computes (`src/__fixtures__/v8-layout-probe.ts`, `scripts/gen-v8-layout.ts`), and
  `v8-layout.test.ts` checks the committed module against it. Done in #1563's first change.

**Stage 0, as built** (2026-12-04, `packages/duc/src/atoms/v8/heap-setup.cc`).
- **Bound points.** V8's own setup code is shaved unchanged. Where it would reach V8's spaces,
  collector or threads, a definition in `heap-setup.cc` takes the place of V8's. The shave takes
  each symbol from the first file that defines it, and that file is first.
  - Allocation: `MainAllocator::AllocateRawSlow` and `HeapAllocator::AllocateRawLargeInternal`
    take their object from `yk_v8_allocate`. It bumps objects in 256 KiB aligned pages, each with
    a `MemoryChunk` header (flags, metadata), so V8's `MemoryChunk::FromAddress` and
    `InReadOnlySpace` work. V8's fast paths fail on an empty allocation area and take these slow
    paths.
  - Read-only pages: V8's `ReadOnlySpace` allocates its own objects and takes each page from
    `MemoryAllocator::AllocateReadOnlyPage`, a 256 KiB aligned block with V8's
    `ReadOnlyPageMetadata` at its start. The space keeps its pages in its list, which the snapshot's
    serializer walks (stage A).
  - The write barrier's slow paths, the safepoint's, code-block zapping and the map-creation log
    do nothing: there is no concurrent marker, no other thread and no logger.
  - Code space and JIT pages do not exist. What V8 would call on them aborts.
  - The collector's entry points (`Heap::CollectGarbage`, `CollectAllAvailableGarbage`,
    `CollectGarbageShared`) and `V8::FatalProcessOutOfMemory` abort. V8 reaches them only when an
    allocation fails, and `yk_v8_allocate` never fails, so V8's own retry paths are kept.
  - The mutexes do nothing: there is one thread.
- **The isolate.** `yk_v8_isolate` makes a zeroed `Isolate` with only what the setup reads set:
  - the heap's allocator and its main allocators' (empty) allocation areas;
  - an open handle scope, the one `Isolate::Init` opens around the setup;
  - the string table and string forwarding table, as `Isolate::Init` makes them;
  - the read-only heap and its space, by V8's own `ReadOnlyHeap::SetUp`, as `Isolate::Init`
    calls it without a snapshot.

  Members V8 keeps private are written at offsets from clang's record layouts. The classes'
  sizes are `static_assert`ed, so a different V8 fails to compile.
- **What runs.** `Heap::CreateReadOnlyHeapObjects`, V8's whole read-only setup, is 4,587 atoms over
  32 units, with 0 refusals. It makes every read-only root (760): the Maps, the Oddballs, the hole,
  the empty string and arrays, the internalized strings, the symbols, the scope infos and the
  numbers. Every root's map's map is the one meta map. It gives the same roots raised and lowered
  natively (`emit-llvm-v8-heap-setup.test.ts`). The hash seed comes from V8's own random number
  generator, seeded as V8 seeds it.
- **V8's built-ins on it.** The roots the built-ins name (`yk_v8_root_<name>`) are read from the
  isolate's roots table after the setup. Their slots come from V8's `RootIndex` and the table's
  offset from `IsolateData`, both in the generated `v8-layout.ts`. The built-ins' allocation goes
  to the same heap. Their leaves are generated for the roots a set of built-ins uses
  (`__fixtures__/v8-builtin-leaves.ts`). Twenty-five of V8's own `Math` and `Number` built-ins
  (`abs` to `atan2`, `max`, `min`, `hypot`, `isNaN` to `isSafeInteger`), raised from V8's graphs
  and linked with V8's own `ieee754.cc`, run raised and natively on that heap and equal
  JavaScript's (`emit-llvm-v8-builtins.test.ts`).
- **Still open.**
  - The mutable roots (accessors, protectors, caches) are `Heap::CreateMutableHeapObjects`'s,
    which needs a native context.
  - `yk_v8_allocate` moves onto the collector when stage A puts objects on V8's heap.

**Stage A's first step: the read-only heap as a snapshot, as V8 ships it.**
- Every program needs the read-only roots, but linking the setup's atoms into every program would
  cost each build what the setup costs to lower. V8 does not run the setup either: `mksnapshot`
  runs it once and serializes the read-only heap, and each isolate deserializes it.
- yakcc does the same with V8's own code. V8's `ReadOnlySerializer`
  (`snapshot/read-only-serializer.cc`), shaved, serializes the heap the shaved setup made. Each
  program links the bytes and V8's `ReadOnlyDeserializer` (`snapshot/read-only-deserializer.cc`),
  shaved, which `ReadOnlyHeap::SetUp` calls when it is given snapshot data.
- The bytes are committed (`atoms/v8-read-only-snapshot.ts`), as `mksnapshot`'s are built into V8,
  with the hash of the heap-setup atoms that made them. `scripts/make-v8-read-only-snapshot.ts`
  makes them again after the atoms are regenerated, and a build refuses bytes made from other
  atoms. Making them lowers and runs the whole setup, about an hour on four cores; at first they
  were made at build time, once per toolchain, and every cold native build paid that hour (#1681).
  Two runs' bytes differ where they hold the addresses of that run's pages, which the
  deserializer relocates, so the check is what they deserialize to, not their bytes.
- The setup's atoms stay what the snapshot is made from, and the setup test stays its check.
- **What runs (the round trip).** `yk_v8_ro_serialize` (in `atoms/v8/heap-setup.cc`) ends the setup
  as `Isolate::Init` does (`ReadOnlyHeap::OnCreateHeapObjectsComplete`: the space shrunk and
  sealed), then runs V8's `ReadOnlySerializer`. `yk_v8_isolate_from` makes a fresh isolate whose
  `ReadOnlyHeap::SetUp` is given the bytes, so V8's `ReadOnlyDeserializer` fills its read-only
  pages. The deserialized isolate has every read-only root, of the same type and at the same offset
  in its page. The round trip runs raised and lowered natively (`emit-llvm-v8-heap-setup.test.ts`).
  - The snapshot's units are `src/snapshot/` (the read-only serializer and deserializer, their
    bases, the roots serializer, the byte sink and the snapshot data),
    `src/codegen/external-reference*.cc`, `src/heap/memory-allocator.cc`,
    `src/heap/memory-chunk-metadata.cc`, `src/logging/counters.cc`, `src/utils/address-map.cc`
    and `src/utils/identity-map.cc`, shaved with the setup.
  - The bound points it adds: read-only pages (above), no page permissions, no sweeping, the
    isolate's counters, which `Isolate::Init` makes and the deserializer times itself on, and no
    throw. `Isolate::Throw` aborts. Its one caller here is an ordered hash table's capacity check,
    which the deserializer's rehash never fails. Without the bound point, the closure also takes in
    V8's exception and stack-trace machinery: about 2,400 more functions.
  - The native runtime has its own isolate (the atom `yk_v8_runtime_isolate`), made the first time
    a string is hashed or a V8 function is called. A program links it from the snapshot's bytes
    (`v8ReadOnlyIsolateLibrary`), made once per toolchain at build time. Running the setup itself
    instead (`v8SetupIsolateLibrary`) cost a two-line program 35–47 ms at startup against 2–3 ms
    without it, and 6.4 MB → 14.2 MB; only the program that makes the snapshot does that.

**Stage A: each heap object becomes a V8 object, behind today's word.**
- The NaN-box tags stay. A tagged pointer now points at a V8 object: a Map word at offset 0, then
  V8's fields.
- Each class switches in one change. The runtime's accessors for it are replaced by shaved V8
  code, and the old struct and its section are deleted. The order:
  1. **Strings:** `SeqOneByteString` and `SeqTwoByteString`. Cons, sliced and thin strings follow
     with V8's flattening code.
     - Done: a flat string is laid out as `SeqTwoByteString` (map, raw hash field, length, UTF-16
       units). Its map is the isolate's `seq_two_byte_string_map` root. Its raw hash field is V8's
       `StringHasher` with the isolate's seed, shaved (`atoms/v8/strings.cc`, `atoms/v8-strings.ts`),
       and is what the runtime's property lookup hashes by. A rope keeps its own words, with its
       length where a string's is.
     - Done: a rope is laid out as `ConsString`: the isolate's `cons_two_byte_string_map`, its
       length, and its two parts as V8's tagged pointers. It is flattened in place as V8 flattens
       one (its first part the flat string, its second the empty string). The lowering tells a
       rope by its map.
     - Done: one-byte strings. A string made once the isolate exists, each of its units below 256,
       is laid out as `SeqOneByteString`: the isolate's `seq_one_byte_string_map`, then its
       Latin-1 bytes at 16. A string is made two-byte and made one-byte in place once whole, and
       only one just made, which nothing else has seen. A string made before the isolate stays
       two-byte, as V8 allows. Its hash is V8's `StringHasher` over its bytes (the `uint8_t`
       instantiation, a second bound point); V8's hash does not depend on the encoding, so a key
       is found by a string of either. The runtime reads units through the map. V8 functions that
       take a two-byte vector (`StringToDouble`, the date parser, ICU's case mapping) and the
       regular-expression engine get a one-byte string's units widened. The lowering's inline
       unit read tells the encodings apart by the map. A string joined from one-byte parts
       (`+`, a template, `join`, a rope made flat) and a JSON string of a one-byte text are made
       one-byte at once, their bytes copied. The strings kept for good that were made before the
       isolate (the interned names and literals, the one-unit strings) are made one-byte in place
       when it is made, so a program's literals and the strings it makes share an encoding. The
       isolate is still made at the first hash, not at start (making it costs about 13 ms of
       startup). A rope made flat is one-byte when every
       part is, as V8 flattens a cons of one-byte parts; a rope's map is still the two-byte cons
       map (`cons_one_byte_string_map` is not yet used). An object's index read by a number finds
       the key's digits by the hash its one-byte string has, the same hash the object's index was
       built with (it had hashed them otherwise, and missed every such key of an object of eight
       keys or more).
     - Done: a rope's units are written by V8's own `String::WriteToFlat` (shaved with
       `src/objects/string.cc`, bound as `yk_v8_write_to_flat_one_byte` and `_two_byte` in
       `atoms/v8/strings.cc`), which walks the cons string's parts. A part made before the isolate
       gets the isolate's two-byte string map when a rope is made of it, so V8 reads it by its map.
       The runtime still allocates the flat string and tells whether it is one-byte, as
       `String::SlowFlatten` does; `SlowFlatten` itself allocates through V8's heap, which the
       runtime does not have yet.
  2. **BigInt:** the digits are already V8's; the change adds V8's header and bit field.
     - Done: a BigInt is laid out as V8's (`src/objects/bigint.h`): its map, the isolate's
       `bigint_map` root; its bit field (the sign in bit 0, the length in bits 1 to 30); padding;
       its 64-bit digits at 16. The lowering's one read of a BigInt (a `.big` clone's check that an
       argument has at most one digit) reads the bit field.
  3. **FixedArray and JSArray**, with V8's elements kinds.
     - Done: an array is laid out as V8's `JSArray` up to its size (`src/objects/js-array.h`): its
       properties at 8, its elements at 16 as V8's tagged pointer, its length a Smi at 24. Its
       elements are a `FixedArray` (`src/objects/fixed-array.h`): the isolate's `fixed_array_map`
       root (0 when made before the isolate, as a string's map is), its capacity a Smi, its items
       at 16. The items are still the runtime's words until stage B; holes are still the runtime's
       bit set, after V8's fields with the array's integrity and a pointer to the items, since a
       hole in V8's word (`the_hole`) cannot be told from a number in today's. The lowering's
       inline index and length reads go through the elements and the Smi.
     - Not yet: an array's own map, which is 0. A `JSArray`'s map is one of the native context's
       initial array maps (one per elements kind), made by V8's `Genesis`; `Factory::NewMap` takes
       its meta map from a native context too. The runtime has no native context (the same gap as
       the mutable roots, above), so V8's elements kinds wait for it. How the native context is
       made is proposed in [DEC-DUC-V8-NATIVE-CONTEXT-001](DEC-DUC-V8-NATIVE-CONTEXT-001.md).
  4. **JSObject:** its Map, `PropertyArray` and `NameDictionary`, through shaved `LookupIterator`,
     `GetProperty` and `SetProperty`. This retires the runtime's `properties`, `objects` and
     `keys` sections, and its prototype handling.
  5. **JSFunction, Context and SharedFunctionInfo:** see 2.
  6. **Private names and the rest of `object-model`.**
- While a class is mid-switch, nothing outside the runtime and the lowering's direct field access
  sees its layout, so each step is local.

**Stage B: the word.**
- Once every heap object is V8's, the lowering and the leaves switch from NaN-boxing to V8's
  tagged words:
  - a Smi is a 32-bit integer in the upper half, low bit 0;
  - a heap object pointer has low bit 1;
  - undefined, null and the booleans are pointers to their Oddball roots;
  - a number that is not a Smi is a `HeapNumber`.
- The tag tests, the number boxing and unboxing in the lowering, and `native-leaves.ts`'s
  address and number conversions all change in this one step. The heap does not change.

Layouts come first because they are where the shaved code needs V8: a built-in reads a Map, a
length or an elements kind at an offset. The word decides only how immediates are told apart,
which is a few dozen places in the lowering and the leaves. Doing the word first would mean
rewriting all 2,213 lines of the object model for a new word, and then deleting them anyway.

### 2. How lowered code and shaved V8 code call each other

**Lowered code to V8.**
- A shaved V8 function is called by its symbol, with the convention `raise-turbofan.ts` gives it
  (tagged words in, a tagged word out, exceptions as the `exception` root).
- Before stage B, a boundary converts the immediates:
  - NaN-boxed double ↔ Smi or HeapNumber;
  - the special values ↔ their Oddball roots;
  - a heap pointer's tag ↔ low bit 1.
- That conversion is a pair of LLVM functions in `native-leaves.ts`: bit manipulation plus a
  HeapNumber allocation through `yk_v8_allocate`. It is deleted at stage B, when the words are
  the same.

**V8 to lowered code.**
- A lowered function is a `JSFunction`.
  - Its `SharedFunctionInfo`'s function data holds the lowered entry's address.
  - Its captures are slots of a V8 `Context`, V8's own closure model. They are no longer stored
    inline in a `yk_closure`.
- `yk_v8_call_code_<n>`, the call-out the Torque built-ins make, is an atom:
  - a lowered function's `JSFunction` is called through its entry, with the lowered convention and
    the `JSFunction` as `%closure`;
  - any other code object goes to its shaved built-in.
- `yk_capture(%closure, i)` becomes a load from the function's context. The typed clones are
  unchanged: their arguments are already unboxed.

### 3. Numbers and the typed lowering

- Under V8's word, a double that escapes a function is a `HeapNumber` allocation. Under NaN-boxing
  it was free.
- The `.num` and `.int` clones (#1369) keep numbers in registers inside a function, as V8's JIT
  does. Boxing happens only where a value escapes: a Smi when it fits, otherwise a HeapNumber.
- B17 (`bench/B17-native`) measures the cost at each stage. A stage that makes B17 slower is
  reported with the number before the next stage starts.

## Consequences

- **The inventory falls.** `runtime-inventory.ts`'s `object-model` kind falls to 0 over stage A,
  and #1516's ceiling falls with it.
- **Stage 0 and stage A's later steps depend on lane:c's shaves:** V8's heap setup, `objects`,
  `strings` and `LookupIterator` (#1563's companion issue). lane:native links and tests them, and
  reports a gap rather than writing the code.
- **No hand-written replacement for any section.** Where a shaved function is missing, the section
  stays until it arrives.
- **Each stage gets its own pull request,** with `emit-llvm-*.test.ts`, `typescript-native`, zod
  and the acceptance command equal to Node, and B17 re-run.

## Not decided here

- When V8's own heap (`src/heap`) replaces the first collector.
- Pointer compression or the sandbox: off, as Node builds V8.
- WasmGC's and the JVM's representations (#1337).
