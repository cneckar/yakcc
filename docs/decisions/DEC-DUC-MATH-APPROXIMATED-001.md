# DEC-DUC-MATH-APPROXIMATED-001: what a graph's implementation-approximated Math operations mean

**Status:** Accepted. Decided by the user on 2026-12-02 (lane:core's decision; proposed by lane:polyglot). The alternative put to them was "what V8's shaved `ieee754` computes", and they chose correctly rounded results.
**Issue:** https://github.com/cneckar/yakcc/issues/1311 (found lowering to the JVM); #1292 (the format lock)
**Related:** DEC-DUC-BYTECODE-TARGETS-001, DEC-DUC-CROSS-LANGUAGE-OPS-001

---

## The gap
ECMAScript specifies `Math.exp`, `log`, `log1p`, `log2`, `log10`, `expm1`, `cbrt`, `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`, `sinh`, `cosh`, `tanh`, `asinh`, `acosh`, `atanh`, `pow` and `**` only as *implementation-approximated* (ECMA-262 21.3.2). Their results differ:
- **between engines;**
- **between versions of one engine:** V8 moved from fdlibm to llvm-libc, whose results are correctly rounded. In V8 12.4 (Node 22), `Math.exp(1)` is `Math.E`; fdlibm's is one unit above it.
- **between a lowering's targets:** on 200000 arguments each, the JVM's `StrictMath` disagreed with V8 12.4 on:

  | Function | Disagreements |
  |---|---|
  | `pow` | 3226 |
  | `tanh` | 221 |
  | `atan2` | 23827 |
  | `cbrt` | 16551 |
  | `log2` | 31871 |

A graph that contains one of these operations therefore has no defined result. Two correct lowerings can disagree, a differential test can only follow one engine, and an atom's identity does not fix its behavior. This is a gap in what the format means, classified (c) for #1292.

## Proposal
A graph's implementation-approximated Math operation means its **correctly rounded** result: the exact mathematical value, rounded to the nearest double, ties to even. The special cases are ECMA-262's, including `pow`'s NaN for `(±1) ** ±Infinity`.

## Why
- **Deterministic:** every target can compute it, as runtime atoms shared by all lowerings (DEC-DUC-WASM-MEMORY-001).
- **The direction engines are going:** it is what current V8 computes for the functions it takes from llvm-libc.
- **A test oracle that needs no engine:** the exact value can be computed with the runtime's big integers.

## Alternatives
- **"Whatever the reference engine does":** not reproducible across engine versions, and not computable on a target without that engine.
- **fdlibm:** deterministic, but it is no longer what V8 does, and it differs from correctly rounded results in the last place.

## Consequences, if decided
- The bytecode lowerings implement these operations as correctly rounded runtime atoms. The usual design is a double-double fast path, with an exact big-integer fallback where the fast path cannot decide the rounding.
- Their differential tests use an exact oracle rather than the engine.
- Until then, the JVM lowering refuses them with the reason, and WasmGC imports the host engine's.

## Consequences for the shaved Math atoms (2026-12-02)
- **The current atoms are fdlibm:** `src/atoms/math.ts` is shaved from V8 12.4's `src/base/ieee754.cc`. It agrees with V8 12.4, but it is not correctly rounded everywhere.
- **For the functions this DEC covers**, those atoms are now an implementation the graph's meaning does not fix. The operation means its correctly rounded result.
- **They are replaced:** by atoms shaved from a correctly rounded C source through the C front end, as the other atoms are. Examples are CORE-MATH, or llvm-libc's correctly rounded functions. Their tests use an exact oracle, not an engine.
- **Until then:** the fdlibm atoms stay. A test that compares them with Node notes that it compares with V8, not with this meaning.

## The swap (2026-12-03, #1332)
- **The atoms:** in `src/atoms/math.ts`, 20 of the 21 operations are now CORE-MATH's binary64 functions (vendored by #1698), raised by the C front end, each `cr_<fn>` named `<fn>`, with what they call from musl (`fma`, `round`, `copysign`, `scalbn`, the generic fenv). 295 atoms, against fdlibm's 54; about 1.2 MB of TypeScript, most of it CORE-MATH's tables for its accurate paths.
- **`pow`, swapped later the same day.** C99's `pow` and ECMAScript's differ on two special cases: `1 ** NaN` and `(±1) ** ±Infinity` are NaN in ECMAScript and 1 in C. CORE-MATH's `cr_pow` computes C's, so `pow` first stayed V8's fdlibm, which computes ECMAScript's. Once lane:c vendored QuickJS's `js_pow` (#1714: `if (!isfinite(b) && fabs(a) == 1) return NaN; return pow(a, b);`), `Math.pow` (and `**`) became `js_pow` shaved, its `pow` linked to `cr_pow` under that name. The library is 355 atoms; `pow` is tested against the exact oracle like the others.
- **Their C environment** (`src/atoms/core-math-env`): CORE-MATH's one use of the C library's output is a report of a worst case its proofs exclude, followed by `exit(1)`. In the Math library the report prints nothing and the exit traps (a store to address 0), so the atoms have no state and make no system calls. errno is off, as ECMAScript has none (CORE_MATH_SUPPORT_ERRNO is not defined).
- **Identity is unchanged.** A graph's identity contains the label `Math.exp`, not its link, so no stored graph's identity moved. The root of a graph that calls one of the 21 operations does change: its `operation` link names the new atom's root (DEC-DUC-GRAPH-ROOT-001). This is an implementation change, not a format change: DEC-DUC-FORMAT-001 locks what a graph can express and how its identity is computed, and the label's meaning was already this DEC's.
- **Recursion:** CORE-MATH's `add_qint` calls itself. An atom's call of itself is not linked, since a root cannot contain itself and the graph's identity already commits to it.
- **Tests:** `operations.test.ts` compares the atoms, lowered to TypeScript and natively, with the exact oracle (`__fixtures__/exact-math.ts`) at finite arguments in the domain, and with ECMA-262's special values elsewhere, every pair of edge values included for the binary operations. An argument the oracle cannot decide is skipped and not counted. `emit-llvm-boxed.test.ts`'s Math program compares with a correctly rounded reference (`__fixtures__/correct-math.ts`) rather than with V8.
- **Seeds:** a registry built before the swap links these operations to the fdlibm roots. Its graphs stay valid; a graph shaved after the swap has the same identity and a different root.

