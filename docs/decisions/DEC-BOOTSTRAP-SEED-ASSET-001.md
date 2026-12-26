# DEC-BOOTSTRAP-SEED-ASSET-001: `yakcc init` seeds from a pinned release asset

**Status:** Accepted. Decided by lane:core on #1656 on 2026-12-03 (P0 per #1667).
**Issues:** https://github.com/cneckar/yakcc/issues/1656 (bootstrap on the locked format), #1291 (the regenerated registry), #1361 (self-rebuild)
**Supersedes:** the corpus-resolution part of DEC-CLI-SEED-YAKCC-001 (the committed `bootstrap/yakcc.registry.sqlite`, WI-850)
**Code:** `packages/cli/src/seed-asset.ts`, `packages/cli/src/commands/seed-yakcc.ts`, `.github/workflows/starter-seed.yml`, `.github/workflows/bootstrap-accumulate.yml`

---

## Decision
The registry that `yakcc init` and `yakcc seed --yakcc` seed from is not in the repository or the npm package. It is a release asset that the CLI pins by tag, URL and two sha256s: one of the Brotli-compressed file and one of the decompressed registry.

The seed resolves its source in this order:
1. **A file the user passes:** `--seed-file <file>` or `YAKCC_SEED_FILE`. It can be raw or Brotli-compressed. A missing file is an error.
2. **A local registry:** `bootstrap/yakcc.registry.sqlite` above the CLI, from a checkout that ran `yakcc bootstrap`.
3. **The cache:** the pinned asset in the user's cache (`$XDG_CACHE_HOME/yakcc/seed`, else `~/.cache/yakcc/seed`), once it has been downloaded and verified.
4. **A download of the pinned asset,** unless the install is airgapped (`--airgapped` or `YAKCC_AIRGAP=1`). In that case the seed is absent, and the message gives the URL to fetch on a connected machine and pass with `--seed-file`.

A download that doesn't match both hashes is discarded, and the seed fails loudly. The seed copies the corpus blocks and also its DUC implementations, including their graphs, links, contracts, annotations and retrieval signatures, plus its module records. A seeded registry's `yakcc query` results therefore have graphs and links.

The nightly `bootstrap-accumulate` job publishes each run's registry under an immutable tag, `bootstrap-registry-<YYYY-MM-DD>-<run id>`. It also publishes to the rolling tag `bootstrap-registry`. Dated tags older than 14 days are pruned, except a tag something pins: the one `seed-asset.ts` names, and the one each published `@yakcc/cli` version names, read from its npm tarball. If npm cannot be read, nothing is pruned. (Until 12-22 only the `seed-asset.ts` pin was kept. So `0.7.0-alpha.3`'s seed, `bootstrap-registry-2026-12-06-47691865614`, was pruned, and that version's `init` cannot fetch it.) Moving the seed forward is a one-line change: a new tag and its two hashes.

## Why
- **Size:** at the locked format the registry is about 156 MB (56 MB as xz), over GitHub's 100 MB file limit. Measured on #1656:
  - blocks: 22 MB;
  - artifacts: 13 MB;
  - DUC tables: 66 MB;
  - embeddings: 24 MB.

  A committed extract with only what seeding needs would still be 35–40 MB compressed, and git history would grow by that much each time it was regenerated.
- **The committed file was stale:** it was at schema 12, with no graphs and no links. That is what every fresh install got.
- **Brotli:** Node decompresses it with no extra tool, so a seed needs nothing beyond the CLI.
- **The fetch publishes nothing:** it reads one public file, so it doesn't touch #1661 (pushing to the commons, telemetry).

## What it costs
- **A first-time download:** the first `yakcc init` on a machine downloads the pinned asset once per pinned version: since the 200-root starter pack with each root's readable text, 4.7 MB (28.3 MB decompressed into the cache), imported in seconds. yakcc's own registry, the pin until 2026-12-22, was about 140 MB (533 MB decompressed) and took about a minute and a half.
- **Airgapped installs:** they have to carry the file.
- **Builds without a pin:** the asset has to exist before a build can pin it. A build with no pin has no download source, so its seed is absent unless a file is passed.

## The pin
`SEED_ASSET` pins `starter-pack-2026-12-26-be5081b8bb77`, the starter pack published by the `starter-seed` workflow (DEC-STARTER-SEED-001) from `bench/starter-pack/admitted.json` at that commit: the same 200 roots from 58 npm packages, their locks re-recorded by the readability stack (cneckar/yakcc#2659), and with each root's readable text (cneckar/yakcc#2657), so a first fetch serves the stored text where its key matches. 522 atoms and 200 texts, 28.3 MB decompressed (4.7 MB compressed). `bench/starter-pack/seeded.json` equals `admitted.json`.

The pin before it was `starter-pack-2026-12-25-8a1e2f642e24`, the starter pack published by the `starter-seed` workflow (DEC-STARTER-SEED-001) from `bench/starter-pack/admitted.json` at that commit: the fill to 200 (cneckar/yakcc#2648), 200 roots from 58 npm packages, each locked to the graph and the emitted bytes any registry writes, and what their closures read or link to. 522 atoms, 25.6 MB decompressed (4.4 MB compressed). Every root passed admission on the build of 12-25 (the steward, #1667 12-25 18:45).

The pin before it was `starter-pack-2026-12-25-8025552b3630`: 93 roots from 42 npm packages, each locked to the graph and the emitted bytes any registry writes, and what their closures read or link to. 318 atoms, 17.2 MB decompressed. Of its 457 links to contracts, none names a contract the seed does not implement (`seed-links-close`). It is the pack held-out set 2 runs on (the steward, #1667 12-24 23:40): the two roots that read the machine are out (`cookie-es`' `parseSetCookie`, `pretty-bytes`' `prettyBytes`; cneckar/yakcc#2606), a reassigned variable is written under its source name (cneckar/yakcc#2599, cneckar/yakcc#2607), and every root has passed the machine stage (cneckar/yakcc#2604).

The pin before it was `starter-pack-2026-12-23-93d336c0a872` (104 roots from 43 packages, 382 atoms, 18.2 MB), the first pack whose every link closes (cneckar/yakcc#2306), re-pinned on 2026-12-23 after the steward's P0 on dangling links (#1667, 12:45).

Before that, the pin was `starter-pack-2026-12-22-6b9eaa4b02bd` (105 roots, 523 atoms, 17.8 MB). The steward switched the seed on main to the pack on 2026-12-22 (#1667, 13:40), ahead of the pack's 200-root bar, which is the release tag's: on yakcc's own 25,033 atoms every lookup ended `unread` and the first lookup straddled its 5 s bar; on the pack it takes 2.7 s.

Before the pack, the pin was `bootstrap-registry-2026-12-13-49077857797`, yakcc's own shaved source: 25,033 blocks, 2,669 named roots of yakcc's packages, graph format version 7. It stays in the commons and in `bootstrap-accumulate`'s releases, and the nightly prune keeps it while a published `@yakcc/cli` pins it.

**Readable texts (the steward, #2348 12-26 01:10).** A pack built by `build-seed.mjs` carries each admitted root's readable text in the table `seed_readable_texts` (`readable-texts.mjs`): what `yakcc emit --target ts --strict` writes, made by the same function from the seed as built. Each row has its key, the root, the text, `READABLE_VERSION`, and `lift_checked = 1`: the text passed the lift-back check when it was made, and a root the check refuses gets no row. The key (`readableKey` in `@yakcc/duc`) hashes everything the text is made from: the root's name, the raw lowering, the stored functions, the closure, `READABLE_VERSION` (the sha256 of the readable passes' sources, which a test keeps current), `LIFTER_VERSION`, `GRAPH_FORMAT_VERSION` and TypeScript's version. `yakcc init` writes the texts to `.yakcc/readable-seed.json`. A fetch computes the key from the lowering it makes (about a second for the largest root), and serves the seeded text only when the key is there; otherwise it makes the text as `emit` does. A text an older emitter wrote is never served. The nightly's `fetch-is-emit` compares every fetch with `emit`. The gate's `first-fetch-fast` step holds a first fetch of the largest pinned root to 5 s. With the pin of `starter-pack-2026-12-26-be5081b8bb77`, whose texts main's readable passes built, and the runtime primitives written as tsc builds them (#2663: the packed CLI's bundle had reprinted them, so no key it made was the seed's), it passes: ten runs on the packed CLI wrote `findingReasonCode` in 0.9 to 1.4 s, 3.6 s inside the bar at the slowest, against 67.6 s made afresh. **A readable change runs ahead of its pin (the steward, #1667 12-26 12:30).** A change to the readable passes changes `READABLE_VERSION`, so no key the pinned seed holds is served until the pin moves, and a seed is published only from main. `first-fetch-fast` therefore computes its expectation, which `expected.json` cannot override (it says `computed`): pass where the pinned seed holds a text under the key the build computes for the step's root, and fail where it holds none (the steward, #1667 12-26 13:20: a lowering change moves the key without moving `READABLE_VERSION`, cneckar/yakcc#2669). The seed's rows are still held to one version, the `readableVersion` recorded beside the pin. `starter-seed` runs on a push to main that changes `readable-version.ts`, so the seed with the new texts is published unasked, and the pin follows as its own pull request; the nightly's `seeded-check.mjs --equal` fails while the pin's `readableVersion` is not the build's, so the lag cannot outlive a night. Readable changes land before 20:00 UTC and their pin before 01:00.

**Moving the pin.** Take the tag of a `starter-pack-*` release (each push that changes the pack publishes one). Download its `yakcc.registry.sqlite.br`, check it against `SHA256SUMS`, decompress it and check the result against `yakcc.registry.sqlite.sha256`. Put the tag, URL and both hashes in `packages/cli/src/seed-asset.ts`, in a pull request whose gate runs on it. In the same pull request, copy `bench/starter-pack/admitted.json` as it is at the release's commit to `bench/starter-pack/seeded.json` and record its sha256 as `seededSha256` beside the pin, and record the release's `READABLE_VERSION` (`packages/duc/src/readable-version.ts` at that commit, the version of its `seed_readable_texts` rows) as `readableVersion`. The gate's `seed-has-catalog` holds the installed seed to `seeded.json`, the pack it was built from, and refuses a `seeded.json` whose sha256 is not the pin's. `admitted.json` runs ahead of it from a pack change's merge until the pin moves, since a pack is published only from main. The nightly's `seeded-check.mjs --equal` fails while the two differ, so that lag cannot outlive a night (the steward, #1667 12-25 17:40). `bootstrap/expected-roots.json` is not touched: it is the manifest of yakcc's own shave, which `yakcc bootstrap --verify` checks, and no longer the seed's.