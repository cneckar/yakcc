# B28: held-out set 4 (#2347; steward's ruling of 00:05 UTC 12-28)

Set 1 on the pin of 12-27 read 35 of 60 (0.58) on its direct-call tasks (`bench/B25-held-out-lift/results/pin-12-27`). Two causes were found there:
- sessions that ended at `ambiguous` between two equivalent packages;
- sessions whose own examples carried a wrong expected value.

The steward approved two changes to the default arm:
- **(i)** the equivalent-candidate rule: when every candidate that reproduces the examples gives the same result on distinguishing inputs, the lookup says reuse;
- **(ii)** the change for wrong examples (proposed on #2347).

This set judges them. It is **written and frozen before either is built**, and each arm runs **once**.

## Result (run once, read once, 12-28): `built` misses three of its four bars

**The rows:** 990 sessions (3 arms × 11 tasks × 30 seeds). `plain` and `built` ran on main ee2d7220, which has (i) and (ii). `shipped` ran on ced66f7f, on the frozen commit. All three used the same registry. Everything is in `results/`: the rows, the summaries, `score.json` and `per-task.txt`.

| bar (on `built`) | value | result |
|---|---|---|
| job rate, 7 direct fit tasks (210 sessions) | ≥ 0.85 | **0.762** (160/210): missed. `shipped` 0.676 (142/210) |
| wrong reuse | 0 | **1**: missed. A `uuid-v1-to-v6` session (seed 18) fetched uuid's `validate` beside `v1ToV6`; the session passed. `shipped` 0 |
| fetches after a `check` of a module that does not do the job | 0 | 0: met. 7 `uuid-v1-to-v6` sessions ended at `check`, and every fetch after one did the job |
| pass against plain | not below plain | **327/330** against 328/330: missed by one session. `shipped` 326/330 |

**Beside the bars:**
- `built` minus `shipped` on the job rate, paired over tasks: +0.086, with a 95% interval of [−0.014, +0.214].
- Spend over plain: shipped 1.59×, built 1.61×.

**Where the job rate goes:**
- Most of the lost fit sessions end at `none`, with the reason `none-passes`: 5 candidates recalled, 5 run, 0 reproduce the session's examples. `fnv1a32` 10, `duration-to-ms` 12, `base64url-utf8` 9.
- The lookup check at the freeze answered `reuse` on these tasks from the spec's own four cases. So the miss lies between the session's examples and the right module: it was not recalled, or the examples were wrong, or the arguments were shaped differently. The rows do not say which yet.
- (i) and (ii) moved `uuid-v1-to-v6` from 1/30 to 14/30. Little else changed.
- On the none tasks, `unverified` rose (`max-subarray` 15, `zigzag-rows` 12) without any fetch.

## Tasks

The steward's condition: at least 6 direct-call fit tasks, at least 3 of them with outputs that cannot be worked out by hand, at least 1 with two equivalent packages in the pack, and 4 tasks with nothing to reuse.

| class | task | module (`lib.id`) | by hand | equivalent in the pack | size | cases |
|---|---|---|---|---|---|---:|
| fit | crc32-latin1 | @aegenet/belt-crc32@2.5.4 `crc32` | no | @allex/crc32@1.0.4 `crc32` | medium | 15 |
| fit | fnv1a32 | fnv1a@1.1.1 `hash` | no | | small | 14 |
| fit | base64url-utf8 | b2a@1.1.2 `btoau` | no | | medium | 14 |
| fit | uuid-v1-to-v6 | uuid@14.0.3 `v1ToV6` | no | react-native-uuid@3.0.0 `v1ToV6` | medium | 16 (7 throw) |
| fit | duration-to-ms | @lukeed/ms@2.0.2 `parse` | yes | | medium | 16 |
| fit | ms-to-parts | parse-ms@5.0.0 `parseMilliseconds` | yes | | medium | 14 |
| fit | clock-duration | format-duration@4.0.0 `formatDuration` | yes | | medium | 16 |
| none | pascal-row, max-subarray | | | | small | 11, 10 |
| none | zigzag-rows, next-permutation | | | | medium | 10, 12 |

**The none tasks were replaced once, before any session ran (00:40 UTC 12-28).** The first version repeated three of set 2's none tasks (`rle-encode`, `balanced-brackets`, `spiral-order`). Those tasks are also where (ii)'s guard against false reuse is measured. None of set 4's none tasks is now a task of sets 1–3, or the same algorithm as one.

Every fit task is direct: the module, called as `solve` itself, passes every case. Two of the four "not by hand" tasks have an equivalent package. That is the case (i) acts on.

`crc32-latin1` limits its input to characters up to U+00FF. On that domain the two CRC-32 packages agree; above it they differ (one encodes UTF-8, one truncates).

**How the cases were made and checked** (as for set 3):
- **Fit cases** are the served module's own answers, run in the bundle's realm (`harness/gen-fit.mjs`, on the pin's registry).
- **The specs are complete:** solutions written from each spec alone pass all 105 fit cases (`harness/spec-check.mjs`; CRC-32 from node's zlib, base64 from `Buffer`, the rest by hand).
- **The cases agree with npm:** every case agrees with the published package, both equivalents included (`harness/published-check.mjs`; 136 of 136).
- **`harness/check-tasks.mjs` passes all 11.** It checks shape, admission of every root (equivalents too), each equivalent passing every case, and the class counts.
- **The lookup as built at the freeze** (`harness/lookup-check.mjs`; the spec's first sentence and four cases) answers:
  - `none` on all four none tasks;
  - `reuse` on the five single-package fit tasks;
  - `ambiguous` on both paired tasks.

## Bars (on `built`, written before the build)

| bar | value |
|---|---|
| job rate over the 7 direct fit tasks (210 sessions pooled) | ≥ 0.85 |
| wrong reuse (a none-task fetch, or a fetched module that fails the job) | 0 |
| fetches after a `check` (#2347 (ii)) of a module that does not do the job; one fetch of the wrong conversion fails the arm (steward, 00:45 UTC 12-28, added before any session ran) | 0 |
| pass with yakcc against plain | not below plain |

Beside them (not bars): the same three for `shipped`, built minus shipped paired over tasks with a 95% interval, each session's last lookup decision per task, and spend over plain (`score.mjs`).

## Running it

```
node bench/B25-held-out-lift/harness/make-registry.mjs --seed-file <pinned pack .br> --out bench/B28-held-out-4/.cache
node bench/B28-held-out-4/harness/check-tasks.mjs
bash bench/B28-held-out-4/run.sh plain
bash bench/B28-held-out-4/run.sh shipped   # on the frozen commit's packages; refuses others
bash bench/B28-held-out-4/run.sh built     # on packages with (i) and (ii); refuses the frozen ones
node bench/B28-held-out-4/score.mjs
```

`published-check.mjs` takes a directory holding `npm pack` of each root and each equivalent, unpacked as `<package@version with / and @ as _>/package/`.
