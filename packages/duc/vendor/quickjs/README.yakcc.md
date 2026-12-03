# QuickJS (vendored, in part)

These are files from QuickJS 2025-04-26 by Fabrice Bellard and Charlie Gordon: `quickjs.c` and the headers it includes. They are unmodified and under QuickJS's MIT license (`LICENSE`).
- The release tarball is https://bellard.org/quickjs/quickjs-2025-04-26.tar.xz, SHA-256
  `2f20074c25166ef6f781f381c50d57b502cb85d470d639abccebbef7954c83bf`.
- `quickjs.c` has SHA-256 `1be1951aa05b034f2fc5fe0fb4b1aef64b4865e0788584c910f47010f6748162`.

## Why
- **What they supply:** `js_pow` (`quickjs.c`, line 13218), ECMAScript's `**` and `Math.pow` over C's `pow`. If the exponent is not finite and `|base|` is 1, the result is NaN; otherwise it is `pow(base, exponent)`.
- **Why C's `pow` is not enough:** C99's `pow` gives 1 for `1 ** NaN` and `(±1) ** ±Infinity`.
- **What this enables:** with `js_pow` over CORE-MATH's correctly rounded `cr_pow` (`vendor/core-math`), `pow` can join the other approximated Math operations (#1332, DEC-DUC-MATH-APPROXIMATED-001).

## How it is built
- **The arguments:** `-D_GNU_SOURCE -DCONFIG_VERSION="2025-04-26"`, with this directory as the include path.
- **What is raised:** only `js_pow` (`shaveCUnit(quickjs.c, ["js_pow"], …)`). It is a static function, so it is named directly and not found by its symbol.
- **Its one call:** `pow`, from the C library.

## Tests
`src/raise-c-quickjs-pow.test.ts` checks two things:
- `js_pow` raises with no refusal, and `pow` is its only external.
- Linked over C99's `pow`, its result is ECMAScript's `**` on every pair of edge values.
