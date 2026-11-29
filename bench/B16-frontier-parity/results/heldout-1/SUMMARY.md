# B16 held-out run: summary

Run `heldout-1` ($0.61): the 11 tasks of `tasks-held-out.mjs`, never used to choose an arm, a
rule or an index, with the v5 index. 5 seeds of `S-haiku`, `O-haiku`, `R-haiku`, `T-haiku` and
`F-haiku`.

**Spec audit.** `slovenian-tax-number-valid` fails with the module handed over (`O-haiku` 0.40).
Haiku believes a modulus-11 result of 10 is invalid and 11 is a check digit of 0; the module, and
the spec's reading of the rules, take it the other way round. Since which reading is the standard
is uncertain, the task is excluded, as PROTOCOL.md §4 requires.

| Task | S-haiku | O-haiku | R-haiku | T-haiku | F-haiku |
|---|---|---|---|---|---|
| `outside-range` | 0.00 | 1.00 | 1.00 | 1.00 | 1.00 |
| `range-comparators` | 0.00 | 1.00 | 1.00 | 1.00 | 1.00 |
| `satisfies-prerelease` | 0.00 | 1.00 | 1.00 | 1.00 | 1.00 |
| `clean-version` | 1.00 | 1.00 | 0.80 | 1.00 | 1.00 |
| `croatian-oib-valid` | 1.00 | 0.40 | 1.00 | 0.40 | 0.60 |
| the other 5 (UUID v6→v1, CIDR, Irish PPS, Belgian NN, Spanish NIF) | 1.00 | 1.00 | 1.00 | 1.00 | 1.00 |

**What it shows**

- **Reuse's lift holds on tasks nothing was tuned on.** The 3 hard tasks (all semver) go from
  0.00 from scratch to 1.00 with every reuse arm.
- **The standards rule does not generalize.** On these tasks `T-haiku` equals `R-haiku` on the
  hard tasks and is worse on the easy ones (0.91 against 0.97). It searches for national IDs
  Haiku already knows, and costs 1.8× of scratch per correct on easy tasks (`R-haiku` 1.1×,
  `F-haiku` 2.3×). On the main set it had helped: there Haiku was confidently wrong about three
  national IDs; here it is right about five. No fixed rule of when to search separates the two.
  The routing has to come from what the model actually gets wrong, which is what recorded
  outcomes can teach (`harness/discovery-replay.mjs` is the start).
- **A new failure mode: the glue misuses the module.** In `croatian-oib-valid` the glue passed
  `'HR'` where `isTaxID` wants `'hr-HR'` (it throws), because the function's definition does not
  show its keys. `B16_GLUE_CARDS=1` shows the glue the card's keys (`cases:`); in `glue-keys-1`
  this fixes it (5 of 5 on every arm). The whole card instead made Haiku rewrite the function
  (`glue-cards-1`).

**The keys in the glue, on all 52 tasks** (`glue-keys-all`, $1.21, `R-haiku` and `F-haiku` with
`B16_GLUE_CARDS=1`, against the same arms without it): no net change. `R-haiku` 0.935 → 0.946,
`F-haiku` 0.988 → 0.981. For `F-haiku` it fixes `croatian-oib-valid` (0.60 → 1.00) and breaks
`czech-birth-number-valid-brief` (1.00 → 0.40). So phase 2 runs without it (`B16_GLUE_CARDS`
unset). How the glue uses a module it was handed is a lever of its own, for a run that
isolates it.
