# Registry, discovery and the commons

Atoms are only useful if the next person or agent can find them. The **registry** stores atoms
and their graphs, indexes them for search, and exchanges them with other registries. A registry is
a single SQLite file; the **commons** is a registry everyone mirrors from and pushes to.

Related: [ATOMS.md](ATOMS.md), [GRAPH.md](GRAPH.md), [INTEGRATION.md](INTEGRATION.md) for how
agents call discovery.

## Three scopes

| Scope | Where | How it is filled |
|---|---|---|
| **Project** | `.yakcc/registry.sqlite` in a project | `yakcc init` seeds it; `yakcc shave` and agents add to it. |
| **Peer** | Any registry served over HTTP | `yakcc federation serve`; others `mirror` or `pull` from it. |
| **Commons** | `https://registry.yakcc.com` | A project in `global` mode, the default, sends new atoms to it; `yakcc federation mirror` copies from it on request. |

Discovery always runs against the local file, so a search works offline and costs no round trip.
The commons keeps local files populated.

## Storage

`@yakcc/registry` opens a SQLite database with the `sqlite-vec` extension:
`openRegistry(path, options)`. Schema version 39 (`SCHEMA_VERSION`); migrations run on open.

### Schema

| Table | Holds |
|---|---|
| `blocks` | One row per atom: `block_merkle_root`, `spec_hash`, canonical contract bytes, `impl_source`, evidence manifest, `level`, `canonical_ast_hash`, origin (`source_pkg`, `source_file`, `source_offset`), `kind` (local or foreign), `submitted_at`, and `graph_root`: the graph implementation the block root commits to, NULL for a block rooted on its text (DEC-DUC-GRAPH-ROOT-001). |
| `block_artifacts` | Evidence files, by block. |
| `contract_embeddings` | A `vec0` virtual table: `spec_hash` to a `FLOAT[384]` vector. |
| `block_foreign_refs` | Which foreign dependencies each atom uses. |
| `block_occurrences` | Every place an atom occurs in shaved source (package, file, offset, length). |
| `source_file_glue`, `source_file_state`, `workspace_plumbing` | What was not atomized in each file, and build plumbing, so a project can be reconstructed. |
| `duc_graphs` | Packed graphs, by identity. |
| `duc_implementations` | `(spec_hash, graph_root)`: which graph implements which contract. A directory shave's named root is an implementation of its own contract (named from its intent, with no conditions) and, when the block shaved for the definition states conditions, of that block's contract too: a later row, so a reader taking a root's first implementation takes the same one as before (DEC-FINDINGS-PHASE2-001 §1). `submitted_at`: NULL never offered, `0` queued, a time accepted, `-1` refused by the commons' checks or for its size and not offered again, `-2` refused only for the names its module record provides and offered once more, `-1` if refused again (schema 25, DEC-COMMONS-FEED-GRAPHS-001, #2306). |
| `duc_links` | `(graph_root, reason, symbol, module, target_spec)`: the edges of the atom graph. |
| `duc_signatures` | Structural signatures of graphs, for similarity search. |
| `duc_contracts`, `duc_annotations`, `duc_modules` | Contracts for graph atoms, reader annotations, and whole shaved modules: each module record names its statement atoms and maps its `require` specifiers to the package's modules, or another package's as Node resolves it (`yakcc shave <dir>`, DEC-SHAVE-MODULE-ATOMS-001). An ESM module's record also lists its imports in order (`{local, module, name}`), its `exports` (an `export default <expression>`, and an anonymous default function or class, export the binding its statement declares, `default`: `{default: "default"}`, #2128), its `exportStar` modules, and `requests`: every module it requests (imports, re-exports, side-effect imports) in the order it runs them, absent when one does not resolve (#1882). An import of another package resolves as Node's import does, by the package's export conditions for `import`, so a package shipping an ES build and a CommonJS one is read in the build the importer's Node loads; a `require` reads its `require` build (#2128). An import of a Node built-in is listed as the host's module, `{local, module: "node:<name>", name}`, and is not among `requests`. A TypeScript module's import that its compiler drops is not listed and not requested: a name no value reads, and a whole declaration when none of its names is read (`import type` always), by the package's `tsconfig` (`verbatimModuleSyntax` or `preserveValueImports` keep every value import; `importsNotUsedAsValues` `preserve` or `error` still runs the module), else by the compiled JavaScript the package ships for that one source (a module it requests runs), else by the compiler's default; the record's `importElision` lists what was dropped and on which basis, `tsconfig`, `compiled` or `assumed` (#2348). A module that is its one function (an ES module exporting one function, stored as one `function` statement) links a name it imports from another such module to that function's atom, not to itself (#2128); an import of a binding its module reassigns is left out, a hole. With `YAKCC_SPLIT_MODULES=1` (#1958; `collectClosure` keeps only the statements a root reaches and every one with an effect, docs/EMISSION.md), a module is stored as its top-level statements (an ES module's imports, re-exports and `export default <name>` are its record's, #2128; `export default <expression>` is a statement declaring `default`, #2348), each an atom with its `declares`, `reads` and `effect` (`none` or `some`; in an ES module, reading an import from a module not in a cycle with it, `new` of a class whose fields and constructor chain are pure, and a call of a function that only returns pure values are `none`, shown from the package's sources, DEC-SHAVE-ES-PURITY-001; a property set on a function the module declares, `f.k = v`, is a write to it, but `name`, `length`, `prototype`, `caller`, `arguments`; a lone `const|let|var f = <arrow or function expression>`, in any module, is stored as `const f = …; void 0;`, which lifts as the statement binding `f`, not as the function; in a CommonJS module, Babel's interop helper on a module whose exports can have no accessor, a loop filling the module's own literal tables, built-ins on literals and computed strings are `none`, the load-time purity rules of DEC-SHAVE-MODULE-ATOMS-001, #2128), and `runs` (modules it `require`s) and `writes` (the module's own objects, or `module.exports`, it sets). A CommonJS record may name `exportsAlias`: the binding its exports are, by Babel's trailer (`exports.default = o; module.exports = exports.default`), which emit slices to the keys read. `duc_modules.submitted_at` has a block's three states: NULL never offered, `0` queued, a time sent. |
| `duc_declarations` | A root's declared types, beside its contract and keyed by its spec hash (DEC-CONTRACT-DECLARATIONS-001, schema 37): the declared call signatures (one, or an overloaded root's overloads in order) and the type declarations they name. Stored only once checked against the stored contract (`declarationsRefusal`: types only, one signature per contract overload, each against its own, every name declared or TypeScript's own, the contract's arity and the contract's stated types); the first record stored is kept. Outside every identity. |
| `root_names` | The root catalog of each shaved package: named top-level definitions, their graph roots, closures and rendered names. An exported module-level value computed by an expression (zod's `z`, the namespace `index.cjs` builds) is an entry too, marked `value`: its graph is its module's atom, since its declaration alone is not the value (#1832). A definition its module exports under another name records that name, `exportedAs` in its record and "(exported as parse)" in its rendered name (`exports.parse = querystring`, #2348), as does a function set on its exported object (papaparse's `Papa.parse = CsvToJson`). A raised C, C++, Rust or Python unit is a package too: its functions nothing else in it calls, under the unit's file (DEC-CLI-SHAVE-RAISED-ROOTS-001). |
| `root_catalog_sends` | Per package, the commons state of its root catalog: `0` queued when a global project's shave replaced it, a time once sent (schema 26, DEC-COMMONS-FEED-CATALOGS-001). No row: never offered. |
| `behavior_fragments` | Per shaved package, each top-level function's outputs on fixed probe inputs and the package's code, for `yakcc_check_duplicates`. `emit-atom` stores one per atom too (`yakcc-atom/<root>`), its entries carrying the atom's root. |
| `duc_sloppy` | An implementation lifted from sloppy-mode source (CommonJS with no `"use strict"`) that does something whose meaning differs by mode, by (`spec_hash`, `graph_root`), with why (schema 35, #2348). Every emit is strict, so the emit refuses it with that reason. A row is never removed: the same graph stored again from strict source is refused too. It travels with the implementation over the commons wire (`sloppy`), and a receiver keeps it from any sender, since a mark only ever adds a refusal. Outside every identity. |
| `duc_module_claims` | The module record an implementation was accepted under, when it named one, by (`spec_hash`, `graph_root`) (schema 36, #2306): a root's or a callee's own graph, which is not its module's statement, claims that the names it reads free resolve in that record. A receiver keeps the claim it checked the graph under and serves it with the implementation (`module` on the commons wire), so a mirror recomputes check 5 on the same claim. The first claim stays. Outside every identity. See [DEC-DUC-TRUST-MODEL-001](decisions/DEC-DUC-TRUST-MODEL-001.md). |
| `shaved_sources` | Per shaved source file: package version, git commit, SHA-256 of the bytes as shaved, shave time and directory, and the package's licence as its `package.json` declares it (`licence`, schema 34, #2130 ask 3; null when it declares none or the row predates 34). |
| `package_notices` | Per shaved package (`pkg`, as `name@version`), what a copy of its code must carry (schema 39, #2960 row 6): the licence file's name (`file`: LICENSE, LICENCE or COPYING at the package root, any case) and its text (`text`, at most 20,000 characters), the copyright lines its licence and NOTICE files state (`copyright`, a JSON array, empty when they state none) and the author its `package.json` names (`author`), kept apart and never made into a copyright line. Written by every shave that records the package's source rows; copied by the seed's import beside them, a package the project shaved itself keeping its own. `yakcc_get_module` writes it into the fetched file's header and the project's `THIRD-PARTY-NOTICES.md`. Nothing is made up: none recorded is said as none recorded. Metadata, outside every identity; not yet on the commons wire, whose server stays at schema 38. |
| `superseded_roots` | Graph roots a re-shave replaced, with their successors. The old root stays addressable. |
| `equivalence_links` | Pairs of blocks run on the same inputs: `equivalent` or `near` (with counterexamples), the inputs, how many agreed, who ran them (#1342, schema 24), and how long each side took on those inputs when both were timed (`timing`, schema 28). Metadata, outside every root. `yakcc_check_duplicates` writes them when given the caller's stored root; `yakcc_find_modules` groups the roots linked equivalent and ranks each group by that timing, then size. |
| `findings`, `finding_subjects` | Findings (#1693, schema 32): each by its id (the hash of what is checked), with its record, the status its check gave (`reproduced` for a probe that gave its verdict) and what checked it; and the graph roots of its subject and probe, which `yakcc audit` looks findings up by. Added once, never changed. Metadata, outside every root. See [FINDINGS.md](FINDINGS.md#what-is-built). |
| `test_history` | Suites that ran against a block: `suite_id`, `passed`, `at`. Shave writes `mutation-gate` when an atom passed the mutation gate (not when the gate was skipped or did not run) and `conformance` when a raised function reproduced its original's differential vectors (`Registry.recordTestRun`, #1838). At most one row per block, suite and outcome. `selectBlocks` ranks on the passing count; `assemble`'s manifest calls a block with one `passing`. |
| `l2_verdicts` | What the SMT verifier decided of a block's contract conditions when shave stored it: `verdict` (`proven`, `not-proven`, `no-obligations`, `vacuous`), `record` (canonical `yakcc-l2-record/1` JSON: each obligation's outcome and query hash, encoder, solver, budgets) and its BLAKE3 (`Registry.recordL2Verdict`, `getL2Verdicts`, and `listL2Disproven` for the blocks with a disproven obligation; schema 29, #1421). Outside the block's identity. |
| `l2_root_verdicts` | What the SMT verifier decided of a named root against a contract it implements, run on the root's linked graph with the contracts of the roots it links assumed at their calls and their preconditions obligations there (DEC-FINDINGS-PHASE2-001 §1, schema 33): `graph_root`, `spec_hash`, `verdict`, `record`, `record_hash`, `at`, shaped as `l2_verdicts` (`Registry.recordL2RootVerdict`, `getL2RootVerdicts`, `listL2RootDisproven`). `yakcc shave <dir>` writes them for each root that links a callee with conditions. Outside every identity. |
| `improvements` | A root registered as an improvement of another (#1694, DEC-IMPROVEMENTS-001; [IMPROVEMENTS.md](IMPROVEMENTS.md)): `improves`, `by_root`, `kinds`, `claims`, `evidence`, `status`; `improvement_id` is BLAKE3 of the record's canonical JSON without status and time. Never deleted. `yakcc_check_duplicates` registers `performance` ones: an equivalent neighbor at most 0.8× the other's time on the same inputs, which adds no influence and reaches no capability the other does not (schema 30). |
| `specializations` | A stored root derived from another by binding parameters to literals and reducing (#2022, DEC-SPECIALIZE-001): `root`, `from_root`, `bindings` (canonical JSON of `{ <parameter index>: <literal> }`), `derived_by` (the reducer and its version), `evidence` (the differential check it passed). Outside every identity; a receiver re-derives `root` from the rest. Written by `yakcc specialize`. Never deleted (schema 31). |
| `strictness_edges` | Declared "stricter than" pairs between blocks, which `selectBlocks` ranks on. Nothing writes it; [IMPROVEMENTS.md](IMPROVEMENTS.md) replaces it (#1694). |
| `registry_meta` | The embedding model and dimension this file was built with. |
| `proof_bounties`, `proof_claims`, `stake_ledger`, `verifier_attestations`, `reputation_ledger`, `proof_retractions` | The proof market's state. See [VERIFICATION.md](VERIFICATION.md#the-proof-market). |

A registry is **monotonic**: atoms and graphs are added, never changed or deleted. A package shaved
again replaces its `root_names`, `behavior_fragments`, `shaved_sources` and `package_notices`, and, per file, its
`block_occurrences`, `source_file_glue` and `source_file_state`. `storeBlock` is idempotent
on the block root. Concurrent writers take a file lock (`acquireWriteLock`); readers do not block.

## Indexing

Each contract gets **one vector**, the embedding of its full canonical JSON, keyed by
`spec_hash`. All atoms sharing a contract share it. It is embedded when the first atom with that
contract is stored; storing another atom with it, or the same one again, does not run the model
(a shave repeats contracts and graphs: `@visulima/string` went from 1,015 s to 412 s, #1667
12-26). The same holds for a graph's signature in `duc_signatures`. `registry rebuild` empties the
vectors first, so it re-embeds every contract; a rebuild cut off midway leaves contracts with no
vector, and every open says so (``rebuild incomplete: N blocks have no vector; run `yakcc registry
rebuild` again``) until a rebuild completes.

| Provider | Selected by | Model | Notes |
|---|---|---|---|
| Local (default) | nothing | `Xenova/bge-small-en-v1.5`, 384 dimensions, via transformers.js | Downloaded once, then cached. An airgapped project loads it from the cache only. |
| OpenAI | `YAKCC_EMBEDDING_PROVIDER=openai` | `text-embedding-3-large` by default | Sends contract text to the provider; prints a disclosure. |
| Voyage | `YAKCC_EMBEDDING_PROVIDER=voyage` | `voyage-code-2` by default | Same. |
| OpenAI-compatible | `YAKCC_EMBEDDING_PROVIDER=openai-compatible` | You supply base URL, model, dimension | Same. |
| Offline | tests | A BLAKE3-derived vector | Deterministic; not for real search. |

`registry_meta` records which model built a file, and opening it with a different provider named
(`YAKCC_EMBEDDING_PROVIDER`) is an error that names the fix. After changing models, re-embed every
contract (ship-gate step `registry-rebuild`):

```bash
yakcc registry rebuild
```

Graphs are indexed a second way: `retrievalSignature` gives a structural signature stored in
`duc_signatures`, so code can be found by shape as well as by description.

> The embedding is an index, not a judgment. A near neighbor may differ in exactly the way that
> matters (an off-by-one, an error case). Selection after retrieval goes through the contract and
> the evidence.

## Discovery

### The query

`Registry.findCandidatesByQuery(card, options)` takes a query card (a short statement of
behavior, optionally with a signature and constraints) and runs five stages:

1. **Vector search**: nearest neighbors, fetching `max(5 × topK, 50)`.
2. **Structural match** on the signature, when one is given.
3. **Strictness filter**: verification level, purity, thread safety.
4. Reserved.
5. **Score and rank**: `score = 1 − d² / 4` where `d` is cosine distance; ties within 0.02 are
   broken by root so results are stable.

It returns ranked candidates and the near misses it filtered out.
`findCandidatesByIntent` is a simpler variant that can fuse vector search with BM25 keyword search
by reciprocal rank.

### Score bands

`@yakcc/discovery-search` (`assignScoreBand`, `deriveConfidenceTier`) turns scores into a decision
an agent can act on:

| Score | Band | What the agent should do |
|---|---|---|
| ≥ 0.85 | strong | Use the atom. |
| 0.70 to 0.85 | confident | Use it after reading its contract. |
| 0.50 to 0.70 | weak | Treat as a hint; narrow the query. |
| < 0.50 | poor | Split the need into smaller needs and search again. |

A result is **auto-accepted** when the top score is above 0.92, or above 0.85 with a gap of more
than 0.05 to the second candidate. Otherwise the caller gets a candidate list to choose from.
The registry, the hook's substitution and `yakcc_resolve` use this one rule (`autoAccepts` in
`@yakcc/discovery-search`, #1662).

### Three granularities

| Granularity | Find | Tool |
|---|---|---|
| **Atom** | One function that does a specific thing. | `yakcc query --atoms`, MCP `yakcc_resolve` |
| **Module** | A root whose closure covers a whole need ("validate email addresses"). | `yakcc query`, MCP `yakcc_find_modules`, `yakcc_get_module`; reads the root catalog `yakcc shave <dir>` records, and the one of yakcc's own packages that `yakcc init` seeds (#1871) |
| **Duplicate check** | Whether code about to be written or stored already exists, by behavior. | MCP `yakcc_check_duplicates`; reads the behavior fingerprints `yakcc shave <dir>` records |

The benchmarks say module-scale discovery is where reuse pays for itself and atom-scale
lookup of small helpers often costs more than writing them. See
[BENCHMARKS.md](BENCHMARKS.md#goal-2-cheaper-than-generating).

### From the command line

Search by meaning. `yakcc query` ranks the root catalog (packages' and your own named functions)
when the registry has one, and atoms when it has none; `--atoms` ranks atoms, with the scores the
[bands](#score-bands) are stated in:

```bash
yakcc query "validate an IBAN checksum" --top 5 --atoms
```

Search by structure from a contract file:

```bash
yakcc search my-contract.json
```

## Federation

Registries exchange atoms over plain HTTP JSON (`@yakcc/federation`). Nothing on the wire names an
author or an account, and a peer is identified only by its URL.

### Endpoints

Served by `serveRegistry` (`yakcc federation serve`):

| Method and path | Returns |
|---|---|
| `GET /schema-version` | `{ schemaVersion }` |
| `GET /v1/specs` | `{ specHashes }` |
| `GET /v1/spec/<specHash>` | `{ specHash, blockMerkleRoots }` |
| `GET /v1/block/<root>` | The atom as a wire triplet |
| `GET /v1/block/<root>/l2` | `{ verdicts }`: the block's L2 verdicts with their records; 404 when the block is absent |
| `GET /v1/blocks?limit&after` | `{ blocks, nextCursor }`, paginated |
| `GET /v1/roots[?pkg=]` | The root catalog of shaved packages, with trust levels |
| `GET /v1/roots/packages` | The packages the catalog holds; a mirror reads each with `?pkg=` (#2306) |
| `POST /v1/roots/submit` | Catalog entries for a package, `{ pkg, roots }`: added where absent, never replaced; answers `{ pkg, added, kept, unlinked }` |
| `GET /v1/behavior?pkg=` | A package's stored module files and behavior fingerprints, `{ pkg, version, entries, files }`, so a reader can run its roots on examples (#1885); 404 when none |
| `POST /v1/behavior/submit` | Part or all of a package's fragment, `{ pkg, entries, files }`: entries (by id) and files (by path) added where absent, never replaced; every path under `<pkg>/`; answers `{ pkg, added, kept }` |
| `GET /v1/search?q=[&limit=]` | Atoms whose contracts' words match the text (BM25, no embedding), best first, with trust levels |
| `POST /v1/blocks/submit` | Accepts one atom. Anonymous and size-capped. |
| `GET /v1/duc/…`, `POST /v1/duc/submit` | Graph implementations and submissions |

### Trust

Trust comes from recomputing, not from who sent it.

- **Atoms.** The receiver validates the manifest, recomputes the block root from the bytes it
  received, and rejects a mismatch (`IntegrityError`). A schema mismatch between peers is
  `SchemaVersionMismatchError`.
- **Graphs.** A graph submission passes nine checks in cost order before it is stored; see
  [VERIFICATION.md](VERIFICATION.md#what-a-registry-checks-before-it-accepts-an-atom).
- **Retrieval.** The checks leave a trust level on each received implementation: `claimed`,
  `conforming` (it reproduces its own evidence) or `corroborated` (it agrees with other stored
  implementations). `yakcc_find_modules`, `GET /v1/roots` and the hook's hand-over show the level
  and rank `corroborated` first and `claimed` last. A `claimed` candidate is labelled as a peer's
  word only. A description or evidence can be planted; the requester's own examples cannot, so
  the decision to reuse is still made by running them (DEC-V3-DISCOVERY-D4-001).

### Staleness

Content addressing guarantees an atom's bytes, not that its source is still the source.
`yakcc shave <dir>` records each file's SHA-256, the package version, the git commit and the
time. `yakcc stale` compares the recorded hashes with the files now on disk and lists changed or
removed files with the root catalog entries defined in them; it exits 2 when something is stale.
`--reshave` shaves those packages again; a root whose graph changes is recorded as superseded.
The seed `yakcc init` installs carries its packages' rows too, for the licence each package
declares, which `yakcc_get_module` and `yakcc_find_modules` show; they were shaved elsewhere, so
they are stored with no directory and `yakcc stale` leaves them out (#2634).

```bash
yakcc stale --registry .yakcc/registry.sqlite
yakcc stale --registry .yakcc/registry.sqlite --reshave
```

### Commands

Serve a registry:

```bash
yakcc federation serve --registry .yakcc/registry.sqlite --port 8787
```

Copy everything from a peer:

```bash
yakcc federation mirror --remote https://registry.example.com --registry .yakcc/registry.sqlite
```

Fetch one atom by root:

```bash
yakcc federation pull --remote https://registry.example.com --root <root> --registry .yakcc/registry.sqlite
```

## The commons

`https://registry.yakcc.com` is the default peer. The service behind it is hosted outside this
repository; it speaks the endpoints above.

A project's mode is set at `yakcc init` and stored in `.yakccrc.json`
([DEC-CLI-NETWORK-MODES-001](decisions/DEC-CLI-NETWORK-MODES-001.md)):

| Mode | Set by | Fetches | Sends |
|---|---|---|---|
| `global` | the default; `yakcc init --global`; `--peer <url>` | the seed, the embedding model; the commons when the agent's `yakcc_resolve` asks it | new atoms to the commons; hook telemetry |
| `local` | `yakcc init --local` | the seed, the embedding model | **nothing** |
| `airgapped` | `yakcc init --airgapped`; for one run, `YAKCC_AIRGAP=1` | **nothing** | **nothing** |

**What is sent, in `global` mode only:** each new atom stored by `shave`, `emit-atom`, `seed`,
`propose`, `bootstrap` or `compile-self` is POSTed to `/v1/blocks/submit`: its contract,
implementation and evidence. Its graph implementations and module records follow, when the command
closes the registry, to `/v1/duc/submit`, the commons' receiver checks
(DEC-COMMONS-FEED-GRAPHS-001). They go in the order of their links, so what an implementation links
to arrives with it or before it, and among those free to go the smallest first, so a large graph
that times out costs only itself, at the end (#2306); at most 64 to a request (the hosted commons takes 512 and checks
about four a second). A module record goes with every request that holds one of its statements,
since the commons provides a statement's `require`, `exports` and `module` only from the record
checked with it; a graph refused only for those names is offered once more by the next push, and
refused again, for good (#2306). What the commons lists as held already (`GET /v1/duc/impls`, or, from a
commons without that listing such as the hosted one, `GET /v1/duc/spec/<hash>` for each queued contract
it lists in `GET /v1/duc/specs`, eight at a time) is not sent again (#1667 12-24); a commons that answers busy is asked again, and one that stays busy leaves the rest queued. A
request its proxy gives up waiting for (504, 524), or not answered in 150 s, is not sent again whole:
it is split in two, between cycles of links, until what times out is one function or cycle, which
stays queued with what links to it while the rest is sent. Later requests are then cut to half the
size that timed out, in implementations and bytes, before they are sent, so the rest of a push
against a slow commons does not time out batch after batch. Each request answered is timed: one that
took over 30 s cuts the next to what the commons would check in 30 s at that rate, and a faster one
lets the next grow to twice its size, never past a size that timed out (#2306). After eight requests
in a row each answered in under 10 s, the cut a timeout set doubles, up to one below the size that
last timed out, so one slow function early in a push does not hold the rest to one graph a request.
The command's line says how many graphs went per request answered, the seconds per graph, and the
answer time by how many graphs a request held. Sixteen timeouts in a
row with nothing answered stop the push with the rest queued. A request the commons or its proxy
refuses as too large (413) is split the same way; one function or cycle that is still too large alone
is recorded refused (check `size`) and not offered again. An atom of a shave its links do not close (a fragment of a function
body, which `federation serve` does not offer either) is not sent: its function's whole atom is.
Then the root catalog of each package the command shaved, to `/v1/roots/submit`
(DEC-COMMONS-FEED-CATALOGS-001). The commons adds the entries it lacks and keeps those it holds, so
no one replaces another's catalog; an entry naming a graph the commons does not hold is stored with
none. After each catalog, the package's stored module files go to `/v1/behavior/submit`, in the
same way (#1885); a commons without the route does not hold the catalog back. A part of either the
commons refuses as too large (413) or whose proxy gives up waiting (504, 524) is sent in halves,
down to one entry or file; one still too large alone is left out and counted, not offered again
(#2306). A catalog or behavior send not answered in 150 seconds leaves the package queued for
`yakcc commons flush`. `init` says so once, and the first send from a project prints one
line naming the commons. Code atomized by the IDE hook stays local unless `.yakccrc.json` sets
`"hook": { "contribute": true }`; then each atom the hook stored is submitted, and nothing else of
the code (gate step `hook-contribute`). Whatever that setting says, the one pure function the agent
wrote for a lookup with examples it took no module from, if it reproduces every example, is sent at
the session's end with its `writtenInsteadOf` links (INTEGRATION.md, gate step `session-end-contribute`).
Such a function is refused, and nothing is sent for its lookup (counted as `refused`), if any string
literal in the text to be sent looks like a credential (`credentialShaped` in
`packages/mcp-registry/src/written-fits.ts`; the steward, #2902 16:26 UTC 12-31):
- it contains a well-known key or token prefix: `sk-`, `ghp_`, `gho_`, `ghu_`, `ghs_`, `github_pat_`,
  `AKIA`, `ASIA`, a Slack `xoxb-`-style prefix, or `-----BEGIN`;
- or it has a JWT shape (`eyJ…` and two more dot-separated base64url parts);
- or it has a run of 32 or more characters from `A-Z a-z 0-9 + / = _ -` holding both a letter and a
  digit, unless no character in the run repeats. A run with no repeat is an alphabet table (base64's,
  base32's), which lists each symbol once; a random key of that length all but always repeats one.
The MCP server asks the commons a question (the text of the
need) only in `global` mode too.

**The queue.** A command waits up to 15 seconds for its sends to be answered before it exits. A
send that is not confirmed leaves the atom queued, and the command says so once.

```bash
yakcc commons status
```

```bash
yakcc commons flush
```

`status` prints the mode; the queued atoms, graph implementations, module records and package
catalogs; and how many graphs the commons refused and will not be offered again. `flush` sends
atoms, then graphs and module records, then catalogs. Only atoms whose send was
started in `global` mode are ever queued: one stored while the project was `local` or `airgapped`
was never offered, and changing the mode later does not send it.

A graph the commons refuses only for what it lacks, not for the graph, is not recorded as refused:
closure refused because it holds no implementation of a contract the graph links to, or because it
does not know the graph's base set. The graph stays queued, and the next push offers it again; by
then its dependency may have been accepted. A graph's root commits to its links' contracts, not to
their implementations, so a fix to the dependency does not give the dependent a new root, and a
recorded refusal would keep it out for good. The flush prints these as `waiting`.

`YAKCC_COMMONS_PUSH_MINUTES` bounds how long a command and `flush` spend sending graphs. Past it, no
batch is started and the rest stays queued; `0` sends none at close. `flush --sent-from <registry>`
first marks what another registry of the same corpus records the commons accepted, so it is not sent
again. The nightly bootstrap starts its registry empty each run, so it defers every graph to its
flush step and passes the previous run's published registry: only what is new, was never answered,
or was refused is offered (#1886). A refusal is not copied: the commons may since hold what the graph
lacked, or run newer checks, and offering the night's refusals again costs a few batches.

**Turning it off:** `yakcc init --local`, `"mode": "local"` in `.yakccrc.json`, `YAKCC_LOCAL=1`
(sends nothing, for a script with no project file), or `YAKCC_AIRGAP=1` (alias
`YAKCC_AIRGAPPED=1`), which is airgapped for every command whatever the project says. An
environment variable only restricts: none makes a project send. A
`.yakccrc.json` that cannot be read, or names a mode that is not one of the three, is treated as
`local`.

**Pointing elsewhere:** `YAKCC_COMMONS_URL` sets the commons a project sends to (for a team
registry; `init --peer <url>` mirrors from one); `YAKCC_REGISTRY_URL` sets the registry the MCP server reads from.

Anything sent is public-domain atom content under [LICENSE-ATOMS](../LICENSE-ATOMS). Do not shave
code you are not free to publish in a `global` project.

## Interfaces

| Need | Use | Package |
|---|---|---|
| Open a registry | `openRegistry(path, options)`, `openRegistrySnapshot` | `@yakcc/registry` |
| Store and fetch | `Registry.storeBlock`, `getBlock`, `selectBlocks`, `findByCanonicalAstHash` | `@yakcc/registry` |
| Test history, L2 verdicts, improvements, specializations | `Registry.recordTestRun`, `getProvenance`, `recordL2Verdict`, `getL2Verdicts`, `listL2Disproven`, `storeImprovement`, `listImprovementsOf`, `improvementFromEquivalence`, `storeSpecialization`, `getSpecialization`, `listSpecializationsOf` | `@yakcc/registry` |
| Search | `Registry.findCandidatesByQuery`, `findCandidatesByIntent`, `bm25Search`, `structuralMatch` | `@yakcc/registry` |
| Graph storage | `Registry.storeDucImplementation`, `getDucModule`, `findDucGraphsBySignature` | `@yakcc/registry` |
| Export a manifest of roots | `Registry.exportManifest` | `@yakcc/registry` |
| Embedding providers | `createLocalEmbeddingProvider`, `resolveEmbeddingProviderFromEnv`, `generateEmbedding` | `@yakcc/contracts` |
| Scoring that runs in a browser | `rankCandidates`, `assignScoreBand`, `deriveConfidenceTier`, `searchModules` | `@yakcc/discovery-search` |
| Serve, mirror, pull, push | `serveRegistry`, `mirrorRegistry`, `pullBlock`, `pullSpec`, `createCommonsSubmitter`, `pushDuc`, `pushRoots` | `@yakcc/federation` |
| Wire format | `serializeWireBlockTriplet`, `deserializeWireBlockTriplet` | `@yakcc/federation` |
| Graph exchange | `createDucClient`, `mirrorDuc`, `receiveDucSubmission`, `checkSharedSubmission` | `@yakcc/federation` |
