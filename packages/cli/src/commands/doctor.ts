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
 *   - the reuse gate as installed: the project's own edit hook command is run on a sample code
 *     write, as Claude Code runs it, after a prompt whose module cards were shown. As the main
 *     session: held before a look, released after `yakcc_get_module`. As a subagent whose own
 *     transcript has that look: what the installed gate does is reported (#2957: it reads only
 *     the main session's transcript, so it holds). The subagent's payload is modelled as Claude
 *     Code documents it (`agent_id`, `agent_type`; its transcript in
 *     `<session>/subagents/agent-<id>.jsonl`), with `transcript_path` the main session's, as the
 *     reporter saw; the docs do not say which transcript that field names for a subagent.
 * Exit 1 when any check finds a problem. Sends nothing; the hook runs with telemetry off.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { networkMode } from "@yakcc/contracts";
import { PROMPT_CONTEXT_MARKER } from "@yakcc/hooks-base";
import { openRegistry } from "@yakcc/registry";
import pkg from "../../package.json" with { type: "json" };
import type { Logger } from "../index.js";
import { otherYakccOnPath } from "../lib/path-yakcc.js";

/** Runs one hook command as Claude Code does: its payload on stdin, in the project. */
export type DoctorHookRunner = (
  command: string,
  cwd: string,
  input: string,
) => { code: number | null; out: string };

const runHook: DoctorHookRunner = (command, cwd, input) => {
  const r = spawnSync(command, {
    cwd,
    shell: true,
    input,
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, YAKCC_TELEMETRY_DISABLED: "1" },
  });
  return { code: r.status, out: `${r.stdout ?? ""}` };
};

export interface DoctorOptions {
  readonly runHook?: DoctorHookRunner;
  /** The home directory the parent walk stops at (tests). */
  readonly home?: string;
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

/** The project's edit hook command (PreToolUse on Edit|Write), as init wrote it. */
function editHook(project: string): string | undefined {
  const hooks = (readJson(join(project, ".claude", "settings.json"))?.hooks ?? {}) as Record<
    string,
    { matcher?: unknown; hooks?: { command?: unknown; _yakcc?: unknown }[] }[]
  >;
  for (const entry of hooks.PreToolUse ?? [])
    if (typeof entry.matcher === "string" && /Write/.test(entry.matcher))
      for (const h of entry.hooks ?? [])
        if (typeof h._yakcc === "string" && typeof h.command === "string") return h.command;
  return undefined;
}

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

const line = (o: unknown) => `${JSON.stringify(o)}\n`;
/** The prompt hook's context line, with one card, as the transcript records it. */
const cards = line({
  type: "user",
  message: {
    role: "user",
    content: `${PROMPT_CONTEXT_MARKER}: yakcc_get_module({ id: "doctor-sample@0.0.0/index.js#parseDuration" })`,
  },
});
const looked = line({
  type: "assistant",
  message: {
    role: "assistant",
    content: [
      {
        type: "tool_use",
        id: "toolu_doctor",
        name: "mcp__yakcc__yakcc_get_module",
        input: { id: "doctor-sample@0.0.0/index.js#parseDuration" },
      },
    ],
  },
});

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
        roots = (await r.listRootNames()).length;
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

  // The reuse gate as installed.
  const command = editHook(project);
  if (command === undefined) {
    problem("no yakcc edit hook in .claude/settings.json: run `yakcc init --ide claude-code`.");
    return problems > 0 ? 1 : 0;
  }
  const run = opts.runHook ?? runHook;
  const scratch = mkdtempSync(join(tmpdir(), "yakcc-doctor-"));
  try {
    const session = "yakcc-doctor";
    const main = join(scratch, `${session}.jsonl`);
    const payload = (extra: Record<string, unknown>) =>
      JSON.stringify({
        session_id: session,
        transcript_path: main,
        cwd: project,
        hook_event_name: "PreToolUse",
        tool_name: "Write",
        tool_use_id: "toolu_doctor_write",
        tool_input: { file_path: join(project, "yakcc-doctor-sample.ts"), content: SAMPLE },
        ...extra,
      });
    writeFileSync(main, cards);
    const before = run(command, project, payload({}));
    writeFileSync(main, cards + looked);
    const after = run(command, project, payload({}));
    if (held(before.out) && !held(after.out))
      ok(
        "the reuse gate, as the main session: held a code write before a look, released it after yakcc_get_module",
      );
    else
      problem(
        `the reuse gate, as the main session: ${held(before.out) ? "held" : "released"} a code write before a look and ${held(after.out) ? "held" : "released"} it after yakcc_get_module (expected held, then released)${before.code !== 0 ? `; the hook exited ${before.code}` : ""}.`,
      );
    // As a subagent: the main transcript shows the cards; the subagent's own has its look.
    const agentId = "doctor0000000001";
    const subDir = join(scratch, session, "subagents");
    mkdirSync(subDir, { recursive: true });
    writeFileSync(join(subDir, `agent-${agentId}.jsonl`), looked);
    writeFileSync(main, cards);
    const sub = run(
      command,
      project,
      payload({ agent_id: agentId, agent_type: "general-purpose" }),
    );
    if (!held(sub.out))
      ok(
        "the reuse gate, as a subagent: released a code write after the subagent's own yakcc_get_module",
      );
    else
      problem(
        "the reuse gate, as a subagent: held a code write after the subagent's own yakcc_get_module, because the gate reads only the main session's transcript (cneckar/yakcc#2957). Until that is fixed, run the lookup in the main session.",
      );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  logger.log(problems === 0 ? "No problems found." : `${problems} problem(s) found.`);
  return problems > 0 ? 1 : 0;
}
