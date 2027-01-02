# The field report

What the reuse funnel says about yakcc in use, week by week, and when a change in it counts.
The events and their privacy rules are
[DEC-FIELD-FEEDBACK-001](decisions/DEC-FIELD-FEEDBACK-001.md). The metrics are defined once, in
[`packages/contracts/src/north-stars.ts`](../packages/contracts/src/north-stars.ts). The lab suites
that compute the same metrics are listed in
[BENCHMARKS.md](BENCHMARKS.md#each-suites-field-metric).

## Producing it

On one machine, in any network mode:

```bash
yakcc stats --funnel --weekly --by model
```

This compares the seven days before now with the seven before those. `--until <date>` ends the
later week at that date instead. `--by` reads each metric per `model`, `client`, `prompt` (the
discovery prompt's revision) or `arm` (the experiment arm, #2034). `--json` gives the same report
as data (`kind: "funnel-weekly"`).

A collector of `global` projects' envelopes (#2027 item 8) produces the same report by calling
`funnelReport` and `drift` from `@yakcc/contracts` over the envelopes it received. It does not
compute its own version of the numbers.

## The format

One report per week, committed as `bench/field/<yyyy>-W<ww>.md` by whoever runs the collector.
It has one section per segment (each model by default; each prompt revision as a second
section). Each section has one row per metric, in the order of `METRICS`:

| Metric | Previous week | This week | Verdict |
|---|---|---|---|
| `reuse.decided-per-search` | 25.0% (10/40) | 75.0% (30/40) | DRIFT (+0.500) |
| `adopt.error-calls` | 0.0% (0/40) | 0.0% (0/40) | within |
| `cheaper.kept-per-fetch` | — (no kept events) | — (no kept events) | no-value |

- A value is shown with its numerator and denominator, so the size of the evidence is visible.
- A value is **null** (—) when nothing was counted under it, or when no client in the set records
  the events it needs. A null is never written as 0.
- Each section names its sessions in both weeks, and its client and yakcc versions.

## What yakcc costs a session

Three means read it (#2957): `cheaper.holds-per-session` (writes the reuse gate held),
`cheaper.none-lookups-per-session` (searches answered `none`) and
`cheaper.overhead-seconds-per-session`. The last is the seconds of the searches answered `none`,
plus, for each hold, the time from the hold to the session's next event. In a domain the pack
does not cover, all three should read near zero.

## The drift rule

A change between two weeks in one segment is called **drift** only when all of these hold:

1. At least **30** were counted under the metric's denominator in each week. Otherwise the verdict
   is `too-few`.
2. The change is larger than the metric's **floor**: the lab's run-to-run spread for it. For a
   share, the floor is a difference in the share. For a mean, it is a fraction of the earlier
   week's mean.
3. For a share, the change is also larger than **two standard errors** of the difference between
   two proportions, √(p₁(1−p₁)/n₁ + p₂(1−p₂)/n₂).

Otherwise the verdict is `within`. `no-value` means one week has no value. A field change can never
count for less than the lab's own run-to-run noise.

### Floors

A floor comes from the lab when a suite has measured that metric's spread across repeated runs of
the same arm (`LAB_FLOORS` in `north-stars.ts`, with the run it came from). Until then a stated
default holds, and the report marks drift judged on it as `(default floor)`:

| Kind | Default floor | Replaced by |
|---|---|---|
| share | 0.05 | the spread of B18's per-session shares across seeds, and of B22 stage 2's decided share across seeds, per arm |
| mean | 10% of the earlier mean | the spread of the same suites' means across seeds |

**Ten floors are measured** (#2034). They come from B18's runs r2030ctla, b and c: three runs of the `default` arm (revision 8) on one build and one module index, 39 sessions each. Each floor is the metric's range across those runs (`bench/B18-claude-code-session/harness/floors.mjs`, `results/lab-floors.json`):

| Metric | Floor |
|---|---|
| `adopt.error-sessions` | 0.026 |
| `adopt.error-calls` | 0.022 |
| `cheaper.fetched-per-request` | 0.193 |
| `cheaper.kept-per-fetch` | 0.028 |
| `cheaper.none-per-search` | 0.198 |
| `reuse.decided-per-search` | 0.185 |
| `less-code.closure-decided` | 27% of the mean |
| `less-code.lines-under-none` | 7% of the mean |
| `reuse.fetched-per-session` | 13% of the mean |
| `reuse.kept-per-session` | 11% of the mean |

The other metrics either had the same value in every run or have no value in B18, so they keep the default. Three runs give a rough range. A share's test also takes two standard errors when that is larger. Rerunning the same configuration refines these floors.

## Comparing experiment arms

An experiment arm (#2034) is a named set of interface settings a project is in, recorded on every
event. To compare arms, each is set against the `default` arm over the **same** window, not week
against week:

```bash
yakcc stats --funnel --arms [--since <date>] [--until <date>] [--json]
```

Each arm gets one row per metric: the default's value, the arm's, and a verdict by the drift rule
above, unchanged: at least 30 counted on each side, a difference larger than the metric's floor,
and for a share, larger than two standard errors. The verdicts are `differs`, `within`, `too-few`
and `no-value`. Sessions in no arm (`local` and `airgapped` projects, older clients) are in no
experiment, so they are left out and counted. A collector calls `compareArms` from
`@yakcc/contracts` over the envelopes it received (`--json` gives `kind: "funnel-arms"`).

Where no lab floor is measured for a metric (see Floors), `differs` is judged on the default
floor and says `(default floor)`. That marks a candidate for a lab run, not a result.

## What drift means, and what it does not

Drift in one segment says that something changed for that model, client, prompt revision or arm:
the model, the interface, the catalog, or the kind of work its users brought. It does not say
which, or whether the change was better or worse. The report states the drift. It is followed by
a lab run of the suite listed against that metric, under the segment's model and prompt revision,
to find out whether the lab sees the same change.
