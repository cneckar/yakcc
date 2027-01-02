# DEC-CLI-NETWORK-MODES-001: three network modes, each meaning one thing

**Status:** Accepted. Decided by the operator on #1661 on 2026-12-05; built 2026-12-06.
**Issues:** https://github.com/cneckar/yakcc/issues/1661, #1817 (the release it blocks)
**Supersedes:** the mode semantics of DEC-WPE-DEFAULT-PEER-001 and DEC-COMMONS-ALWAYS-ON-001 (cited in code), under which `local` still sent atoms and telemetry.
**Code:** `packages/contracts/src/network-mode.ts` (the one authority), `packages/cli/src/lib/commons-submit.ts`, `packages/cli/src/commands/commons.ts`, `packages/hooks-base/src/telemetry-config.ts`, `packages/mcp-registry/src/http-client.ts`

---

## Decision

A project is in one of three modes. The mode alone decides what yakcc may fetch and what it may
send.

| Mode | Set by | Fetches | Sends |
|---|---|---|---|
| `global` | the default; `--peer <url>` | the seed, the embedding model, atoms mirrored from the commons | new atoms from explicit commands to the commons; hook telemetry |
| `local` | `yakcc init --local` | the seed, the embedding model | nothing |
| `airgapped` | `yakcc init --airgapped`, or `YAKCC_AIRGAP=1` | nothing | nothing |

The rule a user can hold in their head: **`local` means nothing leaves this machine; `airgapped`
means nothing leaves and nothing is fetched.**

1. **One function decides.** `networkMode(dir, env)` in `@yakcc/contracts` is the only reader of
   `mode`, `YAKCC_AIRGAP` and `YAKCC_AIRGAPPED`. Every command, the hook, telemetry, the embedding
   loader and the MCP server ask it, so they cannot disagree.
2. **How the mode is found.** `YAKCC_AIRGAP=1` (alias `YAKCC_AIRGAPPED=1`) is airgapped whatever
   the project says. Otherwise it is the `mode` of the nearest `.yakccrc.json` at or above the
   working directory. No such file, or a file that names no mode, is `global`.
   `YAKCC_LOCAL=1` makes a `global` project `local` for that process. It is for a script with no
   project file that must not publish but still has to fetch, such as the CI job that shaves the
   seed. A variable only restricts; none makes a project send.
3. **Unknown means send nothing.** A `.yakccrc.json` that cannot be read, or a mode that is not
   one of the three, is `local`.
4. **"Sends" covers everything that leaves:** an atom to the commons, a telemetry batch, and a
   question to the commons from the MCP server, which carries the text of the need. All three
   happen in `global` only. A `file://` telemetry endpoint is a local file and works in any mode.
5. **`global` stays the default,** because contributing back is the point of the project. It is
   told, not asked: `init` prints once what will be sent (each stored atom's contract,
   implementation and tests, as public-domain content; hook telemetry as hashes, scores and
   counts), where, and the two ways to turn it off. The first send from a project prints one line
   naming the commons. `.yakccrc.json` records both under `notices`. A project that sends without
   ever having run `init` is shown the whole notice first.
6. **The hook never sends code by default.** Atoms go out from explicit commands: `shave`,
   `emit-atom`, `seed`, `propose`, `bootstrap`, `compile-self`. Code the hook atomizes is sent
   only if `.yakccrc.json` sets `"hook": { "contribute": true }`, and then only in `global`.
7. **The queue is visible, and holds only what was offered.** A block's `submitted_at` is `NULL`
   (never offered), `0` (a send was started and is not confirmed) or the time the commons
   accepted it. `yakcc commons status` counts the queued ones and `yakcc commons flush` sends
   them. A failed send says so once per command, on stderr.
8. **A started send is given time to arrive.** A command ends with `process.exit()`, which cuts
   off whatever is on the wire. So a registry that sends stays open until its sends are answered
   (15 seconds at most), and the CLI waits for buffered telemetry before it exits: 2 seconds at
   most, a quarter second for the hook's foreground call, which is on the agent's clock. Both
   return at once when nothing was sent. What is not answered in time stays queued.
9. **An explicit fetch is still a fetch.** `yakcc federation mirror` and `pull` are refused in an
   airgapped project. They are allowed in a `local` one: the user named the peer, and nothing of
   theirs leaves.
10. **One commons URL.** `YAKCC_COMMONS_URL` names the commons a `global` project mirrors from at
   `init` and sends to. It was the send target only.
11. **A variable is an override, a flag is a choice** (revision of 01-02, the owner's ruling on
   #1667 at 05:30). `YAKCC_AIRGAP=1` makes a command airgapped, `init` included, but `init` does not
   write it into `.yakccrc.json`: a new project's file says `global`, an existing file keeps its
   mode, and `init` says the run was airgapped by the variable. Before, an `init` under a variable
   left in the shell from testing recorded `airgapped`, and the project stayed airgapped after the
   variable was gone, with nothing saying why. `--local` and `--airgapped` are still recorded and
   kept by a later plain `init`, which says it kept them and names `init --global`, the plain word
   back to the default. When the lookup searched nothing because of the variable or the project's
   mode, its answer names which, and the command that seeds the registry.

12. **What leaves is stated from the code** (cneckar/yakcc#2960 row 7, 01-02). `init`'s notice
    names each thing a global project sends and where: atoms and the written-instead function to
    the commons; telemetry from the hooks and the MCP server to its endpoint, with its fields
    (counts and decisions, public root ids, Claude Code's session id, client, model, platform,
    versions, a salted project hash; never a need, an example, a prompt, code or a path); that a
    lookup's need and examples stay on the machine, because the default tools search and run
    locally; and the tools `YAKCC_MCP_TOOLS` adds that send text (`yakcc_resolve` its query,
    `yakcc_submit_atom` an atom's source, to `YAKCC_REGISTRY_URL`). The audit behind it, tool by
    tool with file and line, is on #2960. Gate step `what-leaves` holds the notice against the
    traffic of a session on the default tools.
13. **`yakcc_resolve` asks the commons only when nothing here matches** (the steward, #1667 01-02
    06:35). With a local candidate it answers `local_only` and sends no request, so its query
    stays on the machine; with none, in a global project, it sends the query to
    `GET /v1/search`, as the notice says. Gate step `resolve-local-first` holds both against a
    listener.

## Why

- **`local` published code.** Only `airgapped` stopped the send, so a user who chose `--local`
  had every shaved atom posted to a public registry and dedicated to the public domain. That is
  the defect this closes.
- **Two offline variables disagreed.** `YAKCC_AIRGAP` stopped the send; `YAKCC_AIRGAPPED` pinned
  the embedding model and silenced the MCP server. Setting one left the other half connected, and
  neither stopped telemetry.
- **Six commands each read the mode themselves,** for `airgapped` only. A new command could forget
  to. One function removes the possibility.
- **A queue of "everything not sent" is unsafe.** Before this, any block with no `submitted_at`
  counted as unsent, which included the seed, mirrored atoms and anything stored while the project
  sent nothing. A flush over that set would publish code its owner had kept local. The queued
  state separates "offered and not confirmed" from "never offered".
- **Sends were being dropped.** The ship-gate step for `global` showed it: atoms were stored and
  announced, and none reached the listener, because the process exited before the request left.
  Telemetry from a short command was lost the same way (`beforeExit` does not fire on
  `process.exit()`).
- **A notice, not a prompt.** `init` runs in scripts and under agents, where a prompt blocks or is
  answered blindly. The embedding-provider disclosure already works this way.

## Consequences

- A project set up with `--local` before this change stops sending on upgrade, with no action.
- A script that set only `YAKCC_AIRGAPPED=1` now also stops sends and telemetry.
- A script that set `YAKCC_AIRGAP=1` only to stop sends now also fetches nothing, so it fails on a
  machine with no cached embedding model. Two CI jobs did (the nightly seed build and the setup
  smoke test); they use `YAKCC_LOCAL=1` and `--local`. That is what `YAKCC_LOCAL` is for.
- The MCP tools that read the commons (`yakcc_get_atom`, `yakcc_search_atoms` and the others on
  the HTTP client) answer `offline_mode` in a `local` project. The local registry is unaffected.
- Telemetry accepts `http://` to a loopback address, so a local collector, or a test listener,
  can receive it. To any other host it is `https://` or nothing.

## How it is held

- `bench/ship-gate`: steps `mode-local`, `mode-airgapped` (which also checks that the variable is
  not recorded), `mode-global-flag` and `mode-global` run `init`, a shave and
  a hook call from the packed package with the commons and the telemetry endpoint pointed at a
  listener, and compare what it received with the table above.
- `bench/ship-gate` step `what-leaves` runs a session on the default MCP tools in an unseeded
  global project, with the commons, the registry and the telemetry endpoint pointed at a listener,
  and requires that no request carry the lookup's need or example values and that every request
  be one `init`'s notice names.
- `bench/B6-airgap` counts outbound connections in airgapped use and requires zero.
- Unit tests: `network-mode.test.ts`, `commons-submit.test.ts`, `commons.test.ts`,
  `telemetry-config.test.ts`, `http-client.test.ts`, `init.test.ts`.
