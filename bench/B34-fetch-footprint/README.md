# B34: what a fetch writes against installing the package (cneckar/yakcc#2876 item 5)

The claim: **what you get is the function, not the dependency tree.** For every pinned starter root, this compares the module text a fetch writes into your file with what you would install to call the same function from npm. It makes no model call.

The measure and its bars were posted on [#2876](https://github.com/cneckar/yakcc/issues/2876) before the first run, and the steward accepted them as written (#1667, 12-31 15:01).

## What is measured, for each root

- **What a fetch writes:** the module text `yakcc_get_module` writes, `loadBundle(entry, "ts")` from the registry a fresh install has, made by B25's `make-registry` from the pinned seed.
  - Measured: files (1), bytes, lines, imports, and functions.
- **Installing the package:** `npm install <package@version> --ignore-scripts` in an empty directory.
  - Measured: files, bytes, and the packages under `node_modules` (the package and its transitive dependencies).
- **The root alone, tree-shaken:** esbuild bundles `export { <name> } from "<the root's file>"` (ESM, unminified, platform node), or `default as <name>` where the file exports the function only as its default.
  - Measured: bytes, lines, functions, and the file's format.
  - esbuild cannot tree-shake CommonJS, so for a `cjs` root this is its whole module closure. The results split the two formats.

**How it counts:**
- **Functions:** every function-like node (declaration, expression, arrow, method, constructor, accessor), counted with TypeScript's parser.
- **Lines:** newline-separated lines, blank ones included.

## Bars

| bar | value |
|---|---|
| 1. imports in what a fetch writes, for every root | 0 |
| 2. bytes a fetch writes against bytes `npm install` writes, for every root | below, every root; a miss is listed by name |

**Reported, not bars:**
- fetch against the root alone, tree-shaken (bytes, lines, functions): the median ratio and the worst five, overall and by format;
- the packages `npm install` brings in: median and maximum.

## Result

Measured on 12-31 over the 252 roots of `starter-pack-2026-12-31-8037506a9653`, on main with that pin (`results.json`, with the pin and commit in `meta`). All 252 were measured on every side.

| bar | value | result |
|---|---|---|
| 1. imports in what a fetch writes | 0, every root | **met**: 0 on all 252 |
| 2. fetch bytes below `npm install` bytes | every root | **met**: all 252 |

**What a fetch writes against installing the package** (medians over the 252):

| | a fetch writes | `npm install` writes |
|---|---:|---:|
| files | 1 | 25 |
| bytes | 938 | 88,366 |
| packages | 0 | 1 (at most 6) |

The median fetch is **1.4%** of the bytes its package installs.

**Against the root alone, tree-shaken** (reported, not a bar). This is the hard comparison, and on ES modules the fetch is larger:

| the root's file | roots | fetch / bundle, bytes (median) |
|---|---:|---:|
| ES module (tree-shaken to the root) | 125 | **1.13** |
| CommonJS (esbuild keeps the whole module) | 127 | 0.17 |
| all | 252 | 0.66 (lines 0.63, functions 0.66) |

- **The fetch is bigger than the bundle on 86 of the 252 roots.**
- **The worst five, by bytes:**
  - `@remix-run/route-pattern`'s `serializePort`: 1,357 against 211 (6.4×);
  - its `serializeProtocol`: 6.1×;
  - `exponential-backoff`'s `getSanitizedOptions`: 4.6×;
  - `serializeSearch`: 3.2×;
  - `glob-to-regex.js`'s `toRegex`: 36,303 against 15,021 (2.4×).
- **Why it is larger, in the worst case:** a fetch is strict TypeScript, so it carries the declarations of the types its signature uses, doc comments included, and the published JavaScript carries none. `serializePort` is a three-line function (`return pattern.port ?? ""`) after about 28 lines declaring `RoutePatternParts` and the types it names. The other rows are not diagnosed one by one here.
- **What the comparison is not:** a bundler only reaches the CommonJS figure if the package is ES modules and the caller's build tree-shakes. The 0.17 is what a CommonJS package costs a caller as published.

## Running it

```
pnpm --dir bench/B34-fetch-footprint install
node bench/B25-held-out-lift/harness/make-registry.mjs --seed-file <the pinned yakcc.registry.sqlite.br, sums checked> --out bench/B34-fetch-footprint/.cache
node bench/B34-fetch-footprint/run.mjs
```

`run.mjs` writes `results.json` and exits 1 if either bar fails. Installs are cached under `.cache/work`; `--only <package>` runs one package.
