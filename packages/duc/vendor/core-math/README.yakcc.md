# CORE-MATH (vendored, in part)

These are files from CORE-MATH, https://gitlab.inria.fr/core-math/core-math, at commit
`4531625f19bbc37c122cb3a6d3084c00db98a70a` (2026-11-30). They are unmodified and under CORE-MATH's MIT license (`LICENSE`).

The files are the binary64 functions for the operations ECMA-262 21.3.2 leaves
implementation-approximated:
- `exp`, `expm1`;
- `log`, `log1p`, `log2`, `log10`;
- `sin`, `cos`, `tan`;
- `asin`, `acos`, `atan`, `atan2`;
- `sinh`, `cosh`, `tanh`;
- `asinh`, `acosh`, `atanh`;
- `cbrt`, `pow`.

Each is `src/binary64/<fn>/<fn>.c`, with the headers it includes from its directory (`dint.h`,
`tint.h`, `pow.h`, `qint.h`).

## Why
DEC-DUC-MATH-APPROXIMATED-001 says a graph's Math operation means its correctly rounded result.
CORE-MATH's functions are correctly rounded and plain C. The C front end raises them to atoms that
replace the fdlibm ones in `src/atoms/math.ts` (#1332).

## How they are built
They are built as on a target with no SIMD extensions and no floating-point environment, as ECMAScript has none. See `src/__fixtures__/core-math.ts`.
- **Headers:** musl's, with the x86 feature macros undefined. CORE-MATH then takes its portable C paths.
- **The C library calls:** what they call from the C library is shaved from musl, including `fma`, `copysign` and `round`. The fenv functions come from musl's generic `fenv.c`, which is round-to-nearest with no exception flags.

- **pow's last resort:** `cr_pow` has a third, slowest test for an argument closer to a halfway
  case than its proofs bound (`POW_ITERATION`'s `ENABLE_ZIV3`, on by default). If even that cannot
  decide, it prints a report and calls `exit`, as a worst case its authors do not expect. The phase
  is needed for correct rounding, so it stays on, and pow's atoms link musl's stdio for that report.

## Tests
`src/raise-c-core-math.test.ts` checks every function three ways:
- **Raising:** each raises with no refusal.
- **Against CORE-MATH natively:** each equals CORE-MATH compiled natively, bit for bit, on generated arguments and each kind's edge values.
- **Against an exact oracle:** each equals `src/__fixtures__/exact-math.ts`, which evaluates with big integers and rounds to nearest even.
