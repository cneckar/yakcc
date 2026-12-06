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
