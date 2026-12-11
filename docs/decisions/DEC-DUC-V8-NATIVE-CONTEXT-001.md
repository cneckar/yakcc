# DEC-DUC-V8-NATIVE-CONTEXT-001: the native runtime's native context, made by V8's own Genesis

**Status:** Proposed (2026-12-09). This is a step inside
[DEC-DUC-V8-VALUES-001](DEC-DUC-V8-VALUES-001.md) stage A, between step 3 (`FixedArray` and
`JSArray`) and step 4 (`JSObject`). That record decides the order; this one decides how the step
that both of them wait on is made.

**Issues:**
- https://github.com/cneckar/yakcc/issues/1563 (the lowering on V8's object model)
- https://github.com/cneckar/yakcc/issues/1516 (retire the hand-written runtime)
- https://github.com/cneckar/yakcc/issues/1366 (V8's built-ins from their own sources)

## Where things stand

All file references are under `packages/duc`, checked on 2026-12-09.

**The runtime has V8's read-only heap and nothing mutable.**
- V8's read-only heap setup, shaved, runs once when the atoms are regenerated. V8's
  `ReadOnlySerializer` writes it as a snapshot (`atoms/v8-read-only-snapshot.ts`). Each program
  deserializes it with V8's `ReadOnlyDeserializer`, shaved (`v8-read-only-snapshot.ts`).
- The runtime's strings, ropes and BigInts are V8's, with maps from that heap. Its arrays are laid
  out as `JSArray` over a `FixedArray`. The `FixedArray` has its read-only map; the `JSArray` has
  none (its map word is 0).

**Each remaining stage A step needs a native context.**
- **Array maps:** a `JSArray`'s map is one of the native context's initial array maps, one per
  elements kind. `Genesis::InitializeGlobal` makes them.
- **New maps:** `Factory::NewMap` takes its meta map from a native context
  (`meta_map_holder->map()`). Using the read-only `meta_map` instead would give the new map no
  native context, so its constructor and prototype lookups would read nothing.
- **Mutable roots:** the accessors, protectors and caches are made by
  `Heap::CreateMutableHeapObjects`, which also runs inside the bootstrap.
- **Object model:** `JSObject` (step 4), `JSFunction` (step 5) and every built-in that reads
  `isolate->native_context()` need one too.

**How V8 makes one.**
- `mksnapshot` runs `Genesis` (`src/init/bootstrapper.cc`). It ships the result in the startup and
  context snapshots, and each new context deserializes them.
- `Genesis` makes a `JSFunction` for every built-in it installs
  (`SimpleInstallFunction` → `Factory::NewSharedFunctionInfoForBuiltin`). Each function's code is
  the isolate's builtin table entry, a `Code` object.
- In a V8 with embedded built-ins, each such `Code` object lives off the code space. Its
  instruction start points into the embedded blob, the built-ins' machine code linked into the
  binary (`Factory::NewCodeObjectForEmbeddedBuiltin`, `isolate.cc:4212`).

**What is not vendored.** `src/init/bootstrapper.cc`, the startup and context serializers, and
their includes are not under `vendor/v8`. They are in the same Node tarball as the rest.

## The question

How should the runtime get V8's native context: its maps, its mutable roots and its built-in
functions? The constraints:
- no hand-written V8 objects in the runtime;
- no code space;
- many built-ins not yet shaved.

## Decision

### 1. V8's Genesis makes it, once, and a snapshot carries it, as for the read-only heap

- Vendor `src/init/bootstrapper.cc` and `src/snapshot/{startup,context}-{serializer,deserializer}.cc`
  from the same tarball, unmodified.
- Shave them through a bound-points file (`atoms/v8/context-setup.cc`), as `heap-setup.cc` does
  for the read-only heap.
- Run `Genesis` natively, once, when the atoms are regenerated. V8's `StartupSerializer` and
  `ContextSerializer` write the mutable heap and the native context, as `mksnapshot` does.
- Commit the bytes, with the hash of the atoms that made them. A program deserializes them with
  V8's own deserializers. This is the read-only snapshot's arrangement (#1681), for the same
  reason: no program pays for `Genesis`.

### 2. A built-in's `Code` object points at its atom

- The program is the embedded blob.
- Before `Genesis` runs, the builtin table is filled with V8's own
  `Factory::NewCodeObjectForEmbeddedBuiltin`-shaped `Code` objects. The bound point gives each
  built-in's kind, parameter count and builtin id from `builtins-definitions.h`. Its instruction
  start is the lowered atom's symbol.
- A built-in with no atom yet gets a `Code` object whose entry is `yk_v8_builtin_missing`. Called,
  it throws a typed error naming the built-in. Following AGENTS.md ("refuse, do not guess"), it
  never approximates.
- The `JSFunction`s `Genesis` makes are real. A missing built-in fails only if a program calls it,
  and the error names it.
- The snapshot stores each `Code` object's builtin id, not an address. The deserializer resolves
  the entry against the program's own symbols, as V8's resolves against its embedded blob.

### 3. Step 3 then finishes, and step 4 starts on it

- **Arrays:** an array's map is the native context's initial array map for its elements kind.
  Before stage B the elements are `PACKED_ELEMENTS` or `HOLEY_ELEMENTS`: the items are still
  NaN-boxed words, which are neither Smis nor doubles to V8. The runtime's hole bit set goes in
  stage B, when `the_hole` can be told from a number.
- **New maps:** `Factory::NewMap` with the native context's meta map is available to step 4.

## Alternatives rejected

- **Maps written by the runtime** (a `Map` laid out in C with `JS_ARRAY_TYPE`). This is a
  hand-written V8 object. It breaks DEC-DUC-V8-OBJECT-MODEL-001 and #1516's direction.
- **`Factory::NewMap` with the read-only `meta_map`.** It looks like V8's map, but its native
  context is missing, so the first constructor or prototype lookup reads nothing. That is an
  approximation, not V8's object.
- **Running `Genesis` in every program.** It costs each program's startup what it costs to make the
  context (tens of milliseconds; the read-only setup alone was about 13 ms), and each build what it
  costs to lower `bootstrapper.cc`. V8 does not do this either.

## Consequences

- **Shave time.** `bootstrapper.cc` is large, and the setup library's shave already takes six to
  nine hours. The context library is a separate one, so the read-only snapshot does not change when
  it does.
- **Missing built-ins become visible.** `yk_v8_builtin_missing`'s table is a list of which of V8's
  built-ins have no atom yet. That is #1366's work list, by name.
- **Every V8 object the runtime makes after the isolate exists has V8's map.**
- **Objects made before the isolate keep a 0 map word,** as strings do today. The isolate is
  still made lazily: making it at start would cost B17's startup bar, which the read-only heap
  alone (about 13 ms) already would. Whether deserializing both snapshots at start fits under that
  bar is measured, not assumed, when this is built.

## Not decided here

- Which built-ins are raised from Torque or CSA graphs and which from C++ (#1366).
- When V8's own heap replaces the runtime's collector (DEC-DUC-V8-VALUES-001).
- Stage B, the word.
