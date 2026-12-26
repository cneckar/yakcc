# The machine check over the starter pack (#2346, 12-24)

The steward's ruling at 21:40 UTC 12-24 on #2346 was that a pack root whose answer changes with the machine's time zone or locale should not be in the pack. This directory is the record of that check over all 95 admitted roots. It is why two roots left (steward, 22:15 UTC 12-24).

## What was run

- **The roots:** each was emitted from the published seed (tag `starter-pack-2026-12-23-93d336c0a872`; the asset's sha256 matches the pin), using main 331d38bf.
- **The packages:** all 43 were fetched at their pinned versions, and their sha512 integrity was checked (`fetch.mjs`).
- **The static mark:** `machineReads` from the lookup, run over each emitted closure in two ways:
  - over the whole file (`static-whole-file.mjs`, giving `static.json`);
  - over what the root reaches, with named locales left unmarked, as the steward's ruling asks (`static2.mjs`, giving `static2.json`).
- **The reruns:** the differential stage's own calls (seed 2348; typed, plus calls seeded from the package's examples) were run on each emitted atom under five setups (`dynamic.mjs` driving `machine-differential.mjs`, giving `dynamic.json`):
  - UTC with en-US (the base run);
  - America/St_Johns;
  - Pacific/Chatham;
  - UTC with tr-TR;
  - UTC with en-US again, later, to catch clock reads.

  Each run was compared call by call with the base run. `machine-differential.mjs` is a copy of `../differential.mjs` that also logs each call's outcome.
- **Targeted inputs:** for the roots the mark names (`probe.mjs`, `probe2.mjs`).
- **`closures/`:** the five closures the whole-file mark names, byte for byte as emitted (`.ts.txt`, so they stay out of lint).

## Results

| root | whole-file mark | reached mark | outcome |
|---|---|---|---|
| `cookie-es#parseSetCookie` | the clock | the clock | **leaves the pack.** `"a=b; Expires=Wed, 21 Oct 2015 07:28:00"` gives 07:28Z under UTC, 09:58Z under St_Johns and 17:43Z the day before under Chatham. A far-future `Expires` is clamped to `Date.now()` + 400 days. |
| `pretty-bytes#prettyBytes` | the locale | the locale | **leaves the pack.** `(1234567, { locale: true })` gives `"1.23 MB"` under en-US and `"1,23 MB"` under tr-TR. |
| `iso8601-duration#parse` | the clock, local time | none | stays: the reads are in `end`/`toSeconds`, which are emitted beside `parse` but not reached by it |
| `diff#tokenize` | the clock | none | stays: `Date.now()` is the diff algorithm's timeout, not reached |
| `@justrelate/slugify#slugify` | the locale | none | stays: `Intl.Collator("de", …)` names its locale |

On the stage's own calls, no root's output changed in any of the four other setups. The generator never reached the two failing paths, which is why the differential admitted them.

Caveat: `dynamic.mjs` derives parameter types from the card's signature string, without the surface stage's shapes. So 10 roots got fewer exercised calls than at admission:
- cron-schedule `getUtcTime` and `getWallTime`;
- @nodii/retry ×2;
- @orcish/dag `reverse`;
- diff `convertChangesToXML`;
- rfc6902 ×2;
- js-ini-parser `addSection`;
- path-to-regexp `compile`.

The static mark is clean on all 10.

## Rerunning

```
node bench/starter-pack/machine-check/fetch.mjs <work>/pkgs
# emit each root into <work>/emit/<root with non-word characters as _>/ (yakcc emit <root> --target ts)
node bench/starter-pack/machine-check/static2.mjs <work>/emit
node bench/starter-pack/machine-check/dynamic.mjs <work>
```

The locales need `tr_TR.UTF-8` and `en_US.UTF-8`: Node's ICU reads them from `LC_ALL`/`LANG`.
