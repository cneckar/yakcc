# DEC-DUC-COMPILED-IR-001: compiled languages are raised from their compiler's LLVM IR, written as C

**Status:** Accepted. Decided by the user on 2026-12-02. Proposed by lane:core on #1517 on 2026-12-01.
**Issues:** https://github.com/cneckar/yakcc/issues/1517 (the test runner's compiled dependencies), #1361 (self-rebuild)
**Builds on:** DEC-DUC-V8-BUILTIN-GRAPHS-001, DEC-DUC-OPERATIONS-AS-ATOMS-001

---

## Decision
A compiled language's code is raised from the LLVM IR its own compiler emits, not from its source. For Rust that is rustc's IR at `-O0`, with `core`, `alloc` and `std` built from source (`-Zbuild-std`).

`raise-llvm.ts` writes the IR as C in the plain subset that the C front end raises (`shaveCUnit`). The atoms come out of that C. There is no new atom-level front end per language. This is the same pattern DEC-DUC-V8-BUILTIN-GRAPHS-001 follows for V8's built-ins: a compiler's own typed representation, written as C.

## Why
- **Stable text form:** LLVM IR has one, and rustc emits it with no nightly driver code.
- **Monomorphized:** generics are already instantiated in the IR.
- **One converter:** it serves any LLVM language.
- **Scalar:** the IR is mostly `store`, `alloca`, `call`, `br`, `getelementptr` and `load`, and every intrinsic has a C builtin.

## What it costs
Atoms are keyed by the IR, not by the shape of the Rust source. #1366 made the same trade for V8's built-ins.

## How it has gone (#1517, 2026-12-02)
rolldown 1.0.0-rc.17 is raised whole. Every row below equals rolldown's own addon on yakcc's TypeScript:

| Closure | Functions | Atoms |
|---|---|---|
| `transformSync` | 97,175 | 97,173 |
| `parseAst` | 31,668 | 31,668 |
| vite's built-in plugins | 112,008 | 112,006 |

- **The refusals:** each closure's missing atoms are `core::f32::to_bits`, which waited on the C front end's float32 `bit_cast` (#1645, merged).
- **What it took:**
  - inline assembly, each by its fixed meaning;
  - x86 SIMD intrinsics;
  - `cpuid`, taken as x86-64's baseline;
  - 128-bit integers.

## Go
Go is not needed for the test runner: esbuild is out of yakcc's closure (#1617). gc doesn't emit LLVM IR. Should Go be needed later, the candidates are `go/ssa` written as C, or gollvm/TinyGo. That choice will be decided with the first Go PR.
