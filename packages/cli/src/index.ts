// SPDX-License-Identifier: Apache-2.0
// @decision DEC-CLI-INDEX-001: runCli() is the single public entry point for the yakcc
// CLI. It dispatches on argv[0] (command) and argv[1] (subcommand for multi-word
// commands like "registry init"). Each command handler is a real function calling into
// the workspace packages — no stubs, no shelling out to yakcc sub-processes.
// Uses node:util.parseArgs — no external argparse dependency (DEC-V0-CLI-004).
// Status: implemented (WI-007)
// Rationale: Thin dispatch layer that stays out of the way of each command's own
// argument parsing. The split between index.ts (routing) and commands/*.ts (logic)
// keeps each command independently testable and replaceable.
//
// @decision DEC-CLI-LOGGER-001: Commands accept an optional Logger parameter rather
// than calling console.log/error directly. The production default is CONSOLE_LOGGER
// which delegates to the real console. Tests pass a CollectingLogger that records
// output in a plain array — no mocks, no spies needed.
// Status: implemented (WI-007)
// Rationale: Enables output verification in integration tests without mocking internal
// code (Sacred Practice #5). The Logger interface is minimal: log() for stdout-level
// messages, error() for stderr-level messages. All command signatures remain stable;
// the logger is an optional final parameter defaulting to CONSOLE_LOGGER.
//
// @decision DEC-CI-OFFLINE-006: Top-level CliOptions.embeddings on runCli(argv, logger,
// opts?) is the canonical injection seam for embedding providers from any runCli test
// caller. Per-command *Options interfaces in commands/*.ts remain accepted as bounded
// backward-compatibility seams but new tests SHOULD use the top-level runCli form.
// The CliOptions.embeddings TYPE is sourced from RegistryOptions["embeddings"] so there
// is exactly one canonical type definition for the embeddings option shape across the
// whole CLI surface.
// Status: implemented (WI-CI-OFFLINE-03)
// Rationale: Sacred Practice #12 (single source of truth). WI-CI-OFFLINE-01 made
// offline embedding injection work but only via per-command imports, bypassing runCli.
// Lifting CliOptions.embeddings to runCli restores symmetry: production callers use
// the two-arg form; embedding-injecting tests use the three-arg form. Type-aliasing
// RegistryOptions["embeddings"] keeps @yakcc/registry as the one type-level authority.

import type { RegistryOptions } from "@yakcc/registry";
import pkg from "../package.json" with { type: "json" };
import { benchB3 } from "./commands/bench-b3.js";
import { bootstrap } from "./commands/bootstrap.js";
import { buildNative } from "./commands/build-native.js";
import { build } from "./commands/build.js";
import { commons } from "./commands/commons.js";
import { compileSelf } from "./commands/compile-self.js";
import { compile } from "./commands/compile.js";
import { emitAtom } from "./commands/emit-atom.js";
import { emit } from "./commands/emit.js";
import { exportAtomIndex } from "./commands/export-atom-index.js";
import { runFederation } from "./commands/federation.js";
import { audit, finding } from "./commands/finding.js";
import { hookEnd } from "./commands/hook-end.js";
import { hookIntercept } from "./commands/hook-intercept.js";
import { hookPrompt } from "./commands/hook-prompt.js";
import { hooksAiderInstall } from "./commands/hooks-aider-install.js";
import { hooksClineInstall } from "./commands/hooks-cline-install.js";
import { hooksContinueInstall } from "./commands/hooks-continue-install.js";
import { hooksCursorInstall } from "./commands/hooks-cursor-install.js";
import { hooksClaudeCodeInstall } from "./commands/hooks-install.js";
import { hooksWindsurfInstall } from "./commands/hooks-windsurf-install.js";
import { improve } from "./commands/improve.js";
import { init } from "./commands/init.js";
import { proof } from "./commands/proof.js";
import { propose } from "./commands/propose.js";
import { query } from "./commands/query.js";
import { registryExport } from "./commands/registry-export.js";
import { registryInit } from "./commands/registry-init.js";
import { registryRebuild } from "./commands/registry-rebuild.js";
import { roots } from "./commands/roots.js";
import { roundtrip } from "./commands/roundtrip.js";
import { search } from "./commands/search.js";
import { seed } from "./commands/seed.js";
import { shave } from "./commands/shave.js";
import { specialize } from "./commands/specialize.js";
import { stale } from "./commands/stale.js";
import { stats } from "./commands/stats.js";
import { telemetry } from "./commands/telemetry.js";
import { uninstall } from "./commands/uninstall.js";
import { HOOK_CHECK_ENV } from "./lib/hook-command.js";
import { recordRun } from "./lib/runs.js";

export * from "@yakcc/contracts";
// Names that @yakcc/registry exports again: named here, since a name two `export *` lines both
// carry is left out of the package's rolled-up declarations (scripts/bundle-types.mjs).
export { canonicalizeQueryText } from "@yakcc/contracts";
export type {
  BlockMerkleRoot,
  CanonicalAstHash,
  QueryIntentCard,
  QueryTypeSignatureParam,
  SpecHash,
} from "@yakcc/contracts";
export * from "@yakcc/federation";
export * from "@yakcc/registry";
// The shaver as a library: what a service that shaves on behalf of its callers imports (#1128).
export { shave } from "@yakcc/shave";
export type { ShaveOptions, ShaveRegistryView, ShaveResult } from "@yakcc/shave";

// ---------------------------------------------------------------------------
// CLI version — single source of truth: packages/cli/package.json
// ---------------------------------------------------------------------------

/**
 * @decision DEC-CLI-VERSION-001
 * @title CLI_VERSION is read from package.json via JSON import (single source of truth)
 * @status accepted
 * @rationale Closes #849. Rather than duplicating the version string, we import it
 *   directly from the canonical location (packages/cli/package.json). TypeScript
 *   5.7+ + resolveJsonModule:true + with { type: "json" } is the supported form
 *   under NodeNext/verbatimModuleSyntax. This means version flags (--version, -v,
 *   -V, version) and the help header both reference the same constant — no drift.
 */
const CLI_VERSION: string = pkg.version;

// ---------------------------------------------------------------------------
// CliOptions interface
// ---------------------------------------------------------------------------

/**
 * Top-level options for runCli.
 *
 * Tests inject createOfflineEmbeddingProvider() via opts.embeddings so no
 * network I/O occurs. Production callers omit this parameter — the per-command
 * defaults (getDefaultProvider() lazy singleton) take effect unchanged.
 *
 * Only the four arms that already accept embeddings are threaded: compile,
 * search, seed, and federation. Other arms (registry init, propose, query,
 * bootstrap, shave, hooks) are out of scope per DEC-CI-OFFLINE-006.
 */
export interface CliOptions {
  /** Embedding provider forwarded to commands that open a registry. */
  embeddings?: RegistryOptions["embeddings"];
}

// ---------------------------------------------------------------------------
// Logger interface
// ---------------------------------------------------------------------------

/**
 * Minimal output interface for CLI commands.
 *
 * The production default (CONSOLE_LOGGER) delegates to console.log/console.error.
 * Tests inject a CollectingLogger to capture lines without mocking.
 */
export interface Logger {
  log(message: string): void;
  error(message: string): void;
}

/** Production logger — delegates to the real process console. */
export const CONSOLE_LOGGER: Logger = {
  log: (message: string) => {
    console.log(message);
  },
  error: (message: string) => {
    console.error(message);
  },
};

/**
 * In-memory logger for integration tests.
 * Collects all log/error lines in plain arrays — no mocking required.
 */
export class CollectingLogger implements Logger {
  readonly logLines: string[] = [];
  readonly errLines: string[] = [];

  log(message: string): void {
    this.logLines.push(message);
  }

  error(message: string): void {
    this.errLines.push(message);
  }
}

// ---------------------------------------------------------------------------
// Usage text
// ---------------------------------------------------------------------------

function printUsage(logger: Logger): void {
  logger.log(`yakcc ${CLI_VERSION} — content-addressed basic-block registry

USAGE
  yakcc <command> [options]

COMMANDS
  init [--target <dir>] [--peer <url>] Initialize yakcc in a project directory
       [--local] [--airgapped]         Mode. Default global: fetches from and sends to the commons.
                                       --local sends nothing; --airgapped also fetches nothing.
       [--skip-hooks]                  Skip IDE hook auto-install
       [--ide <claude-code|cursor|     Explicit IDE list (skip auto-detect)
             cline|continue|
             windsurf|aider,...>]
       [--no-seed]                     Skip bootstrap corpus seed
       [--seed-file <file>]            Seed from this registry file (offline installs)
  uninstall [--target <dir>]          Remove yakcc IDE hooks (preserves data)
            [--purge]                 Also remove .yakcc/ and .yakccrc.json
            [--ide <claude-code|      Target specific IDEs only (default: all installed)
                  cursor|cline|
                  continue|windsurf|
                  aider,...>]
  commons status [--registry <p>]     The mode, and atoms queued for the commons
  commons flush [--registry <p>]      Send the queued atoms (global mode only)
  commons wanted [--json]             Needs no module met on this machine, by shape: what to shave next
  registry init [--path <p>]          Initialize a registry (default: .yakcc/registry.sqlite)
  registry rebuild [--path <p>]       Re-embed all blocks after an embedding model swap
  registry export --to <p>            Export registry as canonical SQLite (VACUUM INTO)
  shave <path> [--registry <p>]       Shave a source file into atoms (TS pipeline, default)
        [--offline]                   .py extension or --target python → Python pipeline (WI-877)
        [--target <ts|python|         Override language inference from file extension
                  rust|go>]          rust: live (#868); go: exits 1 with pointer (#870)
        [--out <path>]                Python/Rust target: stdout when omitted, file/dir with --out
        [--function <name>]           Python/Rust target: process only one named function
        [--foreign-policy             TS target only: how to handle foreign-block deps
              <allow|reject|tag>]     (ignored with warning for --target python/rust)
  build [--registry <p>] [<dir>]      Materialize .yakcc/manifest.json atom references into .yakcc/atoms/
  build --native <entry> [-o <out>] [--target <t>]
                                      Build a program (its entry module and every module it imports) into a native executable
  compile <entry> [--registry <p>]   Assemble a module from a contract id, spec file, or directory
               [--out <dir>]          Output directory (default: ./yakcc-out or <dir>/dist)
               [--target <t>]         ts (default), or any emit target: the contract's closure via yakcc emit
  roundtrip <file>                   Chain shave → compile → diff; emit per-function status table
            [--target <ts|python|     Language target (auto-detected from extension)
                      rust|go>]       Python-only MVP; TS branch exits 1 with #877 follow-up note
            [--out <dir>]             Persist per-function artifacts (.ir.ts, .module.py, .diff.txt)
  audit <root> [--registry <p>]       The findings in a root's closure, each with its chain of links (--json)
  finding submit <dir>                Re-run a finding's evidence and store it if it reproduces (local only)
  finding check|show <id>             Re-run a stored finding's evidence; print one
  emit <root>… --target <t>           Emit a registry root and its closure (or several roots' union) to a backend
       [--target <ts|llvm|native|     Backend; native writes one object, --emit obj the closure's and the runtime's
                 wasm-gc|jvm|python|
                 go|rust>]
       [-o <dir>] [--registry <p>]    Output directory (default: ./yakcc-emit)
       [--export <name>]…             A module root's names to export (default: all it declares)
       [--signature <n>=<in>,…:<out>] An export's types where its contract has none (wasm-gc, jvm)
  emit-atom <directory>               Validate + store an LLM-emitted atom triplet (spec.yak, impl.ts, proof/)
            [--registry <p>]            Registry path (default: .yakcc/registry.sqlite)
            [--skip-tests]              DANGEROUS: bypass property-test gate (CI seeding only)
            [--json]                    Machine-readable output ({merkleRoot, specHash, stored})
  improve [<root>...] [--registry <p>] Improvements registered for the project's roots (--json)
  specialize <root> --bind <json>     Bind parameters to literals, reduce, check, store (--json, --dry-run)
  propose <contract-file>             Check registry for a matching contract
          [--registry <p>]
  query <text> [--registry <p>]       Vector-search registry by semantic intent
        [--top <k>] [--rerank]        Max results (default: 10); --rerank adds structural score
        [--card-file <f>]             JSON IntentCard/IntentQuery file (alternative to free text)
        [--roots]                     Search the root catalog of shaved packages instead
  roots [<package>] [--registry <p>]  List shaved packages' named roots (--all, --full)
  search <query> [--registry <p>]     Search registry by spec file or free text (structural)
         [--top <k>]                  Max results (default: 10)
  seed [--registry <p>]               Ingest the seed corpus into the registry
  stale [<dir>] [--registry <p>]      Shaved sources changed since they were shaved (--reshave)
       [--yakcc [--seed-file <file>]]  The yakcc bootstrap corpus instead (pinned asset)
  compile-self [--output <dir>]       Recompile yakcc corpus atoms to TS (A2 implemented; A3=byte-eq stretch)
              [--registry <p>]        Registry path (default: bootstrap/yakcc.registry.sqlite)
  bootstrap [--registry <p>]          Shave all source files, write manifest + report
            [--manifest <p>]          Manifest path (default: bootstrap/expected-roots.json)
            [--report <p>]            Per-file report (default: bootstrap/report.json)
  hooks claude-code install           Wire yakcc tool-call interception for Claude Code
                [--target <dir>]      Target project directory (default: .)
                [--uninstall]         Remove the yakcc hook entry
  hooks cursor install                Wire yakcc tool-call interception for Cursor
                [--target <dir>]      Target project directory (default: .)
                [--uninstall]         Remove the yakcc cursor hook entry
  hooks cline install                 Wire yakcc tool-call interception for Cline
                [--target <dir>]      Target project directory (default: .)
                [--uninstall]         Remove the yakcc cline hook entry
  hooks continue install              Wire yakcc tool-call interception for Continue.dev
                [--target <dir>]      Target project directory (default: .)
                [--uninstall]         Remove the yakcc continue hook entry
  hooks windsurf install              Wire yakcc tool-call interception for Windsurf
                [--target <dir>]      Target project directory (default: .)
                [--uninstall]         Remove the yakcc windsurf hook entry
  hooks aider install                 Wire yakcc into Aider
                [--uninstall]         Remove the yakcc aider entry
  bench b3 task-begin <slug>           Record start of an engineering task (B3 cache-hit harness, #187)
           --category <cat>            Task category: boilerplate | glue | novel-logic  (required)
           --classifier <name>         Independent reviewer identity  (required)
           [--sprint <id>]             Sprint identifier (default: "default")
  bench b3 task-end <slug>             Record end of an engineering task
           [--outcome <outcome>]       completed (default) | abandoned | blocked
  bench b3 report [--sprint <id>]      Aggregate and display B3 cache-hit report
                  [--json] [--tasks]
  mcp [--tools compact|all|<names>]   Run the yakcc MCP server over stdio (what init registers in .mcp.json);
                                      compact: yakcc_lookup and yakcc_get_module only
  export-atom-index [--out <dir>]     Write atoms.json + embeddings.json from the bootstrap corpus
                    [--corpus <path>]
  stats [--since <iso-date>] [--json]  Show Tier-1 telemetry metrics (intercepts, outcomes, sessions, match quality)
  stats --funnel [--since] [--until]  The reuse funnel's north stars from this machine's sessions, any network mode
        [--by model|client|prompt|arm] [--weekly] [--json]
  telemetry [--path] [--tail <n>]     Show telemetry sessions in ~/.yakcc/telemetry/ (or YAKCC_TELEMETRY_DIR)
  hook-intercept                      (internal -- invoked by IDE hook configs via PreToolUse)
  hook-prompt [--build]               (internal -- UserPromptSubmit: module candidates for a request)
  hook-end                            (internal -- SessionEnd: records the session's end for field feedback)
  federation serve --registry <p>     Start a read-only HTTP registry server
                [--port <n>] [--host <h>]
  federation mirror --remote <url>    Mirror all blocks from a remote registry peer
                --registry <p>
  federation pull --remote <url>      Pull a single block triplet from a remote peer
               --root <merkleRoot> --registry <p>

FLAGS
  --help, -h                          Print this help and exit

EXIT CODES
  0  success
  1  usage or runtime error
`);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Run the yakcc CLI with the given argument vector.
 *
 * Dispatches on the first positional token (command) and, for multi-word
 * commands, the second token (subcommand). Each command handler calls into
 * the real workspace packages and returns an exit code.
 *
 * @param argv - Arguments after the binary name (i.e. process.argv.slice(2)).
 * @param logger - Output sink; defaults to CONSOLE_LOGGER (the real console).
 * @param opts - Optional top-level CLI options (DEC-CI-OFFLINE-006). Tests
 *   inject createOfflineEmbeddingProvider() here; production callers omit it.
 * @returns Promise<number> — 0 on success, non-zero on error.
 */
export async function runCli(
  argv: ReadonlyArray<string>,
  logger: Logger = CONSOLE_LOGGER,
  opts?: CliOptions,
): Promise<number> {
  try {
    return await dispatch(argv, logger, opts);
  } catch (err) {
    // A command's arguments that node:util's parseArgs refuses (an unknown option, an option's
    // missing value, a stray positional): a usage error, said as one, not a stack trace. A
    // command with no help of its own (`yakcc build --help`) gets the CLI's.
    const code = (err as { code?: unknown } | null)?.code;
    if (typeof code !== "string" || !code.startsWith("ERR_PARSE_ARGS_")) throw err;
    if (argv.slice(1).some((a) => a === "--help" || a === "-h")) {
      printUsage(logger);
      return 0;
    }
    logger.error(`error: ${(err as Error).message}`);
    logger.error("Run 'yakcc --help' for usage.");
    return 1;
  }
}

/** runCli's dispatch on the command. */
async function dispatch(
  argv: ReadonlyArray<string>,
  logger: Logger,
  opts: CliOptions | undefined,
): Promise<number> {
  const [command, subcommand, ...rest] = argv;

  // `init` proving a hook command it wrote (HOOK_CHECK_ENV): the shell found and started this
  // version. Nothing is read, recorded, searched or held.
  if (
    (command === "hook-intercept" || command === "hook-prompt" || command === "hook-end") &&
    process.env[HOOK_CHECK_ENV] === "1"
  )
    return 0;

  // Each hook run, and each MCP server start (one per agent session), is recorded locally so
  // `yakcc stats` can say in how many sessions no hook ran (lib/runs.ts).
  if (command === "hook-intercept" || command === "hook-prompt" || command === "hook-end") {
    const what = command;
    let code: number;
    try {
      code = await dispatchCommand(argv, logger, opts);
    } catch (err) {
      recordRun({ t: Date.now(), what, project: process.cwd(), failed: String(err).slice(0, 300) });
      throw err;
    }
    recordRun({
      t: Date.now(),
      what,
      project: process.cwd(),
      ...(code !== 0 ? { failed: `exited ${code}` } : {}),
    });
    return code;
  }
  if (command === "mcp") recordRun({ t: Date.now(), what: "mcp", project: process.cwd() });
  return dispatchCommand(argv, logger, opts);
}

async function dispatchCommand(
  argv: ReadonlyArray<string>,
  logger: Logger,
  opts: CliOptions | undefined,
): Promise<number> {
  const [command, subcommand, ...rest] = argv;

  switch (command) {
    case "init": {
      // `yakcc init [--target <dir>] [--peer <url>]`
      const initArgv = subcommand !== undefined ? [subcommand, ...rest] : rest;
      return init(initArgv, logger);
    }

    case "uninstall": {
      // `yakcc uninstall [--target <dir>] [--purge] [--ide <list>]`
      // Symmetric off-switch for `yakcc init` (DEC-CLI-UNINSTALL-COMMAND-001).
      // subcommand may be a flag like --target or --purge — reassemble into argv.
      const uninstallArgv = subcommand !== undefined ? [subcommand, ...rest] : rest;
      return uninstall(uninstallArgv, logger);
    }

    case "registry": {
      if (subcommand === "init") {
        return registryInit(rest, logger, { embeddings: opts?.embeddings });
      }
      if (subcommand === "rebuild") {
        // @decision DEC-EMBED-MODEL-MIGRATION-001
        // `yakcc registry rebuild [--path <p>]` — re-embeds all stored blocks using the
        // current default embedding provider. Canonical migration path after a model swap
        // (DEC-EMBED-MODEL-DEFAULT-002, PR #336). See rebuild.ts and registry-rebuild.ts.
        return registryRebuild(rest, logger, { embeddings: opts?.embeddings });
      }
      if (subcommand === "export") {
        // @decision DEC-CLI-REGISTRY-EXPORT-001
        // `yakcc registry export --to <path> [--from <path>]` — emits a clean
        // VACUUM-INTO copy of the source registry for federation publishing (#371).
        return registryExport(rest, logger);
      }
      logger.error(
        `error: unknown registry subcommand: ${subcommand ?? "(none)"}. Did you mean 'registry init', 'registry rebuild', or 'registry export'?`,
      );
      return 1;
    }

    case "build": {
      // `yakcc build [--registry <p>] [<project-root>]` (#1045, DEC-COMPOSE-BY-REF-BUILD-001)
      // Reads .yakcc/manifest.json and materializes each referenced atom to
      // .yakcc/atoms/<alias>.ts via assemble() — offline, deterministic, idempotent.
      // subcommand may be a flag (--registry) or a project-root positional — reassemble.
      const buildArgv = subcommand !== undefined ? [subcommand, ...rest] : rest;
      // `yakcc build --native <entry>`: a program built into an executable (#1333).
      if (buildArgv.includes("--native")) return buildNative(buildArgv, logger);
      return build(buildArgv, logger, { embeddings: opts?.embeddings });
    }

    case "compile": {
      // subcommand is the first positional for compile (the entry arg).
      const compileArgv = subcommand !== undefined ? [subcommand, ...rest] : rest;
      return compile(compileArgv, logger, { embeddings: opts?.embeddings });
    }

    case "compile-self": {
      // `yakcc compile-self` — A1 scaffold stub (DEC-V2-COMPILE-SELF-CLI-NAMING-001).
      // subcommand and rest are unused in A1 (the stub ignores all args).
      const compileSelfArgv = subcommand !== undefined ? [subcommand, ...rest] : rest;
      return compileSelf(compileSelfArgv, logger);
    }

    case "proof": {
      // `yakcc proof bounty post <atom_bmr> ...`
      // `yakcc proof claim commit <bounty_id> ...`
      // `yakcc proof claim reveal <claim_id>`
      // See proof.ts (DEC-PROOF-CLI-001) for the full dispatch and arg schema.
      const proofArgv = subcommand !== undefined ? [subcommand, ...rest] : rest;
      return proof(proofArgv, logger);
    }

    case "propose": {
      const proposeArgv = subcommand !== undefined ? [subcommand, ...rest] : rest;
      return propose(proposeArgv, logger, { embeddings: opts?.embeddings });
    }

    case "export-atom-index": {
      // `yakcc export-atom-index [--out <dir>] [--corpus <path>]`
      // Emits atoms.json + embeddings.json from the bootstrap corpus.
      // Consumer: yakforge atom-explorer frontend (separate repo).
      // DEC-1117-S2-EXPORTER-001: CLI command for vitest-testability + corpus-path reuse.
      const exportArgv = subcommand !== undefined ? [subcommand, ...rest] : rest;
      return exportAtomIndex(exportArgv, logger, { embeddings: opts?.embeddings });
    }

    case "emit": {
      // `yakcc emit <root>… --target <t> [-o <dir>]` (#1651)
      const emitArgv = subcommand !== undefined ? [subcommand, ...rest] : rest;
      return emit(emitArgv, logger, { embeddings: opts?.embeddings });
    }

    case "emit-atom": {
      // `yakcc emit-atom <dir> [--registry <p>] [--skip-tests] [--json]`
      // Validates an LLM-emitted atom triplet (spec.yak, impl.ts, proof/) via
      // parseBlockTriplet + property-test execution, then persists via storeBlock
      // if all gates are green. (DEC-WI954-003, DEC-WI954-011)
      const emitAtomArgv = subcommand !== undefined ? [subcommand, ...rest] : rest;
      return emitAtom(emitAtomArgv, logger, { embeddings: opts?.embeddings });
    }

    case "query": {
      const queryArgv = subcommand !== undefined ? [subcommand, ...rest] : rest;
      return query(queryArgv, logger, { embeddings: opts?.embeddings });
    }

    case "search": {
      const searchArgv = subcommand !== undefined ? [subcommand, ...rest] : rest;
      return search(searchArgv, logger, { embeddings: opts?.embeddings });
    }

    case "seed": {
      // seed has no positional; subcommand may be a flag like --registry.
      const seedArgv = subcommand !== undefined ? [subcommand, ...rest] : rest;
      return seed(seedArgv, logger, { embeddings: opts?.embeddings });
    }

    case "bootstrap": {
      // bootstrap has no positional; subcommand may be a flag like --registry.
      const bootstrapArgv = subcommand !== undefined ? [subcommand, ...rest] : rest;
      return bootstrap(bootstrapArgv, logger);
    }

    case "commons": {
      return commons(subcommand !== undefined ? [subcommand, ...rest] : rest, logger);
    }
    case "finding": {
      // `yakcc finding submit|check|show` (#1693)
      return finding(subcommand !== undefined ? [subcommand, ...rest] : rest, logger, {
        embeddings: opts?.embeddings,
      });
    }
    case "audit": {
      // `yakcc audit <root>` (#1693)
      return audit(subcommand !== undefined ? [subcommand, ...rest] : rest, logger, {
        embeddings: opts?.embeddings,
      });
    }
    case "roots": {
      const rootsArgv = subcommand !== undefined ? [subcommand, ...rest] : rest;
      return roots(rootsArgv, logger, { embeddings: opts?.embeddings });
    }
    case "improve": {
      const improveArgv = subcommand !== undefined ? [subcommand, ...rest] : rest;
      return improve(improveArgv, logger, { embeddings: opts?.embeddings });
    }
    case "specialize": {
      const specializeArgv = subcommand !== undefined ? [subcommand, ...rest] : rest;
      return specialize(specializeArgv, logger, { embeddings: opts?.embeddings });
    }
    case "stale": {
      const staleArgv = subcommand !== undefined ? [subcommand, ...rest] : rest;
      return stale(staleArgv, logger, { embeddings: opts?.embeddings });
    }
    case "shave": {
      const shaveArgv = subcommand !== undefined ? [subcommand, ...rest] : rest;
      return shave(shaveArgv, logger);
    }

    case "roundtrip": {
      // `yakcc roundtrip <file> [--target <lang>] [--out <dir>]` (WI-877)
      // Chains the Python raiser (@yakcc/duc) → the graph's Python backend → per-function diff.
      // Python-only MVP; TS branch exits 1 with follow-up note.
      const roundtripArgv = subcommand !== undefined ? [subcommand, ...rest] : rest;
      return roundtrip(roundtripArgv, logger);
    }

    case "federation": {
      // Reassemble remaining args: subcommand (the federation verb) + rest.
      const fedArgv = subcommand !== undefined ? [subcommand, ...rest] : rest;
      return runFederation(fedArgv, logger, { embeddings: opts?.embeddings });
    }

    case "hooks": {
      // `yakcc hooks claude-code install [--target <dir>]`
      if (subcommand === "claude-code") {
        const [hooksSub, ...hooksRest] = rest;
        if (hooksSub === "install") {
          return hooksClaudeCodeInstall(hooksRest, logger);
        }
        logger.error(
          `error: unknown hooks claude-code subcommand: ${hooksSub ?? "(none)"}. Did you mean 'hooks claude-code install'?`,
        );
        return 1;
      }
      // `yakcc hooks cursor install [--target <dir>]`
      if (subcommand === "cursor") {
        const [hooksSub, ...hooksRest] = rest;
        if (hooksSub === "install") {
          return hooksCursorInstall(hooksRest, logger);
        }
        logger.error(
          `error: unknown hooks cursor subcommand: ${hooksSub ?? "(none)"}. Did you mean 'hooks cursor install'?`,
        );
        return 1;
      }
      // `yakcc hooks windsurf install [--target <dir>]`
      if (subcommand === "windsurf") {
        const [hooksSub, ...hooksRest] = rest;
        if (hooksSub === "install") {
          return hooksWindsurfInstall(hooksRest, logger);
        }
        logger.error(
          `error: unknown hooks windsurf subcommand: ${hooksSub ?? "(none)"}. Did you mean 'hooks windsurf install'?`,
        );
        return 1;
      }
      // `yakcc hooks aider install`
      if (subcommand === "aider") {
        const [hooksSub, ...hooksRest] = rest;
        if (hooksSub === "install") {
          return hooksAiderInstall(hooksRest, logger);
        }
        logger.error(
          `error: unknown hooks aider subcommand: ${hooksSub ?? "(none)"}. Did you mean 'hooks aider install'?`,
        );
        return 1;
      }
      // `yakcc hooks cline install [--target <dir>]`
      if (subcommand === "cline") {
        const [hooksSub, ...hooksRest] = rest;
        if (hooksSub === "install") {
          return hooksClineInstall(hooksRest, logger);
        }
        logger.error(
          `error: unknown hooks cline subcommand: ${hooksSub ?? "(none)"}. Did you mean 'hooks cline install'?`,
        );
        return 1;
      }
      // `yakcc hooks continue install [--target <dir>]`
      if (subcommand === "continue") {
        const [hooksSub, ...hooksRest] = rest;
        if (hooksSub === "install") {
          return hooksContinueInstall(hooksRest, logger);
        }
        logger.error(
          `error: unknown hooks continue subcommand: ${hooksSub ?? "(none)"}. Did you mean 'hooks continue install'?`,
        );
        return 1;
      }
      logger.error(
        `error: unknown hooks subcommand: ${subcommand ?? "(none)"}. Did you mean 'hooks claude-code install', 'hooks cursor install', 'hooks windsurf install', 'hooks aider install', 'hooks cline install', or 'hooks continue install'?`,
      );
      return 1;
    }

    case "mcp": {
      // `yakcc mcp` -- the yakcc MCP server over stdio (#1653). `yakcc init` registers this in
      // .mcp.json; @yakcc/mcp-registry is bundled into @yakcc/cli, so it needs no other package.
      // stdout is the MCP wire: nothing else is printed (DEC-MCP-STDERR-LOGGING-005).
      const { startMcpServer } = await import("@yakcc/mcp-registry/server");
      // A decided fixed argument comes back as its specialized root (#2022 step 3): the
      // specializer is the CLI's, which the MCP package cannot import.
      const { projectSpecializer } = await import("./commands/specialize.js");
      // Which tools are listed (#2347): `--tools compact` (or YAKCC_MCP_TOOLS=compact) the lookup
      // and the fetch; `all` every one; unset, today's default (every tool but the lookup).
      const mcpArgv = subcommand !== undefined ? [subcommand, ...rest] : rest;
      const toolsAt = mcpArgv.findIndex((v) => v === "--tools" || v.startsWith("--tools="));
      const toolsArg =
        toolsAt < 0
          ? undefined
          : (mcpArgv[toolsAt] as string).includes("=")
            ? (mcpArgv[toolsAt] as string).slice("--tools=".length)
            : mcpArgv[toolsAt + 1];
      await startMcpServer({
        name: "yakcc",
        version: CLI_VERSION,
        moduleDeps: { specialize: projectSpecializer() },
        ...(toolsArg !== undefined ? { tools: toolsArg } : {}),
      });
      // The server runs until the client closes stdin; the process stays up for the transport.
      return await new Promise<number>(() => {});
    }

    case "hook-intercept": {
      // `yakcc hook-intercept` -- Phase-1 stdin-reading subprocess (DEC-CLI-HOOK-INTERCEPT-001).
      // Claude Code PreToolUse hook spawns this for every Edit/Write/MultiEdit call.
      // Reads stdin, appends one telemetry JSONL line, ALWAYS exits 0 with empty stdout.
      const hookInterceptArgv = subcommand !== undefined ? [subcommand, ...rest] : rest;
      return hookIntercept(hookInterceptArgv, logger);
    }

    case "hook-prompt": {
      // `yakcc hook-prompt` (#1705, DEC-CLI-HOOK-PROMPT-001): the UserPromptSubmit hook. Searches
      // the module catalog for the request and prints the candidates as additionalContext;
      // `--build` caches the catalog's index. Always exits 0 as a hook.
      return hookPrompt(subcommand !== undefined ? [subcommand, ...rest] : rest, logger);
    }

    case "hook-end": {
      // `yakcc hook-end` (#2029, DEC-FIELD-FEEDBACK-001): the SessionEnd hook. Records
      // session.end with the session's counts; prints nothing and always exits 0.
      return hookEnd();
    }

    case "stats": {
      // `yakcc stats [--since <iso-date>] [--json]` -- Tier-1 telemetry metrics (WI-764).
      // Reads every *.jsonl under resolveTelemetryDir() via readTelemetrySessions()
      // (@yakcc/hooks-base — single reader authority, DEC-CLI-STATS-READER-SEAM-001).
      // Computes and prints intercept counts, outcome breakdown, per-tool hit rates,
      // session/days-active summary, and cosine-distance match-quality buckets.
      // Non-interactive: never reads stdin (NG6).
      const statsArgv = subcommand !== undefined ? [subcommand, ...rest] : rest;
      return stats(statsArgv, logger);
    }

    case "bench": {
      // `yakcc bench b3 <task-begin|task-end|report>` -- B3 cache-hit telemetry harness (WI-187).
      // DEC-WI187-005: reporter is a CLI subcommand under bench b3, not a standalone script.
      if (subcommand === "b3") {
        return benchB3(rest, logger);
      }
      logger.error(
        `error: unknown bench subcommand: ${subcommand ?? "(none)"}. Did you mean 'bench b3'?`,
      );
      return 1;
    }

    case "telemetry": {
      // `yakcc telemetry [--path] [--tail <n>]` -- inspect local telemetry (WI-760).
      const telemetryArgv = subcommand !== undefined ? [subcommand, ...rest] : rest;
      return telemetry(telemetryArgv, logger);
    }

    case "--version":
    case "-v":
    case "-V":
    case "version": {
      logger.log(CLI_VERSION);
      return 0;
    }

    case undefined:
    case "--help":
    case "-h": {
      printUsage(logger);
      return 0;
    }

    default: {
      logger.error(`error: unknown command: ${command}`);
      logger.error("Run 'yakcc --help' for usage.");
      return 1;
    }
  }
}
