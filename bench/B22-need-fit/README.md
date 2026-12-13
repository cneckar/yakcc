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

## Stage 2: statement (a model writes the spec)

`harness/stage2.mjs --arm shipped|least|writer`: Haiku 5.5, 3 seeds, all 30 tasks, one headless call with no tools, and one retry with the tool's refusal. The arms:
- **shipped:** the discovery prompt as shipped, plus `find_modules`' own descriptions.
- **least:** shipped, plus "state the least capability".
- **writer:** B19's writer v3 (`B19-need-specs/harness/writer.mjs`).

A pair counts when its narrow task has fit ≤ 2 in a majority of seeds. The bar is ≥ 80% of stage 1's 4, so at least 4 of 7.

| Arm | Pairs | False reuse | |
|---|---|---|---|
| shipped | 1 | is-digits ×3 | **missed** |
| least | 2 | is-digits ×3 | **missed** |
| writer | 3 | is-digits ×1, max-satisfying ×3 | **missed** |

Over the 15 tasks where stage 1's spec decided a module that does the job, 45 runs per arm:
- **"The spec is loose, so a larger module is decided" is the smallest cause:** 2–4 runs per arm.
- **Most misses decide nothing.** The right module is either not recalled from the model's wording (7–10 runs) or fails the model's own examples (3–10 runs), mostly on value format: bytes as a plain array, a Date as a string.
- **The false reuses are specs with no example that tells near modules apart:** `isIndex` rejects `007`, and `isDecimal` accepts `1.5`.
- **The writer's `max-satisfying` false reuses** spec the per-item `satisfies`, as its "one call" rule asks. Called directly, as the bar scores it, that does not do the task.

## Stages 3 and 4: unit and end to end (sessions)

`jobs.mjs` holds 15 jobs, one per narrow task, with the narrow need as one of 3–4 parts. Their cases were checked against hand-written references.

`harness/stage3.mjs` runs Claude Code through the product as shipped: Haiku 5.5, 3 seeds, 45 sessions. It records:
- for each `find_modules` call, whether it was for the narrow part;
- the fit of the module the session used for it.

The bar for stage 4 is ≥ 70% of stage 1's 4, so at least 3 of 7.

**Result: 0 of 7, missed.**
- All 45 jobs pass.
- Every session ran one need-spec search for the **whole job**, was told none, and wrote every part.
- 0 searches were for a part, and 0 modules were fetched.

## Attribution: the first stage that missed, per pair

| First miss | Pairs |
|---|---|
| supply (no tighter root) | 8 |
| discovery | 3 (copy-flat-record, short-duration-ms, parse-ymd) |
| statement | 3 (base64-decode-standard, plain-pointer-get, get-two-level) |
| unit | 1 (compare-versions) |

Unit missed on every one of the 15 jobs, so no fix upstream of it can show end to end until sessions ask for parts.

## Tried and not adopted: search the parts when the whole decides none

The prompt and `find_modules`' `none` note were changed to say: when the whole request decides none, spec-search each part one library call could do. This is in `docs/decisions/DEC-V3-DISCOVERY-D4-001.md`.

**Rerun on the same jobs (`results/stage3.r9.*`): stage 4 still 0 of 7.**
- All jobs pass, at $0.0062 a session against $0.0058.
- Sessions that searched a part went from 0 to 7 of 45.
- Most part searches still decided none: the glue was left in the part's spec, or the wrong part was specced.
- One session fetched a module.

The first rerun read no tool answer, so its rule could not fire. It is kept as `results/stage3.r9-invalid.*` and not counted. The change is not in the product.

## Tried and not adopted: the tool asks once (#2023)

`find_modules` was changed to ask once when it cannot decide:
- **Several candidates pass:** it shows the generated inputs on which they differ (`ask.distinguish`). When none differs, it decides the smallest as equivalent on that evidence.
- **The whole need is not decided and reads as several parts:** it names the parts (`ask.parts`) and takes a `parts` list.

A call with `round: 2` asks nothing more. The bars were posted on #2023 before building. The design is in `docs/decisions/DEC-V3-DISCOVERY-D4-001.md`.

| Bar | Result | |
|---|---|---|
| Stage 1 specs: no new false reuse (`results/stage1.asks.json`) | 0 new; the same 4 of 7 fit | held |
| Stage 2 (≥ 4 of 7; `results/stage2.<arm>.asks.json`) | shipped 2 (was 1), least 3 (was 2), writer 3 (was 3) | **missed** on every arm |
| Stage 4 (≥ 3 of 7; `results/stage3.asks.*`) | 0 of 7 | **missed** |
| B18 small tasks (≤ 1.43×, three runs pooled) | 1.44× | **missed** |

- **Stage 2 had an answer round.** The same model answered each ask from the task and its spec, then called again with `round: 2`. Asks went to 51–56 of 90 runs per arm. This round is the harness's, not the session's.
- **Answers moved fit up by one pair on the shipped and least arms and not at all on the writer's, short of the bar on all three.** False reuse overall went 3 → 3 (shipped), 3 → 2 (least) and 4 → 8 (writer). Four came through an answer: is-digits on the shipped and least arms, is-https-url and base64-decode-standard on the writer's.
- **Stage 4: sessions do not answer the ask.** Of 45 sessions, about 35 were shown the parts ask on their whole-job search. None called again with `round: 2` or `parts`. All 45 jobs passed, at $0.26 in all.
- **Found and fixed:** the least arm crashed the process the first time. A candidate's async function (nanoid's async build, reading `crypto`) rejected after the sandbox returned. A promise result is now the failure `async`, and its rejection is caught. The crashed run, and the writer run stopped on the old build, are not counted. Both reran from the start; the shipped arm ran before the fix, which only changes candidates that return a promise.

The prompt stays at revision 8 and the tool's contract is unchanged. The fix stays.

## Next (#2008)

- **Unit:** asking the model to split a job does not make it search the parts well. What is left is for the product to do it: a gate or tool step that names the parts. That needs a design the owner agrees to first.
- **Supply:** 8 pairs. Specialization (a broad routine with fixed arguments) is the owner's call. Shaving packages that have these needs is lane:core's.
