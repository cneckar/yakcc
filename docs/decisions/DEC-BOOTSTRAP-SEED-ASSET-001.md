# DEC-BOOTSTRAP-SEED-ASSET-001: `yakcc init` seeds from a pinned release asset

**Status:** Accepted. Decided by lane:core on #1656 on 2026-12-03 (P0 per #1667).
**Issues:** https://github.com/cneckar/yakcc/issues/1656 (bootstrap on the locked format), #1291 (the regenerated registry), #1361 (self-rebuild)
**Supersedes:** the corpus-resolution part of DEC-CLI-SEED-YAKCC-001 (the committed `bootstrap/yakcc.registry.sqlite`, WI-850)
**Code:** `packages/cli/src/seed-asset.ts`, `packages/cli/src/commands/seed-yakcc.ts`, `.github/workflows/bootstrap-accumulate.yml`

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
- **A first-time download:** the first `yakcc init` on a machine downloads about 140 MB (the Brotli asset; 533 MB once decompressed into the cache), once per pinned version, and imports it in about a minute and a half.
- **Airgapped installs:** they have to carry the file.
- **Builds without a pin:** the asset has to exist before a build can pin it. A build with no pin has no download source, so its seed is absent unless a file is passed.

## The pin
`SEED_ASSET` pins `bootstrap-registry-2026-12-13-49077857797`, published by that day's `bootstrap-accumulate` run (501 files shaved, none failed, 32,745 atoms, 2 refused by a gate). It is the first seed at graph format version 7 (#2006, #2026: the code after an early-returning `if` lifted once), with root names at `NAMES_VERSION` 5 (#2024: chained exports and the closures of values made by a call): 2,669 named roots of yakcc's own packages, every one with a graph, and 500 modules stored whole. `bootstrap/expected-roots.json` is that registry's own manifest, exported with `exportManifest()`: 25,033 blocks keyed by their graph roots. Every one is new: a graph root commits to its format version, so a format change renews every root. It is not the release's `expected-roots.json`, which is the additive one. The registry holds 28,574 graph implementations and 41,901 links, at graph format version 7 and registry schema 32.

The previous pin was `bootstrap-registry-2026-12-09-48246075841`, at graph format version 4 with the first root catalog (2,188 roots, 22,663 blocks).

**Moving the pin.** Download the release's `yakcc.registry.sqlite.br`, check it against `SHA256SUMS`, decompress it and check the result against `yakcc.registry.sqlite.sha256`. Put the tag, URL and both hashes in `packages/cli/src/seed-asset.ts`. Write the registry's `exportManifest()` to `bootstrap/expected-roots.json` as `yakcc bootstrap` writes it (`JSON.stringify(manifest, null, 2)` and a newline). Exported from the registry already pinned, that file is byte-identical to the committed one, which is the check that the export is right.
