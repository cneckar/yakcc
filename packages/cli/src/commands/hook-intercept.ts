// SPDX-License-Identifier: Apache-2.0
//
// hook-intercept.ts - Phase-2 stdin-reading subprocess for yakcc tool-call interception
//
// @decision DEC-CLI-HOOK-INTERCEPT-001
// title: yakcc hook-intercept delegates to executeRegistryQueryWithSubstitution; no direct telemetry write
// status: updated (WI-831) — Phase-1 contract superseded by Phase-2 substrate delegation.
// rationale:
//   Phase-1 (WI-753) hard-coded five TelemetryEvent fields with placeholder values and
//   appended the event directly from the CLI seam. Phase-2 (WI-831) replaces those five
//   lines with a single substrate call: executeRegistryQueryWithSubstitution() already
//   calls captureTelemetry() internally (packages/hooks-base/src/index.ts:640-657).
//   Sacred Practice #12 (one telemetry writer): the CLI no longer constructs or appends
//   a TelemetryEvent. The substrate is the single JSONL write site.
//   Phase-1 historical record preserved in MASTER_PLAN.md for archeology.
//   See DEC-WI831-WIRE-001 below.
//
// @decision DEC-WI831-WIRE-001
// title: hook-intercept Phase-2 — delegates to executeRegistryQueryWithSubstitution; telemetry-only delivery
// status: decided (WI-831)
// rationale:
//   The CLI seam opens the registry, builds an EmissionContext from intentText, and calls
//   executeRegistryQueryWithSubstitution(). The substrate handles:
//     - Registry query (findCandidatesByIntent KNN via sqlite-vec)
//     - Substitution decision (the one auto-accept rule, #1662: score > 0.92, or > 0.85 with gap > 0.05)
//     - Enforcement layers L1-L4
//     - captureTelemetry() with real atomHash, candidateCount, topScore, substituted, outcome
//   The hook returns 0 with empty stdout regardless of substitution result (DEC-WI831-006:
//   inline injection is a separate WI). The 500ms hard cap (DEC-WI831-002) uses Promise.race
//   with a configurable timer seam (HookInterceptOptions.schedulerFn) for test control.
//
// @decision DEC-CLI-HOOK-INTERCEPT-FAIL-SILENT-001
// title: Any exception inside hook-intercept body must be swallowed; process always exits 0
// status: decided (WI-753), preserved (WI-831)
// rationale:
//   Claude Code PreToolUse contract interprets non-zero exit code as "block the tool call".
//   Telemetry-write failure (disk full, permission denied) blocking the user Edit/Write/MultiEdit
//   is a worse failure mode than losing one telemetry line. D-HOOK-3 latency budget and the
//   hook-layer ADR principle "hook must never block tool emission" override Sacred Practice #5
//   (fail loudly) for this specific surface. The override is BOUNDED to hook-intercept only.

import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { REASON_CODES, projectArm, sessionHeldOut } from "@yakcc/contracts";
import {
  DEFAULT_REGISTRY_HIT_THRESHOLD,
  HOOK_LATENCY_BUDGET_MS,
  REUSE_GATE_DECIDED_DENIAL,
  REUSE_GATE_NONE,
  adviseForEmission,
  agentTranscriptPath,
  appendSessionEvent,
  codeLines,
  describeCode,
  eventsHoldCards,
  eventsSessionId,
  executeRegistryQueryWithSubstitution,
  funnelRecorder,
  funnelSessionId,
  loadSessionState,
  readSessionEvents,
  reuseGate,
  saveSessionState,
  transcriptShowsSearch,
} from "@yakcc/hooks-base";
import type { EmissionContext } from "@yakcc/hooks-base";
import { resolveSessionId, resolveTelemetryDir } from "@yakcc/hooks-base/telemetry.js";
import { openRegistry, projectRegistryPath } from "@yakcc/registry";
import type { Logger } from "../index.js";
import { readRc } from "../lib/yakccrc.js";
import { FUNNEL_FLUSH_MS } from "./hook-prompt.js";
import { projectSends } from "./written-instead-send.js";

// ---------------------------------------------------------------------------
// Latency budget constants
// ---------------------------------------------------------------------------

/**
 * Soft budget (from substrate) — substrate's own HOOK_LATENCY_BUDGET_MS is 200ms.
 * Retained here for documentary visibility; the substrate enforces this internally.
 *
 * @decision DEC-WI831-002 (latency budget § substrate soft budget)
 */
const _SUBSTRATE_SOFT_BUDGET_MS = HOOK_LATENCY_BUDGET_MS;
void _SUBSTRATE_SOFT_BUDGET_MS; // consumed for documentation only

/**
 * Hard cap imposed at the CLI seam. If the substrate call does not resolve
 * within 500ms, the timer wins, the hook exits 0 with no telemetry written.
 *
 * @decision DEC-WI831-002 (latency budget § hard cap)
 */
export const CLI_HOOK_LATENCY_HARD_CAP_MS = 500;

// ---------------------------------------------------------------------------
// Windows-illegal filename character sanitization
// ---------------------------------------------------------------------------

/**
 * Characters that are illegal in Windows file names.
 * Session IDs from Claude Code are UUIDs (colon-free), but we guard anyway
 * because a malformed session_id could contain path-breaking characters.
 *
 * @decision DEC-CLI-HOOK-INTERCEPT-001 (risk mitigation section 10)
 * Reject session IDs containing Windows-illegal filename chars and fall back
 * to resolveSessionId(). This prevents path injection via crafted stdin JSON.
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control char range for Windows filename safety
const WINDOWS_ILLEGAL_FILENAME_RE = /[<>:"/\\|?*\x00-\x1f]/;

function sanitizeSessionId(raw: string): string | null {
  if (WINDOWS_ILLEGAL_FILENAME_RE.test(raw)) return null;
  return raw;
}

// ---------------------------------------------------------------------------
// Tool name allowlist (intercepts Edit/Write/MultiEdit)
// ---------------------------------------------------------------------------

const ALLOWED_TOOL_NAMES = new Set<string>(["Edit", "Write", "MultiEdit"]);

// ---------------------------------------------------------------------------
// SchedulerFn — injectable timer abstraction for tests
// ---------------------------------------------------------------------------

/**
 * Returns a Promise that resolves after `ms` milliseconds using the provided
 * scheduler function. In production, uses `globalThis.setTimeout`. In tests,
 * the `schedulerFn` is replaced with a zero-delay or never-resolving stub.
 *
 * @decision DEC-WI831-002 (latency budget § timer injection seam)
 */
type SchedulerFn = (ms: number) => Promise<void>;

const DEFAULT_SCHEDULER: SchedulerFn = (ms: number) =>
  new Promise<void>((resolve) => {
    const id = globalThis.setTimeout(resolve, ms);
    // Unref so the timer doesn't keep the process alive past the tool call.
    if (typeof (id as unknown as { unref?: () => void }).unref === "function") {
      (id as unknown as { unref: () => void }).unref();
    }
  });

// ---------------------------------------------------------------------------
// HookInterceptOptions - TEST-ONLY injection seam
// ---------------------------------------------------------------------------

/**
 * Optional injection points for hookIntercept, enabling in-process testing
 * without spawning a subprocess or writing to the real home directory.
 *
 * In production, all defaults resolve to the real implementations.
 * In tests, inject NodeJS.ReadableStream stubs, tmpdir paths, substrate stubs,
 * and timer stubs to prove the silent-fail and latency-cap contracts.
 *
 * @decision DEC-WI831-002 (schedulerFn seam for timeout enforcement tests)
 * @decision DEC-WI831-003 (telemetryDir / registryPath injection for missing-registry tests)
 */
export interface HookInterceptOptions {
  /** Whether the session is held out (#2457); from its id and project by default. */
  readonly heldOut?: boolean;
  /**
   * Readable stream to read stdin from.
   * Defaults to process.stdin. Tests inject Readable.from([Buffer]).
   */
  stdin?: NodeJS.ReadableStream;
  /**
   * Directory where JSONL telemetry files are written.
   * Defaults to resolveTelemetryDir(). Tests inject mkdtempSync path.
   * This value is passed through to the substrate's captureTelemetry call.
   */
  telemetryDir?: string;
  /**
   * Path to the SQLite registry file.
   * Defaults to projectRegistryPath() (DEC-REGISTRY-PROJECT-PATH-001).
   * Tests inject a path to a fixture registry or a nonexistent path.
   * @decision DEC-WI831-003 (registry resolution)
   */
  registryPath?: string;
  /**
   * Timestamp function.
   * Defaults to Date.now. Tests can pin for deterministic latencyMs.
   */
  now?: () => number;
  /**
   * Timer scheduler for the 500ms hard cap (DEC-WI831-002).
   * Defaults to globalThis.setTimeout-based DEFAULT_SCHEDULER.
   * Tests inject a zero-delay scheduler (fast timeout) or never-resolving scheduler.
   */
  schedulerFn?: SchedulerFn;
  /**
   * executeRegistryQueryWithSubstitution implementation.
   * Defaults to the real function from @yakcc/hooks-base.
   * Tests inject a stub that resolves/rejects/hangs to prove substrate-delegation,
   * fail-silent, and timeout-enforcement contracts.
   *
   * NOTE: The injectable is typed to match the real substrate signature so callers
   * cannot accidentally pass an incompatible stub.
   */
  executeSubstrateFn?: typeof executeRegistryQueryWithSubstitution;
  /**
   * Where the substrate (embedding query, telemetry, Layers 4–5, atomize) runs (#1654):
   * "background" hands the payload to a detached `yakcc hook-intercept --background` and returns
   * at once; "inline" runs it here under the hard cap, as before. Defaults to "inline" when
   * executeSubstrateFn is injected (tests), else "background".
   */
  substrate?: "inline" | "background";
  /** Where the hook's JSON for the IDE goes. Defaults to process.stdout. Tests collect it. */
  writeOut?: (text: string) => void;
  /** Spawns the background substrate. Tests inject a recorder. */
  spawnBackground?: (payload: string) => void;
  /** Session files directory. Defaults to ~/.yakcc/sessions (YAKCC_SESSIONS_DIR). */
  sessionsDir?: string;
}

/** The background substrate's time limit: it blocks no edit, so it may finish its work. */
export const BACKGROUND_SUBSTRATE_CAP_MS = 30_000;

/** The tail of a transcript, where a recent tool call is: at most `bytes` of it. */
function transcriptTail(path: unknown, bytes = 2 * 1024 * 1024): string {
  if (typeof path !== "string" || path.length === 0) return "";
  try {
    const size = statSync(path).size;
    const start = Math.max(0, size - bytes);
    const fd = openSync(path, "r");
    try {
      const buf = Buffer.alloc(size - start);
      readSync(fd, buf, 0, buf.length, start);
      return buf.toString("utf-8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return "";
  }
}

/** Start `yakcc hook-intercept --background` detached, with the payload on its stdin. */
function spawnDetachedSubstrate(payload: string): void {
  const bin = process.argv[1];
  if (bin === undefined) return;
  const child = spawn(process.execPath, [bin, "hook-intercept", "--background"], {
    detached: true,
    stdio: ["pipe", "ignore", "ignore"],
    env: process.env,
  });
  child.on("error", () => {});
  child.stdin?.on("error", () => {});
  child.stdin?.end(payload);
  child.unref();
}

/**
 * Whether hook-atomized code is contributed to the commons (#1654): only when `.yakccrc.json`
 * opts in with `"hook": { "contribute": true }`, and only in global mode (makeCommonsBinding asks
 * the mode). Off by default: an agent's code goes public only by the user's choice.
 */
function hookContributes(): boolean {
  const rc = readRc(".") as { hook?: { contribute?: unknown } } | null;
  return rc?.hook?.contribute === true;
}

// ---------------------------------------------------------------------------
// Main handler
// ---------------------------------------------------------------------------

/**
 * Phase-2 hook-intercept subprocess handler.
 *
 * Reads stdin to EOF, parses the PreToolUse JSON, builds an EmissionContext,
 * opens the local registry, and delegates to executeRegistryQueryWithSubstitution.
 * The substrate writes telemetry internally. The hook always exits 0 with empty
 * stdout — substituted code is NOT injected (DEC-WI831-006; telemetry-only delivery).
 *
 * ALWAYS returns 0 -- even on parse failure, missing registry, substrate error, or
 * any other exception. See DEC-CLI-HOOK-INTERCEPT-FAIL-SILENT-001.
 *
 * @param argv     - Remaining argv (unused; accepted for CLI handler parity).
 * @param logger   - Output sink. MUST NOT emit anything — logger is never called.
 *                   Accepted for CLI handler signature parity.
 * @param options  - Optional injection seam for testing. Production callers omit this.
 * @returns Always 0.
 */
export async function hookIntercept(
  argv: readonly string[],
  logger: Logger,
  options?: HookInterceptOptions,
): Promise<number> {
  // Suppress unused variable lint warning — argv and logger are accepted for
  // signature parity with other CLI handlers; the hook does not use them.
  void logger;

  const stdinStream = options?.stdin ?? process.stdin;
  const telemetryDir = options?.telemetryDir ?? resolveTelemetryDir();
  // The project's registry (DEC-REGISTRY-PROJECT-PATH-001, #1653): the environment, then
  // .yakccrc.json's registry.path, then .yakcc/registry.sqlite.
  const registryPath = options?.registryPath ?? projectRegistryPath();
  const now = options?.now ?? Date.now;
  const schedulerFn = options?.schedulerFn ?? DEFAULT_SCHEDULER;
  const executeSubstrate = options?.executeSubstrateFn ?? executeRegistryQueryWithSubstitution;
  const background = argv.includes("--background");
  const substrateMode =
    options?.substrate ?? (options?.executeSubstrateFn !== undefined ? "inline" : "background");
  const writeOut = options?.writeOut ?? ((t: string) => process.stdout.write(t));
  const spawnBackground = options?.spawnBackground ?? spawnDetachedSubstrate;
  const sessionDirArgs: [] | [string] =
    options?.sessionsDir !== undefined ? [options.sessionsDir] : [];

  void now; // `now` available for future latency measurements at CLI seam

  try {
    // -----------------------------------------------------------------------
    // Step 1: Read stdin to EOF
    // -----------------------------------------------------------------------
    const chunks: Buffer[] = [];
    for await (const chunk of stdinStream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
    }
    const stdinText = Buffer.concat(chunks).toString("utf-8").trim();

    if (!stdinText) {
      // Empty stdin -- no event to record; exit 0 silently.
      return 0;
    }

    // -----------------------------------------------------------------------
    // Step 2: Best-effort JSON parse
    // -----------------------------------------------------------------------
    let parsed: unknown;
    try {
      parsed = JSON.parse(stdinText);
    } catch {
      // Malformed JSON -- swallow and exit 0 per DEC-CLI-HOOK-INTERCEPT-FAIL-SILENT-001.
      return 0;
    }

    if (typeof parsed !== "object" || parsed === null) {
      return 0;
    }

    const payload = parsed as Record<string, unknown>;

    // -----------------------------------------------------------------------
    // Step 3: Extract tool_name -- gate on allowed set
    // -----------------------------------------------------------------------
    const toolName = payload.tool_name;
    if (typeof toolName !== "string" || !ALLOWED_TOOL_NAMES.has(toolName)) {
      // tool_name missing, wrong type, or not Edit/Write/MultiEdit -> drop silently.
      return 0;
    }

    // A held-out session (#2457): the edit hook holds no write and advises nothing.
    if (options?.heldOut ?? sessionHeldOut(payload.session_id)) return 0;

    // toolName is narrowed to "Edit" | "Write" | "MultiEdit" by the Set check above.
    const validToolName = toolName as "Edit" | "Write" | "MultiEdit";

    // -----------------------------------------------------------------------
    // Step 4: Extract session_id
    // Precedence: payload.session_id > CLAUDE_SESSION_ID env > process-UUID fallback
    // -----------------------------------------------------------------------
    let sessionId: string;
    const payloadSessionId = payload.session_id;
    if (typeof payloadSessionId === "string" && payloadSessionId.length > 0) {
      const sanitized = sanitizeSessionId(payloadSessionId);
      sessionId = sanitized ?? resolveSessionId();
    } else {
      sessionId = resolveSessionId();
    }

    // -----------------------------------------------------------------------
    // Step 5: Extract intent text (derivation: new_string -> content -> "")
    // -----------------------------------------------------------------------
    const toolInput =
      typeof payload.tool_input === "object" && payload.tool_input !== null
        ? (payload.tool_input as Record<string, unknown>)
        : {};
    const intentText =
      typeof toolInput.new_string === "string"
        ? toolInput.new_string
        : typeof toolInput.content === "string"
          ? toolInput.content
          : "";

    // -----------------------------------------------------------------------
    // Step 6: Gate on registry existence (DEC-WI831-003)
    // If the registry file does not exist, exit 0 with no telemetry write.
    // The top-level catch would handle the openRegistry throw too, but an
    // explicit existsSync gate makes the behavior observable in tests.
    // -----------------------------------------------------------------------
    if (!existsSync(registryPath)) {
      // DEC-WI831-003: absent registry → silent no-op; no telemetry event written.
      return 0;
    }

    // -----------------------------------------------------------------------
    // Step 7 NEW: Open registry + delegate to substrate with 500ms hard cap
    // (DEC-WI831-002, DEC-WI831-003, DEC-WI831-004)
    //
    // The substrate (executeRegistryQueryWithSubstitution) handles:
    //   - KNN query via sqlite-vec
    //   - Enforcement layers L1-L4
    //   - Substitution decision (D2 auto-accept)
    //   - captureTelemetry() with real atomHash, candidateCount, topScore,
    //     substituted, outcome (Sacred Practice #12: single JSONL writer)
    //
    // DEC-WI831-006, revised (#1654, DEC-HOOK-ADVICE-001): the hook still never rewrites the
    // edit and always exits 0, but its result now reaches the model. The foreground gives
    // advice as PreToolUse additionalContext within the cap; the substrate runs detached in
    // `hook-intercept --background`, where a cold embedding (over a second) has time.
    // -----------------------------------------------------------------------
    // --- Foreground (#1654): advise the model within the hard cap; never block the edit. -------
    if (!background) {
      // The reuse gate (#1822, DEC-HOOK-REUSE-GATE-001): candidates were shown for the request
      // and none was looked at, so this write waits. A denial is the hook's whole answer.
      //
      // What the session did is read from its events (#2957, DEC-HOOK-SESSION-EVENTS-001): the
      // prompt hook, the MCP server and this hook record there, whichever agent acted, keyed by the
      // session id every agent of the session shares. The transcripts are read for a NONE in the
      // model's reply, which only they hold: the main one (its `transcript_path`, the main
      // session's even inside a subagent) and the writing subagent's own (`agent_id`).
      const mainTranscript = transcriptTail(payload.transcript_path);
      const agentId = typeof payload.agent_id === "string" ? payload.agent_id : undefined;
      const agentFile =
        agentId !== undefined && typeof payload.transcript_path === "string"
          ? agentTranscriptPath(payload.transcript_path, agentId)
          : undefined;
      const agentTranscript =
        agentFile !== undefined && existsSync(agentFile) ? transcriptTail(agentFile) : undefined;
      const eventsId = eventsSessionId(payload.session_id);
      const events =
        eventsId !== undefined ? readSessionEvents(eventsId, ...sessionDirArgs) : undefined;
      const filePath = typeof toolInput.file_path === "string" ? toolInput.file_path : undefined;
      // With no events that hold cards (a session begun before the upgrade), the transcript is
      // read as before; a subagent whose own transcript cannot be read is then let through.
      const gate =
        !eventsHoldCards(events) && agentId !== undefined && agentTranscript === undefined
          ? undefined
          : reuseGate({
              transcript: mainTranscript,
              ...(filePath !== undefined ? { filePath } : {}),
              code: intentText,
              ...(agentTranscript !== undefined ? { agentTranscript } : {}),
              ...(events !== undefined ? { events } : {}),
            });
      if (gate !== undefined) {
        if (eventsId !== undefined)
          appendSessionEvent(
            eventsId,
            {
              e: "denied",
              at: Date.now(),
              ...(agentId !== undefined ? { agent: agentId } : {}),
              ...(filePath !== undefined ? { file: filePath } : {}),
              ...(gate.includes(REUSE_GATE_DECIDED_DENIAL) ? { decided: true } : {}),
            },
            ...sessionDirArgs,
          );
        const recorder = funnelRecorder({ sessionId: funnelSessionId(payload.session_id) });
        recorder.record("gate.held", {
          why: gate.includes(REUSE_GATE_DECIDED_DENIAL) ? "decided-not-fetched" : "not-searched",
        });
        await recorder.flush(FUNNEL_FLUSH_MS);
        writeOut(
          `${JSON.stringify({
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "deny",
              permissionDecisionReason: gate,
            },
          })}\n`,
        );
        return 0;
      }
      // The file, let through (#2960 row 2): a later request's cards do not hold it again.
      if (eventsId !== undefined && filePath !== undefined && /\.(?:[cm]?[jt]sx?)$/i.test(filePath))
        appendSessionEvent(
          eventsId,
          { e: "released", at: Date.now(), file: filePath },
          ...sessionDirArgs,
        );
      // The write, kept for contribution (#2957): what any agent of the session wrote after a
      // lookup it took no module from is paired from these at the session's end. Only a project
      // that sends keeps them; the texts stay on this machine unless that pairing sends one.
      if (
        eventsId !== undefined &&
        filePath !== undefined &&
        projectSends(typeof payload.cwd === "string" ? payload.cwd : process.cwd())
      ) {
        const texts = [toolInput.content, toolInput.new_string]
          .concat(
            Array.isArray(toolInput.edits)
              ? (toolInput.edits as { new_string?: unknown }[]).map((e) => e.new_string)
              : [],
          )
          .filter((t): t is string => typeof t === "string" && t.trim() !== "");
        if (texts.length > 0)
          appendSessionEvent(
            eventsId,
            {
              e: "write",
              at: Date.now(),
              ...(agentId !== undefined ? { agent: agentId } : {}),
              file: filePath,
              texts,
            },
            ...sessionDirArgs,
          );
      }
      if (intentText.includes(REUSE_GATE_NONE)) {
        // Field feedback (#2029): code written under a NONE: its size, and a reason only when
        // the model gave one of the registry's codes. Never its words.
        const said = new RegExp(`${REUSE_GATE_NONE}\\s+([a-z-]+)`).exec(intentText)?.[1];
        const recorder = funnelRecorder({ sessionId: funnelSessionId(payload.session_id) });
        recorder.record("none", {
          lines: codeLines(intentText),
          reason: (REASON_CODES as readonly string[]).includes(said ?? "") ? said : undefined,
        });
        await recorder.flush(FUNNEL_FLUSH_MS);
      }
      const state = loadSessionState(sessionId, ...sessionDirArgs);
      let { advisedUnsearched, advisories } = state;
      const advise = (async () => {
        const reg = await openRegistry(registryPath);
        try {
          const lexical = reg.findCandidatesLexical?.bind(reg);
          return await adviseForEmission({
            code: intentText,
            ...(lexical !== undefined ? { lookup: lexical } : {}),
            searched:
              transcriptShowsSearch(
                agentTranscript ? `${mainTranscript}\n${agentTranscript}` : mainTranscript,
              ) ||
              (events?.some((e) => e.e === "lookup" || e.e === "fetch") ?? false),
            advisedUnsearched,
            // The no-route arm (#2347): no size floor on the hook's candidates.
            ...(projectArm(undefined, process.env).settings.noRoute ? { routeLines: 0 } : {}),
          });
        } finally {
          await reg.close().catch(() => {});
        }
      })();
      const advice = await Promise.race([
        advise.catch(() => undefined),
        schedulerFn(CLI_HOOK_LATENCY_HARD_CAP_MS).then(() => undefined),
      ]);
      // On a timeout, say nothing: the cap holds.
      if (advice !== undefined) {
        writeOut(
          `${JSON.stringify({
            hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: advice.message },
          })}\n`,
        );
        advisories++;
        if (advice.kind === "search-first") advisedUnsearched = true;
      }
      saveSessionState(sessionId, { advisedUnsearched, advisories }, ...sessionDirArgs);
      if (substrateMode === "background") {
        spawnBackground(stdinText);
        return 0;
      }
    }

    // --- Substrate: inline (tests) or in the detached background process. -------------------
    const prior = loadSessionState(sessionId, ...sessionDirArgs);
    // Loaded only when it sends: @yakcc/federation's index carries the native backend's tables,
    // which the hook-only entry does not load otherwise (#1667 12-23 22:05, ruling 2).
    const commons =
      background && hookContributes()
        ? (await import("../lib/commons-submit.js")).makeCommonsBinding({ registryPath })
        : { commonsSubmit: undefined, bind: () => {} };
    const registry = await openRegistry(registryPath, {
      ...(commons.commonsSubmit !== undefined ? { commonsSubmit: commons.commonsSubmit } : {}),
    });
    commons.bind(registry);
    // The query is a description of the code, not the code (DEC-HOOK-CODE-INTENT-001): the raw
    // text nearly always failed Layer 1's 20-word limit before the registry was asked.
    const ctx: EmissionContext = { intent: describeCode(intentText)?.query ?? intentText };
    const originalCode = intentText;

    const substrateCall = executeSubstrate(registry, ctx, originalCode, validToolName, {
      threshold: DEFAULT_REGISTRY_HIT_THRESHOLD,
      sessionId,
      telemetryDir,
    });

    // 500ms hard cap: if the substrate doesn't resolve in time, the timer fires.
    // Either branch resolves to undefined; we don't inspect the substrate's return.
    // On timeout, the substrate's in-flight work is orphaned but harmless — it
    // will finish writing its own telemetry whenever it completes.
    // No duplicate hook-side write can occur (there is no hook-side write).
    await Promise.race([
      substrateCall,
      schedulerFn(background ? BACKGROUND_SUBSTRATE_CAP_MS : CLI_HOOK_LATENCY_HARD_CAP_MS),
    ]);
    // Layers 4 and 5 recorded during the substrate persist for the session's next call.
    saveSessionState(
      sessionId,
      { advisedUnsearched: prior.advisedUnsearched, advisories: prior.advisories },
      ...sessionDirArgs,
    );
  } catch {
    // Top-level catch: swallows ANY exception — stdin read error, JSON parse,
    // openRegistry failure (missing file, corrupt DB), substrate error, anything.
    // DEC-CLI-HOOK-INTERCEPT-FAIL-SILENT-001: the hook must NEVER block the user tool call.
  }

  // ALWAYS exit 0. Claude Code interprets non-zero as "block the tool call".
  return 0;
}
