# B22: need-fit (#2008)

When a session gets more than it needs, one of three things is at fault:
- **the instructions:** the model is not led to state the narrow need;
- **the unit:** the narrow need is never searched by itself;
- **discovery:** the narrow need is stated, and the least module that meets it is not found, or does not exist.

B22 measures which, task by task.

**Fit** = the closure size of what was used ÷ the closure size of the least root in the library that passes the task's held-out cases. 1 is perfect.

## Corpus

`tasks.mjs` holds 15 pairs. Each pair is a broad need and a narrow need whose behaviour is a strict subset of it, for example:
- full npm range matching and comparing two plain versions;
- a deep clone and a copy of a flat record;
- any URL and an https URL with a host.

The tasks were written from what people ask for, in their natural signatures. The held-out cases were written by hand from each task's stated behaviour, not from any library's output. The corpus was fixed before any run (commit b5cfa0ea).

One change was made after it was fixed. Stage 0's first run showed that `is-digits` had no case with an 8 or a 9, so validator's `isOctal` passed. The case `"189"` → true was added, and the change is stated on #2008.

## Stages 0 and 1 (no model)

```sh
node harness/stage0.mjs --out results/stage0.json         # supply
node harness/stage0-why.mjs --out results/stage0-why.json # why a narrow need has no root
node harness/stage1.mjs --out results/stage1.json         # discovery, hand-written tight specs
```

- **Library:** B18's bench registry, the 18 corpus packages, with 2,450 named roots.
- **Closure size:** the catalog's `closure_size` + 1, i.e. the functions a root reaches, itself included.
- **Stage 0:** calls every named root directly on each task's cases, in the B12 sandbox with Node's standard globals.
- **Stage 1:** gives each task's hand-written need-spec (`specs.mjs`) to `yakcc_find_modules`.

### Stage 0: supply (15 pairs)

| Supply | Pairs | Floor / ceiling (closure size) |
|---|---|---|
| A tighter root exists (floor < ½ ceiling) | 3 | semver: `compare` 4 / `maxSatisfying` 29; clone: zod's `issue` (a spread) 1 / `cloneDeep` 43; ISO date: `toDate` 2 / `parseISO` 17 |
| Nothing tighter (floor ≥ ½ ceiling) | 4 | duration 1 / 1 (ms's `parse`); base64 3 / 3; JSON pointer 4 / 4; object path 12 / 13 |
| No narrow root: a general routine with **fixed arguments** does it (specialization) | 4 | https URL: `isURL(s, {protocols: ['https'], require_protocol: true})` 15; v4 UUID: `isUUID(s, 4)` 2; digits: `isNumeric(s, {no_symbols: true})` 2; YYYY-MM-DD: `formatISO(d, {representation: 'date'})` 4 |
| No narrow root: a general routine **with glue** does it | 3 | one CSV row: `parse(s)[0]` 10; within one edit: `distance(a, b) <= 1` 3; has a cycle: `toposort` in a try 5 |
| **Not a named root** | 1 | camelCase: lodash's `camelCase` is `createCompounder(…)` assigned to a variable (the #1309 case). date-fns's `format`, the broad date-format task's module, is not a root either |

So 7 of the 15 narrow needs have no root of their own. In 4 of them, the least module that does the job is the broad one called with fixed arguments.

### Stage 1: discovery

**Bar:** fit ≤ 2 on ≥ 80% of the pairs whose floor exists, with no false reuse.

**Result: 4 of 7 (57%). A miss.** There was no false reuse.

| Narrow task (floor exists) | Decided | Fit | |
|---|---|---|---|
| compare-versions | semver `compare` (4) | 1.00 | |
| base64-decode-standard | `toByteArray` (3) | 1.00 | |
| plain-pointer-get | jsonpointer `get` (4) | 1.00 | |
| get-two-level | lodash `get` (13) | 1.08 | |
| short-duration-ms | ms's export (5) | 5.00 | The floor is ms's inner `parse` (1), which the package does not export. |
| copy-flat-record | ambiguous: `toPlainObject` (19), `baseClone` (42) | — | **Recall:** the floor (a one-function spread) is not among the candidates. |
| parse-ymd | ambiguous: two `toDate`s (2 each), `parseISO` (17) | — | Several pass and none calls the others. |

Broad tasks:
- 10 of 13 with a ceiling were decided at fit 1. ms's export was decided at fit 5.
- `validate-uuid` and `is-number-string` were ambiguous.
- `parse-csv` was not run: csv-parse uses `node:buffer`, and the spec's `effects: []` rules that out.

### Found and fixed: a file's anonymous export could not be run or fetched

toposort's and ms's export is `module.exports = function (…)`, which the catalog names after its file (`index`). The stored-module loader and the bundler only took a file's top-level bindings, so `find_modules` fell back to the closure, which could not run ("its closure does not define module"). `get_module` could not bundle it either.

Both now take `module.exports` for the file's own name (`packages/mcp-registry/src/behavior.ts`). With that fix:
- toposort is decided at fit 1;
- ms's export is decided for both duration tasks.

### Tried and reverted: deciding the least of several passing modules

When several unrelated modules passed and the spec stated its effects, deciding the least made one false reuse. For `is-digits`, it decided lodash's internal `_isIndex`, which passes the spec's three examples but fails the held-out cases. Stating effects does not pin behaviour. The rule was not kept.

Telling such candidates apart needs inputs on which they differ, which is stage 2's "the tool asks" arm.

## Next (#2008)

Stages 2 to 4: the model writes the spec, under each instruction arm; then a session on a job of several parts; then end to end. After that, the fix for the cause with the most misses, and the same run again.
