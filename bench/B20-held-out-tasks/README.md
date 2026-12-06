# B20: held-out module-reuse tasks (#1854)

**What this set is for.** A held-out measurement of need-spec writers (B19) and of session reuse
(B18) on tasks nobody tuned against. B19's oracle specs and writer v2's rules were revised after
reading misses on B14's 13 tasks, so B14 can no longer measure them blind. These 10 tasks were
written after writer v2's rules were fixed and must never be used to tune them: a change made
after reading a B20 result makes B20 a tuning set too, and the next held-out set has to be new.

**Format.** `tasks.mjs` is in B14's format (`id`, `size`, `lib`, `spec`, `referenceGlue`,
`referenceScratch` for the small tasks, `cases`), so B14's scorer and B19's `doesJob` take it as
is. No task's `lib` is a module any B14 task uses. Each spec states the rules its cases test,
without naming a library; expected values follow the published semantics and were cross-checked
against the corpus modules.

| Task | Size | Target module (`lib`) |
|---|---|---|
| bump-version | large | `semver-7.8.0/functions/inc.js#inc` |
| version-change-kind | large | `semver-7.8.0/functions/diff.js#diff` |
| version-from-text | medium | `semver-7.8.0/functions/coerce.js#coerce` |
| json-pointer-read | medium | `jsonpointer-5.0.1/jsonpointer.js#get` |
| read-property-path | medium | `lodash-4.17.21/get.js#get` |
| valid-iban | large | `validator-13.15.35/lib/isIBAN.js#isIBAN` |
| valid-isbn | small | `validator-13.15.35/lib/isISBN.js#isISBN` |
| valid-isin | medium | `validator-13.15.35/lib/isISIN.js#isISIN` |
| ip-version | large | `validator-13.15.35/lib/isIP.js#isIP` |
| valid-gtin | small | `validator-13.15.35/lib/isEAN.js#isEAN` |

```bash
node bench/B20-held-out-tasks/verify.mjs
```

checks that every `referenceGlue` passes its cases with its target in scope, every
`referenceScratch` passes in a bare context, and `doesJob` accepts each target's registry id.

**Left out.** csv-parse's sync `parse` does not load in the scoring sandbox (it touches `Buffer`
at load time), and `ms` is indexed as `index` (an anonymous `module.exports`), a name the sandbox
cannot bind, so `doesJob` could never pass it. lodash `isEqual`, `merge` and the case converters
are not roots in the registry.

## Bars (stated 2026-12-06, before any writer ran on these tasks)

For a need-spec writer, run with `node bench/B19-need-specs/harness/produce.mjs --task-set B20 --writer <v1|v2> --seeds 3`:

| | Bar |
|---|---|
| **Tasks decided right** | A module that does the job is decided by a majority of seeds for **≥ 8 of 10** tasks (B19 S2's 80%, taken against the task count: there is no oracle here). |
| **False reuse** | **0**: no decided module fails the task's held-out cases. |

Writers v1 and v2 were fixed before this set existed (v2 in `bench/B19-need-specs`, commit 92b621de); neither is changed for it.

## Results (2026-12-06, claude-haiku-5-5, 3 seeds, one retry on a refused spec)

| | v1 | v2 | Bar |
|---|---|---|---|
| Tasks decided right (majority of seeds) | 5 / 10 | 7 / 10 | ≥ 8 / 10 — **not met** by either |
| Runs that decided a module doing the job | 16 / 30 | 20 / 30 | |
| False reuse | 1 (`lodash _castPath` for read-property-path) | **0** | 0 — met by v2 only |
| Writer cost | $0.025 | $0.057 | |

Files: `bench/B19-need-specs/results/producer.claude-haiku-5-5.B20.{v1,v2}.json`.

Per task (seeds that decided a module doing the job, v1 / v2): bump-version 3/3, version-change-kind
3/3, read-property-path 2/3, valid-iban 3/3, valid-isbn 3/3, valid-isin 1/2, valid-gtin 1/2;
version-from-text 0/0, json-pointer-read 0/1, ip-version 0/0.

Why the three tasks v2 misses are missed (from each row's `spec` and `targetRun`):

- **version-from-text** (`coerce`): the target is recalled and run, and fails every example with a
  `returns` string, on all six seeds. The specs are right; `coerce` returns a `SemVer` object, not
  the string `"1.2.3"`, and the search compares the value as given. A boundary miss in the tool,
  not in the writer.
- **ip-version** (`isIP`): recalled (5th for the need in plain words) but failing every example:
  `isIP(text)` returns true or false, and the task's 4 / 6 / 0 takes two calls,
  `isIP(text, 4)` and `isIP(text, 6)`. Every spec states the whole classification. A writer miss:
  the module call to spec is the boolean one, and the task's glue is the rest.
- **json-pointer-read** (`jsonpointer get`): shown and passing all 11 checks on v1 seed 0 (decided
  "ambiguous"); the other specs add the task's third "fallback" argument, which the module does
  not take, and it fails them. A writer miss of the same kind.

The set is held out only once: a fix made from these rows is measured on them as a rescore
(`--rescore`), marked as such, and no longer counts as a blind result.

### After the run (not blind)

Two findings from the rows above were fixed, and the one task they touch was measured again. These
numbers are not a held-out result: the fixes were made from this set.

- **Task text.** version-from-text said "Leading zeros are dropped from each number". semver
  `coerce`, its target, returns null for such text (`coerce("x01.002")` is null), and no case tests
  it; the sentence led every writer to examples the target fails. It is removed. The cases are
  unchanged (`verify.mjs`: 10 tasks, 0 failures).
- **Tool.** A string-form output adapter: an object whose class has its own `toString` is compared
  as `String(result)` (DEC-NEED-SPEC-001 item 3). The B19 oracle stays 12 / 13 with 0 false reuse,
  and B19 writer v2's specs rescore unchanged (9 / 13, 5 false reuse).

| | v1 | v2 |
|---|---|---|
| version-from-text, fixed text, rerun | 2 / 3 | 3 / 3 |
| All 10 tasks, with that rerun | 6 / 10, 1 false reuse | **8 / 10, 0 false reuse** |

Files: `producer.claude-haiku-5-5.B20.{v1,v2}.version-from-text-fixed.json` and
`.rescored-string.json` (the first run's specs through the new adapter: v1 gains one coerce
seed, v2 none). With the corrected task, v2 meets both bars; the blind measure stays 7 / 10.
ip-version and json-pointer-read are writer misses that remain: both spec the task where the
module does one call of it.

### Writer model: Sonnet (2026-12-06, not blind: after the fixes above)

Writer v2 with `--model claude-sonnet-5-5`: **9 / 10** tasks, 28 / 30 runs, **0** false reuse
($0.32; Haiku v2 after the fixes: 8 / 10, 0). The one task it misses is ip-version (1 of 3 seeds
decides `isIP`). File: `bench/B19-need-specs/results/producer.claude-sonnet-5-5.B20.v2.json`.
