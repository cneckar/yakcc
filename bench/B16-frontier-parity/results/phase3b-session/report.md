# B16 phase 3b: `G-haiku` rerun after #2022 step 3 (#2001)

**Arm, unchanged from phase 3.**
- Claude Code, headless, Haiku 5.5, in a fresh project after `yakcc init`.
- B18's bench registry, with the module index rebuilt by the CLI at ac552e4a (2,450 modules).
- Nothing in the request tells the model to search.
- 42 tasks × 5 seeds = 210 sessions. $1.97 in total; the cap was $4.
- Scored with phase 2's baselines, in the bare context, as preregistered.
- The plan and bars were posted on #2001 before the run. There is one run, with no reruns.

## Result against the bars (phase 3's preregistered bars, unchanged)

| Bar | Phase 3 | Phase 3b | |
|---|---|---|---|
| H1 parity, hard tasks: mean (G − best scratch) ≥ −0.05, lower end > −0.10 | −0.127 [−0.255, −0.018] | **−0.091 [−0.218, +0.018]** | **missed** |
| H2 cost per correct ÷ one-shot model ≤ 0.2, upper end ≤ 0.33 | 0.137 [0.073, 0.288] | 0.138 [0.069, 0.306] | holds |
| H3 easy tasks: pass vs S-haiku ≥ −0.05, and cost ≤ 1.5× | −0.04; 7.6× | −0.047; **7.1×** | **missed** on cost |
| H5 lift ≥ 0.30, lower end > 0.15 | 0.78 [0.58, 0.95] | 0.82 [0.64, 0.95] | holds |

## The national-ID checks

| Task | Phase 3 | Phase 3b | Best scratch |
|---|---|---|---|
| `czech-birth-number-valid-brief` | 0/5 | **4/5** | 0.6 (S-fable) |
| `bulgarian-egn-valid` | 3/5 | **4/5** | 1.0 |
| `german-tax-id-valid-brief` | 5/5 | 4/5 | 1.0 |

**This gain is not from specialization (#2022 step 3).**
- Every passing Czech and Bulgarian session that fetched code took validator's internal per-country check by its own id: `isTaxID.js#csCzCheck` or `#bgBgCheck`.
- No session in the run fetched a specialized root.
- The rows don't record `find_modules`'s answers, so which change since phase 3 brought these helpers forward can't be told from this run. Changes since phase 3 include #2023's find_modules round and #2024's module index.

**The remaining failures:**
- **Czech, seed 4:** fetched `csCzCheck`, and it rejects `285308/159`, which the task accepts. That is a supply mismatch, not a discovery miss.
- **Bulgarian, seed 2:** searched, fetched nothing, and wrote a check that accepts a wrong checksum.
- **German, seed 1:** fetched the general `isTaxID`, which accepts `11145678908`.

## Where parity is still lost

The hard tasks below best scratch:
- **`coerce-version`: 2/5, against 1.0.** Three sessions return null for a component past `MAX_SAFE_INTEGER`, which is semver `coerce`'s documented behaviour. Two of them fetched `coerce` and one wrote its own. Phase 3 had 4/5.
- **`ranges-overlap`: 4/5.** One session built on `Range` and got `>3.10.9-beta.7` vs `^3.9.4` wrong.
- **The three national-ID tasks:** 4/5 each, as above.

The easy-task losses are mostly the bare scoring context, as preregistered:
- `sha1-hex` 1/5: uuid's `sha1` needs `TextEncoder`.
- `keep-valid-urls` 3/5: `isURL` needs `URL`.
- `sort-iso-timestamps` 4/5: one wrong offset.

Overall: 196 of 210 passed (phase 3: 195), and 115 of 210 sessions searched.

The tables below are `B16_PRIMARY=G-haiku harness/analyze.mjs --run phase1-scratch --run phase2 --run phase3b-session`, as generated.

| Task | Family | Tier | One-shot | S-haiku | S-haiku-max | R-haiku | A-haiku | F-haiku | T-haiku | P-haiku | O-haiku | S-sonnet | S-opus | S-fable | G-haiku |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| best-compatible-version | versioning | medium | S-sonnet | 0.60 · $0.01338 | 0.00 · $0.01602 | 1.00 · $0.00146 | 1.00 · $0.00194 | 1.00 · $0.00234 | 1.00 · $0.00152 | 1.00 · $0.00225 | 1.00 · $0.00107 | 1.00 · $0.07745 | 1.00 · $0.23135 | 1.00 · $0.81196 | 1.00 · $0.01298 |
| range-within-range | versioning | hard | S-sonnet | 0.00 · $0.01602 | 0.00 · $0.01602 | 1.00 · $0.00107 | 1.00 · $0.00109 | 1.00 · $0.00103 | 1.00 · $0.00101 | 1.00 · $0.00153 | 1.00 · $0.00055 | 1.00 · $0.14349 | 1.00 · $0.47446 | 0.40 · $1.23848 | 1.00 · $0.00708 |
| sort-iso-timestamps | dates | easy | S-haiku | 1.00 · $0.00364 | 0.00 · $0.01602 | 1.00 · $0.00379 | 1.00 · $0.00504 | 1.00 · $0.00747 | 1.00 · $0.00375 | 0.80 · $0.00758 | 1.00 · $0.00298 | – | – | – | 0.80 · $0.01265 |
| deep-copy | data | easy | S-haiku | 1.00 · $0.00260 | 0.00 · $0.01602 | 1.00 · $0.00198 | 1.00 · $0.00112 | 1.00 · $0.00285 | 1.00 · $0.00172 | 1.00 · $0.00331 | 1.00 · $0.00023 | – | – | – | 1.00 · $0.01293 |
| apply-path-updates | data | easy | S-haiku | 1.00 · $0.00155 | 0.00 · $0.01602 | 1.00 · $0.00077 | 1.00 · $0.00108 | 1.00 · $0.00180 | 1.00 · $0.00089 | 1.00 · $0.00210 | 1.00 · $0.00030 | – | – | – | 1.00 · $0.00566 |
| canonical-emails | validation | easy | S-haiku | 1.00 · $0.00086 | 1.00 · $0.00634 | 1.00 · $0.00091 | 1.00 · $0.00142 | 1.00 · $0.00260 | 1.00 · $0.00074 | 1.00 · $0.00291 | 1.00 · $0.00211 | – | – | – | 1.00 · $0.01175 |
| keep-valid-urls | validation | easy | S-haiku | 1.00 · $0.00095 | 0.00 · $0.01602 | 1.00 · $0.00070 | 1.00 · $0.00258 | 1.00 · $0.00286 | 1.00 · $0.00207 | 1.00 · $0.00265 | 1.00 · $0.00154 | – | – | – | 0.60 · $0.00790 |
| name-based-uuid | hashing | easy | S-haiku | 1.00 · $0.00222 | 0.20 · $0.01544 | 1.00 · $0.00230 | 1.00 · $0.00300 | 1.00 · $0.00461 | 1.00 · $0.00099 | 1.00 · $0.00241 | 1.00 · $0.00029 | – | – | – | 1.00 · $0.00668 |
| md5-hex | hashing | easy | S-haiku | 1.00 · $0.00240 | 0.00 · $0.01601 | 1.00 · $0.00199 | 1.00 · $0.00157 | 1.00 · $0.00428 | 1.00 · $0.00138 | 1.00 · $0.00263 | 1.00 · $0.00097 | – | – | – | 1.00 · $0.00956 |
| spell-suggest | data | easy | S-haiku | 1.00 · $0.00053 | 1.00 · $0.01059 | 1.00 · $0.00071 | 1.00 · $0.00088 | 1.00 · $0.00144 | 1.00 · $0.00059 | 1.00 · $0.00064 | 1.00 · $0.00024 | – | – | – | 1.00 · $0.00834 |
| build-order | data | easy | S-haiku | 1.00 · $0.00086 | 0.80 · $0.01364 | 1.00 · $0.00077 | 1.00 · $0.00120 | 1.00 · $0.00213 | 1.00 · $0.00072 | 1.00 · $0.00196 | 1.00 · $0.00079 | – | – | – | 1.00 · $0.00679 |
| base64-decode | hashing | easy | S-haiku | 1.00 · $0.00070 | 1.00 · $0.00994 | 1.00 · $0.00095 | 1.00 · $0.00093 | 1.00 · $0.00201 | 1.00 · $0.00119 | 1.00 · $0.00093 | 1.00 · $0.00042 | – | – | – | 1.00 · $0.00522 |
| iso-utc-string | dates | easy | S-haiku | 1.00 · $0.00083 | 0.80 · $0.00748 | 1.00 · $0.00028 | 1.00 · $0.00104 | 1.00 · $0.00167 | 1.00 · $0.00148 | 1.00 · $0.00127 | 1.00 · $0.00151 | – | – | – | 1.00 · $0.00566 |
| ranges-overlap | versioning | hard | S-sonnet | 0.00 · $0.01602 | 0.00 · $0.01602 | 1.00 · $0.00102 | 1.00 · $0.00114 | 0.80 · $0.00665 | 1.00 · $0.00091 | 0.80 · $0.00888 | 1.00 · $0.00037 | 1.00 · $0.10772 | 1.00 · $0.19578 | 1.00 · $0.88877 | 0.80 · $0.01318 |
| lowest-allowed-version | versioning | hard | S-sonnet | 0.00 · $0.01603 | 0.00 · $0.01603 | 1.00 · $0.00125 | 1.00 · $0.00141 | 1.00 · $0.00184 | 1.00 · $0.00118 | 1.00 · $0.00162 | 1.00 · $0.00059 | 1.00 · $0.09933 | 1.00 · $0.39923 | 1.00 · $0.88996 | 1.00 · $0.01005 |
| coerce-version | versioning | hard | S-sonnet | 0.40 · $0.00153 | 0.00 · $0.01603 | 0.80 · $0.00154 | 0.40 · $0.00256 | 0.80 · $0.00567 | 0.80 · $0.00142 | 1.00 · $0.00520 | 1.00 · $0.00330 | 1.00 · $0.01315 | 1.00 · $0.02318 | 1.00 · $0.09486 | 0.40 · $0.01307 |
| bump-version | versioning | easy | S-haiku | 1.00 · $0.00389 | 0.00 · $0.01604 | 0.80 · $0.00418 | 1.00 · $0.00223 | 1.00 · $0.00327 | 1.00 · $0.00168 | 1.00 · $0.00622 | 1.00 · $0.00123 | – | – | – | 1.00 · $0.00761 |
| version-change-kind | versioning | easy | S-haiku | 1.00 · $0.00415 | 0.00 · $0.01603 | 1.00 · $0.00622 | 1.00 · $0.00396 | 1.00 · $0.00804 | 1.00 · $0.00356 | 1.00 · $0.00583 | 1.00 · $0.00283 | – | – | – | 1.00 · $0.01214 |
| sort-versions | versioning | easy | S-haiku | 1.00 · $0.00125 | 0.80 · $0.01478 | 1.00 · $0.00188 | 1.00 · $0.00178 | 1.00 · $0.00295 | 1.00 · $0.00153 | 1.00 · $0.00206 | 1.00 · $0.00135 | – | – | – | 1.00 · $0.00813 |
| above-range | versioning | hard | S-opus | 0.00 · $0.01120 | 0.00 · $0.01602 | 1.00 · $0.00110 | 1.00 · $0.00120 | 1.00 · $0.00135 | 1.00 · $0.00095 | 1.00 · $0.00169 | 1.00 · $0.00036 | 0.00 · $0.06293 | 1.00 · $0.24604 | 0.40 · $1.03032 | 1.00 · $0.01021 |
| sha1-hex | hashing | easy | S-haiku | 1.00 · $0.00166 | 0.60 · $0.01341 | 1.00 · $0.00275 | 1.00 · $0.00222 | 1.00 · $0.00264 | 1.00 · $0.00212 | 1.00 · $0.00178 | 1.00 · $0.00176 | – | – | – | 0.20 · $0.00747 |
| uuid-v3 | hashing | easy | S-haiku | 1.00 · $0.00294 | 0.00 · $0.01602 | 1.00 · $0.00169 | 1.00 · $0.00201 | 1.00 · $0.00188 | 1.00 · $0.00165 | 1.00 · $0.00293 | 1.00 · $0.00079 | – | – | – | 1.00 · $0.00812 |
| iban-valid | validation | easy | S-haiku | 1.00 · $0.00460 | 0.00 · $0.01602 | 1.00 · $0.00144 | 1.00 · $0.00297 | 1.00 · $0.00524 | 1.00 · $0.00137 | 1.00 · $0.00510 | 1.00 · $0.00058 | – | – | – | 1.00 · $0.01085 |
| isbn-valid | validation | easy | S-haiku | 1.00 · $0.00059 | 1.00 · $0.00615 | 1.00 · $0.00068 | 1.00 · $0.00145 | 1.00 · $0.00254 | 1.00 · $0.00210 | 1.00 · $0.00079 | 1.00 · $0.00137 | – | – | – | 1.00 · $0.00910 |
| ip-address-valid | validation | easy | S-haiku | 1.00 · $0.00298 | 0.00 · $0.01603 | 1.00 · $0.00332 | 1.00 · $0.00318 | 1.00 · $0.00556 | 1.00 · $0.00281 | 1.00 · $0.00415 | 1.00 · $0.00213 | – | – | – | 1.00 · $0.01300 |
| credit-card-valid | validation | easy | S-haiku | 1.00 · $0.00147 | 1.00 · $0.01250 | 1.00 · $0.00202 | 1.00 · $0.00181 | 1.00 · $0.00304 | 1.00 · $0.00272 | 1.00 · $0.00392 | 0.80 · $0.00227 | – | – | – | 1.00 · $0.01078 |
| isin-valid | validation | easy | S-haiku | 1.00 · $0.00113 | 1.00 · $0.00447 | 1.00 · $0.00056 | 1.00 · $0.00084 | 1.00 · $0.00191 | 1.00 · $0.00117 | 1.00 · $0.00079 | 1.00 · $0.00053 | – | – | – | 1.00 · $0.00638 |
| mac-address-valid | validation | easy | S-haiku | 1.00 · $0.00061 | 1.00 · $0.00575 | 1.00 · $0.00067 | 1.00 · $0.00092 | 1.00 · $0.00239 | 1.00 · $0.00118 | 1.00 · $0.00078 | 1.00 · $0.00111 | – | – | – | 1.00 · $0.01010 |
| lat-long-valid | validation | easy | S-haiku | 1.00 · $0.00101 | 1.00 · $0.01341 | 1.00 · $0.00069 | 1.00 · $0.00119 | 1.00 · $0.00354 | 1.00 · $0.00079 | 1.00 · $0.00368 | 1.00 · $0.00185 | – | – | – | 1.00 · $0.00577 |
| ean-valid | validation | easy | S-haiku | 1.00 · $0.00046 | 1.00 · $0.00282 | 1.00 · $0.00041 | 1.00 · $0.00077 | 0.80 · $0.00234 | 0.80 · $0.00205 | 1.00 · $0.00065 | 1.00 · $0.00111 | – | – | – | 1.00 · $0.00692 |
| issn-valid | validation | easy | S-haiku | 1.00 · $0.00061 | 1.00 · $0.00395 | 1.00 · $0.00043 | 1.00 · $0.00086 | 1.00 · $0.00177 | 1.00 · $0.00127 | 1.00 · $0.00053 | 1.00 · $0.00082 | – | – | – | 1.00 · $0.00749 |
| domain-name-valid | validation | easy | S-haiku | 1.00 · $0.00113 | 0.00 · $0.01602 | 1.00 · $0.00082 | 1.00 · $0.00169 | 1.00 · $0.00460 | 1.00 · $0.00086 | 1.00 · $0.00398 | 1.00 · $0.00219 | – | – | – | 1.00 · $0.01030 |
| json-pointer-get | data | easy | S-haiku | 1.00 · $0.00066 | 1.00 · $0.00744 | 1.00 · $0.00058 | 1.00 · $0.00127 | 1.00 · $0.00286 | 1.00 · $0.00199 | 1.00 · $0.00083 | 1.00 · $0.00139 | – | – | – | 1.00 · $0.00833 |
| edit-distance | data | easy | S-haiku | 1.00 · $0.00042 | 1.00 · $0.00360 | 1.00 · $0.00036 | 1.00 · $0.00066 | 1.00 · $0.00103 | 1.00 · $0.00036 | 1.00 · $0.00054 | 1.00 · $0.00032 | – | – | – | 1.00 · $0.00746 |
| container-number-valid | validation | easy | S-haiku | 1.00 · $0.00114 | 1.00 · $0.01006 | 1.00 · $0.00119 | 1.00 · $0.00129 | 1.00 · $0.00270 | 1.00 · $0.00212 | 1.00 · $0.00141 | 1.00 · $0.00103 | – | – | – | 1.00 · $0.01169 |
| uuid-v1-to-v6 | hashing | easy | S-haiku | 1.00 · $0.00156 | 0.40 · $0.01533 | 0.80 · $0.00123 | 1.00 · $0.00213 | 1.00 · $0.00318 | 1.00 · $0.00169 | 1.00 · $0.00226 | 1.00 · $0.00088 | – | – | – | 1.00 · $0.00758 |
| normalize-range | versioning | hard | S-sonnet | 0.00 · $0.01603 | 0.00 · $0.01603 | 1.00 · $0.00133 | 1.00 · $0.00130 | 1.00 · $0.00158 | 1.00 · $0.00120 | 1.00 · $0.00449 | 1.00 · $0.00032 | 1.00 · $0.15378 | 1.00 · $0.45649 | 1.00 · $0.82492 | 1.00 · $0.01112 |
| below-range | versioning | hard | S-sonnet | 0.00 · $0.01602 | 0.00 · $0.01602 | 1.00 · $0.00108 | 1.00 · $0.00095 | 1.00 · $0.00112 | 1.00 · $0.00091 | 1.00 · $0.00348 | 1.00 · $0.00031 | 1.00 · $0.10228 | 1.00 · $0.30269 | 0.80 · $1.12463 | 1.00 · $0.01057 |
| lowest-satisfying | versioning | hard | S-sonnet | 0.20 · $0.01586 | 0.00 · $0.01602 | 1.00 · $0.00106 | 1.00 · $0.00126 | 1.00 · $0.00151 | 1.00 · $0.00094 | 1.00 · $0.00148 | 1.00 · $0.00044 | 0.80 · $0.15636 | 1.00 · $0.34806 | 1.00 · $0.87902 | 1.00 · $0.00706 |
| bulgarian-egn-valid | validation | hard | S-sonnet | 0.00 · $0.00082 | 0.00 · $0.00726 | 0.20 · $0.00098 | 0.60 · $0.00097 | 1.00 · $0.00285 | 0.80 · $0.00239 | 0.40 · $0.00154 | 1.00 · $0.00154 | 1.00 · $0.00867 | 1.00 · $0.01483 | 1.00 · $0.04850 | 0.80 · $0.00858 |
| czech-birth-number-valid-brief | validation | hard | none | 0.00 · $0.00199 | 0.00 · $0.01602 | 0.00 · $0.00229 | 0.20 · $0.00412 | 0.60 · $0.00694 | 0.40 · $0.00470 | 0.80 · $0.00826 | 0.80 · $0.00352 | 0.00 · $0.01589 | 0.20 · $0.02895 | 0.60 · $0.10036 | 0.80 · $0.01500 |
| german-tax-id-valid-brief | validation | hard | S-sonnet | 0.00 · $0.00219 | 0.00 · $0.01592 | 0.00 · $0.00177 | 0.00 · $0.00257 | 1.00 · $0.00443 | 1.00 · $0.00235 | 1.00 · $0.00394 | 1.00 · $0.00119 | 1.00 · $0.01115 | 1.00 · $0.03457 | 1.00 · $0.10116 | 0.80 · $0.01216 |

| Arm | Tasks | Mean pass@1 | Dollars | Dollars per correct |
|---|---|---|---|---|
| S-haiku | 42 | 0.74 | $0.882 | $0.00566 |
| S-haiku-max | 42 | 0.40 | $2.673 | $0.03300 |
| R-haiku | 42 | 0.92 | $0.311 | $0.00161 |
| A-haiku | 42 | 0.93 | $0.368 | $0.00188 |
| F-haiku | 42 | 0.98 | $0.663 | $0.00323 |
| T-haiku | 42 | 0.97 | $0.340 | $0.00167 |
| P-haiku | 42 | 0.97 | $0.605 | $0.00297 |
| O-haiku | 42 | 0.99 | $0.252 | $0.00121 |
| S-sonnet | 12 | 0.82 | $4.761 | $0.09716 |
| S-opus | 12 | 0.93 | $13.778 | $0.24604 |
| S-fable | 12 | 0.85 | $40.165 | $0.78754 |
| G-haiku | 42 | 0.93 | $1.967 | $0.01004 |

```json
{
  "H1_parity": {
    "tasks": 11,
    "meanDiff": -0.09090909090909088,
    "ci": [
      -0.21818181818181817,
      0.0181818181818182
    ],
    "holds": false
  },
  "H2_cost": {
    "tasks": 10,
    "geoMeanRatio": 0.13753163449922393,
    "ci": [
      0.06853586808503152,
      0.3062396622821814
    ],
    "holds": true,
    "solvedOnlyByReuse": [
      "czech-birth-number-valid-brief"
    ]
  },
  "H3_noHarm": {
    "tasks": 30,
    "meanPassDiff": -0.04666666666666666,
    "costRatioGeo": 7.0793392932523265,
    "holds": false
  },
  "H5_lift": {
    "tasks": 11,
    "meanLift": 0.8181818181818182,
    "ci": [
      0.6363636363636364,
      0.9454545454545454
    ],
    "holds": true
  },
  "discoveryLoss": {
    "tasks": 42,
    "meanOracleMinusRouted": 0.05714285714285715,
    "ci": [
      0.009523809523809526,
      0.11428571428571428
    ]
  },
  "routingLoss": {
    "hard": {
      "tasks": 11,
      "meanSearchMinusRouted": 0.018181818181818177,
      "ci": [
        -0.09090909090909091,
        0.12727272727272726
      ]
    },
    "all": {
      "tasks": 42,
      "meanSearchMinusRouted": 0.014285714285714282,
      "ci": [
        -0.01428571428571429,
        0.04285714285714285
      ]
    }
  },
  "H1_searchArm": {
    "tasks": 11,
    "meanDiff": -0.21818181818181817,
    "ci": [
      -0.4181818181818182,
      -0.03636363636363637
    ],
    "holds": false
  },
  "forcedGain": {
    "hard": {
      "tasks": 11,
      "meanForcedMinusRouted": 0.2,
      "ci": [
        -0.018181818181818177,
        0.43636363636363634
      ]
    },
    "all": {
      "tasks": 42,
      "meanForcedMinusRouted": 0.05714285714285714,
      "ci": [
        0,
        0.13333333333333333
      ]
    }
  },
  "H1_forcedArm": {
    "tasks": 11,
    "meanDiff": -0.036363636363636355,
    "ci": [
      -0.09090909090909088,
      0
    ],
    "holds": true
  },
  "H4_byFamily": {
    "versioning": {
      "tasks": 12,
      "routedPass1": 0.9333333333333332,
      "haikuScratchPass1": 0.35000000000000003,
      "bestScratchPass1": 1
    },
    "dates": {
      "tasks": 2,
      "routedPass1": 0.9,
      "haikuScratchPass1": 1,
      "bestScratchPass1": 1
    },
    "data": {
      "tasks": 6,
      "routedPass1": 1,
      "haikuScratchPass1": 1,
      "bestScratchPass1": 1
    },
    "validation": {
      "tasks": 16,
      "routedPass1": 0.9375000000000001,
      "haikuScratchPass1": 0.8125,
      "bestScratchPass1": 0.975
    },
    "hashing": {
      "tasks": 6,
      "routedPass1": 0.8666666666666667,
      "haikuScratchPass1": 1,
      "bestScratchPass1": 1
    }
  }
}
```
