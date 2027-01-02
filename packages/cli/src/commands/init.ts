// SPDX-License-Identifier: Apache-2.0
//
// init.ts — handler for `yakcc init [options]`
//
// First-30-seconds surface for v0.5 GTM. Single command that:
//   1. Creates .yakcc/ directory layout
//   2. Initializes the SQLite registry
//   3. Auto-detects installed IDEs and installs hooks for each
//   4. Seeds the bootstrap corpus (unless --no-seed)
//   5. Writes .yakccrc.json with mode + installedHooks fields
//   6. Prints a concise ≤6-line summary
//
// @decision DEC-CLI-INIT-001
// title: Config-file format, transitive hook install, auto-seed policy
// status: superseded-by-addendum (WI-V05-INIT-COMMAND #204; amended by DEC-CLI-INIT-002)
// rationale:
//   CONFIG FORMAT: `.yakccrc.json` at the target directory root (not inside
//   `.yakcc/`). Rationale — keeps the project config visible at the repo root
//   alongside package.json, .eslintrc, etc. Avoids nesting user-facing config
//   inside the data directory. Alternative `.yakcc/config.json` was rejected
//   because it conflates operational data (SQLite, telemetry) with project
//   configuration. Inline `package.json yakcc:` key was rejected because yakcc
//   is not always used inside a Node.js project.
//
//   TRANSITIVE HOOK INSTALL: yes — `yakcc init` calls each IDE's install function
//   directly (not via shell subprocess). Rationale — composing the real
//   function call ensures the same code path that `yakcc hooks <ide> install`
//   exercises; no duplication, no subprocess overhead, no PATH dependency.
//   DEC-CLI-INDEX-001 establishes the pattern: each command is a callable
//   function, not a subprocess. DEC-CLI-INIT-002 extends this to all four IDEs.
//
//   AUTO-SEED POLICY: changed by DEC-CLI-INIT-002 — `yakcc init` now calls
//   `seedYakccCorpus` by default (the bootstrap corpus, ~3k+ atoms). `--no-seed`
//   is the opt-out that restores the pre-DEC-CLI-INIT-002 quiet-init shape.
//
//   PEER REGISTRATION: when `--peer <url>` is provided, init writes the peer
//   URL into `.yakccrc.json` under `federation.peers[]` and immediately runs
//   `yakcc federation mirror` against it. This gives the user a populated
//   registry from their team peer on first boot. URL validation is strict (must
//   be http: or https:) to fail fast on typos.
//
// @decision DEC-CLI-INIT-002
// title: Single-command `yakcc init` collapses init+seed+hooks-install into one entry;
//        auto-detects IDEs; supersedes the no-auto-seed clause of DEC-CLI-INIT-001
// status: superseded-by-addendum (WI-656-S1; amended by DEC-WPE-DEFAULT-PEER-001)
// rationale:
//   Operator decision 2026-05-17 to collapse the first-touch surface. Every
//   user-facing first-impression flows through `yakcc init`. The 6 new flags
//   (--local, --airgapped, --peer, --skip-hooks, --ide, --no-seed) allow precise
//   control without breaking backward compat for existing --target and --peer usage.
//   IDE auto-detection uses DEC-CLI-IDE-DETECT-SEMANTICS-001 (config-dir probe).
//   Installer dispatch uses a thin table (DEC-CLI-IDE-INSTALLER-DISPATCH-001).
//   Backward compat preserved: --target and --peer semantics unchanged.
//
// @decision DEC-WPE-DEFAULT-PEER-001
// title: registry.yakcc.com becomes the default federation peer on yakcc init
// status: accepted (WI-WPE-C / #771 — Slice 2: registry default mirror-on-init)
// rationale:
//   REVERSAL OF DEC-CLI-INIT-001 / DEC-CLI-INIT-002 offline-first posture:
//   Previously, `yakcc init` (no flags) wrote mode="local" with no federation
//   peer, implementing an offline-first default. This decision reverses that
//   for the init first-touch surface only. yakforge now runs a public registry
//   at registry.yakcc.com; the GTM goal requires new users to get a populated
//   registry on first boot without passing any flags.
//
//   NARROWING OF DEC-AXIS-017 F-axis-opt-in framing:
//   DEC-AXIS-017 frames federation as opt-in via the F-axis. This decision
//   narrows that framing for the `init` first-touch surface: the default peer
//   (registry.yakcc.com) is registered automatically on `yakcc init`, making
//   the public registry the out-of-box experience. The F-axis opt-in posture
//   is preserved for all other federation operations; only init is affected.
//
//   MODE LADDER (unchanged):
//   --airgapped > --peer > --local > default(global/registry.yakcc.com)
//   --local and --airgapped remain valid explicit opt-outs; each writes no
//   default peer and does not mirror. Default init is semantically "global"
//   — that mode value is written to .yakccrc.json to signal peer registration.
//
//   DEFAULT PEER: lives in a single named constant (DEFAULT_REGISTRY_PEER_URL).
//   The mirror path reuses the existing runFederation(["mirror", ...]) seam;
//   no parallel mirror mechanism is introduced. Mirror failure is non-fatal
//   (warning only) — the registry is still initialized and the peer is recorded.
//
//   GRACEFUL DEGRADATION (registry may be down at first-boot time):
//   The mirror attempt is bounded by MIRROR_TIMEOUT_MS (10 s). If the mirror
//   times out or fails, init logs one concise warning and continues — the peer
//   URL is still written to .yakccrc.json so `yakcc federation mirror` can be
//   re-run manually later. This prevents `yakcc init` from hanging on a cold
//   start when registry.yakcc.com is temporarily unreachable.
//
//   TESTABILITY SEAM: InitOptions.runFederation may be injected by tests to
//   replace the real runFederation call. Without this seam, every init test
//   that exercises the default-peer path would attempt a real HTTP call to
//   registry.yakcc.com (or hang on the timeout). The seam lets tests assert
//   the correct mirror args without network I/O. Production callers omit the
//   option; the real runFederation from ./federation.js is used by default.
//
//   ROLLBACK: revert the slice PR; yakcc init returns to offline-first default;
//   no .yakccrc.json migration needed (change affects new init runs only).

import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { PROJECT_MANIFEST_PATH, emptyManifest, serializeProjectManifest } from "@yakcc/compile";
import { ARMS, ARM_SETTINGS, type ArmSettings, assignArm } from "@yakcc/contracts";
import { READABLE_SEED_FILE } from "@yakcc/duc";
import { type Registry, openRegistry } from "@yakcc/registry";
import pkg from "../../package.json" with { type: "json" };
import type { Logger } from "../index.js";
import { writeCLaudeMdDiscovery } from "../lib/claude-md-config.js";
import { commonsUrl, globalModeNotice } from "../lib/commons-submit.js";
import { LAUNCHER_FILE } from "../lib/hook-launcher.js";
import { type PreviousSeed, upgradeFromPreviousSeed } from "../lib/old-seed.js";
import { otherYakccOnPath, yakccOnPath } from "../lib/path-yakcc.js";
import { selfCommand } from "../lib/self-command.js";
import {
  type HookRunner,
  leftoverHookFiles,
  refreshNpxPin,
  verifyHooks,
  verifyMcpEntry,
} from "../lib/verify-hooks.js";
import { noteCacheBase, recordProject, yakccCacheDir, yakccHome } from "../lib/yakcc-home.js";

/**
 * The agents yakcc is run in on every change (the steward, #1667 12-28 17:45): "supported". The
 * agents in `AGENT_SETUPS` are "set up, not run in the agent"; the others are not set up.
 */
export const SUPPORTED_AGENTS: readonly string[] = ["claude-code"];
/**
 * `.yakcc/.gitignore`, written by init when there is none: the files under .yakcc/ that are this
 * machine's (the registry, its caches, what `yakcc build` materializes). `manifest.json` is not
 * listed: it is the project's.
 */
/**
 * The project's configuration files, as they stand: every file at the top of the project and in
 * its top-level dot-directories (two levels down), but not `.git`, `.yakcc` or `node_modules`.
 * Taken before and after `init`, the difference is what it wrote for an agent (#2346, steward
 * 12-23 08:45: name what a team commits once). Each agent's installer writes different files
 * (`.mcp.json`, `.claude/settings.json`, `.cursor/…`, `CLAUDE.md`, `.yakccrc.json`), so they are
 * observed, not listed.
 */
export function configSnapshot(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const skip = new Set([".git", ".yakcc", "node_modules"]);
  const walk = (d: string, depth: number, top: boolean): void => {
    let names: string[];
    try {
      names = readdirSync(d);
    } catch {
      return;
    }
    for (const name of names) {
      if (top && skip.has(name)) continue;
      const path = join(d, name);
      let st: ReturnType<typeof statSync>;
      try {
        st = statSync(path);
      } catch {
        continue;
      }
      if (st.isFile()) out.set(relative(dir, path), `${st.size}:${st.mtimeMs}`);
      else if (st.isDirectory() && depth > 0 && (!top || name.startsWith(".")))
        walk(path, depth - 1, false);
    }
  };
  walk(dir, 2, true);
  return out;
}

/** The files written between two snapshots, sorted: new or changed. */
export function writtenSince(before: Map<string, string>, after: Map<string, string>): string[] {
  return [...after.entries()]
    .filter(([k, v]) => before.get(k) !== v)
    .map(([k]) => k.split("\\").join("/"))
    .sort();
}

export const YAKCC_GITIGNORE = [
  "# Written by `yakcc init`: what here is this machine's. manifest.json is the project's; keep it.",
  "registry.sqlite*",
  "*.cache.json",
  "atoms/",
  "shave-cache/",
  "originals.json",
  "compile-cache/",
  "",
].join("\n");
import { AGENT_SETUPS, type AgentSetup } from "../lib/agent-setup.js";
import { writeProjectPrompt } from "../lib/discovery-prompt.js";
import { type IdeName, KNOWN_IDE_NAMES, detectInstalledIdes } from "../lib/ide-detect.js";
import { YAKCC_MCP_ENTRY, writeMcpJsonEntry } from "../lib/mcp-config.js";
import { recordOriginals } from "../lib/originals.js";
import {
  RC_FILENAME,
  type YakccEmbeddingConfig,
  type YakccRc,
  noticeShown,
  readRc,
  writeRc,
} from "../lib/yakccrc.js";
import { cachingProvider, defaultProvider } from "../seed-vectors.js";
import { writeDiscoverySnippet } from "./discovery-snippet.js";
import { hooksAiderInstall } from "./hooks-aider-install.js";
import { hooksClineInstall } from "./hooks-cline-install.js";
import { hooksContinueInstall } from "./hooks-continue-install.js";
import { hooksCursorInstall } from "./hooks-cursor-install.js";
import { hooksClaudeCodeInstall } from "./hooks-install.js";
import { hooksWindsurfInstall } from "./hooks-windsurf-install.js";
import { registryInit } from "./registry-init.js";
import { seedYakccCorpus } from "./seed-yakcc.js";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Subdirectory for all yakcc operational data: DB, telemetry, etc. */
const YAKCC_DIR = ".yakcc";

/** Default registry path relative to target. */
const DEFAULT_REGISTRY_SUBPATH = ".yakcc/registry.sqlite";

/**
 * Default public registry peer URL.
 *
 * A bare `yakcc init` (no flags) registers this peer under
 * `.yakccrc.json` federation.peers[] and runs a mirror against it.
 * `--local` and `--airgapped` are explicit opt-outs that suppress
 * the default peer. (DEC-WPE-DEFAULT-PEER-001) It is the commons new atoms are sent to
 * (`YAKCC_COMMONS_URL`, else registry.yakcc.com): one variable names both directions.
 */
const DEFAULT_REGISTRY_PEER_URL = (): string => commonsUrl();

/**
 * Maximum milliseconds to wait for the mirror-on-init attempt.
 *
 * Mirror failure (timeout or HTTP error) is non-fatal: init exits 0 and
 * logs a one-line warning. This bound prevents `yakcc init` from hanging
 * indefinitely when registry.yakcc.com is temporarily unreachable.
 * (DEC-WPE-DEFAULT-PEER-001 — graceful degradation)
 */
// @decision DEC-WPE-MIRROR-TIMEOUT-002 (closes #790)
// title: bump mirror-on-init timeout from 10s → 60s to match real corpus size
// status: accepted (FuckGoblin #790 triage 2026-05-27)
// rationale:
//   The original 10s bound (WI-WPE-C #771) was tight: the public corpus pulls
//   ~4 MB and routinely takes several seconds on a healthy network. When the
//   bound fired, the user saw a spurious "Note: could not reach …" even though
//   `yakcc federation mirror` succeeded seconds later from the same shell.
//   60s gives the mirror room to finish on commodity broadband. The user
//   explicitly invoked `yakcc init` and is actively waiting; the 60s ceiling
//   still guards against the genuine unreachable case (DNS fail, TLS error,
//   server outage) where the underlying socket I/O surfaces a failure quickly.
//   Sentinel exit codes below distinguish timeout from non-zero-exit from
//   exception so the surfaced log message points at the actual cause.
const MIRROR_TIMEOUT_MS = 60_000;
/** Past the bound, the time the fetches under way have to finish before init stops waiting. */
const MIRROR_GRACE_MS = 30_000;

/** Sentinel exit codes used internally to differentiate mirror failure modes. */
const MIRROR_FAIL_TIMEOUT = 124; // POSIX timeout convention
const MIRROR_FAIL_EXCEPTION = 125;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Mode written to .yakccrc.json.
 *
 * - "local": --local flag; no federation peer, offline-first.
 * - "airgapped": --airgapped flag; explicit offline intent; no peer; written
 *   for forward-compat with future air-gap policy enforcement.
 * - "global": --peer <url> was provided OR default (no flags); will mirror
 *   from the registered peer on init. (DEC-WPE-DEFAULT-PEER-001)
 */
type YakccMode = "local" | "airgapped" | "global";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * The mirror's report in one line (#1667 01-02 05:45, item 5): what it added and what the project
 * already held, and whether it stopped at its bound. The report is the JSON object `federation
 * mirror` prints; anything else is passed on as it was.
 */
export function mirrorLine(peer: string, said: string): string {
  const start = said.indexOf("{");
  let report: Record<string, unknown> | null = null;
  try {
    report = start >= 0 ? (JSON.parse(said.slice(start)) as Record<string, unknown>) : null;
  } catch {
    report = null;
  }
  const n = (k: string): number => (typeof report?.[k] === "number" ? (report[k] as number) : 0);
  if (report === null) return `Mirror from ${peer}: ${said.trim().split("\n").at(-1) ?? "done"}`;
  const stopped = report.complete === false ? ", stopped at its bound" : "";
  return `Mirror from ${peer}: ${n("blocksInserted")} blocks added, ${n("blocksSkipped")} already held${stopped}.`;
}

/**
 * Validate a peer URL string: must be http:// or https://.
 * Returns null on success, an error message on failure.
 */
function validatePeerUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return `peer URL must use http or https scheme, got: ${parsed.protocol}`;
    }
    return null;
  } catch {
    return `invalid peer URL: ${url}`;
  }
}

/**
 * Parse a comma-separated --ide value into a list of IdeName.
 * Returns { ok: IdeName[] } on success or { err: string } on invalid input.
 */
function parseIdeList(raw: string): { ok: IdeName[] } | { err: string } {
  const parts = raw.split(",").map((s) => s.trim().toLowerCase());
  const invalid = parts.filter((p) => !(KNOWN_IDE_NAMES as readonly string[]).includes(p));
  if (invalid.length > 0) {
    return {
      err:
        `unknown IDE name(s): ${invalid.join(", ")}. ` +
        `Known IDEs: ${KNOWN_IDE_NAMES.join(", ")}`,
    };
  }
  return { ok: parts as IdeName[] };
}

// ---------------------------------------------------------------------------
// IDE installer dispatch table
//
// @decision DEC-CLI-IDE-INSTALLER-DISPATCH-001
// title: Per-IDE installer functions called via a thin dispatch table inside init.ts,
//        NOT via a generic HookInstaller interface
// status: accepted (WI-656-S1)
// rationale:
//   Generic interface would force the lowest common denominator (marker-file only)
//   and demote Claude Code's rich settings.json wiring. Per-IDE installers preserve
//   surface-specific semantics. The dispatch table is kept here (not in ide-detect.ts)
//   because it depends on the installer imports, and ide-detect.ts must remain pure
//   (no I/O dependencies beyond existsSync).
// ---------------------------------------------------------------------------

/**
 * The directory in the home where an agent's yakcc files go, for the agents whose installers write
 * there (cline, continue, aider); null for those set up in the project.
 */
function homeDirOf(ide: IdeName, overrideHome?: string): string | null {
  const home = overrideHome ?? homedir();
  if (ide === "cline") return join(home, ".config", "cline");
  if (ide === "continue") return join(home, ".continue");
  if (ide === "aider") return join(home, ".aider");
  return null;
}

/**
 * Install the yakcc hook for a single IDE into the target project directory.
 *
 * For claude-code and cursor this writes a settings.json hook entry (rich wiring).
 * For cline and continue this writes a marker file (surface not yet stable).
 *
 * The cline and continue installers accept an optional overrideDir for test isolation.
 * In production (no overrideDir) they default to os.homedir()-derived paths.
 */
async function installHookForIde(
  ide: IdeName,
  targetDir: string,
  logger: Logger,
  overrideHome?: string,
  armSettings: ArmSettings = ARM_SETTINGS,
): Promise<void> {
  const { homedir } = await import("node:os");
  const home = overrideHome ?? homedir();

  switch (ide) {
    case "claude-code": {
      const code = await hooksClaudeCodeInstall(["--target", targetDir], logger);
      if (code !== 0) throw new Error(`claude-code hook install failed (exit ${code})`);
      // @decision DEC-CLI-MCP-INIT-001
      // title: yakcc init registers yakcc-mcp-registry in .mcp.json for Claude Code
      // status: accepted (WI-1005-mcp-init / #1005)
      // rationale:
      //   Without a .mcp.json entry, the yakcc-mcp-registry binary is never spawned
      //   by Claude Code, making yakcc_resolve / yakcc_get_atom / search_atoms
      //   uncallable from any default install. The fix belongs in the claude-code
      //   arm of installHookForIde — it is the canonical place for all Claude Code
      //   surface writes. writeMcpJsonEntry merge-by-key preserves any unrelated
      //   MCP servers the user has already configured; re-running yakcc init is
      //   idempotent (same key overwrites the same value).
      //
      //   npx vs direct binary: `npx -y yakcc-mcp-registry` works for both global
      //   and ephemeral installs without requiring the user to have the package on
      //   PATH. A globally-installed binary would need explicit PATH setup; npx
      //   handles package resolution automatically. The -y flag suppresses the
      //   "install?" prompt so the MCP spawn is non-interactive.
      //   Revised (#1653): `yakcc-mcp-registry` was never published, so that entry never
      //   started. The server is bundled in @yakcc/cli as `yakcc mcp`; `npx -y @yakcc/cli mcp`
      //   runs the CLI installed in the project, and the published @yakcc/cli otherwise (never an
      //   unscoped name: see YAKCC_MCP_ENTRY).
      writeMcpJsonEntry(targetDir, "yakcc", YAKCC_MCP_ENTRY);
      // The prompt CLAUDE.md and settings point at, in the project (#1653).
      writeProjectPrompt(targetDir, armSettings);
      break;
    }
    case "cursor": {
      const code = await hooksCursorInstall(["--target", targetDir], logger);
      if (code !== 0) throw new Error(`cursor hook install failed (exit ${code})`);
      break;
    }
    case "cline": {
      const { join } = await import("node:path");
      const clineDir = join(home, ".config", "cline");
      const code = await hooksClineInstall([], logger, clineDir, targetDir);
      if (code !== 0) throw new Error(`cline hook install failed (exit ${code})`);
      break;
    }
    case "continue": {
      const { join } = await import("node:path");
      const continueDir = join(home, ".continue");
      const code = await hooksContinueInstall([], logger, continueDir, targetDir);
      if (code !== 0) throw new Error(`continue hook install failed (exit ${code})`);
      break;
    }
    case "windsurf": {
      const code = await hooksWindsurfInstall(["--target", targetDir], logger);
      if (code !== 0) throw new Error(`windsurf hook install failed (exit ${code})`);
      break;
    }
    case "aider": {
      const { join } = await import("node:path");
      const aiderDir = join(home, ".aider");
      const code = await hooksAiderInstall([], logger, aiderDir, targetDir);
      if (code !== 0) throw new Error(`aider hook install failed (exit ${code})`);
      break;
    }
  }
}

// ---------------------------------------------------------------------------
// InitOptions — internal injection seam
// ---------------------------------------------------------------------------

/**
 * Internal options for `init`. Tests inject these to avoid network I/O and
 * provide the bootstrap corpus path.
 */
export interface InitOptions {
  /**
   * Override the home directory used for IDE detection and cline/continue
   * installer default dirs. When omitted, os.homedir() is used.
   * Used by tests to inject a fake HOME without mutating process state.
   */
  overrideHome?: string;
  /**
   * Override path to the bootstrap corpus sqlite for --yakcc seed mode.
   * Forwarded to seedYakccCorpus() (DEC-CLI-SEED-YAKCC-001).
   */
  corpusPath?: string;
  /**
   * Injectable federation runner for the mirror-on-init path (DEC-WPE-DEFAULT-PEER-001).
   *
   * When omitted, the real `runFederation` from ./federation.js is used.
   * Tests inject a stub to avoid real HTTP calls and assert that the correct
   * mirror arguments are passed without needing registry.yakcc.com to be live.
   *
   * Signature matches runFederation's public contract:
   *   (argv: string[], logger: Logger) => Promise<number>
   */
  runFederation?: (argv: string[], logger: Logger) => Promise<number>;
  /**
   * Runs a written hook command as the IDE will (default: through the platform's shell). Off when
   * YAKCC_HOOK_VERIFY=off (the unit tests: no `npx` against the registry).
   */
  runHook?: HookRunner;
  /** The seeds earlier versions pinned (default PREVIOUS_SEEDS); tests give their own. */
  previousSeeds?: readonly PreviousSeed[];
  /**
   * Optional embedding provider to use when seeding the registry. When
   * omitted, openRegistry's default resolver is used (env var or local BGE).
   *
   * Tests inject an offline-blake3-stub provider to avoid the multi-second
   * BGE model load that otherwise dominates the seed integration test's
   * runtime (closes #802). Production callers should leave this undefined
   * so the user's actual provider configuration applies.
   */
  embeddings?: import("@yakcc/contracts").EmbeddingProvider;
  /** Between tries of loading the embedding model (default 10 s; tests pass 0). */
  modelRetryMs?: number;
}

/** Whether `err`, or an error it was caused by, is @yakcc/contracts' EmbeddingModelUnavailableError. */
function modelUnavailable(err: unknown): boolean {
  for (let e: unknown = err; e instanceof Error; e = e.cause)
    if (e.name === "EmbeddingModelUnavailableError") return true;
  return false;
}

/** Tries of loading the embedding model before init says search will not work yet (#1667). */
const MODEL_TRIES = 3;

// ---------------------------------------------------------------------------
// Command handler
// ---------------------------------------------------------------------------

/**
 * Handler for `yakcc init [--target <dir>] [--peer <url>] [--local] [--airgapped]
 *                         [--skip-hooks] [--ide <comma-list>] [--no-seed]`.
 *
 * Steps performed (in order):
 *  1. Parse and validate arguments.
 *  2. Create `.yakcc/` directory with standard subdirectories.
 *  3. Call `registryInit` to create `.yakcc/registry.sqlite` (idempotent).
 *  4. IDE hook installation (unless --skip-hooks):
 *     a. If `--ide <list>`: install for each IDE in the explicit list.
 *     b. Otherwise: auto-detect via detectInstalledIdes() and install for each.
 *  5. Seed the bootstrap corpus (unless --no-seed).
 *  6. If `--peer <url>`: register peer in `.yakccrc.json` and mirror blocks.
 *  7. Write / update `.yakccrc.json` with mode + installedHooks additive fields.
 *  8. Print concise summary (≤6 lines on happy path, G6).
 *
 * Idempotency: existing `.yakcc/` is detected; registry and hook installs are
 * themselves idempotent; `.yakccrc.json` is merged (peer list appended, not
 * replaced; installedHooks merged).
 *
 * @param argv   - Remaining argv after `init` has been consumed.
 * @param logger - Output sink; defaults to CONSOLE_LOGGER in production.
 * @param opts   - Internal options (home override, corpus path for tests).
 * @returns Process exit code (0 = success, 1 = error).
 */
export async function init(
  argv: readonly string[],
  logger: Logger,
  opts?: InitOptions,
): Promise<number> {
  // -------------------------------------------------------------------------
  // 1. Parse arguments
  // -------------------------------------------------------------------------

  let parsed: ReturnType<
    typeof parseArgs<{
      options: {
        target: { type: "string"; short: "t" };
        peer: { type: "string" };
        local: { type: "boolean" };
        airgapped: { type: "boolean" };
        global: { type: "boolean" };
        "skip-hooks": { type: "boolean" };
        "skip-polyglot-hints": { type: "boolean" };
        ide: { type: "string" };
        "no-seed": { type: "boolean" };
        "seed-file": { type: "string" };
      };
    }>
  >;

  try {
    parsed = parseArgs({
      args: [...argv],
      options: {
        target: { type: "string", short: "t" },
        peer: { type: "string" },
        local: { type: "boolean" },
        airgapped: { type: "boolean" },
        global: { type: "boolean" },
        "skip-hooks": { type: "boolean" },
        "skip-polyglot-hints": { type: "boolean" },
        ide: { type: "string" },
        "no-seed": { type: "boolean" },
        "seed-file": { type: "string" },
      },
      allowPositionals: false,
      strict: true,
    });
  } catch (err) {
    logger.error(`error: ${(err as Error).message}`);
    logger.error(
      "Usage: yakcc init [--target <dir>] [--global | --peer <url> | --local | --airgapped]",
    );
    logger.error(
      "                  [--skip-hooks] [--ide <claude-code|cursor|cline|continue|windsurf|aider,...>] [--no-seed] [--seed-file <file>] [--skip-polyglot-hints]",
    );
    return 1;
  }

  const targetDir = parsed.values.target ?? ".";
  const peerUrl = parsed.values.peer;
  const asksGlobal = parsed.values.global === true;
  if (
    [asksGlobal, parsed.values.local === true, parsed.values.airgapped === true].filter(Boolean)
      .length > 1
  ) {
    logger.error("error: give one of --global, --local and --airgapped");
    return 1;
  }
  // What the project records and what this run does are two things (the owner's ruling, #1667
  // 01-02 05:30). A flag is a choice for the project: it is written to .yakccrc.json, and a later
  // init with no flag keeps a `local` or `airgapped` it finds there (running init never widens
  // what a project sends); `--global` or `--peer` makes it global. YAKCC_AIRGAP=1 (alias
  // YAKCC_AIRGAPPED) is an override for the run only (DEC-CLI-NETWORK-MODES-001): this init
  // fetches nothing, and the file keeps the mode it had (a new one says `global`).
  const fileMode = readRc(targetDir)?.mode;
  const envAirgapped = process.env.YAKCC_AIRGAP === "1" || process.env.YAKCC_AIRGAPPED === "1";
  const keptMode =
    peerUrl === undefined &&
    !asksGlobal &&
    parsed.values.local !== true &&
    parsed.values.airgapped !== true &&
    (fileMode === "local" || fileMode === "airgapped")
      ? (fileMode as "local" | "airgapped")
      : undefined;
  // The mode written to the file.
  const mode: YakccMode =
    parsed.values.airgapped === true
      ? "airgapped"
      : peerUrl !== undefined || asksGlobal
        ? "global"
        : parsed.values.local === true
          ? "local"
          : (keptMode ?? "global");
  // The mode this run works in.
  const isAirgapped = mode === "airgapped" || envAirgapped;
  const isLocal = mode === "local" && !isAirgapped;
  const skipHooks = parsed.values["skip-hooks"] === true;
  const noSeed = parsed.values["no-seed"] === true;
  const seedFile = parsed.values["seed-file"];
  const ideRaw = parsed.values.ide;
  // What the project's configuration looks like before init writes any of it.
  const configBefore = configSnapshot(resolve(targetDir));

  // The project's experiment arm (DEC-FIELD-FEEDBACK-001 point 6, #2034). One named in the
  // project file stays (it is seen there and changed by hand); a global project with none is given
  // one from the arms on offer, by a hash of its directory. A local or airgapped project is never
  // given one.
  const namedArm = readRc(targetDir)?.arm;
  const arm =
    typeof namedArm === "string" && namedArm !== ""
      ? namedArm
      : mode === "global"
        ? assignArm(resolve(targetDir))
        : undefined;
  // What init writes (the project's prompt, the hooks' settings) follows the arm in force, as
  // projectArm reads it: YAKCC_ARM when set, else the project's. YAKCC_ARM is not written to the
  // file (#2346 12-24: a run under YAKCC_ARM=no-marker got the default prompt, which still told
  // the session to write the marker its tools said not to).
  const armSettings = armSettingsInForce(arm, process.env);

  // -------------------------------------------------------------------------
  // 2. Validate peer URL (fail fast before touching the filesystem)
  // -------------------------------------------------------------------------

  if (peerUrl !== undefined) {
    const urlError = validatePeerUrl(peerUrl);
    if (urlError !== null) {
      logger.error(`error: ${urlError}`);
      return 1;
    }
  }

  // -------------------------------------------------------------------------
  // 3. Validate --ide list (fail fast before touching the filesystem)
  // -------------------------------------------------------------------------

  let explicitIdes: IdeName[] | null = null;
  if (ideRaw !== undefined) {
    const parseResult = parseIdeList(ideRaw);
    if ("err" in parseResult) {
      logger.error(`error: ${parseResult.err}`);
      return 1;
    }
    explicitIdes = parseResult.ok;
  }

  // -------------------------------------------------------------------------
  // 4. Create .yakcc/ directory with standard subdirectories
  // -------------------------------------------------------------------------

  const yakccDir = join(targetDir, YAKCC_DIR);
  const yakccDirExists = existsSync(yakccDir);

  try {
    // Only .yakcc/ itself: nothing reads registry/, telemetry/ or config/ under it (#1653);
    // telemetry goes to ~/.yakcc/telemetry.
    mkdirSync(yakccDir, { recursive: true });
  } catch (err) {
    logger.error(`error: cannot create ${yakccDir}: ${String(err)}`);
    return 1;
  }

  if (yakccDirExists) {
    logger.log("  .yakcc/  (already exists — skipping directory creation)");
  } else {
    logger.log("  .yakcc/  created");
  }

  // The project's own files as they are before init changes any (#1667 16:10 item 1): uninstall
  // writes them back byte for byte. Recorded once; a second init keeps the first record.
  recordOriginals(targetDir, yakccDir);

  // What under .yakcc/ is this machine's, kept out of the project's git (#2346, the outside
  // developer's path, 12-23): in three repositories of other people's, `git add -A` after init
  // would have committed the registry. manifest.json is the project's (the atoms it uses by
  // reference) and stays tracked. A .gitignore already there is the project's own: left alone.
  const yakccIgnore = join(yakccDir, ".gitignore");
  if (!existsSync(yakccIgnore)) {
    try {
      writeFileSync(yakccIgnore, YAKCC_GITIGNORE);
    } catch (err) {
      logger.error(`warning: cannot write ${yakccIgnore}: ${String(err)}`);
    }
  }

  // -------------------------------------------------------------------------
  // 4b. Scaffold .yakcc/manifest.json for compose-by-reference (idempotent)
  //
  // @decision DEC-COMPOSE-BY-REF-DEFAULT-001
  // title: yakcc init scaffolds .yakcc/manifest.json so compose-by-reference
  //        (reference-emit) is the default discovery behavior for new projects;
  //        verbatim remains the fallback when the manifest is absent.
  // status: accepted (WI compose-ref-init-default / #1048 integration point)
  // rationale:
  //   The discovery prompt (#1048) gates reference-emit on the PRESENCE of
  //   .yakcc/manifest.json. Without this file, new projects silently fall to
  //   the verbatim fallback — writing full implementations instead of the
  //   ~10-token reference import. By having `yakcc init` scaffold an empty,
  //   valid manifest at first init, compose-by-reference becomes THE STANDARD
  //   for all new projects without any additional user action.
  //
  //   Verbatim remains the explicit fallback for projects that lack a build
  //   step (no manifest file means no build pipeline, so verbatim is correct).
  //
  //   The manifest is written ONLY via the @yakcc/compile authorities:
  //   emptyManifest() + serializeProjectManifest() — never hand-rolled JSON.
  //   This ensures parseProjectManifest() accepts it (single authority).
  //
  //   Idempotency: if .yakcc/manifest.json already exists (e.g. re-init on
  //   an active project with references), we skip the write to avoid clobbering
  //   the user's existing compose-by-reference registry.
  // -------------------------------------------------------------------------

  const manifestPath = join(targetDir, PROJECT_MANIFEST_PATH);
  if (!existsSync(manifestPath)) {
    try {
      writeFileSync(manifestPath, serializeProjectManifest(emptyManifest()), "utf-8");
    } catch (err) {
      logger.error(`warning: cannot write ${manifestPath}: ${String(err)} — continuing`);
      // Non-fatal: the registry is still initialized and hooks still install.
    }
  }

  // -------------------------------------------------------------------------
  // 5. Initialize the registry (idempotent via openRegistry/applyMigrations)
  // -------------------------------------------------------------------------

  const registryPath = join(targetDir, DEFAULT_REGISTRY_SUBPATH);
  // A registry an earlier version seeded: its seed out, the user's rows kept, told exactly (the
  // steward's ruling of 12-23 17:45, ruling 2).
  try {
    for (const line of await upgradeFromPreviousSeed(registryPath, {
      embeddings: async () =>
        opts?.embeddings ?? (await defaultProvider(isAirgapped ? true : undefined)),
      mayFetch: !isAirgapped,
      ...(opts?.previousSeeds !== undefined ? { seeds: opts.previousSeeds } : {}),
    }))
      logger.log(line);
  } catch (err) {
    logger.error(`warning: could not compare the registry with an earlier seed: ${String(err)}`);
  }
  const registryCode = await registryInit(["--path", registryPath], logger);
  if (registryCode !== 0) {
    return registryCode;
  }

  // -------------------------------------------------------------------------
  // 6. IDE hook installation (DEC-CLI-IDE-INSTALLER-DISPATCH-001)
  //
  // If --skip-hooks: skip all hook installation.
  // If --ide <list>: install only the specified IDEs (no auto-detect).
  // Otherwise: auto-detect via detectInstalledIdes() and install each.
  // -------------------------------------------------------------------------

  const installedHooks: string[] = [];

  if (!skipHooks) {
    let idesToInstall: IdeName[];

    if (explicitIdes !== null) {
      idesToInstall = explicitIdes;
    } else {
      // Auto-detect: pass overrideHome so tests can control the probe paths. Only Claude Code is
      // set up without being asked (#2634 item 2, the steward 12-25 13:15): the other agents'
      // integrations are not yet stable, and are set up by `--ide` until each has a gate step.
      const detected = detectInstalledIdes(opts?.overrideHome);
      idesToInstall = detected.map((d) => d.name).filter((name) => name === "claude-code");
    }

    for (const ide of idesToInstall) {
      // An agent whose files live in the home directory is set up only where its own directory
      // already exists: `init` never creates another tool's directory (#2634 item 2).
      const ownDir = homeDirOf(ide, opts?.overrideHome);
      if (ownDir !== null && !existsSync(ownDir)) {
        logger.error(
          `${ide} was not set up: its directory ${ownDir} does not exist, and yakcc does not create another tool's directory. Open ${ide} once, then run \`yakcc init --ide ${ide}\` again.`,
        );
        continue;
      }
      try {
        await installHookForIde(ide, targetDir, logger, opts?.overrideHome, armSettings);
        installedHooks.push(ide);
        // Write the discovery instruction snippet into the IDE's instruction surface
        // after the hook installer has written/verified the base surface file.
        // DEC-953B-SNIPPET-REFERENCE-001: the snippet references yakcc-discovery.md,
        // not the 12.5 KB body.  DEC-953B-SURFACE-SETTINGS-001: for claude-code this
        // extends .claude/settings.json (no CLAUDE.md resurrection).
        writeDiscoverySnippet(ide, targetDir);
        // Inject the discovery guidance into CLAUDE.md so the LLM context receives
        // the full 299-line prompt body (score bands, self-check, compile-and-stop)
        // on every session start.  DEC-1008-CLAUDE-MD-CONTEXT-INJECT-001: this is
        // the context-loading surface; the hook wiring lives in settings.json (above).
        // Only claude-code uses CLAUDE.md; other IDEs are future follow-ups.
        if (ide === "claude-code") {
          writeCLaudeMdDiscovery(targetDir);
        }
      } catch (err) {
        logger.error(`warning: ${String(err)} — continuing`);
        // Non-fatal: the registry is initialized; other hooks may still succeed.
      }
    }
  }

  // The hooks as written, run once as the IDE will (the steward's ruling of 12-23 17:45): a hook
  // that cannot start must never again be silent.
  const verify = installedHooks.length > 0 && process.env.YAKCC_HOOK_VERIFY !== "off";
  // First, while online, npm's cache learns the pinned version, which the written commands ask it
  // for before the registry (refreshNpxPin, #1667 12-24 17:40). An airgapped init asks nothing.
  if (verify && !isAirgapped) refreshNpxPin(targetDir, opts?.runHook);
  // Only the files this run wrote (#1667 01-02 05:45, item 6).
  const hookChecks = verify ? verifyHooks(targetDir, opts?.runHook, installedHooks) : [];

  // Before anything is downloaded into the cache directory: whether yakcc is making its parent.
  noteCacheBase(opts?.overrideHome);

  // -------------------------------------------------------------------------
  // 7. Seed bootstrap corpus (unless --no-seed)
  //
  // Default: call seedYakccCorpus() (DEC-CLI-INIT-002 flips the no-auto-seed
  // clause of DEC-CLI-INIT-001). --no-seed restores quiet-init behavior.
  // -------------------------------------------------------------------------

  // @decision DEC-CLI-INIT-SEED-LOUD-001
  // @title Split seed failure into absent (quiet) vs present-throwing (loud)
  // @status accepted (WI-1111 / issue #1111)
  // @rationale
  //   Previously, ALL seedYakccCorpus throws were caught as non-fatal warnings,
  //   silently leaving new users with an empty registry when a broken corpus file
  //   was present. This was the bug that went undetected for a week (#1031).
  //
  //   NEW POLICY (three branches):
  //   1. `{ status: "absent" }` — corpus sqlite not found on disk. Quiet warning,
  //      exit 0. Legitimate: binary dist without bundled corpus.
  //   2. `{ status: "seeded" }` — success. Extract count and continue.
  //   3. Caught throw — corpus EXISTS but seed failed. Surface loudly:
  //      stderr banner + non-zero exit. This is a correctness failure.
  //
  //   The "present-but-throwing" path now makes init exit 1 so CI/scripts detect
  //   the failure instead of silently continuing with an empty registry.

  let seedCount = 0;
  if (!noSeed) {
    let registry: Registry | null = null;
    // The seed reuses the corpus's vectors when they are this model's (DEC-SEED-REUSE-VECTORS-001).
    // An airgapped init loads the model from the cache only: the project file that says so is
    // not written yet, so the loader is told here.
    const provider = cachingProvider(
      opts?.embeddings ?? (await defaultProvider(isAirgapped ? true : undefined)),
    );
    try {
      registry = await openRegistry(registryPath, { embeddings: provider });
    } catch (err) {
      logger.error(`warning: cannot open registry for seed: ${String(err)} — continuing`);
    }

    if (registry !== null) {
      try {
        const seedResult = await seedYakccCorpus(
          registry,
          {
            ...(opts?.corpusPath !== undefined ? { corpusPath: opts.corpusPath } : {}),
            ...(seedFile !== undefined ? { seedFile } : {}),
            // An airgapped install downloads nothing (DEC-BOOTSTRAP-SEED-ASSET-001).
            ...(isAirgapped ? { offline: true } : {}),
            vectorCache: { cache: provider.cache, modelId: provider.modelId },
          },
          logger,
        );
        if (seedResult.status === "absent") {
          // Corpus not present — deliberate fallback (e.g. binary dist). Stay quiet.
          logger.error(`warning: ${seedResult.reason} — continuing without seed`);
        } else {
          // Successfully seeded.
          seedCount = seedResult.count;
          // The seed's readable texts beside the registry (the steward, #2348 12-26 01:10): a
          // first fetch of a pinned root is a read, served only under the key the fetch computes.
          if (seedResult.readableTexts !== undefined)
            writeFileSync(
              join(dirname(registryPath), READABLE_SEED_FILE),
              JSON.stringify({ format: 1, texts: seedResult.readableTexts }),
            );
        }
      } catch (err) {
        // Corpus EXISTS but seed operation failed — this is a correctness failure.
        // Surface loudly: stderr banner + non-zero exit. (DEC-CLI-INIT-SEED-LOUD-001)
        logger.error(
          `error: bootstrap corpus exists but seed failed: ${String(err)}. Registry left empty. Run \`yakcc init --no-seed\` to skip seeding, or fix the underlying error.`,
        );
        try {
          await registry.close();
        } catch {
          // ignore close error
        }
        return 1;
      } finally {
        try {
          await registry.close();
        } catch {
          // ignore close error
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // 8. Mirror peer
  //
  // DEC-WPE-DEFAULT-PEER-001: when no --peer flag is given AND --local /
  // --airgapped are not set, effectivePeerUrl falls back to
  // DEFAULT_REGISTRY_PEER_URL so a bare `yakcc init` mirrors the public
  // registry. --local and --airgapped leave effectivePeerUrl undefined,
  // skipping the mirror entirely.
  //
  // The runFederation(["mirror", ...]) seam is reused — no parallel mirror
  // mechanism is introduced (Evaluation Contract forbidden shortcut).
  // Mirror failure is non-fatal (warning) — the registry is still
  // initialized and the peer URL is recorded in .yakccrc.json.
  // -------------------------------------------------------------------------

  // Only a peer the user named is mirrored (the steward, #1667 01-02 05:45, item 5). A project
  // needs nothing from the commons at init beyond the pinned seed: the lookup reads the local
  // registry, the seed is the verified set, and `yakcc_resolve` asks the commons itself when it is
  // global. The default init's mirror spent its 60 s bound on the owner's machine for 295 blocks of
  // 212,863 (0.14%), printed its report as raw JSON, and asked the user to run it again. A team's
  // own peer (`--peer <url>`) is what the user asked for, so it is mirrored, said in one line.
  // A global project still records the commons as its peer (below) and sends to it.
  const effectivePeerUrl = peerUrl !== undefined && !isAirgapped ? peerUrl : undefined;

  if (effectivePeerUrl !== undefined) {
    // DEC-WPE-DEFAULT-PEER-001 — graceful degradation:
    // Use the injected runner (tests) or the real runFederation (production).
    // Wrap in a bounded timeout so init never hangs when the registry is down.
    const federationRunner =
      opts?.runFederation ??
      (async (argv: string[], log: Logger) => {
        const { runFederation: realRun } = await import("./federation.js");
        return realRun(argv, log);
      });

    // The mirror stops itself at the bound, releasing the registry's write lock and saying what it
    // added (#1862); the race below is only for a peer that stops answering mid-request.
    const mirrorArgs = [
      "mirror",
      "--remote",
      effectivePeerUrl,
      "--registry",
      registryPath,
      "--within",
      String(MIRROR_TIMEOUT_MS / 1000),
    ];

    // DEC-WPE-MIRROR-TIMEOUT-002 (#790): distinguish timeout / exception / non-zero-exit
    // so the surfaced log message points at the actual cause instead of the generic
    // "could not reach" that obscured real reachability errors.
    let mirrorCode: number;
    let mirrorException: unknown = null;
    const mirrorSaid: string[] = [];
    try {
      mirrorCode = await Promise.race([
        // A mirror that fails is a note here, not an error: init goes on and exits 0, and says
        // so below. The mirror's own `error:` line is passed on as a warning.
        // The mirror's report (a JSON object) is read here and said in one line, below.
        federationRunner(mirrorArgs, {
          log: (m: string) => {
            mirrorSaid.push(m);
          },
          // Its note on stopping at the bound is in that line too.
          error: (m: string) => {
            if (!m.startsWith("Note: mirror stopped"))
              logger.error(m.replace(/^error: /, "warning: "));
          },
        }),
        new Promise<number>((resolve) =>
          setTimeout(() => resolve(MIRROR_FAIL_TIMEOUT), MIRROR_TIMEOUT_MS + MIRROR_GRACE_MS),
        ),
      ]);
    } catch (err) {
      mirrorException = err;
      mirrorCode = MIRROR_FAIL_EXCEPTION;
    }

    if (mirrorCode === 0) logger.log(mirrorLine(effectivePeerUrl, mirrorSaid.join("\n")));
    if (mirrorCode !== 0) {
      if (mirrorCode === MIRROR_FAIL_TIMEOUT) {
        logger.error(
          `Note: mirror from ${effectivePeerUrl} stopped answering: no result within ${
            (MIRROR_TIMEOUT_MS + MIRROR_GRACE_MS) / 1000
          }s — run 'yakcc federation mirror --remote ${effectivePeerUrl} --registry ${registryPath}' to retry without the time bound.`,
        );
      } else if (mirrorCode === MIRROR_FAIL_EXCEPTION) {
        const detail =
          mirrorException instanceof Error ? `${mirrorException.message}` : String(mirrorException);
        logger.error(
          `Note: mirror from ${effectivePeerUrl} threw an error (${detail}) — run 'yakcc federation mirror --remote ${effectivePeerUrl} --registry ${registryPath}' to see full output.`,
        );
      } else {
        logger.error(
          `Note: mirror from ${effectivePeerUrl} exited ${mirrorCode} — run 'yakcc federation mirror --remote ${effectivePeerUrl} --registry ${registryPath}' to see full output.`,
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // 8b. The search index (#2346)
  //
  // @decision DEC-CLI-INIT-SEARCH-INDEX-001
  // @title `init` builds the module index the first lookup would otherwise build
  // @status accepted (#2346, exit criterion 4: the first lookup after init)
  // @rationale
  //   `yakcc_find_modules` (and the lookup built on it) embeds every root of the catalog into a
  //   module index on its first call unless the prompt hook's cache is next to the registry
  //   (DEC-MCP-PROMPT-SEARCH-001). Measured on a fresh install (2,669 roots), that made the first
  //   call 86–92 s against 35 s for the next, and an airgapped query after init failed because
  //   nothing had fetched the embedding model. So init builds that cache, after the mirror (which
  //   can add catalog rows, and the cache is keyed by them), with the embedding the find tool uses
  //   and the same key, and shows its progress. Building it loads the model, which provisions it
  //   for airgapped use. An airgapped init loads the model from the cache only, as the seed does.
  //   A failure is a note, not an error: the first lookup builds the index as before.
  // -------------------------------------------------------------------------

  if (existsSync(registryPath)) {
    const started = Date.now();
    try {
      const embed = await (async () => {
        if (opts?.embeddings !== undefined) {
          const p = opts.embeddings;
          return async (t: string) => ({ vector: await p.embed(t), model: p.modelId });
        }
        const { createLocalEmbeddingProvider } = await import("@yakcc/contracts");
        const p = createLocalEmbeddingProvider(undefined, undefined, { airgapped: isAirgapped });
        return async (t: string) => ({ vector: await p.embed(t), model: p.modelId });
      })();
      const { buildPromptIndex } = await import("@yakcc/mcp-registry/prompt-search");
      const { promptCacheFile } = await import("./hook-prompt.js");
      const build = (): Promise<number> => {
        let shown = 0;
        return buildPromptIndex({
          registryPath,
          cacheFile: promptCacheFile(registryPath),
          embed,
          onProgress: (done, total) => {
            if (done === 1) logger.log(`search index: embedding ${total} roots...`);
            const quarter = Math.floor((done * 4) / total);
            if (quarter > shown && done < total) {
              shown = quarter;
              logger.log(`search index: ${done} of ${total}`);
            }
          },
        });
      };
      // A model that did not download is tried again (#1667, steward 12-23 12:45): during an
      // outage at its host a fresh user's search would otherwise find nothing. Airgapped, the
      // cache is read once; trying again would read the same cache.
      let n = 0;
      for (let i = 1; ; i++) {
        try {
          n = await build();
          break;
        } catch (err) {
          if (!modelUnavailable(err) || isAirgapped || i >= MODEL_TRIES) throw err;
          const wait = opts?.modelRetryMs ?? 10_000;
          logger.log(
            `search index: the embedding model did not load (try ${i} of ${MODEL_TRIES}); again in ${wait / 1000} s`,
          );
          await new Promise((r) => setTimeout(r, wait));
        }
      }
      if (n > 0)
        logger.log(
          `search index: ${n} roots in ${((Date.now() - started) / 1000).toFixed(0)} s, so the first lookup does not build it`,
        );
      // The roots emitted once too (#2347): a new server's first lookup then runs its candidates
      // instead of emitting them, which outlasted its budget on a slower machine.
      if (n > 0) {
        const emitStarted = Date.now();
        try {
          const { emitProjectRoots } = await import("@yakcc/mcp-registry/prompt-search");
          const emitted = await emitProjectRoots(registryPath);
          if (emitted > 0)
            logger.log(
              `candidates: ${emitted} roots made runnable in ${((Date.now() - emitStarted) / 1000).toFixed(0)} s, so the first lookup runs them`,
            );
        } catch (err) {
          const detail = (err instanceof Error ? err.message : String(err)).split("\n")[0];
          logger.error(
            `Note: the roots were not made runnable ahead (${detail}); the first lookups do it.`,
          );
        }
      }
    } catch (err) {
      const detail = (err instanceof Error ? err.message : String(err)).split("\n")[0];
      // A model that did not load is no note: nothing can be searched until it does (#1667).
      if (modelUnavailable(err))
        logger.error(
          isAirgapped
            ? `Search will not work yet: the embedding model is not in its cache (${detail}). Put it in ~/.yakcc/models first (or the directory YAKCC_MODEL_CACHE names), then run \`yakcc init\` again.`
            : `Search will not work yet: the embedding model could not be downloaded (${detail}). Run \`yakcc init\` again in a few minutes; the model is fetched once and kept.`,
        );
      else
        logger.error(
          `Note: the search index was not built (${detail}); the first lookup builds it.`,
        );
    }
  }

  // The MCP server's entry, run as `registry check` (#2346, steward 12-24 10:10): a server that
  // starts but cannot open the registry (a native module that did not install) cannot search,
  // and is said here instead of by a session's empty lookups. Reported, never fatal.
  // Claude Code's `.mcp.json`, or else the MCP file of the first agent set up by its files: every
  // one holds the same entry, so one check covers them (#2793 P2).
  const mcpFile = installedHooks.includes("claude-code")
    ? ".mcp.json"
    : installedHooks.map((n) => AGENT_SETUPS[n]?.mcpFile).find((f) => f !== undefined);
  const mcpCheck =
    mcpFile !== undefined && process.env.YAKCC_HOOK_VERIFY !== "off"
      ? verifyMcpEntry(targetDir, opts?.runHook, mcpFile)
      : null;

  // -------------------------------------------------------------------------
  // 9. Write / update .yakccrc.json
  //
  // New additive fields per DEC-CLI-INIT-002 (NG4: no version bump, additive only):
  //   - mode: "local" | "airgapped" | "global"
  //   - installedHooks: string[] (merged, deduped)
  // -------------------------------------------------------------------------

  const existingRc = readRc(targetDir);

  // The peer URL to record in federation.peers[] — either the explicit --peer
  // value or the default registry peer (DEC-WPE-DEFAULT-PEER-001). undefined
  // when --local or --airgapped (explicit offline opt-outs).
  const peerUrlToRecord =
    mode === "global" ? (effectivePeerUrl ?? peerUrl ?? DEFAULT_REGISTRY_PEER_URL()) : undefined;

  // @decision DEC-EMBED-ENV-RESOLUTION-001 (WI-778): persist embedding provider to rc.
  // If YAKCC_EMBEDDING_PROVIDER is set at init time, record it in .yakccrc.json so
  // subsequent CLI invocations use the same provider without requiring env vars to be set.
  // API keys are NOT stored (security boundary); users must set key env vars each session.
  const embeddingConfig: YakccEmbeddingConfig | undefined = (() => {
    const providerKind = process.env.YAKCC_EMBEDDING_PROVIDER;
    if (!providerKind || providerKind === "local") return undefined;
    if (providerKind === "openai") {
      const config: YakccEmbeddingConfig = { provider: "openai" };
      if (process.env.YAKCC_EMBEDDING_MODEL) config.model = process.env.YAKCC_EMBEDDING_MODEL;
      if (process.env.YAKCC_EMBEDDING_DIMENSIONS) {
        const d = Number.parseInt(process.env.YAKCC_EMBEDDING_DIMENSIONS, 10);
        if (!Number.isNaN(d)) config.dimensions = d;
      }
      return config;
    }
    if (providerKind === "voyage") {
      const config: YakccEmbeddingConfig = { provider: "voyage" };
      if (process.env.YAKCC_EMBEDDING_MODEL) config.model = process.env.YAKCC_EMBEDDING_MODEL;
      return config;
    }
    if (providerKind === "openai-compatible") {
      const config: YakccEmbeddingConfig = { provider: "openai-compatible" };
      if (process.env.YAKCC_EMBEDDING_BASE_URL)
        config.baseUrl = process.env.YAKCC_EMBEDDING_BASE_URL;
      if (process.env.YAKCC_EMBEDDING_MODEL) config.model = process.env.YAKCC_EMBEDDING_MODEL;
      if (process.env.YAKCC_EMBEDDING_DIMENSION) {
        const d = Number.parseInt(process.env.YAKCC_EMBEDDING_DIMENSION, 10);
        if (!Number.isNaN(d)) config.dimension = d;
      }
      return config;
    }
    return undefined;
  })();

  let rc: YakccRc;
  if (existingRc !== null) {
    // Spread existing rc fields. Ensure registry is always set (a minimal rc created by
    // addInstalledHook in a per-IDE tail call may not have registry yet — WI-759).
    rc = {
      ...existingRc,
      mode,
      registry: existingRc.registry ?? { path: DEFAULT_REGISTRY_SUBPATH },
    };
    if (peerUrlToRecord !== undefined) {
      const existingFed = rc.federation as { peers: string[] } | undefined;
      if (existingFed === undefined) {
        rc = { ...rc, federation: { peers: [peerUrlToRecord] } };
      } else if (!existingFed.peers.includes(peerUrlToRecord)) {
        rc = { ...rc, federation: { peers: [...existingFed.peers, peerUrlToRecord] } };
      }
    }
    // Merge installedHooks (dedupe).
    const existingHooks = rc.installedHooks ?? [];
    const merged = [...new Set([...existingHooks, ...installedHooks])];
    rc = { ...rc, installedHooks: merged };
    // Persist embedding config if newly provided (don't clobber existing config with undefined).
    if (embeddingConfig !== undefined) {
      rc = { ...rc, embeddings: embeddingConfig };
    }
  } else {
    rc = {
      version: 1,
      mode,
      registry: { path: DEFAULT_REGISTRY_SUBPATH },
      ...(peerUrlToRecord !== undefined ? { federation: { peers: [peerUrlToRecord] } } : {}),
      installedHooks,
      ...(embeddingConfig !== undefined ? { embeddings: embeddingConfig } : {}),
    };
  }
  if (arm !== undefined) rc = { ...rc, arm };

  // A global project is told once what it will send (DEC-CLI-NETWORK-MODES-001).
  // `--global` says it again, whether or not it was said before (#1667 01-02 05:30). A run under
  // YAKCC_AIRGAP=1 sends nothing, but the file it leaves says global, and a later session without
  // the variable sends: so it says now what will be sent then (the steward, #2956 06:00).
  const tellGlobal = mode === "global" && (asksGlobal || !noticeShown(targetDir, "global"));
  if (tellGlobal) {
    const notices = (rc.notices as Record<string, unknown> | undefined) ?? {};
    rc = { ...rc, notices: { ...notices, global: true } };
  }

  try {
    writeRc(targetDir, rc);
  } catch (err) {
    logger.error(`error: cannot write ${join(targetDir, RC_FILENAME)}: ${String(err)}`);
    return 1;
  }

  logger.log(`  ${RC_FILENAME}  written`);

  // -------------------------------------------------------------------------
  // 10. Print concise summary (G6: ≤6 lines on happy path)
  // -------------------------------------------------------------------------

  // In plain words, nothing a stranger has to look up (the steward, #1667 12-23 07:05): what was
  // installed, what the agent will do differently, what is sent and how to stop it, and one
  // command to try. What is sent, in a global project, is the notice on stderr.
  const telemetryDir = process.env.YAKCC_TELEMETRY_DIR ?? join(homedir(), ".yakcc", "telemetry");
  // As hooks-base's telemetry config reads it: "1" turns telemetry off.
  const telemetryOff = process.env.YAKCC_TELEMETRY_DISABLED === "1";
  // How the user runs this CLI again: `yakcc` is not on the PATH after `npx @yakcc/cli init`.
  // Another `yakcc` first on the PATH (#1667 01-02 05:30): a bare `yakcc` runs it, not this one.
  // YAKCC_PATH_CHECK=off skips the check (tests).
  const pathCheck = process.env.YAKCC_PATH_CHECK !== "off";
  const other = pathCheck ? otherYakccOnPath(pkg.version) : undefined;
  // A bare `yakcc` is printed only when the `yakcc` on the PATH is this version; otherwise the
  // pinned npx form (#1667 01-02 05:45, item 6: the owner's PATH had an older one).
  const bare = selfCommand(process.argv[1], targetDir);
  const self =
    bare === "yakcc" && pathCheck && (other !== undefined || yakccOnPath() === undefined)
      ? `npx @yakcc/cli@${pkg.version}`
      : bare;
  // Only Claude Code is supported (SUPPORTED_AGENTS); an agent in AGENT_SETUPS is set up by its files, not run; the others' installers write markers
  // and stubs their agents do not read (#2793 P2, lane:c 12-28 16:45 on #1667). Said so, not
  // claimed, until each has its gate step.
  const working = installedHooks.filter((n) => SUPPORTED_AGENTS.includes(n));
  const setUp = installedHooks.filter((n) => AGENT_SETUPS[n] !== undefined);
  const unfinished = installedHooks.filter(
    (n) => !SUPPORTED_AGENTS.includes(n) && AGENT_SETUPS[n] === undefined,
  );
  const agentLine =
    installedHooks.length > 0
      ? [
          working.length > 0
            ? `Your coding agent (${working.join(", ")}) now looks there before it writes a generic function (parsing, formatting, hashing, dates), and uses one that fits instead of writing it.`
            : "",
          ...setUp.map((n) => {
            const a = AGENT_SETUPS[n] as AgentSetup;
            return `Set up for ${n}: the MCP server and the rules are where ${a.label} reads them, as its documentation (${a.docs.url}) said on ${a.docs.read}. yakcc has not been run in ${a.label} yet.`;
          }),
          unfinished.length > 0
            ? `Not yet set up for ${unfinished.join(", ")}: yakcc does not yet write the MCP and rules files ${unfinished.length > 1 ? "those agents read" : "that agent reads"}. Add the MCP server by hand (\`${self} mcp\`), as docs/INTEGRATION.md says.`
            : "",
        ]
          .filter(Boolean)
          .join("\n")
      : skipHooks
        ? `No coding agent was set up (--skip-hooks): nothing changes in how it works until you run \`${self} init --ide <name>\`.`
        : "No coding agent was found to set up: see the tip below.";
  logger.log("");
  // The resolved directory: `init` in the current directory printed "Installed in .." (#2346).
  logger.log(
    `yakcc is set up in ${resolve(targetDir)}: ${
      seedCount > 0
        ? `${seedCount} small, tested pieces of code ready to reuse, in .yakcc/registry.sqlite.`
        : "an empty registry in .yakcc/registry.sqlite."
    }`,
  );
  logger.log(agentLine);
  const failedHooks = hookChecks.filter((c) => !c.ok);
  if (hookChecks.length > 0 && failedHooks.length === 0)
    logger.log(
      `Hooks verified: the ${new Set(hookChecks.map((c) => c.command)).size} commands in ${[...new Set(hookChecks.map((c) => c.file))].join(", ")} ran through the shell.`,
    );
  // Another version's files, or an earlier `init --ide`'s, for agents this run did not set up: named,
  // not verified or counted (#1667 01-02 05:45, item 6).
  const leftovers = leftoverHookFiles(targetDir, opts?.overrideHome ?? homedir(), installedHooks);
  if (leftovers.length > 0)
    logger.log(
      `Found yakcc files this run did not write, from another version or an earlier \`init --ide\`: ${leftovers.map((l) => l.file).join(", ")}. This setup does not use them; \`${self} uninstall --ide ${[...new Set(leftovers.map((l) => l.ide))].join(",")}\` removes them.`,
    );
  if (mcpCheck?.ok)
    logger.log(
      `MCP server verified: \`${mcpCheck.command}\` opened the registry (${mcpCheck.said.replace(/^registry opened: /, "")}).`,
    );
  else if (mcpCheck)
    logger.error(
      `warning: the MCP server in ${mcpFile} could not open the registry: \`${mcpCheck.command}\` ${mcpCheck.said}. Your agent's lookups will say they cannot search until it can. If a native module (better-sqlite3) did not install, check free disk space and your network, then run \`yakcc init\` again.`,
    );
  // A hook that ran only through npx: it works, at npx's cost per call (0.2 s to 0.7 s).
  for (const c of new Map(hookChecks.filter((x) => x.fellBack).map((x) => [x.command, x])).values())
    logger.error(
      `warning: the launcher in ${c.file} did not run (\`node ${LAUNCHER_FILE}\` ${c.fellBack}); that hook falls back to npx, which costs 0.2 s to 0.7 s a call. Run \`yakcc init\` again in the project's root.`,
    );
  for (const c of failedHooks)
    logger.error(
      `warning: a hook in ${c.file} did not run: \`${c.command}\` ${c.why}. Your agent will run it the same way and go on without it, so yakcc will not see your requests or edits. Check that \`npx\` works in this project, then run \`yakcc init\` again.`,
    );
  logger.log(
    telemetryOff
      ? "Telemetry: off (YAKCC_TELEMETRY_DISABLED=1)."
      : `Telemetry: counts and hashes of what the agent looked up, never your source or prompts, written to ${telemetryDir}.`,
  );
  // yakcc's own places outside the project, named (the steward, #1667 12-25 15:40), and recorded so
  // `uninstall --purge` removes them only with the last project that uses them.
  recordProject(targetDir, opts?.overrideHome);
  logger.log(
    `Outside this project yakcc keeps only ${yakccHome(opts?.overrideHome)} (telemetry, the embedding model) and ${yakccCacheDir(opts?.overrideHome)} (the starter pack's download), shared by every project on this machine; \`${self} uninstall --purge\` in the last of them removes both.`,
  );
  if (tellGlobal) {
    // On stderr: a notice about the project, not part of the command's result.
    const notice = globalModeNotice(commonsUrl(), { telemetryOff, self });
    if (envAirgapped)
      notice[0] = `When ${process.env.YAKCC_AIRGAP === "1" ? "YAKCC_AIRGAP" : "YAKCC_AIRGAPPED"} is unset, this project is in global mode and will send:`;
    for (const line of notice) logger.error(line);
  } else if (mode !== "global" && !envAirgapped) {
    logger.log(
      mode === "local"
        ? "Mode: local. Nothing is sent from this project."
        : "Mode: airgapped. Nothing is sent from this project and nothing is fetched.",
    );
  }
  if (envAirgapped)
    logger.log(
      `Mode: airgapped for this run only (YAKCC_AIRGAP=1 in the environment): nothing was fetched and nothing is sent while it is set. The project stays ${mode} in ${RC_FILENAME}; unset YAKCC_AIRGAP and run \`${self} init\` again to ${mode === "global" ? "fetch the starter pack and peer with the commons" : "fetch the starter pack"}.`,
    );
  if (other !== undefined)
    logger.error(
      `warning: the \`yakcc\` first on your PATH (${other.path}) is version ${other.version}, not ${pkg.version}, which ran this init. A bare \`yakcc\` runs that one. Update it (\`npm install -g @yakcc/cli@${pkg.version}\`) or remove it (\`npm uninstall -g @yakcc/cli\`); this project's hooks run .yakcc/hook.mjs, not the PATH's \`yakcc\`.`,
    );
  // A mode kept from the file is said, with the one command that changes it (#1667 01-02 05:30).
  if (keptMode !== undefined)
    logger.log(
      `Kept mode ${keptMode} from ${RC_FILENAME} (chosen earlier with --${keptMode}). \`${self} init --global\` makes it global: it then peers with ${DEFAULT_REGISTRY_PEER_URL()} and each atom it stores is sent to ${commonsUrl()}.`,
    );
  // A flag that changed the project's mode is said in one line, with what the project now sends
  // (the steward, #1667 12-24 16:10): a project's mode changes only when a flag asks.
  if (
    (fileMode === "local" || fileMode === "airgapped" || fileMode === "global") &&
    fileMode !== mode
  ) {
    const why =
      peerUrl !== undefined
        ? "--peer"
        : asksGlobal
          ? "--global"
          : parsed.values.airgapped === true
            ? "--airgapped"
            : "--local";
    const sends =
      mode === "global"
        ? `each atom it stores is sent to ${commonsUrl()}`
        : mode === "local"
          ? "it sends nothing"
          : "it sends nothing and fetches nothing";
    logger.log(`Mode changed by ${why}: this project was ${fileMode}, now ${mode}; ${sends}.`);
  }
  // What a team commits once, named from what this run wrote (#2346, steward 12-23 08:45): the
  // agent's configuration and .yakcc/, whose .gitignore keeps this machine's files out.
  const wrote = writtenSince(configBefore, configSnapshot(resolve(targetDir)));
  // Run again over an earlier setup (an upgrade, #1667 12-23 16:10): say what this run changed.
  if (yakccDirExists)
    logger.log(
      wrote.length > 0
        ? `This project was set up before; this run changed: ${wrote.join(", ")}.`
        : "This project was set up before; this run changed none of its files.",
    );
  logger.log(
    `Commit ${[...wrote, existsSync(join(targetDir, LAUNCHER_FILE)) ? `.yakcc/ (with ${LAUNCHER_FILE}, which runs the hooks)` : ".yakcc/"].join(", ")} so your team shares this setup (.yakcc/.gitignore keeps the registry and caches out). .yakcc/manifest.json lists the functions this project uses from yakcc; \`${self} build\` writes them into .yakcc/atoms/.`,
  );
  // `--roots`: the functions packages export, as the agent's lookup sees them. Without it the
  // search ranks every atom, and on the starter pack this question's answer is not on the first
  // page (12-23).
  if (seedCount > 0)
    logger.log(
      `Try it: ${self} query "format a number of bytes as a human-readable string" --roots`,
    );

  // @decision DEC-CLI-INIT-NO-IDE-HINT-001 (WI-687-S7 / #746 AC2)
  // title: When auto-detect finds nothing and --skip-hooks was not passed, surface a
  //        structured hint so the first-30-seconds GTM surface does not dead-end silently.
  // status: accepted (WI-746-S7)
  // rationale:
  //   AC2 of #746 requires the user to receive actionable guidance when no IDE config
  //   dirs are found. A silent "Hooks: no IDEs detected." leaves a fresh user with no
  //   recovery path. The hint is non-interactive (parent plan NG6 / DEC-CLI-INIT-002:
  //   init must remain scriptable and non-blocking on stdin). The IDE list is derived
  //   from KNOWN_IDE_NAMES — NOT a hand-typed parallel list — so the hint never drifts
  //   when a future S-slice adds a 7th adapter (Sacred Practice #12 / DEC-WI687-SLICING-001).
  if (!skipHooks && installedHooks.length === 0) {
    logger.log("  Tip: no IDE config dirs found in your home directory. Re-run with");
    logger.log(`       \`${self} init --ide <name>\` to install for a specific IDE`);
    logger.log(`       (supported: ${KNOWN_IDE_NAMES.join(", ")}),`);
    logger.log(`       or \`${self} init --skip-hooks\` to skip hook setup entirely.`);
  }

  // (No adapter hints: `yakcc shave` raises C, C++, Rust and Python itself, #1652, and refuses Go.
  // `--skip-polyglot-hints` and YAKCC_POLYGLOT_HINTS are still accepted, and do nothing.)

  return 0;
}

/**
 * The settings of the arm in force for what `init` writes, as projectArm reads it: YAKCC_ARM when
 * set and not empty, else the project's arm (#2346 12-24, cneckar/yakcc#2559).
 */
export function armSettingsInForce(
  projectArm: string | undefined,
  env: NodeJS.ProcessEnv,
): ArmSettings {
  const envArm = env.YAKCC_ARM;
  const inForce = envArm !== undefined && envArm !== "" ? envArm : projectArm;
  return {
    ...ARM_SETTINGS,
    ...(inForce !== undefined && Object.hasOwn(ARMS, inForce) ? ARMS[inForce] : {}),
  };
}
