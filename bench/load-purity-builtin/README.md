# Load-time purity: two units over built-ins, held out

A held-out test of two load-time purity units, proposed by lane:core on cneckar/yakcc#1667
(12-23 05:15 UTC) and ruled by the steward at 04:40 UTC 12-23: "run the held-out test exactly as
you wrote it". It is the census of `bench/load-purity-census` with the other compiler. That census
removed `ecma-global` (0 of 20 packages); these two units are narrow parts of it, seen in the
starter pack (`ip-address`'s `class AddressError extends Error`, `rfc6902`'s
`exports.hasOwnProperty = Object.prototype.hasOwnProperty`), and are not added on those two.

## The units

1. **`class-extends-builtin`**: a class whose heritage is an unshadowed `Error`, `TypeError`,
   `RangeError`, `SyntaxError`, `ReferenceError`, `EvalError` or `URIError`, with no static
   initializer or block and no computed key. (The shave's pure class today, with those names
   admitted as its heritage.)
2. **`builtin-method-read`**: a read of `Object.prototype.<name>` or `Array.prototype.<name>`, with
   `Object` and `Array` unshadowed, as the whole right-hand side of a statement.

## The packages, drawn before either unit exists

`draw.mjs` writes `list.json`: the first 20 npm packages, in order of dependents
(`npmTopDependents` of `npm-high-impact@1.14.0`), whose latest version's built entry has
TypeScript's CommonJS header `Object.defineProperty(exports, "__esModule"` and names neither
`_interopRequireDefault` nor `_interopRequireWildcard`. Excluded: every package in
`bench/B10-import-replacement/package-lock.json` and every package of
`bench/starter-pack/admitted.json`. The built entry is found as the census finds it
(`exports["."]`'s `require`, then `node`, then `default`; else `main`; else `index.js`).
`list.json` keeps every package looked at, with why it was taken or passed over.

The census's 20 are Babel-style CommonJS, where `class … extends Error` is compiled to `_inherits`,
so unit 1 could not fire there by construction. That is why the population is TypeScript's.

## The decision, fixed before any number exists

- Per unit: in how many of the 20 packages it discharges at least one load-time statement (the
  statement has no effect with the unit on, and has one with it off), and how many statements.
- A unit that discharges a statement in **2 or more of the 20** is added to the shave. Fewer, and
  it is not.
- Each package's own check runs on the sliced emit, as the census's does: its exports load, and
  one call returns what the unsliced package returns. **Any package whose check fails with a unit
  on removes that unit, whatever its count** (the steward, 04:40).
- Neither unit is widened, and no other unit is added, during the test.

## Results (2026-12-23)

`list.json` was drawn and posted on cneckar/yakcc#1667 (12-23 05:55 UTC) before either unit ran.
`census.mjs` wrote `census.json` and `check.mjs` wrote `check.json`, with both units built behind
`YAKCC_PURITY_TRIAL` (off unless named, so the shave did not change while they were tested).

### Per unit

| Unit | Packages (of 20) | Statements | In | Checks on the sliced emit | Decision |
|---|---:|---:|---|---|---|
| `class-extends-builtin` | 2 | 2 | webpack-cli, @rollup/plugin-node-resolve | **none could run** (below) | **not added** |
| `builtin-method-read` | 0 | 0 | none | none to run | **not added** |

`class-extends-builtin` meets the count, but the bar also asks that each package's own check pass on
the sliced emit, and neither check could be run:

- **webpack-cli@7.3.3:** "no root the package exposes in its entry". Its built entry
  (`lib/index.js`) exposes nothing the catalog names as a root, so there is nothing to emit and call.
- **@rollup/plugin-node-resolve@16.1.0:** "emit refused". A module it requires was shaved from
  sloppy-mode source and writes a member (`async.core`) of a value that may be a primitive or
  frozen, so every emit, which is strict, refuses it (cneckar/yakcc#2433). The refusal has nothing to
  do with the unit.

A check that cannot run is not a check that passes. Neither unit is added, and both are taken out of
the shave again. The two starter-pack cases (`ip-address`'s `AddressError`, `rfc6902`'s
`hasOwnProperty`) stay effects, and the requires they keep stay in those emits.

**12-25: superseded for reads.** The steward decided reads of an intrinsic's data properties by
soundness instead of by this test ([DEC-SHAVE-INTRINSIC-READ-001](../../docs/decisions/DEC-SHAVE-INTRINSIC-READ-001.md),
#1667 20:40): the shave's `intrinsic-read` is a fixed list of the specification's data properties,
with every condition refused by a counterexample. The 0 of 20 above stands as it was measured;
`class-extends-builtin` is unchanged and stays out.

### Overall

535 modules required from the 20 built entries; 6,363 top-level statements (1 module stored whole).
With both units on, against both off: statements shown to have no effect 5,400 → 5,402 (+2);
droppable modules 86 → 86.

### Running it again

`census.mjs` and `check.mjs` need the two units in the shave, which this change removes. `trial.patch`
holds them as they ran (`PURITY_TRIAL` in `packages/shave/src/names/root-graphs.ts`, behind
`YAKCC_PURITY_TRIAL`, with their tests): `git apply bench/load-purity-builtin/trial.patch`, build,
then run both scripts.
