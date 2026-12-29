// SPDX-License-Identifier: Apache-2.0
/**
 * funnel.ts: the recorder for field-feedback funnel events (DEC-FIELD-FEEDBACK-001, #2029).
 *
 * Every event is recorded on this machine, always: one line per event in
 * `<telemetry dir>/funnel/<session>.jsonl` (beside, not among, the edit hook's own files, which
 * `yakcc stats` reads as version-2 sessions), each line a version-3 envelope holding that one event
 * with its session context, so the file reads on its own (`yakcc stats`, #2031).
 *
 * What leaves the machine follows the network mode, exactly as the edit hook's telemetry does
 * (`resolveTelemetryConfig`): only a `global` project sends, and only `wireEvent`'s output,
 * batched into version-3 envelopes to the telemetry endpoint over https (or plain http to this
 * machine, for a local collector or the ship gate's listener). A `file://` endpoint gets the
 * wire envelopes in a file instead. Nothing here throws to its caller.
 */

import { randomBytes, randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FIELD_FEEDBACK_SCHEMA_VERSION,
  type FunnelEnvelope,
  type FunnelEvent,
  HOLDOUT_ARM,
  type SessionContext,
  funnelEventErrors,
  projectArm,
  projectKey,
  sessionHeldOut,
  sessionTagsFromEnv,
  wireEvent,
} from "@yakcc/contracts";
import { resolveTelemetryConfig } from "./telemetry-config.js";

/** Plain http is accepted for this machine only. */
const LOOPBACK_HTTP = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/;
const BATCH_MS = 2000;
const BATCH_MAX = 50;
const FETCH_TIMEOUT_MS = 5000;

/**
 * A session id fit to name the session's file: Claude Code's are UUIDs. Anything else (a path, a
 * control character, an empty or very long string) is not one.
 */
export function funnelSessionId(raw: unknown): string | undefined {
  return typeof raw === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(raw) && !/^\.+$/.test(raw)
    ? raw
    : undefined;
}

export interface FunnelRecorderOptions {
  /**
   * The session the events belong to: the hook payload's `session_id`, else `CLAUDE_CODE_SESSION_ID`
   * (which Claude Code sets for the MCP server it starts: the same id its hooks are given), else
   * `CLAUDE_SESSION_ID`, else a new id. So one Claude Code session's hook and tool events join.
   */
  readonly sessionId?: string | undefined;
  /** Where the local file goes; YAKCC_TELEMETRY_DIR, or ~/.yakcc/telemetry. */
  readonly dir?: string;
  readonly env?: Record<string, string | undefined>;
  readonly context?: SessionContext;
  /** The directory whose project names the experiment arm (#2034); the process's by default. */
  readonly cwd?: string;
  /** yakcc's version, for the envelope's source. */
  readonly version?: string;
}

function packageVersion(): string {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const pkg = JSON.parse(readFileSync(resolve(join(here, "../package.json")), "utf8")) as {
      version?: string;
    };
    return typeof pkg.version === "string" ? pkg.version : "unknown";
  } catch {
    return "unknown";
  }
}

/** The model id when the environment gives one. */
export function modelFromEnv(
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  const m = env.YAKCC_MODEL ?? env.ANTHROPIC_MODEL ?? env.CLAUDE_MODEL;
  return m !== undefined && m !== "" && m.length <= 200 ? m : undefined;
}

/**
 * This install's salt for `context.project` (#2457): 32 random hex digits in the telemetry
 * directory, written on first use and never sent. Undefined when it can be neither read nor written.
 */
export function installSalt(dir: string): string | undefined {
  const file = join(dir, "project-salt");
  try {
    if (existsSync(file)) {
      const s = readFileSync(file, "utf8").trim();
      if (/^[0-9a-f]{32}$/.test(s)) return s;
    }
    mkdirSync(dir, { recursive: true });
    const s = randomBytes(16).toString("hex");
    writeFileSync(file, `${s}\n`, { flag: "w" });
    return s;
  } catch {
    return undefined;
  }
}

export class FunnelRecorder {
  readonly sessionId: string;
  readonly file: string;
  private context: SessionContext;
  private readonly source: FunnelEnvelope["source"];
  private readonly endpoint: string | null;
  private pending: FunnelEvent[] = [];
  private readonly inFlight = new Set<Promise<void>>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private warned = false;
  private readonly telemetryDir: string;
  private readonly projectDir: string;
  private projectTried = false;

  constructor(options: FunnelRecorderOptions = {}) {
    const env = options.env ?? process.env;
    this.sessionId =
      funnelSessionId(options.sessionId) ??
      funnelSessionId(env.CLAUDE_CODE_SESSION_ID) ??
      funnelSessionId(env.CLAUDE_SESSION_ID) ??
      randomUUID();
    const dir =
      options.dir ??
      env.YAKCC_TELEMETRY_DIR ??
      join(env.HOME ?? env.USERPROFILE ?? ".", ".yakcc", "telemetry");
    this.file = join(dir, "funnel", `${this.sessionId}.jsonl`);
    this.context = { ...(options.context ?? {}) };
    const model = modelFromEnv(env);
    if (this.context.model === undefined && model !== undefined)
      this.context = { ...this.context, model };
    // A benchmark runner's tags (#2793 P4), from the environment; a normal session has none.
    this.context = { ...sessionTagsFromEnv(env), ...this.context };
    // The project's experiment arm (#2034), when it is in one: always a known arm's name (an
    // unknown name is recorded as the default it falls back to), never the name as written.
    // A held-out session (#2457) carries the arm `holdout`, whatever arm its project names.
    try {
      if (
        this.context.arm === undefined &&
        sessionHeldOut(options.sessionId, options.cwd ?? process.cwd(), env)
      )
        this.context = { ...this.context, arm: HOLDOUT_ARM };
    } catch {
      // Not held out.
    }
    this.telemetryDir = dir;
    this.projectDir = options.cwd ?? process.cwd();
    if (this.context.arm === undefined) {
      try {
        const arm = projectArm(options.cwd ?? process.cwd(), env);
        if (arm.from !== "none") this.context = { ...this.context, arm: arm.arm };
      } catch {
        // No arm is read: the events carry none.
      }
    }
    this.source = {
      cliVersion: options.version ?? packageVersion(),
      platform: process.platform,
      nodeVersion: process.version,
    };
    let endpoint: string | null = null;
    try {
      const config = resolveTelemetryConfig(env);
      if (!config.disabled) {
        const e = config.endpoint;
        if (e.startsWith("file://") || e.startsWith("https://") || LOOPBACK_HTTP.test(e))
          endpoint = e;
      }
    } catch {
      endpoint = null;
    }
    this.endpoint = endpoint;
  }

  /** Whether events also leave the machine (a `global` project with telemetry on). */
  get sends(): boolean {
    return this.endpoint !== null;
  }

  /** Add to the session's context, e.g. the MCP client once `initialize` is done. */
  setContext(more: SessionContext): void {
    this.context = { ...this.context, ...more };
  }

  getContext(): SessionContext {
    return this.context;
  }

  /**
   * The project, as a salted hash (#2457): sessions grouped by project, the directory never sent.
   * Read when the first event is written, so a recorder that records nothing writes nothing.
   */
  private withProject(): void {
    if (this.projectTried || this.context.project !== undefined) return;
    this.projectTried = true;
    const salt = installSalt(this.telemetryDir);
    if (salt === undefined) return;
    try {
      this.context = { ...this.context, project: projectKey(this.projectDir, salt) };
    } catch {
      // No project is read: the events carry none.
    }
  }

  private envelope(events: readonly FunnelEvent[]): FunnelEnvelope {
    this.withProject();
    return {
      schemaVersion: FIELD_FEEDBACK_SCHEMA_VERSION,
      sessionId: this.sessionId,
      emittedAt: Date.now(),
      source: this.source,
      context: this.context,
      events,
    };
  }

  private warn(msg: string): void {
    if (this.warned) return;
    this.warned = true;
    process.stderr.write(`[yakcc funnel] ${msg}\n`);
  }

  /**
   * Record one event: on this machine always, and queued to send when the mode allows. An event
   * that does not meet the registry is not recorded (an emitter bug, reported once on stderr).
   * Fields that are undefined are dropped.
   */
  record(kind: string, fields: Record<string, unknown> = {}, request?: string): FunnelEvent | null {
    const e: Record<string, unknown> = { t: Date.now(), kind };
    if (request !== undefined) e.request = request;
    for (const [k, v] of Object.entries(fields)) if (v !== undefined) e[k] = v;
    const event = e as FunnelEvent;
    const errors = funnelEventErrors(event);
    if (errors.length > 0) {
      this.warn(`event not recorded: ${errors.join("; ")}`);
      return null;
    }
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      appendFileSync(this.file, `${JSON.stringify(this.envelope([event]))}\n`);
    } catch (err) {
      this.warn(`could not write ${this.file}: ${(err as Error).message}`);
    }
    if (this.endpoint !== null) {
      const wire = wireEvent(event);
      if (wire !== null) {
        this.pending.push(wire);
        if (this.pending.length >= BATCH_MAX) this.send();
        else if (this.timer === null) {
          this.timer = setTimeout(() => this.send(), BATCH_MS);
          this.timer.unref?.();
        }
      }
    }
    return event;
  }

  private send(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.pending.length === 0 || this.endpoint === null) return;
    const body = JSON.stringify(this.envelope(this.pending.splice(0, this.pending.length)));
    const p = this.post(this.endpoint, body);
    this.inFlight.add(p);
    void p.finally(() => this.inFlight.delete(p));
  }

  private async post(endpoint: string, body: string): Promise<void> {
    if (endpoint.startsWith("file://")) {
      try {
        const dir = join(endpoint.slice("file://".length), "funnel");
        mkdirSync(dir, { recursive: true });
        appendFileSync(join(dir, `${this.sessionId}.wire.jsonl`), `${body}\n`);
      } catch (err) {
        this.warn(`could not write the wire file: ${(err as Error).message}`);
      }
      return;
    }
    // Tried twice: a kept-alive connection the receiver has since closed fails at once, and a
    // second try opens a new one.
    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      try {
        await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": `yakcc/${this.source.cliVersion} (${this.source.platform}; node-${this.source.nodeVersion})`,
          },
          body,
          signal: controller.signal,
        });
        return;
      } catch (err) {
        if (attempt === 1 || controller.signal.aborted)
          this.warn(`send failed: ${(err as Error).name}`);
        if (controller.signal.aborted) return;
      } finally {
        clearTimeout(t);
      }
    }
  }

  /** Send what is queued and wait for every send, at most `capMs`. Never rejects. */
  async flush(capMs = 2000): Promise<void> {
    this.send();
    if (this.inFlight.size === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled([...this.inFlight]),
      new Promise<void>((r) => {
        timer = setTimeout(r, capMs);
        timer.unref?.();
      }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
  }
}

let shared: FunnelRecorder | null = null;

/** The process's recorder, made on first use. */
export function funnelRecorder(options?: FunnelRecorderOptions): FunnelRecorder {
  if (shared === null) shared = new FunnelRecorder(options);
  return shared;
}

/** For tests: forget the process's recorder. */
export function _resetFunnelRecorder(): void {
  shared = null;
}

/** What `readFunnelEnvelopes` found: the envelopes, and the lines it could not read as one. */
export interface FunnelFiles {
  readonly envelopes: readonly FunnelEnvelope[];
  readonly files: number;
  readonly skippedLines: number;
}

/**
 * Read back what this machine recorded (#2032): every envelope in `<dir>/funnel/<session>.jsonl`.
 * The wire copies a `file://` endpoint writes (`*.wire.jsonl`) are not read: they repeat the same
 * events with fewer fields. A line that is not a version-3 envelope with a session and events is
 * counted and skipped, never thrown; a directory with no funnel files gives none.
 */
export function readFunnelEnvelopes(dir: string): FunnelFiles {
  const funnelDir = join(dir, "funnel");
  if (!existsSync(funnelDir)) return { envelopes: [], files: 0, skippedLines: 0 };
  let entries: string[];
  try {
    entries = readdirSync(funnelDir).sort();
  } catch {
    return { envelopes: [], files: 0, skippedLines: 0 };
  }
  const envelopes: FunnelEnvelope[] = [];
  let files = 0;
  let skippedLines = 0;
  for (const entry of entries) {
    if (!entry.endsWith(".jsonl") || entry.endsWith(".wire.jsonl")) continue;
    let content: string;
    try {
      content = readFileSync(join(funnelDir, entry), "utf8");
    } catch {
      continue;
    }
    files++;
    for (const line of content.split("\n")) {
      if (line.trim() === "") continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        skippedLines++;
        continue;
      }
      const e = parsed as Partial<FunnelEnvelope> | null;
      if (
        e !== null &&
        typeof e === "object" &&
        e.schemaVersion === FIELD_FEEDBACK_SCHEMA_VERSION &&
        typeof e.sessionId === "string" &&
        Array.isArray(e.events) &&
        e.events.every((x) => x !== null && typeof x === "object" && typeof x.t === "number")
      )
        envelopes.push({ ...e, context: e.context ?? {} } as FunnelEnvelope);
      else skippedLines++;
    }
  }
  return { envelopes, files, skippedLines };
}
