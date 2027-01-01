# B35: where today's small model fails (item 1, step 1)

Item 1 claims that a cheap model with yakcc does what an expensive model does without it. Its first set (B34) found no task that the small model fails alone: plain Haiku passed 300 of 300. The owner's answer was that the claim isn't wrong because our tasks were easy, and that the tasks should build on published research about what small models fail at. The steward's plan is on #2876 (17:12 UTC 01-01). This directory is its step 1: calibrate on tasks others found hard before writing any of ours.

**This is a dev probe on public tasks. Nothing here is held out, and nothing is tuned on it.** It names the shapes that today's small model fails. The set that item 1 is read on comes later (steps 2 and 3), drawn by shape and frozen before it runs.

## The polyglot exercises (`run.mjs`)

[Aider's polyglot benchmark](https://github.com/Aider-AI/polyglot-benchmark) has 225 Exercism exercises in six languages, chosen because at most 3 of 7 strong models solved them. Its JavaScript directory has 49. Each comes with its own instructions, a skeleton file, a reference solution and a jest spec.

- **The session:** B18's plain arm (`../B18-claude-code-session/harness/session.mjs`: the same Claude Code arguments, tools and project setup). It gets what Aider gives on a first try: the exercise's instructions and its skeleton, not the tests.
- **The grade:** the exercise's own spec with every test enabled (`xtest` becomes `test`), as Aider runs it. A test the exercise itself skips (`test.skip`) isn't counted. An exercise passes when every counted test passes.
- **The grader's check, before any session ran:** every exercise's reference solution (`.meta/proof.ci.js`) passes it, 49 of 49. grep's `data/` fixtures are copied in beside the spec.

```
git clone --depth 1 https://github.com/Aider-AI/polyglot-benchmark <bench>
(cd <judge> && cp <bench>/javascript/exercises/practice/react/{package.json,babel.config.js} . && npm install)
B18_HARNESS=2 node bench/B35-polyglot-probe/run.mjs --bench <bench> --judge <judge> --seeds 3 --concurrency 4 --max-dollars 4
```

## Ten probes of shapes 4 and 5 (`probes.mjs`)

These are one task for each table or long algorithm that the research points to. Each is a B18 task: a `solve` function and cases, run through B18's own `run.mjs` on the plain arm, 3 seeds.

- **Shape 4, tables:** IBAN validity, HTML named entities, BCP 47 canonical form, ISO 4217 minor units, media type by extension, postal codes by country, BIP-39 mnemonic validity.
- **Shape 5, algorithms:** Double Metaphone, a QR matrix at level M, raw inflate.

`make-probes.mjs` computes every expected value with a published package, never by hand. `probes.mjs` records the package versions.

```
B18_HARNESS=2 B18_REGISTRY=<any registry> B18_MODULE_INDEX=<its index> B18_TASKS=bench/B35-polyglot-probe/probes.mjs \
  node bench/B18-claude-code-session/harness/run.mjs --model claude-haiku-5-5 --arms plain --first-seed 0 --seeds 3 \
  --max-dollars 2 --out bench/B35-polyglot-probe/results/probes.plain.jsonl
```

## The five shapes

Each failure is classed by its failing tests and the code:

1. many interacting edge cases under one spec;
2. exact output format and order;
3. numeric precision;
4. rarely seen exact facts (data tables);
5. long exact algorithms.

## Results (01-01; `node bench/B35-polyglot-probe/summarize.mjs`)

**Polyglot, plain** (`results/polyglot.plain.jsonl`, \$1.00): 66 of 147 sessions; 18 of 49 exercises 3 of 3, 24 none.
Nearly every failure is an interface or message text that the spec pins and the instructions don't state
(`transpose` takes an array, `twelve-days` returns a string, exact error strings). The rest: a few edge cases (shape 1)
and one rounding (shape 3). No failure of shape 4 or 5.

**Polyglot, tests shown** (`--tests`, `results/polyglot.plain-tests.jsonl`, \$0.86): the 31 exercises that failed at least
once, 92 of 93 sessions; only promises misses one seed. So the small model does these exercises once the contract is in
front of it.

**Probes, plain** (`results/probes.plain.rescored.jsonl`, about \$1): 20 of 30.

- **Passed 3 of 3:** Double Metaphone, inflate, BIP-39, currency minor units.
- **Failed on one exact fact:** one HTML entity (`&NotNestedGreaterGreater;`), `apng`'s media type, Burundi's IBAN (a recent
  registry entry), Liechtenstein's postal codes, one QR version.
- **Failed every seed:** BCP 47 canonicalization. Two sessions hit the 15-minute limit, and the third missed `sgn-BR` → `bzs`.

**B18's plain arm has Bash and the network.** The sessions download the tables they need (WHATWG's `entities.json`,
`mime-db` from jsDelivr, the BIP-39 word list, npm tarballs); `summarize.mjs --transcripts` counts which did.

**The rescore fixes one expected value of mine.** `currency-codes` records 0 minor digits for gold (XAU), but ISO 4217 gives
none. The sessions that said null were right, and `make-probes.mjs` now follows ISO.
