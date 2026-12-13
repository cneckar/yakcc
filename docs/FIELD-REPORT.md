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

None is measured yet. #2034 lists each arm's lab results: `default` is revision 8, and `asks-on`
is #2023's runs (B18 small tasks 1.44×; B22 stage 2: 2 / 3 / 3 of 7). They are the reference
points, not spreads.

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

Until a lab suite has measured a metric's spread across repeated runs of one arm, `differs` is
judged on the default floor and says `(default floor)`. That marks a candidate for a lab run, not
a result. No committed B18 or B22 run has recorded funnel events yet, so no floor is measured.

## What drift means, and what it does not

Drift in one segment says that something changed for that model, client, prompt revision or arm:
the model, the interface, the catalog, or the kind of work its users brought. It does not say
which, or whether the change was better or worse. The report states the drift. It is followed by
a lab run of the suite listed against that metric, under the segment's model and prompt revision,
to find out whether the lab sees the same change.
