# The leaves

Follow the links from any atom downward and you reach a point where there is no further atom to
follow: an operation the target simply has to provide. Those are the **leaves**. This document
lists them, explains why the list is what it is, and says what a new backend or a new front end
must do with them.

The list lives in one module, `packages/duc/src/leaves.ts`. The lifter, the closure check and
every lowering read it. The governing decision is
[DEC-DUC-OPERATIONS-AS-ATOMS-001](decisions/DEC-DUC-OPERATIONS-AS-ATOMS-001.md).

Related: [GRAPH.md](GRAPH.md) for the graph the leaves sit in, [EMISSION.md](EMISSION.md) for the
backends that implement them.

## The rule

> A **leaf** is an operation a target implements itself. It is exact, total within its stated
> domain, and has exactly one meaning. **Everything else is an atom**: a graph over leaves and
> other atoms, shaved from the source that really implements it.

## Why the leaves are fundamental

Every identity in the system is built on them. A graph's root commits to its links, each link
names another atom's root, and the chain ends at leaves. If a leaf could mean two things, every
root above it would name two different computations.

That is not hypothetical. Before this rule, a graph could name `Math.sin` as an operation and
leave each backend to implement it. Seven backends meant seven implementations, and they
disagreed: ECMAScript calls the transcendental functions "implementation-approximated", and V8, a
C `libm` and Java's `StrictMath` differ in the last bit. The same graph produced different results
depending on where it was emitted, and nothing in the graph's name recorded which.

The leaf rule removes the disagreement at its source:

- **One meaning per name.** A leaf is admitted only if it is exact. IEEE 754 addition is; `sin` is
  not, so `sin` is an atom.
- **A root says what runs.** `Math.sin` in a graph is a reference linked to the root of the atom
  that implements it. Change the implementation and every root above it changes, visibly.
- **Same bits everywhere.** Because the atom is the definition, every target computes the same
  result: the graph lowered to native code, wasm or the JVM gives one answer. Where a language
  leaves a result to the implementation, the atom fixes it.
- **Small backends.** A new target implements this document and nothing more. Everything above is
  lowered from graphs it never has to know about.
- **Small trusted base.** The only code taken on trust is the implementation of the leaves. All
  other behavior is in atoms that can be inspected, tested and verified like any other.

## Operation leaves

These appear in a graph as `op` nodes with the label shown. `LEAF_OPERATIONS` in `leaves.ts`.

| Label | Meaning |
|---|---|
| `f64.add`, `f64.sub`, `f64.mul`, `f64.div` | IEEE 754 binary64, round to nearest even |
| `f64.neg` | Sign flip |
| `f64.eq`, `f64.ne`, `f64.lt`, `f64.gt`, `f64.le`, `f64.ge` | IEEE 754 comparisons |
| `Math.abs`, `Math.floor`, `Math.ceil`, `Math.trunc` | Exact |
| `Math.sqrt` | Correctly rounded, as IEEE 754 requires |

Also leaves, by the decision's table: the bitwise operators on numbers (`& | ^ ~ << >> >>>`,
ECMAScript's exact definition including ToInt32 and ToUint32); the string primitives (a UTF-16
unit at an index, a bounds-checked substring, a join, the length); making an object, array or
closure and reading or writing a slot; and the graph's own control structure (branches, loops,
calls, `throw`, the try, coroutine and await primitives).

## Leaf functions

Some exact operations have no syntax in the source subset: fixed-width integers, the bits of a
float, raw memory. A front end writes these as calls to reserved names. The `__yk` prefix is
reserved; no source may bind it. `LEAF_FUNCTIONS` in `leaves.ts` has 33.

Operand representations (`LeafType`): `f64` is a number (an integer type's values are numbers in
its range), `i64` is a 64-bit integer, `addr` is an address (a non-negative integer below 2^53).

### Integers (8)

C's fixed-width types, two's complement. Converting a float to an integer truncates.

| Function | Signature | Meaning |
|---|---|---|
| `__ykI32Mul` | `(f64, f64) → f64` | Low 32 bits of the product, signed |
| `__ykU64` | `(i64) → i64` | The value modulo 2^64, in [0, 2^64) |
| `__ykI64` | `(i64) → i64` | The value modulo 2^64, in [−2^63, 2^63) |
| `__ykNumToBig` | `(f64) → i64` | An integral float as a 64-bit integer |
| `__ykBigToI32` | `(i64) → f64` | Low 32 bits, signed |
| `__ykBigToU32` | `(i64) → f64` | Low 32 bits, unsigned |
| `__ykBigToF64` | `(i64) → f64` | Nearest float64, ties to even |
| `__ykF64ToI64` | `(f64) → i64` | Truncated toward zero, modulo 2^64, signed |

### Float bits (3)

| Function | Signature | Meaning |
|---|---|---|
| `__ykF64Bits` | `(f64) → i64` | The IEEE 754 binary64 bits, unsigned |
| `__ykF64FromBits` | `(i64) → f64` | The float whose bits are the low 64 bits |
| `__ykF32` | `(f64) → f64` | Rounded to binary32, ties to even, widened back |

The TypeScript backend defines these 11 integer and float-bit leaves in the file it emits, as
`C_LEAVES_JS` defines them, so a raised C function that reads no memory runs there (#2130 ask 5).
It also defines the memory and static leaves below, with the closure's statics, as the memory model
`createCMemory` does, and exports `ykBytes` (bytes copied in, their address) and `ykRead` (bytes
copied out) for pointer parameters (#2130). It defines none of the system leaves, and refuses a
closure that calls one, or that reads what the C library's startup sets (`__libc`, the thread
pointer), naming it (#1852).

### Memory (15)

One flat, byte-addressed, little-endian memory per program. Address arithmetic is ordinary float
arithmetic on integers. Address 0 is never allocated. An access is defined inside a live block.
The reference implementation traps outside one; a native lowering may omit the check where the
source language itself leaves the access undefined. Loads are unsigned; a signed read is integer
operations on the bits.

| Function | Signature | Meaning |
|---|---|---|
| `__ykAlloc` | `(f64 n, f64 align) → addr` | A new zeroed block of `n` bytes |
| `__ykFree` | `(addr) → void` | Release a block from `__ykAlloc` |
| `__ykData` | `(f64 kind, f64 values) → addr` | Constant, read-only memory |
| `__ykLoad8`, `__ykLoad16`, `__ykLoad32` | `(addr) → f64` | 1, 2 or 4 bytes, unsigned |
| `__ykLoad64` | `(addr) → i64` | 8 bytes, unsigned |
| `__ykLoadF32`, `__ykLoadF64` | `(addr) → f64` | A binary32 widened exactly; a binary64 |
| `__ykStore8`, `__ykStore16`, `__ykStore32` | `(addr, f64) → f64` | Low 8, 16 or 32 bits of an integer |
| `__ykStore64` | `(addr, i64) → i64` | Low 64 bits |
| `__ykStoreF32`, `__ykStoreF64` | `(addr, f64) → f64` | Rounded to binary32; a binary64 |

A store returns the value it stored.

### References (4)

Functions as values and module state, as C and C++ need them.

| Function | Signature | Meaning |
|---|---|---|
| `__ykFnAddr` | `(f64) → addr` | A function's address: one per function, never 0 |
| `__ykFnAt` | `(addr) → f64` | The function at an address from `__ykFnAddr` |
| `__ykStatic` | `(f64 key) → addr` | A static's block: defined once, initialized |
| `__ykDynCast` | `(addr, addr) → addr` | C++ `dynamic_cast` by RTTI; 0 if the object is not of that class |

### System (3)

Layer 0: the operating system, underneath the shaved C library.

| Function | Signature | Meaning |
|---|---|---|
| `__yk_syscall` | `(i64 n, i64 ×6) → i64` | Linux system call `n` (x86-64 numbering) with six arguments: its result, or `−errno` |
| `__yk_tp` | `() → i64` | The thread pointer |
| `__yk_cpuid` | `(f64 leaf, f64 subleaf, f64 reg) → f64` | One `cpuid` register for the machine |

These three are where effects enter. Everything a program does to the outside world (files,
sockets, time, randomness) is the shaved C library calling `__yk_syscall`.

## Everything else is an atom

An operation that is not on the lists above keeps its readable label in the graph (`Math.sin`,
`js.add`), and that label is a **reference**: the graph's links bind it, with reason `operation`,
to the root of the atom that implements it.

Atoms are **shaved, never written by hand**. An operation's atom comes from the source that
actually implements it:

- **`Math`** (done as references). The 21 non-leaf `Math` functions are references to atoms
  committed in `packages/duc/src/atoms/math.ts`; `operations.ts` lists them. Their meaning is the
  **correctly rounded** result
  ([DEC-DUC-MATH-APPROXIMATED-001](decisions/DEC-DUC-MATH-APPROXIMATED-001.md)). The atoms are
  CORE-MATH's binary64 functions (`packages/duc/vendor/core-math`), raised by the C front end with
  what they call from musl (#1332). `Math.pow` (and `**`) is QuickJS's `js_pow`
  (`packages/duc/vendor/quickjs`) over CORE-MATH's `cr_pow`: C's `pow` gives 1 for `1 ** NaN` and
  `(±1) ** ±Infinity`, where ECMAScript gives NaN, and `js_pow` makes those NaN. As lifted graphs,
  lowered to TypeScript and natively, they equal an exact big-integer oracle wherever it decides,
  and ECMA-262's special values elsewhere (`operations.test.ts`). The swap kept every
  graph's identity: only the root of a graph that calls one of these operations changed, as its
  link now names the CORE-MATH atom.
- **V8's number and BigInt operations, ICU case mapping** (done, in `packages/duc/src/atoms/`).
- **JavaScript's own operators on values of any kind** (`js.add`, `==`, `<`), ToNumber, ToString,
  ToPrimitive, and the string, array, object and JSON methods (in progress). V8 implements these as
  built-ins; their TurboFan graphs are raised through the C front end. The WasmGC and JVM
  backends already consume runtime atoms written this way (`wasm-runtime-atoms.ts`).
- **The C library and the Node runtime** (in progress). musl, zlib, SQLite, libuv and Node's own
  C++ bindings are being shaved so that a native program's runtime is atoms over the system
  leaves. The hand-written native runtime (`packages/duc/runtime/yk.c`) is being replaced
  function by function; `docs/duc/runtime-inventory-1516.md` tracks what remains.

A backend may still pick a native instruction for an atom when it can prove the instruction
computes the atom's bits. The atom remains the definition.

## The platform base set

Leaves are what a backend implements. A **base set** is what a *platform* provides by name: the
ambient objects a program may read. They appear in a graph as `diamond-source` nodes with reason
`platform-primitive`.

`packages/duc/src/base-set.ts` defines three, each a table of names with labels:

| Base set | Covers |
|---|---|
| `ECMASCRIPT` | The language's built-ins: `JSON`, `Object`, `Array`, `Map`, `Promise`, `Math`, ... |
| `NODE` | The above plus Node's globals and built-in modules |
| `WEB` | The above plus browser globals such as `TextEncoder` |

Each primitive can carry two labels, on the whole name or on one member:

- **`capability`**: the authority it grants (`process`, `timers`, `io`, `network`,
  `module-location`).
- **`nondeterministic`**: two reads can differ (`Math.random`, `Date.now`).

These labels are how an atom's contract is checked against what its graph can actually reach: a
contract with no effects admits no capability and no nondeterminism. See
[VERIFICATION.md](VERIFICATION.md#what-a-registry-checks-before-it-accepts-an-atom).

The base set is shrinking toward the system leaves. Node's 65 internal bindings are classified in
`packages/node-platform/src/bindings.ts` by what they need
([DEC-DUC-NODE-BASE-SET-001](decisions/DEC-DUC-NODE-BASE-SET-001.md)), and each one that is shaved
moves from "provided by the platform" to "an atom over leaves".

## What a backend must do

To add an emission target:

1. Implement each entry in `LEAF_OPERATIONS` and `LEAF_FUNCTIONS` with exactly the meaning above.
2. Implement the structural leaves: values, objects and slots, closures, branches, loops, calls,
   exceptions.
3. Lower any other operation by lowering the atom its label is linked to (`atomGraph`,
   `linkedAtomGraph`, `atomRoot` in `@yakcc/duc`). Never implement it directly.
4. Test the leaves against the reference implementations: `leafFunctionsJs()` returns them over a
   fresh memory. They are the C front end's, which its tests show equal C compiled natively.

## What a front end must do

To add a source language:

1. Express each source operation as a leaf, or as a reference to an atom. Use the reserved `__yk`
   names for fixed-width integers, float bits and memory.
2. Make every implicit conversion explicit (integer wrapping, truncation, promotion).
3. Refuse, with a reason, anything that cannot be expressed exactly.

## Changing the list

What is a leaf is part of every identity built on it. Adding, removing or redefining a leaf is a
new graph format version with a migration of the stored corpus
([DEC-DUC-FORMAT-001](decisions/DEC-DUC-FORMAT-001.md)).

## Interfaces

| Need | Use (`@yakcc/duc`) |
|---|---|
| The lists | `LEAF_OPERATIONS`, `LEAF_FUNCTIONS`, `MATH_LEAVES`, `MEMORY_LEAF_NAMES` |
| Test a name | `isLeafFunction(name)` |
| Reference implementations | `leafFunctionsJs()` |
| Operations that are atom references | `operationReference(label)`, `atomGraph`, `linkedAtomGraph`, `atomRoot` |
| Platform primitives | `ECMASCRIPT`, `NODE`, `WEB`, `platformModule`, `primitiveReport`, `nondeterministicObservations` |
| Is a graph closed over leaves, links and the base set? | `closureOf(graph, { linked, baseSet })` |
