# B21: held-out module-reuse tasks, second set (#1854)

**What this set is for.** A held-out measurement of need-spec writers (B19) and of session reuse
(B18) on tasks nobody tuned against. B20 stopped being held out once writer v3 was written from
its rows (and its task text was fixed after its run), so it can no longer measure v3 blind. These
10 tasks were written after writers v2 and v3 were fixed and must never be used to tune them: a
change made after reading a B21 result makes B21 a tuning set too, and the next held-out set has
to be new.

**Format.** `tasks.mjs` is in B14's format (`id`, `size`, `lib`, `spec`, `referenceGlue`,
`referenceScratch` for the small tasks, `cases`), so B14's scorer and B19's `doesJob` take it as
is. Every `lib` is a root of the B18 registry (`root_names`), and no task's `lib` is a module any
B14 or B20 task uses. Each spec states the rules its cases test, without naming a library, and
states no rule its target does not follow: every rule was checked by running the target, and
expected values follow the published semantics (the version-3 UUIDs were also recomputed with
Node's own MD5).

Five tasks are the module's call plus a little glue, the pattern B20's misses showed (a writer
specs the whole task where the module does one call of it): versions-in-range and close-words
filter a list by the call, mac-address-bits chooses between two calls, json-pointer-write returns
the document the call changes in place, and uuid-version maps the call's throw to null.

| Task | Size | Target module (`lib`) | Glue |
|---|---|---|---|
| versions-in-range | large | `semver-7.8.0/functions/satisfies.js#satisfies` | filter a list |
| lowest-version-in-range | large | `semver-7.8.0/ranges/min-version.js#minVersion` | |
| valid-bic | large | `validator-13.15.35/lib/isBIC.js#isBIC` | |
| name-based-uuid-md5 | large | `uuid-11.1.1/dist/cjs-browser/v3.js#v3` | |
| mac-address-bits | medium | `validator-13.15.35/lib/isMACAddress.js#isMACAddress` | two calls, 48 / 64 / 0 |
| json-pointer-write | medium | `jsonpointer-5.0.1/jsonpointer.js#set` | return the changed document |
| uuid-version | medium | `uuid-11.1.1/dist/cjs-browser/version.js#version` | throw to null |
| rfc3339-timestamp | medium | `validator-13.15.35/lib/isRFC3339.js#isRFC3339` | |
| valid-issn | small | `validator-13.15.35/lib/isISSN.js#isISSN` | |
| close-words | small | `fastest-levenshtein-1.0.16/esm/mod.js#distance` | filter a list |

```bash
node bench/B21-held-out-tasks/verify.mjs
```

checks that every `referenceGlue` passes its cases with its target in scope, every
`referenceScratch` passes in a bare context, `doesJob` accepts each target's registry id, and no
`lib` is a B14 or B20 task's.

**Left out.** validator `isISO6346` and `isCreditCard`: their patterns have unanchored
alternatives (`isISO6346` accepts trailing text after a valid code, `isCreditCard`'s Mastercard
pattern matches any `51`–`55` prefix), so no honest spec of the standard matches the target.
bcryptjs's `src/` roots are fragments of one wrapped file and the hash is salted at random.
date-fns `addDays` works in the host's local time zone, so its cases would depend on the machine.
csv-parse and `ms` are left out for the reasons B20 gives. semver `minVersion` answers `0.0.0`
whenever `0.0.0` satisfies the range even when `0.0.0-0` also does, so its spec says so.

## Bars (stated 2026-12-06, before any writer ran on these tasks)

For a need-spec writer, run with `node bench/B19-need-specs/harness/produce.mjs --task-set B21 --writer <v2|v3> --seeds 3`:

| | Bar |
|---|---|
| **Tasks decided right** | A module that does the job is decided by a majority of seeds for **≥ 8 of 10** tasks. |
| **False reuse** | **0**: no decided module fails the task's held-out cases. |

Writers v2 and v3 are measured on this set. Both were fixed before it existed (v2 in commit
92b621de, v3 in commit 0264591f), and neither was shaped on it or is changed for it.

## Results (2026-12-06, claude-haiku-5-5, 3 seeds, one retry on a refused spec)

| | v2 | v3 | Bar |
|---|---|---|---|
| Tasks decided right (majority of seeds) | 5 / 10 | 5 / 10 | ≥ 8 / 10 — **not met** |
| Runs that decided a module doing the job | 15 / 30 | 16 / 30 | |
| False reuse | 2 | 2 | 0 — **not met** |
| Writer cost | $0.055 | $0.059 | |

Files: `bench/B19-need-specs/results/producer.claude-haiku-5-5.B21.{v2,v3}.json`. v3's one-call
rule (made from B20's misses) changes nothing here: the same five tasks pass for both.

Decided right by both: versions-in-range, lowest-version-in-range, name-based-uuid-md5,
valid-issn, close-words (all 3 / 3). The misses, from each row's `spec` and `targetRun`:

- **rfc3339-timestamp** (`isRFC3339`) and **uuid-version** (uuid `version`): never shown. Both are
  retrieval misses: they rank 119th and 55th of 1837 for the specs' needs, past the 40 a spec
  search runs. `isRFC3339`'s card says nothing of what it checks, and the lexical channel kept
  "rfc3339" whole, so "RFC 3339" did not reach it.
- **valid-bic** (`isBIC`): 2 v2 seeds and 2 v3 seeds decided `isISO31661Alpha2`, the country-code
  check inside a BIC, from specs of that one part: the two false reuses of each writer.
- **mac-address-bits** (`isMACAddress`): with no options it accepts 64-bit addresses too; the
  specs' "eight groups → false" example fails it. The `{ eui: "48" }` option would pass. An
  options-argument miss, as `isURL` was in B19.
- **json-pointer-write** (jsonpointer `set`): every spec asks for the document back; `set` returns
  nothing. A writer miss: returning the document is the task's glue.

### After the run (not blind)

One finding was fixed: the lexical channel splits letters from digits (`isRFC3339` → is, rfc,
3339), in both copies (`packages/registry/src/lexical.ts`, `packages/discovery-search`). For the
spec need above, `isRFC3339` moves from 119th to 14th. The stored specs, rescored:

| | v2 | v3 |
|---|---|---|
| B21 (rescored) | 6 / 10, 2 false reuse | 6 / 10, 2 false reuse |

No regression elsewhere: the B19 oracle stays 12 / 13 spec-decided with 0 false reuse (its
prompt-top hit rises from 6 to 7 of 13); B19 v2 and B20 v2 specs rescore unchanged.

### Writer model: Sonnet (2026-12-06)

Writer v2's prompt, unchanged, with `--model claude-sonnet-5-5`, 3 seeds. The writer has not seen
this set. The search includes the letter/digit fix above, which was made from this set's rows.

| | Haiku v2 (blind) | Sonnet v2 | Bar |
|---|---|---|---|
| Tasks decided right | 5 / 10 | **9 / 10** | ≥ 8 / 10 — met |
| Runs deciding a module doing the job | 15 / 30 | 27 / 30 | |
| False reuse | 2 | **1** | 0 — **not met** |
| Writer cost | $0.055 | $0.41 | |

File: `bench/B19-need-specs/results/producer.claude-sonnet-5-5.B21.v2.json`. The false reuse is
uuid-version seed 1: `isUUID`, from a spec of the validity check alone (is it a UUID), not of
which version it is. On mac-address-bits Sonnet specs the one call, "is it a MAC address, 48 or 64
bits" (true for both), which `isMACAddress` does by default; on valid-bic it specs the whole code,
not its country part; jsonpointer `set` is decided on 2 of 3 seeds.
The writer's model, not the prompt, is most of the gap.
