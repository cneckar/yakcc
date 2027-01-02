// SPDX-License-Identifier: Apache-2.0
/**
 * `yakcc doctor [--target <dir>]`: what is wrong with this install, in plain lines (#2957's install
 * check; the steward, #1667 01-02 06:35). The owner's machine had an empty registry, a second
 * install in a parent folder and an older `yakcc` on the PATH, and nothing said so.
 *
 * It checks, and says `ok` or `problem` for each:
 *   - the project: the nearest `.yakccrc.json` at or above the directory;
 *   - the registry: it opens, and holds roots (an empty one is said with its likely cause);
 *   - a second install in a parent folder;
 *   - another `yakcc` version first on the PATH;
 *   - the reuse gate as installed, as Claude Code drives it (the gate reads the session's events,
 *     whichever agent acts: cneckar/yakcc#2958, DEC-HOOK-SESSION-EVENTS-001). In a temporary
 *     sessions directory, the project's own prompt hook is given a request the starter pack covers
 *     (it records the cards it shows), its own edit hook a code write (it must be held), its own
 *     MCP server (`.mcp.json`, with `CLAUDE_CODE_SESSION_ID`) a `yakcc_lookup`, and the edit hook
 *     the write again (it must be released). Once as the main session, once as a subagent
 *     (`agent_id`, `agent_type` in the hook's payload, as Claude Code sends them).
 * Exit 1 when any check finds a problem. Sends nothing; the hook runs with telemetry off.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { networkMode } from "@yakcc/contracts";
import { openRegistry } from "@yakcc/registry";
import pkg from "../../package.json" with { type: "json" };
import type { Logger } from "../index.js";
import { otherYakccOnPath } from "../lib/path-yakcc.js";

/** Runs one hook command as Claude Code does: its payload on stdin, in the project. */
export type DoctorHookRunner = (
  command: string,
  cwd: string,
  input: string,
  env: Readonly<Record<string, string>>,
) => { code: number | null; out: string };

const runHook: DoctorHookRunner = (command, cwd, input, env) => {
  const r = spawnSync(command, {
    cwd,
    shell: true,
    input,
    encoding: "utf8",
    timeout: 300_000,
    env: { ...process.env, YAKCC_TELEMETRY_DISABLED: "1", ...env },
  });
  return { code: r.status, out: `${r.stdout ?? ""}` };
};

/**
 * Makes one `yakcc_lookup` through the project's MCP server, as the agent would; undefined when it
 * was answered, else what went wrong.
 */
export type DoctorLookup = (
  project: string,
  env: Readonly<Record<string, string>>,
) => Promise<string | undefined>;

export interface DoctorOptions {
  readonly runHook?: DoctorHookRunner;
  readonly lookup?: DoctorLookup;
  /** The home directory the parent walk stops at (tests). */
  readonly home?: string;
  /** The registry's root count in place of counting it, once it opens (tests: a seeded pack). */
  readonly rootCount?: number;
  /** Skip the PATH check (tests). */
  readonly skipPathCheck?: boolean;
}

const readJson = (p: string): Record<string, unknown> | null => {
  try {
    return JSON.parse(readFileSync(p, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
};

/** The nearest directory at or above `dir` with a `.yakccrc.json`, or undefined. */
function projectAt(dir: string): string | undefined {
  for (let at = resolve(dir); ; at = dirname(at)) {
    if (existsSync(join(at, ".yakccrc.json"))) return at;
    if (dirname(at) === at) return undefined;
  }
}

/** Whether `dir` holds a yakcc install: its project file, its registry, or yakcc's hooks. */
function installAt(dir: string): string | undefined {
  if (existsSync(join(dir, ".yakccrc.json"))) return ".yakccrc.json";
  if (existsSync(join(dir, ".yakcc", "registry.sqlite"))) return ".yakcc/registry.sqlite";
  const settings = join(dir, ".claude", "settings.json");
  if (existsSync(settings) && readFileSync(settings, "utf8").includes('"_yakcc"'))
    return "yakcc's hooks in .claude/settings.json";
  return undefined;
}

/** The project's yakcc hook command for an event (the edit hook: PreToolUse on Write), as init wrote it. */
function hookCommand(
  project: string,
  event: "PreToolUse" | "UserPromptSubmit",
): string | undefined {
  const hooks = (readJson(join(project, ".claude", "settings.json"))?.hooks ?? {}) as Record<
    string,
    { matcher?: unknown; hooks?: { command?: unknown; _yakcc?: unknown }[] }[]
  >;
  for (const entry of hooks[event] ?? [])
    if (
      event === "UserPromptSubmit" ||
      (typeof entry.matcher === "string" && /Write/.test(entry.matcher))
    )
      for (const h of entry.hooks ?? [])
        if (typeof h._yakcc === "string" && typeof h.command === "string") return h.command;
  return undefined;
}

/** The request the samples make: one the starter pack covers, so its cards are shown. */
const PROMPT = "Format a number of bytes as a human-readable string like 1.31KB.";
const NEED = {
  need: "format a number of bytes as a human-readable string",
  examples: [{ args: [1337], returns: "1.31KB" }],
};

/** One `yakcc_lookup` through the server `.mcp.json` names, spoken over stdio. */
const mcpLookup: DoctorLookup = (project, env) =>
  new Promise((done) => {
    const entry = (
      readJson(join(project, ".mcp.json"))?.mcpServers as
        | Record<string, { command?: unknown; args?: unknown; env?: unknown }>
        | undefined
    )?.yakcc;
    if (entry === undefined || typeof entry.command !== "string") {
      done("no yakcc server in .mcp.json: run `yakcc init --ide claude-code`");
      return;
    }
    const child = spawn(entry.command, Array.isArray(entry.args) ? entry.args.map(String) : [], {
      cwd: project,
      env: {
        ...process.env,
        ...((entry.env ?? {}) as Record<string, string>),
        YAKCC_TELEMETRY_DISABLED: "1",
        ...env,
      },
      stdio: ["pipe", "pipe", "ignore"],
      detached: process.platform !== "win32",
    });
    let buffer = "";
    let settled = false;
    const finish = (why: string | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (child.pid !== undefined && process.platform !== "win32") process.kill(-child.pid);
        else child.kill();
      } catch {
        // Already gone.
      }
      done(why);
    };
    const timer = setTimeout(
      () => finish("the MCP server did not answer a lookup in 5 minutes"),
      300_000,
    );
    const send = (o: unknown) => child.stdin.write(`${JSON.stringify(o)}\n`);
    child.on("error", (e) => finish(`the MCP server could not be started: ${e.message}`));
    child.on("exit", (c) => finish(`the MCP server exited (${c}) before answering`));
    child.stdout.on("data", (d) => {
      buffer += d;
      for (let nl = buffer.indexOf("\n"); nl !== -1; nl = buffer.indexOf("\n")) {
        const text = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        let msg: { id?: number; error?: { message?: string } };
        try {
          msg = JSON.parse(text);
        } catch {
          continue;
        }
        if (msg.id === 1) {
          send({ jsonrpc: "2.0", method: "notifications/initialized" });
          send({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: { name: "yakcc_lookup", arguments: NEED },
          });
        } else if (msg.id === 2)
          finish(msg.error ? `the lookup failed: ${msg.error.message}` : undefined);
      }
    });
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "yakcc-doctor", version: pkg.version },
      },
    });
  });

const SAMPLE = [
  "// yakcc doctor: a sample write; it is never saved.",
  "export function parseDuration(text: string): number {",
  "  const units: Record<string, number> = { ms: 1, s: 1000, m: 60000, h: 3600000 };",
  "  let total = 0;",
  "  const re = /(\\d+(?:\\.\\d+)?)(ms|s|m|h)/g;",
  "  let match: RegExpExecArray | null = re.exec(text);",
  "  let seen = false;",
  "  while (match !== null) {",
  "    total += Number(match[1]) * (units[match[2] as string] as number);",
  "    seen = true;",
  "    match = re.exec(text);",
  "  }",
  "  if (!seen) throw new Error(`not a duration: ${text}`);",
  "  return total;",
  "}",
  "",
].join("\n");

/** Whether the hook's answer holds the write. */
const held = (out: string): boolean => /"permissionDecision"\s*:\s*"deny"/.test(out);

export async function doctor(
  argv: readonly string[],
  logger: Logger,
  opts: DoctorOptions = {},
): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: { target: { type: "string", short: "t" } },
    allowPositionals: false,
    strict: true,
  });
  const start = resolve(values.target ?? ".");
  let problems = 0;
  const ok = (m: string) => logger.log(`ok       ${m}`);
  const problem = (m: string) => {
    problems++;
    logger.log(`problem  ${m}`);
  };

  // The project.
  const project = projectAt(start);
  if (project === undefined) {
    problem(`no yakcc project at or above ${start}: run \`yakcc init\` in the project's root.`);
    return 1;
  }
  const mode = networkMode(project);
  ok(
    `project ${project}, mode ${mode}${mode !== networkMode(project, {}) ? " (set by the environment for this command)" : ""}`,
  );

  // The registry.
  const rc = readJson(join(project, ".yakccrc.json"));
  const regPath = join(
    project,
    typeof (rc?.registry as { path?: unknown } | undefined)?.path === "string"
      ? (rc?.registry as { path: string }).path
      : join(".yakcc", "registry.sqlite"),
  );
  let roots = -1;
  if (!existsSync(regPath)) problem(`no registry at ${regPath}: run \`yakcc init\`.`);
  else {
    try {
      const r = await openRegistry(regPath);
      try {
        roots = opts.rootCount ?? (await r.listRootNames()).length;
      } finally {
        await r.close();
      }
    } catch (err) {
      problem(
        `the registry at ${regPath} could not be opened (${String(err).split("\n")[0]}): run \`yakcc init\` again; it says what failed.`,
      );
    }
  }
  if (roots === 0) {
    const airgap = process.env.YAKCC_AIRGAP === "1" || process.env.YAKCC_AIRGAPPED === "1";
    problem(
      `the registry at ${regPath} holds no roots, so the agent's lookup has nothing to search. ${
        airgap
          ? "YAKCC_AIRGAP=1 is set here; an init run under it fetches no starter pack. Unset it and run `yakcc init`."
          : networkMode(project, {}) === "airgapped"
            ? "The project is airgapped, so init fetched no starter pack: `yakcc init --global`, or `--local` to send nothing."
            : "Run `yakcc init` to seed it with the starter pack."
      }`,
    );
  } else if (roots > 0) ok(`registry ${regPath}: ${roots} roots`);

  // A second install in a parent folder.
  const stop = resolve(opts.home ?? homedir());
  const parents: string[] = [];
  for (let at = dirname(project); ; at = dirname(at)) {
    const found = installAt(at);
    if (found !== undefined) parents.push(`${at} (${found})`);
    if (at === stop || dirname(at) === at) break;
  }
  if (parents.length > 0)
    problem(
      `a second yakcc install in a parent folder: ${parents.join(", ")}. A session started there, or a tool that reads the nearest project, uses it instead of this one; \`yakcc uninstall --target <dir>\` removes it.`,
    );
  else ok("no other yakcc install in a parent folder");

  // Another version on the PATH.
  if (opts.skipPathCheck !== true) {
    const other = otherYakccOnPath(pkg.version);
    if (other !== undefined)
      problem(
        `the \`yakcc\` first on the PATH (${other.path}) is version ${other.version}, not ${pkg.version}: a bare \`yakcc\` runs it. \`npm install -g @yakcc/cli@${pkg.version}\` updates it; \`npm uninstall -g @yakcc/cli\` removes it.`,
      );
    else ok("no other yakcc version first on the PATH");
  }

  // The reuse gate as installed, as Claude Code drives it.
  const edit = hookCommand(project, "PreToolUse");
  const prompt = hookCommand(project, "UserPromptSubmit");
  if (edit === undefined || prompt === undefined) {
    problem(
      `no yakcc ${edit === undefined ? "edit" : "prompt"} hook in .claude/settings.json: run \`yakcc init --ide claude-code\`.`,
    );
  } else if (roots <= 0) {
    problem("the reuse gate was not tried: with no roots, no request is shown module cards.");
  } else {
    const run = opts.runHook ?? runHook;
    const lookup = opts.lookup ?? mcpLookup;
    const scratch = mkdtempSync(join(tmpdir(), "yakcc-doctor-"));
    try {
      const env = { YAKCC_SESSIONS_DIR: join(scratch, "sessions") };
      const sample = async (as: "main" | "subagent") => {
        const session = `yakcc-doctor-${as}-${process.pid}`;
        const base = { session_id: session, cwd: project };
        const agent =
          as === "subagent" ? { agent_id: "doctor0000000001", agent_type: "general-purpose" } : {};
        const shown = run(
          prompt,
          project,
          JSON.stringify({ ...base, hook_event_name: "UserPromptSubmit", prompt: PROMPT }),
          env,
        );
        const write = () =>
          run(
            edit,
            project,
            JSON.stringify({
              ...base,
              ...agent,
              hook_event_name: "PreToolUse",
              tool_name: "Write",
              tool_use_id: "toolu_doctor_write",
              tool_input: { file_path: join(project, "yakcc-doctor-sample.ts"), content: SAMPLE },
            }),
            env,
          );
        const before = write();
        const failed = await lookup(project, { ...env, CLAUDE_CODE_SESSION_ID: session });
        const after = write();
        return {
          cards: shown.out.trim() !== "",
          before: held(before.out),
          after: held(after.out),
          failed,
          code: before.code,
        };
      };
      for (const as of ["main", "subagent"] as const) {
        const r = await sample(as);
        const who = as === "main" ? "as the main session" : "as a subagent";
        if (!r.cards)
          problem(
            `the reuse gate, ${who}: the prompt hook showed no module cards for a request the starter pack covers ("${PROMPT}"), so nothing was gated.`,
          );
        else if (r.failed !== undefined)
          problem(
            `the reuse gate, ${who}: the lookup through the project's MCP server failed (${r.failed}).`,
          );
        else if (r.before && !r.after)
          ok(
            `the reuse gate, ${who}: held a code write before a lookup, released it after one through the project's MCP server`,
          );
        else
          problem(
            `the reuse gate, ${who}: ${r.before ? "held" : "released"} a code write before a lookup and ${r.after ? "held" : "released"} it after one through the project's MCP server (expected held, then released)${r.code !== 0 ? `; the hook exited ${r.code}` : ""}.${as === "subagent" && r.after ? " A yakcc before 0.9.0 reads only the main session's transcript (cneckar/yakcc#2957): run the lookup in the main session, or update yakcc." : ""}`,
          );
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
  logger.log(problems === 0 ? "No problems found." : `${problems} problem(s) found.`);
  return problems > 0 ? 1 : 0;
}
