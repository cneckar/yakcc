# Integrating with agents and IDEs

The second part of yakcc puts discovery inside the act of writing software: before a coding agent
generates a function, it looks for one; when it does write something new, it writes an atom and
contributes it. The aim is that this takes no change to how the developer works.

Related: [REGISTRY.md](REGISTRY.md) for what discovery searches, [ATOMS.md](ATOMS.md) for what an
agent writes back, [INTERFACES.md](INTERFACES.md) for the full reference.

## The pieces

| Piece | What it is | State |
|---|---|---|
| **MCP server** | `yakcc mcp`, a stdio server giving an agent tools to search, fetch, compose and submit atoms. | Works. This is the main integration surface. |
| **System prompt** | [`system-prompts/yakcc-discovery.md`](system-prompts/yakcc-discovery.md): tells the model when to search (route by size), how to pick, and how to decide by running. How to write a picked atom into a project, and how to emit a new one, is in [`system-prompts/yakcc-emission.md`](system-prompts/yakcc-emission.md); the model fetches it with `yakcc_emission_guide` when it needs it (#1705). | Works. |
| **IDE hook** | `yakcc hook-intercept`, run by the IDE before each file edit, and `yakcc hook-prompt`, run on each request. | Before an edit, it hands the model matching atoms to pick from, or advice to search. On each request, it shows the modules the registry has for it (Claude Code). It never blocks or rewrites anything. |
| **Project setup** | `yakcc init` wires all of the above into a project. | Works for Claude Code; partial for others. See [IDE support](#ide-support). |

## The loop an agent follows

The system prompt (DEC-V3-DISCOVERY-D4-001 revision 2,
[decision](decisions/DEC-V3-DISCOVERY-D4-001.md)) asks the model to do this, from the B11–B14
measurements:

1. **Route by size.** Code it can write correctly in about 15 lines or fewer, it writes at once and
   calls no tool: finding a helper that size costs more than writing it.
2. **Search at module size.** Otherwise it names the capability in one or two sentences and calls
   `yakcc_find_modules { need, examples }`, with example calls from the task.
3. **Pick one, or NONE.** It answers `PICK <n>` or `NONE` before writing. It never widens a query
   to force a match.
4. **Decide by running, not by score.** With two or more examples, every candidate runs on them in
   a sandbox and the result names the one to reuse, if exactly one reproduces them all. A
   retrieval score never decides.
5. **Compose.** Use what it picked:
   - **By reference** (when `.yakcc/manifest.json` exists): call `yakcc_reference`, write only an
     import line, and let `yakcc build` materialize the atom into `.yakcc/atoms/`.
   - **Inline**: call `yakcc_compile` and write the source it returns.
6. **Contribute.** For whatever had to be written new, write it as an
   [atom](ATOMS.md#writing-an-atom-by-hand-or-by-model) (contract, strict-subset implementation,
   property tests) and store it with `yakcc emit-atom` or `yakcc_submit_atom`.

For a single function no module covers, `yakcc_resolve` searches atoms; its `confidence_tier`
orders candidates, and the model reuses one only if its contract states exactly the need.

## The MCP server

Run it with `yakcc mcp` (stdio transport). The server is the package `@yakcc/mcp-registry`,
bundled into the CLI, so installing `@yakcc/cli` is enough. `yakcc init` registers it in a project's
`.mcp.json` as `npx -y --prefer-offline @yakcc/cli@<version> mcp`.

| Tool | Input | Does | Reads |
|---|---|---|---|
| `yakcc_resolve` | `{ intent: { title, description? }, limit?, proof_requirement? }` | Finds atoms for a function-sized need. Returns `confidence_tier` (`auto_accept`, `candidate_list`, `no_candidates`), which orders candidates and does not decide, and the candidates. | Local registry, then the commons' `GET /v1/search` when not air-gapped |
| `yakcc_compile` | `{ atom_id }` (8-character prefix or full root) | Returns the atom's write-ready source. | Local |
| `yakcc_reference` | `{ atom_id, project_root? }` | Adds the atom to `.yakcc/manifest.json` and returns the import line to write. | Local |
| `yakcc_find_modules` | `{ need, k?, examples? }` or `{ spec, k? }` | Finds module-scale roots for a described need. With `examples`, runs each candidate on them in a sandbox and returns a `decision` (`reuse`, `ambiguous`, `none`, `unverified`). A need-spec (`spec`: need, examples, postconditions, effects; DEC-NEED-SPEC-001, #1854) recalls 40 candidates, runs each on the examples and postconditions, skips those whose host APIs the spec rules out, tries boundary adapters (UTF-8 in, array or hex out) and names the one used, and decides the inner module when the others wrap it. Builds of one definition (a package's `cjs`, `esm` and browser copies) are one candidate, whose `otherBuilds` lists the rest with what each says of host APIs (#1806). | The local registry's root catalog, else a peer's `GET /v1/roots`; `YAKCC_MODULE_INDEX` overrides |
| `yakcc_get_module` | `{ id, full?, into? }` | Returns the module's root definition and the ids it depends on. `full: true` returns a `bundle` built from the registry's stored files: the module and every file it requires, with no imports (else every definition). `into` appends that bundle to a project file (#1822). **The server writes that file itself, so the user's own Write/Edit hooks (a source-write policy, a formatter, a secret scanner) never see the write.** Where they must, leave `into` out and write the returned `bundle` with the agent's own Write tool, which the hooks do see (cneckar/yakcc#2960 row 3; a project setting that turns `into` off is planned for 0.10.0). The bundle is headed by its package's notice, `// From <package>@<version>, licence <SPDX id>; its notice is in THIRD-PARTY-NOTICES.md.` and each copyright line recorded at its shave (or that none was recorded); with `into`, the package's licence text and copyright lines go into `THIRD-PARTY-NOTICES.md` at the project root, between yakcc's marker comments, once per package. Commit that file with the project: it ships where `.yakcc/` does not. Without `into`, the answer carries the entry (`notice`) to add there (#2960 row 6). | The registry's root catalog; `YAKCC_MODULE_INDEX` overrides |
| `yakcc_emission_guide` | `{}` | How to write a picked atom into a project (`yakcc_reference` or `yakcc_compile`) and how to emit a new atom triplet: [`system-prompts/yakcc-emission.md`](system-prompts/yakcc-emission.md). | Built in |
| `yakcc_check_duplicates` | `{ code, paramTypes, … }` | Says whether equivalent code already exists, by running it against the stored functions' recorded behavior. Given `root` (yours, once stored), records each equivalent or near neighbor as an equivalence link, with its timing where both were timed. | Behavior fingerprints that `yakcc shave` stores in the local registry; `YAKCC_BEHAVIOR_INDEX` overrides |
| `yakcc_search_atoms` | `{ limit, cursor }` | Lists atoms. | Remote registry |
| `yakcc_get_atom`, `yakcc_get_spec`, `yakcc_list_specs`, `yakcc_get_provenance` | ids | Fetch an atom, a contract, the contract list, or where an atom came from. | Remote |
| `yakcc_submit_atom` | `{ block }` | Submits a new atom. | Remote |
| `yakcc_request_shave`, `yakcc_get_shave_status` | a package coordinate; a job id | Ask the registry to shave a package; poll the job. | Remote |

"Local" is `YAKCC_REGISTRY_PATH` or `./.yakcc/registry.sqlite`. "Remote" is `YAKCC_REGISTRY_URL`,
default `https://registry.yakcc.com`; `YAKCC_AIRGAPPED=1` disables remote calls.

`proof_requirement` on `yakcc_resolve` is `"required"`, `"preferred"` (default) or `"ignored"`. It
is accepted and scored, but no atom carries an accepted proof yet, so today it changes nothing.
See [VERIFICATION.md](VERIFICATION.md).

To register the server by hand in any MCP client:

```json
{
  "mcpServers": {
    "yakcc": { "command": "npx", "args": ["-y", "@yakcc/cli", "mcp"] }
  }
}
```

## The IDE hook

`yakcc hooks claude-code install` (and `init`) adds three entries to `.claude/settings.json`:

- a `PreToolUse` entry that runs `yakcc hook-intercept` before every `Edit`, `Write` and
  `MultiEdit`;
- a `UserPromptSubmit` entry that runs `yakcc hook-prompt` on each request (see
  [Module candidates for each request](#module-candidates-for-each-request));
- a `SessionEnd` entry that runs `yakcc hook-end` when the session ends.

Each is written as `node .yakcc/hook.mjs hook-… || npx -y --prefer-offline @yakcc/cli@<version> hook-…`, with the
version that ran `init`. `.yakcc/hook.mjs` is a launcher `init` writes and you commit: it runs the
project's installed `@yakcc/cli` when that is the pinned version, in the same Node process, and
otherwise `npx -y --prefer-offline @yakcc/cli@<version>`. The IDE runs a hook in a shell with your `PATH`, where a
bare `yakcc` is found only after a global install. When the agent's working directory is not the
project's root, `node` does not find the launcher and the part after `||` runs npx directly; a hook
always exits 0, so it never runs twice.

Why a launcher: `npx` costs about 0.2 s a hook call on Linux and macOS and 0.7 s on Windows, and the
edit hook runs once per file write (the smoke's table, #1667 12-23). The MCP entry, started once a
session, stays `npx -y --prefer-offline @yakcc/cli@<version> mcp`.

Why `--prefer-offline`: the version is pinned and a published version never changes, so npx runs it
from npm's cache without asking the registry. With no network, plain `npx -y` retried the registry
for about 70 s before using the same cache, longer than an agent waits for a hook or an MCP server
to start. `init`, while online, runs `npx -y @yakcc/cli@<version> --version` once (unless the project
has that version installed), so npm's cache knows the pinned version. The ship gate's
`model-one-cache` step runs both commands as written with nothing reachable.

For a hook the launcher runs the package's hook-only entry, `dist/hook.js`: the same hook commands
as the full CLI, built to load only what a hook runs, and `ts-morph` only when a hook parses code.
The full CLI is one 24 MB bundle, which took 0.8 s to load on Linux and 1.3 s on Windows; the hook
entry starts in about 0.05 s on Linux, and the smoke holds a warm start to 0.25 s on Linux and
macOS and 0.5 s on Windows. Node's compile cache for it is kept in `.yakcc/compile-cache/`, which
ignores itself in git; delete it at any time. The ship gate's `hook-entry-identical` step checks
that both entries give byte-identical output for the same payloads.

Everything is pinned, so every teammate runs the same version and a new publish changes nothing
until someone runs a newer `init`, which rewrites the pin and the launcher. An earlier version's
commands are rewritten the same way. `uninstall` removes the launcher and the compile cache with
the last IDE's hooks.

Before it reports success, `init` runs each command it wrote once through your shell and says
`Hooks verified`, or names the one that did not run and why; when only the npx part ran, it says the
launcher did not ([troubleshooting](TROUBLESHOOTING.md#init-says-a-hook-did-not-run)).

Each call has two halves (DEC-HOOK-ADVICE-001, #1654).

### Module candidates for each request

A model left to decide when to search writes standard-defined code itself, such as hashes, date
parsing and version ranges. It gets that code wrong or long. In B16 phase 2 the routed small model
passed 0.75 of the hard tasks; made to search, it passed 0.93.

So the system does the search, for every request, without waiting to be asked
(DEC-HOOK-PROMPT-CONTEXT-001, #1705). `yakcc hook-prompt` works like this:

1. It reads the request.
2. It runs `yakcc_find_modules` on the request over the project registry's module catalog.
3. It passes the top three candidates to the model as `additionalContext`. The model fetches one
   with `yakcc_get_module`, or writes the code.

What it skips, and how fast it is:

- No score threshold is applied, because retrieval scores do not separate right from wrong. The
  model's pick does: B13 measured it right 95% of the time.
- Requests of fewer than six words get no search.

The catalog's index is cached in `module-index.cache.json` next to the registry
(DEC-MCP-PROMPT-SEARCH-001):

- The cache's key is the catalog's contents, so a `yakcc shave` that changes the catalog
  invalidates it.
- A request that finds no cache gets nothing. The build starts in the background instead. You can
  also build it yourself with `yakcc hook-prompt --build`.
- With a cache, a request waits under a second. The cap is 5 s; past it, the hook adds nothing.

### What happens before each edit

**In the foreground, within a 500 ms cap**, it advises the model:

1. Reads the code the agent is about to write. Code of 15 lines or fewer is written, not looked up
   (DEC-V3-DISCOVERY-D4-001): the hook says nothing about it.
2. Describes the code's first function by its name's words and its signature
   (DEC-HOOK-CODE-INTENT-001), and looks that up lexically in the project registry. The lookup
   loads no embedding model: a cold one takes over a second.
3. If atoms match, it names up to three and asks the model to answer `PICK <n>` or `NONE`, with how
   to use a pick. If none matches and the session has made no `yakcc_find_modules` or
   `yakcc_resolve` call, it advises searching first, once per session.
4. Delivers that as `hookSpecificOutput.additionalContext` on Claude Code's `PreToolUse`. It sets
   no permission decision: the edit is never blocked or rewritten. On a timeout it says nothing.

**The reuse gate** (DEC-HOOK-REUSE-GATE-001) is the one case where the foreground does deny a
write. After the prompt hook showed modules for a request, a write of code (a `.js`/`.ts`-family
file) is denied until the agent has looked: a `yakcc_lookup` with examples, a `yakcc_get_module`,
or a search by need-spec. A request is denied at most twice (`REUSE_GATE_MAX_DENIALS`); after
that its writes go through. What it covers, as it is today:

- **No cards far from the request** (#2957, DEC-MCP-PROMPT-CARD-FLOOR-001). A module is shown
  with a request only when its cosine to the request is at least 0.62, a floor chosen by replay
  of held-out sets 1 to 7 (`bench/B37-card-floor`): no fit task lost its own module's card, and
  requests in domains the pack does not cover (a CLI chess game, a React to-do app, a Discord
  bot) are shown nothing. With no cards there is no gate, so such a session pays nothing.
  Gate step `prompt-cards-uncovered`.
- **Whichever agent acts** (#2957, DEC-HOOK-SESSION-EVENTS-001). The gate decides from the
  session's events, not from transcript text: the prompt hook records the cards it showed, the MCP
  server records each `yakcc_lookup`, `yakcc_find_modules` and `yakcc_get_module`, and the edit hook
  records each denial, all in `~/.yakcc/sessions/<session id>.events.jsonl` (`YAKCC_SESSIONS_DIR`).
  Claude Code gives the hooks `session_id` and stdio MCP servers `CLAUDE_CODE_SESSION_ID`, the same
  id for the main agent and every subagent, so a lookup a subagent makes releases its own write,
  and the limit of two denials holds whoever writes. Denials are the gate's own events, so text
  that merely quotes its words does not count. The transcripts (the main one, and a subagent's own
  at `<session dir>/<session id>/subagents/agent-<agent_id>.jsonl`) are read only for a
  `yakcc: NONE` the model said in its reply. A turn Claude Code starts on its own, such as a
  background subagent's report (`<task-notification>`) or another session's message, is shown no
  modules and starts no new gate. A session begun before this version, with no events, is judged
  from its transcript as before. Gate step `reuse-gate-subagent`.
- **Contribution reads the same events.** In a `global` project the edit hook also records each
  code write it lets through; at the session's end a lookup that answered `none` (or showed
  candidates and none was fetched) is paired with the writes after it by any agent of the session,
  under the rules above. Gate step `session-end-contribute-subagent`.
- **Code written through the shell is not covered.** The hook is installed on `Edit`, `Write` and
  `MultiEdit` only. A file made by a `Bash` command (`cat > src/x.ts`, a generator, `cp`) is not
  seen by the gate, nor advised, nor counted. Whether to cover it is open for 0.10.0.
- **Other files are not covered:** the gate applies to code files only, so package files,
  configuration and documentation are never held.

**In the background**, a detached `yakcc hook-intercept --background` runs the full substrate on
the same payload, where the embedding model has time to load:

1. Queries the registry by embedding, with the code's description as the intent.
2. Applies the [enforcement layers](#enforcement-layers). Layers 4 and 5 keep their state per
   session in `~/.yakcc/sessions/<id>.json` (DEC-HOOK-SESSION-STATE-001), so they see the
   session's earlier calls.
3. If nothing matched, atomizes exported functions of three or more statements into the **local**
   registry. With `"hook": { "contribute": true }` in `.yakccrc.json`, in global mode, each atom
   it stored is also submitted to the commons (`POST /v1/blocks/submit`), as `yakcc shave` submits
   atoms; the hook sends no graph and no catalog. This is off by default: an agent's code goes
   public only by the user's choice, and with it off the hook sends none of the code (telemetry,
   when on, carries hashes and counts, not code). Gate step `hook-contribute`.
4. Appends one telemetry record.

At the session's end (`hook-end`, the SessionEnd hook), in a `global` project that `init` set up,
one function per lookup may be sent to the commons as written instead of the lookup's candidates
(the steward, #1667 16:00 UTC 12-31). Only a lookup whose examples each state a result (`returns`, or
`throws: true`) and that the session took no module from (it answered `none`, or showed candidates
and none was fetched) opens a window; a fetch, or the next lookup, closes it. Of the code writes in
the window, the first top-level function that reproduces every one of those examples, run in the
lookup's own sandbox, and is pure is taken: not async, reading nothing outside itself but a fixed
list of pure globals (no `Math.random`, no `Date`, no I/O) and pure top-level helpers of the same
write, and changing nothing outside itself. It is stored as an atom (that function and the helpers
it calls, nothing else of the file) and sent with its `written_instead_of` links, one to each
candidate the lookup showed (DEC-REGISTRY-WRITTEN-INSTEAD-OF-001). A link is `verified` where both
functions were run on the lookup's examples and answered differently, `unverified` otherwise, with
why. Nothing else the session wrote is sent, whatever `hook.contribute` says. It runs in a detached
`hook-end --contribute`, so the session's end does not wait, and records only counts
(`contributed`). `local` and `airgapped` projects send nothing. The links ride in the atom's
`POST /v1/blocks/submit` as an optional `writtenInsteadOf` field, which the commons stores as
`unverified` until it runs both itself; a commons that refuses the field is sent the atom without
it. Gate step `session-end-contribute`.

### Enforcement layers

The hook library (`@yakcc/hooks-base`) checks each interaction against five layers that catch an
agent drifting away from discovery. Defaults are in `enforcement-config.ts`; override them in
`.yakcc/enforcement.json` (or the file named by `YAKCC_ENFORCEMENT_CONFIG_PATH`), or by environment
variable.

| Layer | Catches | Defaults | Disable with |
|---|---|---|---|
| 1 Intent specificity | A query too vague or too long to match anything | 4 to 20 words | `YAKCC_HOOK_DISABLE_INTENT_GATE` |
| 2 Result-set size | A query so broad it matches everything | at most 3 confident (≥ 0.70), 10 overall | `YAKCC_HOOK_DISABLE_RESULT_SET_GATE` |
| 3 Atom-size ratio | Substituting a large atom for a small need | ratio 10, floor 20 | `YAKCC_HOOK_DISABLE_ATOM_SIZE_GATE` |
| 4 Descent tracker | Writing code without having narrowed the search first | minimum depth 2 | `YAKCC_HOOK_DISABLE_DESCENT_TRACKING` |
| 5 Drift detector | A session's discovery quality decaying over time | window of 20 events | `YAKCC_HOOK_DISABLE_DRIFT_DETECTION` |

Layers 4 and 5 keep their state in process memory. Because each hook call is a new process, they
do not accumulate across calls on the CLI path yet.

### Telemetry

Every hook call appends one JSON line to `~/.yakcc/telemetry/<session>.jsonl` (or
`YAKCC_TELEMETRY_DIR`).

| Field | Meaning |
|---|---|
| `t`, `toolName`, `latencyMs` | When, which tool, how long |
| `intentHash` | BLAKE3 of the query text. The text itself is not recorded. |
| `candidateCount`, `topScore`, `top1Gap` | What discovery returned |
| `outcome` | `registry-hit`, `synthesis-required`, `passthrough`, `atomized`, `intent-too-broad`, `result-set-too-large`, `atom-size-too-large`, `descent-bypass-warning`, `drift-alert`, and the shave-on-miss outcomes |
| `substituted`, `substitutedAtomHash`, `atomsCreated`, `candidateAtomHashes` | What was used or created (hash prefixes) |

**In a `global` project these events are also sent** in batches to
`https://metrics.yakcc.com/v1/telemetry/ingest`. They contain hashes, scores and counts, never
source or prompt text. A `local` or `airgapped` project sends none
([the modes](REGISTRY.md#the-commons)). To keep them local in a `global` project:

```bash
export YAKCC_TELEMETRY_DISABLED=1
```

or point `YAKCC_TELEMETRY_ENDPOINT` at `off`, a `file://` path, or your own collector (`https://`,
or `http://` on this machine only).

#### The holdout

**About one session in ten runs without yakcc, to measure what it saves** (#2457, the owner's
decision of 12-23). Spend with yakcc is compared with spend without it, from the field, and that
needs sessions without it.

- **Which sessions:** a hash of the client's session id decides (`HOLDOUT_SHARE`, 0.1, in
  `@yakcc/contracts`), so every project has sessions on both sides. Only a `global` project with
  telemetry on has a holdout. `yakcc init --local`, `--airgapped`, `YAKCC_TELEMETRY_DISABLED=1`
  or `YAKCC_TELEMETRY_ENDPOINT=off` means no session is held out.
- **What a held-out session does:**
  - the prompt hook shows no card;
  - the edit hook holds no write;
  - every yakcc tool answers that yakcc is not in use this session.
- **What it reports:** the same `session.end` as any session, with the arm `holdout` in its
  context. The arm can't be chosen in `.yakccrc.json`, and the share changes only on the owner's
  word.

Read what was recorded:

```bash
yakcc stats
```

```bash
yakcc telemetry --tail 20
```

## Setting up a project

```bash
yakcc init
```

In the project, `init`:

| Creates or edits | With |
|---|---|
| `.yakcc/registry.sqlite` | The project registry, seeded from the bootstrap corpus (skip with `--no-seed`) and mirrored from the commons unless `--local` or `--airgapped` |
| `.yakcc/manifest.json` | An empty by-reference manifest |
| `.yakcc/.gitignore` | What under `.yakcc/` is this machine's and stays out of git: the registry, its caches, `atoms/`, `shave-cache/`. `manifest.json` stays tracked. Not written when one is already there. |
| `.yakccrc.json` | `{ version, mode, registry.path, federation.peers, installedHooks, embeddings? }` |
| `.claude/settings.json` | The `PreToolUse` and `UserPromptSubmit` hook entries and a `yakcc-discovery` key |
| `.mcp.json` | The `yakcc` MCP server entry |
| `.yakcc/discovery-prompt.md` | The system prompt, copied from the installed package |
| `CLAUDE.md` | A managed section between `<!-- yakcc-discovery:start -->` and `<!-- yakcc-discovery:end -->` that imports `.yakcc/discovery-prompt.md` |

With no flag, `init` sets up Claude Code, when its directory (`~/.claude`) is there; the other
agents' integrations are not yet stable, so they are set up only when named: `--ide <list>` wires
exactly those. Cline, Continue and Aider keep their files in the home directory, and `init` sets
each up only when its own directory is already there (`~/.config/cline`, `~/.continue`,
`~/.aider`): it never creates another tool's directory, and says so when it skips one. It writes
nothing else in the home but `~/.yakcc` and the starter pack's download in `~/.cache/yakcc` (gate
step `init-clean-home`). `--skip-hooks` wires none.

`init` also builds the search index, which loads the embedding model (Xenova/bge-small-en-v1.5,
fetched once and kept in `~/.yakcc/models`, or where `YAKCC_MODEL_CACHE` names). One copy serves
every install of the CLI on the machine: the `npx` that ran `init`, the pinned `npx` of the MCP entry
and the hooks, and a project's own install. An airgapped machine needs the model there before
`init`. When huggingface.co does not answer, the
model comes from yakcc's own copy on its release, each file checked by sha256. A download that
still fails is tried three times, 10 s apart; if it still fails, `init` says that search will not
work yet and to run it again. Until the model loads, the module tools answer `embedder_unavailable` ("cannot search"),
never that nothing fits (#1667).

To remove everything `init` added (the hook, the MCP entry, the `CLAUDE.md` section, the settings
key and the prompt), leaving the rest of each file as it was:

```bash
yakcc uninstall
```

With `--purge` it also removes `.yakcc/` and `.yakccrc.json`, which returns the project to the state
it was in before `init`.

## IDE support

Each agent is **supported** (yakcc is run in it on every change), **set up, not run in the agent**
(its files are written where the vendor's documentation of a stated date says it reads them, and a
server started from them answers, but no one has watched the agent use them), or **not set up**.

| IDE | State | What `yakcc hooks <ide> install` writes | Effect |
|---|---|---|---|
| **Claude Code** | Supported | `PreToolUse`, `UserPromptSubmit` and `SessionEnd` hooks, MCP entry, `CLAUDE.md` section | Full: hooks run, tools and prompt available; gated on every change |
| **Cursor** (now Grok Build) | Set up, not run in the agent ([docs.grok.com/build](https://docs.grok.com/build), read 2026-12-28) | The yakcc MCP server in `.cursor/mcp.json` (merged with any others) and the discovery prompt as an always-applied rule in `.cursor/rules/yakcc.mdc`; no hooks | The gate's `cursor-set-up` checks the files and a session started from them. No cards: no hook is written. Cursor reads Claude Code's hooks by default, but that is not claimed until someone has seen it in the agent (#2793) |
| **Windsurf** (now Devin Desktop) | Set up, not run in the agent ([docs.devin.ai/desktop](https://docs.devin.ai/desktop), read 2026-12-28) | The yakcc MCP server in `.devin/mcp_config.json` (merged with any others) and the discovery prompt as an always-on rule in `.devin/rules/yakcc.md`; no hooks | The gate's `windsurf-set-up` checks the files and a session started from them. No cards: no hook is written. Devin reads Claude Code's hooks by default, but that is not claimed until someone has seen it in the agent (#2793) |
| **Cline**, **Continue** | Not set up | A marker file in the user's home directory | **None** yet: add the MCP server in the agent's own settings |
| **Aider** | Not set up | A marker file in the user's home directory | **None**: Aider has no MCP client; use the CLI (`yakcc query`, `yakcc compile`) |
| **Codex** | Not set up | No installer | None |

Continue, Cline and Aider come later (#2793 P2). Any tool
that speaks MCP can use the server and the system prompt directly: add the server entry above to
the agent's MCP settings and the prompt (`.yakcc/discovery-prompt.md`) to its rules.

## Adopting one piece

Each piece works without the others:

- **Only discovery in your agent:** run `yakcc mcp` and add the system prompt.
- **Only search from scripts:** `yakcc query` or `Registry.findCandidatesByQuery`.
- **Only measurement:** install the hook and read `yakcc stats` (`--hooks` for what the edit hook
  found at each write); it changes nothing the agent does.
- **Your own adapter:** `@yakcc/hooks-base` exports the query, substitution, atomizing and
  enforcement functions the Claude Code path uses.

## Interfaces

| Need | Use | Package |
|---|---|---|
| Resolve a need | `yakccResolve` | `@yakcc/hooks-base` |
| The hook's query-and-substitute path | `executeRegistryQueryWithSubstitution` | `@yakcc/hooks-base` |
| Turn written code into local atoms | `atomizeEmission` | `@yakcc/hooks-base` |
| Enforcement configuration | `enforcement-config.ts` | `@yakcc/hooks-base` |
| Load the system prompt | `loadDiscoveryPrompt`, `DISCOVERY_PROMPT_PATH` | `@yakcc/hooks-base` |
| Per-IDE adapters | `createHook()` | `@yakcc/hooks-claude-code`, `-cursor`, `-windsurf`, `-cline`, `-aider`, `-codex`, `-continue` |
| The MCP tools | `packages/mcp-registry/src/tools/` | `@yakcc/mcp-registry` |
