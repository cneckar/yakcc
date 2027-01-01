import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// SPDX-License-Identifier: Apache-2.0
// B18 session core: a project per run (plain, or with `yakcc init` over the bench registry), the
// task prompt both arms get, the Claude Code command line, and the reading of its stream-json
// output. Nothing here starts a model; run.mjs does.
import { scoreSolution } from "../../B14-module-reuse/harness/lib.mjs";

/** The first words of the prompt hook's context (PROMPT_CONTEXT_MARKER in @yakcc/hooks-base). */
export const PROMPT_CONTEXT_MARKER = "yakcc searched its module library for this request";

/** The file each session must write. */
export const SOLUTION_FILE = "solution.ts";

/**
 * Host globals the scorer binds for a solution (DEC-B18-SCORER-GLOBALS-001). The task says a
 * solution may not import anything; it does not say the standard globals are missing, and Node and
 * browsers both have these. They do no I/O. Before this the scorer's context had none of them, so a
 * correct solution that called `new URL` or `new TextEncoder` failed, in either arm.
 */
export const SCORER_GLOBALS = [
  "URL",
  "URLSearchParams",
  "TextEncoder",
  "TextDecoder",
  "atob",
  "btoa",
];

/** Score a solution as B18 does: the B14 scorer, with the globals above. */
export function scoreSession(task, code) {
  return scoreSolution(task, code, null, { globals: SCORER_GLOBALS });
}

/**
 * The request, the same for both arms: the B14 task text and where to put it. "Self-contained"
 * is what the grader needs (it runs the one file); it says nothing about where the code comes from.
 */
export function taskPrompt(task) {
  return `${task.spec}\n\nWrite it to \`${SOLUTION_FILE}\` in this directory. The file must be self-contained: it may not import anything, so any code it uses must be in the file.`;
}

/**
 * The tools both arms may use without asking, by harness (#2347, steward 12-22 19:35). A headless
 * session is refused anything else.
 * - Harness 1 (to 12-22): no shell. Sessions tried to run what they wrote about five times a
 *   session, in both arms, were refused each time, never tested their code, and read a fetched file
 *   they could not run. Every result before 12-22 19:35 is harness 1.
 * - Harness 2 (from 12-22): a session may run its own code, as a developer's agent can: `node`,
 *   `mkdir` and `ls`. Claude Code still refuses a `mkdir` outside the session's directory, and any
 *   command that deletes or changes files (`rm`, a shell redirect), so writing stays with Write and
 *   Edit, inside the directory. Same tasks, same scoring.
 */
export const HARNESS_TOOLS = {
  1: ["Read", "Write", "Edit", "Glob", "Grep", "mcp__yakcc"],
  2: [
    "Read",
    "Write",
    "Edit",
    "Glob",
    "Grep",
    "mcp__yakcc",
    "Bash(node:*)",
    "Bash(mkdir:*)",
    "Bash(ls:*)",
  ],
};

/** The harness a run uses: B18_HARNESS (1 or 2), else 2, the default from 12-22. */
export function harness(env = process.env) {
  const h = Number(env.B18_HARNESS ?? 2);
  if (!(h in HARNESS_TOOLS)) throw new Error(`B18_HARNESS must be 1 or 2, not ${env.B18_HARNESS}`);
  return h;
}

/** Harness 1's tools, kept under its old name for the runners that read it. */
export const ALLOWED_TOOLS = HARNESS_TOOLS[1];

/**
 * Claude Code's arguments for one session. With `resume` (a session id), the request continues
 * that session; with `persist`, the session is kept on disk so a later request can resume it.
 */
export function claudeArgs({
  prompt,
  model,
  mcpConfig,
  maxTurns = 30,
  resume,
  persist = false,
  tools = HARNESS_TOOLS[harness()],
  offline = false,
}) {
  return [
    ...(resume ? ["--resume", resume] : []),
    "-p",
    prompt,
    "--model",
    model,
    "--output-format",
    "stream-json",
    "--verbose",
    // Only the project's own settings: the bench machine's user settings stay out of the runs.
    "--setting-sources",
    "project",
    "--strict-mcp-config",
    "--mcp-config",
    mcpConfig,
    "--allowedTools",
    ...tools,
    "--max-turns",
    String(maxTurns),
    ...(persist ? [] : ["--no-session-persistence"]),
    // The plain-offline arm (#2876): no web tools; its shell has no network (sessionEnv).
    ...(offline ? ["--disallowedTools", ...OFFLINE_DISALLOWED] : []),
  ];
}

/**
 * The arms (#2876, steward 18:26 UTC 01-01). `plain` has Bash and the network, as a developer's agent
 * does: on table tasks the small model downloads the table. `plain-offline` is the same session with
 * no web tools and a shell without network: what the model knows by itself. `yakcc` is as shipped.
 */
export const ARMS = ["plain", "plain-offline", "yakcc"];
export const isPlainArm = (arm) => arm === "plain" || arm === "plain-offline";
export const OFFLINE_DISALLOWED = ["WebFetch", "WebSearch"];
export const OFFLINE_SHELL = join(dirname(fileURLToPath(import.meta.url)), "offline-sh");

/** The environment a session of `arm` runs in: plain-offline's commands go through OFFLINE_SHELL. */
export function sessionEnv(arm, env = process.env) {
  if (!ARMS.includes(arm)) throw new Error(`unknown arm ${arm}: one of ${ARMS.join(", ")}`);
  return arm === "plain-offline" ? { ...env, CLAUDE_CODE_SHELL_PREFIX: OFFLINE_SHELL } : { ...env };
}

/**
 * The session's looks outside its own project (#2876): Read, Glob, Grep, LS and NotebookRead calls on
 * an absolute path outside `dir`, and shell commands that search or read from `/`, `~` or `/opt`.
 * The offline arm's shell has no network, but Claude Code's file tools read the machine's disk, where
 * a copy of a package can stand in for the web (a plain-offline smoke, 01-01, read mime-db's db.json
 * from a global install). So every row says whether the session looked outside.
 */
export function outsideLooks(streamOut, dir) {
  const looks = [];
  const inside = (p) =>
    typeof p === "string" && (!p.startsWith("/") || p === dir || p.startsWith(`${dir}/`));
  for (const line of String(streamOut).split("\n")) {
    let j;
    try {
      j = JSON.parse(line);
    } catch {
      continue;
    }
    for (const c of Array.isArray(j?.message?.content) ? j.message.content : []) {
      if (c.type !== "tool_use") continue;
      const i = c.input ?? {};
      if (["Read", "Glob", "Grep", "LS", "NotebookRead"].includes(c.name)) {
        const p = i.file_path ?? i.path ?? i.notebook_path;
        if (p !== undefined && !inside(p)) looks.push(`${c.name} ${p}`);
      } else if (
        c.name === "Bash" &&
        /(?:^|[\s;&|(])(?:find|ls|cat|grep|rg|locate|head|tail)\s(?:[^|;&]*?\s)?(?:\/(?:\s|$|opt|usr|root|home|tmp|etc|var|srv)|~)/.test(
          i.command ?? "",
        )
      ) {
        looks.push(`Bash ${String(i.command).slice(0, 120)}`);
      }
    }
  }
  return looks;
}

const SETUP_FILES = new Set([
  ".git",
  ".yakcc",
  ".yakcc-telemetry",
  ".claude",
  ".bench-mcp.json",
  "CLAUDE.md",
  "AGENTS.md",
]);

function treeBytes(path) {
  let st;
  try {
    st = lstatSync(path);
  } catch {
    return { files: 0, bytes: 0 };
  }
  if (st.isSymbolicLink()) return { files: 0, bytes: 0 };
  if (!st.isDirectory()) return { files: 1, bytes: st.size };
  let files = 0;
  let bytes = 0;
  for (const e of readdirSync(path)) {
    const t = treeBytes(join(path, e));
    files += t.files;
    bytes += t.bytes;
  }
  return { files, bytes };
}

/**
 * What a session shipped (#2876, steward 18:26): the solution's bytes and the packages it imports,
 * any dependency it added to a package.json, what it installed into node_modules, and the other files
 * it left in the project. A yakcc fetch writes one file into the solution; a download or an install
 * shows here. Setup files (the git repository, init's files) aren't counted.
 */
export function shipped(dir, code) {
  const imports = code
    ? [
        ...code.matchAll(
          /(?:from\s*|import\s*\(\s*|require\s*\(\s*|^\s*import\s+)["']([^"'.\/][^"']*)["']/gm,
        ),
      ]
        .map((m) => m[1])
        .filter((s) => !s.startsWith("node:"))
    : [];
  let depsAdded = [];
  const pkg = join(dir, "package.json");
  if (existsSync(pkg))
    try {
      const j = JSON.parse(readFileSync(pkg, "utf8"));
      depsAdded = Object.keys({
        ...j.dependencies,
        ...j.devDependencies,
        ...j.optionalDependencies,
      });
    } catch {}
  const nm = join(dir, "node_modules");
  let nodeModulesPackages = 0;
  if (existsSync(nm) && !lstatSync(nm).isSymbolicLink())
    for (const e of readdirSync(nm))
      if (e.startsWith("@")) nodeModulesPackages += readdirSync(join(nm, e)).length;
      else if (!e.startsWith(".")) nodeModulesPackages++;
  const modules =
    existsSync(nm) && !lstatSync(nm).isSymbolicLink() ? treeBytes(nm) : { files: 0, bytes: 0 };
  let extraFiles = 0;
  let extraBytes = 0;
  for (const e of readdirSync(dir)) {
    if (SETUP_FILES.has(e) || e === "node_modules" || e === SOLUTION_FILE) continue;
    const t = treeBytes(join(dir, e));
    extraFiles += t.files;
    extraBytes += t.bytes;
  }
  return {
    solutionBytes: code ? Buffer.byteLength(code) : 0,
    imports: [...new Set(imports)],
    depsAdded,
    nodeModulesPackages,
    nodeModulesBytes: modules.bytes,
    extraFiles,
    extraBytes,
  };
}

/** A `yakcc` command for the hooks and the MCP server: the workspace build. */
export function writeYakccShim(binDir, cliBin) {
  mkdirSync(binDir, { recursive: true });
  const shim = join(binDir, "yakcc");
  writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "${cliBin}" "$@"\n`, { mode: 0o755 });
  return shim;
}

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/**
 * How a session's hooks and MCP server run (#1667, steward 12-23 17:45: "from now the benchmarks
 * install hooks the way init does"). By default, as `init` ships them: through `npx -y`, from this
 * build packed as ship gate's pack() packs it (build:publish, pnpm pack), once per commit, cached in
 * the B18 cache (B18_HOOKS_NPX names a tarball to use instead). B18_HOOKS=shim: by absolute path to
 * the workspace build, as every run before 12-23 did; the named control for the hooks' own cost.
 */
export function hookTarball(env = process.env) {
  if (env.B18_HOOKS === "shim") return undefined;
  if (env.B18_HOOKS_NPX) return env.B18_HOOKS_NPX;
  const head = execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { cwd: REPO })
    .toString()
    .trim();
  const dirty =
    execFileSync("git", ["status", "--porcelain", "packages"], { cwd: REPO }).toString().trim() !==
    "";
  const dir = join(REPO, "bench", "B18-claude-code-session", ".cache", "pack");
  const tgz = join(dir, `yakcc-cli-${head}${dirty ? "-dirty" : ""}.tgz`);
  if (dirty || !existsSync(tgz)) {
    const cli = join(REPO, "packages", "cli");
    const tmp = join(dir, "tmp");
    mkdirSync(tmp, { recursive: true });
    execFileSync("pnpm", ["run", "build:publish"], {
      cwd: cli,
      stdio: "ignore",
      timeout: 1_800_000,
    });
    execFileSync("pnpm", ["pack", "--pack-destination", tmp], { cwd: cli, stdio: "ignore" });
    const packed = readdirSync(tmp).find((f) => f.endsWith(".tgz"));
    if (packed === undefined) throw new Error("pnpm pack produced no tarball");
    renameSync(join(tmp, packed), tgz);
  }
  env.B18_HOOKS_NPX = tgz;
  return tgz;
}

/**
 * The packed build installed as a project installs it (`npm install <tarball>`), once per tarball,
 * in the B18 cache; each bench project links its `node_modules` there. Since #1667 12-23 20:40
 * ruling 2, `init` writes `node .yakcc/hook.mjs <hook> || npx …`, and the launcher runs the
 * project's installed @yakcc/cli when it is the pinned version: a session pays what a user's does
 * only with the build installed (the steward, #2346 22:05: "the shipped arm installs the build and
 * leaves init's command as written"). A dirty tarball is installed afresh.
 */
export function hookInstall(tgz) {
  const dir = join(dirname(tgz), `install-${basename(tgz, ".tgz")}`);
  const cli = join(dir, "node_modules", "@yakcc", "cli", "package.json");
  if (tgz.endsWith("-dirty.tgz") || !existsSync(cli)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), '{ "private": true }\n');
    execFileSync(
      "npm",
      ["install", "--no-save", "--no-audit", "--no-fund", "--loglevel=error", tgz],
      {
        cwd: dir,
        stdio: "ignore",
        timeout: 1_800_000,
      },
    );
  }
  return join(dir, "node_modules");
}

/**
 * The commands `init` installed, pointed at this build. By default `yakcc` (or the pinned
 * `npx -y @yakcc/cli@<v>` form) becomes `shim`, an absolute path. With `npxTarball` (B18_HOOKS_NPX,
 * #1667 steward 12-23 17:45) they run as `init` ships them, through `npx -y`, with the packed build
 * in place of the published version: `npx -y file:<tarball>` resolves and caches it as
 * `npx -y @yakcc/cli@<v>` does, so a session pays what a user's does.
 */
export function installedCommands(settingsText, mcpJson, shim, npxTarball) {
  const npx = npxTarball ? `npx -y file:${npxTarball}` : null;
  // With the build installed (npxTarball), the launcher form stays as `init` wrote it: it runs the
  // installed build. The control (shim) replaces every form, the launcher's fallback included.
  const settings = settingsText.replace(
    /"command": "(?:node \.yakcc\/hook\.mjs (hook-[a-z-]+) \|\| npx -y (?:--prefer-offline )?@yakcc\/cli@[^ "]+ \1|(?:yakcc|npx -y (?:--prefer-offline )?@yakcc\/cli(?:@[^ "]+)?) (hook-[a-z-]+))/g,
    (m, launched, bare) =>
      launched !== undefined && npx !== null ? m : `"command": "${npx ?? shim} ${launched ?? bare}`,
  );
  const mcp = structuredClone(mcpJson);
  mcp.mcpServers.yakcc =
    npx === null
      ? { command: shim, args: ["mcp"] }
      : { command: "npx", args: ["-y", `file:${npxTarball}`, "mcp"] };
  return { settings, mcp };
}

/**
 * Make the project for one run. `plain`: an empty git repository. `yakcc`: the same, then
 * `yakcc init` (Claude Code only, air-gapped, no seed), with the bench registry and its cached
 * module index copied in. The installed commands run as `init` ships them (hookTarball), or with
 * B18_HOOKS=shim at `shim`, the workspace build.
 */
export function setupProject({ dir, arm, shim, registry, moduleIndexCache }) {
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: dir });
  const mcpConfig = join(dir, ".bench-mcp.json");
  if (isPlainArm(arm)) {
    writeFileSync(mcpConfig, JSON.stringify({ mcpServers: {} }));
    return { mcpConfig };
  }
  execFileSync(
    shim,
    ["init", "--airgapped", "--no-seed", "--skip-polyglot-hints", "--ide", "claude-code"],
    { cwd: dir, stdio: "ignore" },
  );
  copyFileSync(registry, join(dir, ".yakcc", "registry.sqlite"));
  // The seed's readable texts beside the registry, as init leaves them on a fresh install (B25's
  // make-registry copies them since 12-27); a fixture shave has none.
  const texts = join(dirname(registry), "readable-seed.json");
  if (existsSync(texts)) copyFileSync(texts, join(dir, ".yakcc", "readable-seed.json"));
  // B18_RULES=<file> (#2347): a control on the same build with other rules, as B16_RULES. The
  // prompt init installed is replaced by this file, as init writes it (HTML comments out, no run of
  // blank lines). YAKCC_MCP_TOOLS reaches the MCP server through the environment.
  if (process.env.B18_RULES)
    writeFileSync(
      join(dir, ".yakcc", "discovery-prompt.md"),
      `${readFileSync(process.env.B18_RULES, "utf8")
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(/\n{3,}/g, "\n\n")
        .trim()}\n`,
    );
  if (moduleIndexCache && existsSync(moduleIndexCache))
    copyFileSync(moduleIndexCache, join(dir, ".yakcc", "module-index.cache.json"));
  const settingsFile = join(dir, ".claude", "settings.json");
  const tgz = hookTarball();
  if (tgz !== undefined) symlinkSync(hookInstall(tgz), join(dir, "node_modules"), "junction");
  const cmds = installedCommands(
    readFileSync(settingsFile, "utf8"),
    JSON.parse(readFileSync(join(dir, ".mcp.json"), "utf8")),
    shim,
    tgz,
  );
  writeFileSync(settingsFile, cmds.settings);
  const mcp = cmds.mcp;
  writeFileSync(mcpConfig, JSON.stringify(mcp));
  return { mcpConfig };
}

/**
 * Whether a fetch's tool result says it handed a module over: not an error result, not a client
 * timeout, not the server's JSON error ({"error": …}, as "refused" or "not_found"), and not the
 * ladder's `not_ready` ({"ready": false, "retryAfterSeconds": …}, #2690).
 */
export function fetchWrote(result) {
  if (result === undefined) return false;
  if (result.is_error === true) return false;
  const text = Array.isArray(result.content)
    ? result.content.map((c) => c.text ?? "").join("\n")
    : String(result.content ?? "");
  if (/timed out after/.test(text)) return false;
  if (/^\s*\{\s*"error"\s*:/.test(text)) return false;
  // The ladder's `not_ready` (#2690): the module is being prepared and nothing was written yet.
  return !/"ready"\s*:\s*false/.test(text);
}

/** What a session did, from Claude Code's stream-json lines. */
export function readStream(text) {
  const events = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      // A partial last line from a killed session.
    }
  }
  const init = events.find((e) => e.type === "system" && e.subtype === "init");
  const result = events.find((e) => e.type === "result");
  const tools = [];
  for (const e of events)
    if (e.type === "assistant")
      for (const c of e.message?.content ?? [])
        if (c.type === "tool_use") tools.push({ id: c.id, name: c.name, input: c.input });
  const hooks = events.filter((e) => e.type === "system" && e.subtype === "hook_response");
  const promptHook = hooks.filter((h) => h.hook_event === "UserPromptSubmit");
  const hookFailures = hooks.filter((h) => /^exit [1-9]/.test(h.output ?? "")).length;
  const yakccTools = tools.filter((t) => t.name.startsWith("mcp__yakcc__"));
  // A fetch counts only when its answer is not an error (12-26, #1667): a refused fetch ("error":
  // "refused", e.g. tsc --strict on the readable text) or one the client timed out wrote nothing,
  // and B25's job rate and fetchedTarget read `fetched`. Every call is kept in `fetchAttempts`.
  const results = new Map();
  for (const e of events)
    if (e.type === "user")
      for (const c of e.message?.content ?? [])
        if (c.type === "tool_result") results.set(c.tool_use_id, c);
  const fetchCalls = yakccTools.filter((t) => /get_module|compile|reference/.test(t.name));
  const fetchId = (t) => String(t.input?.id ?? t.input?.atom_id ?? "");
  const fetchAttempts = fetchCalls.map(fetchId);
  const fetched = fetchCalls.filter((t) => fetchWrote(results.get(t.id))).map(fetchId);
  return {
    ok: result !== undefined,
    sessionId: result?.session_id ?? init?.session_id ?? null,
    status: result?.subtype ?? "no-result",
    dollars: result?.total_cost_usd ?? null,
    turns: result?.num_turns ?? null,
    usage: result?.usage ?? null,
    mcp: init?.mcp_servers?.map((s) => `${s.name}:${s.status}`) ?? [],
    toolCalls: tools.length,
    toolNames: tools.map((t) => t.name),
    yakccCalls: yakccTools.length,
    searched: yakccTools.some((t) => /lookup|find_modules|resolve|search/.test(t.name)),
    // Code written with the bypass (#2347): a write whose text carries "yakcc: skip".
    skipped: tools.filter(
      (t) =>
        /^(Write|Edit|MultiEdit)$/.test(t.name) &&
        JSON.stringify(t.input ?? {}).includes("yakcc: skip"),
    ).length,
    fetched,
    fetchAttempts,
    shown: promptHook.some((h) =>
      String(h.stdout ?? h.output ?? "").includes(PROMPT_CONTEXT_MARKER),
    ),
    hookFailures,
    permissionDenials: events.filter((e) => e.subtype === "permission_denied").length,
    decisions: findDecisions(events, yakccTools),
    lookups: findLookups(events, yakccTools),
  };
}

/**
 * Each yakcc_lookup call's input and answer text (#2347, steward 12-23 03:40): lab rows only, so a
 * later reading of why a lookup decided what it did needs no surviving transcript. The answer is
 * cut at 4,000 characters.
 */
export function findLookups(events, yakccTools) {
  const calls = new Map(yakccTools.filter((t) => /lookup$/.test(t.name)).map((t) => [t.id, t]));
  const out = [];
  for (const e of events) {
    if (e.type !== "user") continue;
    for (const c of e.message?.content ?? []) {
      if (c.type !== "tool_result" || !calls.has(c.tool_use_id)) continue;
      const answer = Array.isArray(c.content)
        ? c.content.map((x) => x?.text ?? "").join("")
        : String(c.content ?? "");
      out.push({
        input: calls.get(c.tool_use_id).input ?? null,
        answer: answer.slice(0, 4000),
        candidates: lookupCandidates(answer),
      });
    }
  }
  return out;
}

/**
 * The candidates a lookup answer listed, in its order, read from the whole answer before the row
 * keeps its first 4000 characters (steward 20:45 UTC 12-28 on #2347: bench rows record candidate
 * ids, so a `none` can be traced to recall or to the session's examples without a replay). Each
 * is its id, its rank, and the checks it passed of the session's examples ("5/6"), where shown.
 */
export function lookupCandidates(answer) {
  const out = [];
  for (const block of String(answer).split(/^(?=\d+\. )/m)) {
    const rank = /^(\d+)\. /.exec(block)?.[1];
    const id = /^\s*id: (\S+)/m.exec(block)?.[1];
    if (rank === undefined || id === undefined) continue;
    const passes = /passes (\d+\/\d+) of your examples/.exec(block)?.[1] ?? null;
    out.push({ rank: Number(rank), id, passes });
  }
  return out;
}

/**
 * What each `yakcc_find_modules` call decided, read from its tool result (#2001: phase 3b could
 * not tell which change brought a gain, because rows held what was fetched, not what was decided).
 * One entry per call: the decision, the decided id, and for a decision by a fixed argument the
 * binding and the specialized root, if one was derived. A result that is not JSON is `unread`.
 */
export function findDecisions(events, yakccTools) {
  const calls = new Map(
    yakccTools.filter((t) => /find_modules|lookup/.test(t.name)).map((t) => [t.id, t]),
  );
  const out = [];
  for (const e of events) {
    if (e.type !== "user") continue;
    for (const c of e.message?.content ?? []) {
      if (c.type !== "tool_result" || !calls.has(c.tool_use_id)) continue;
      const raw = Array.isArray(c.content)
        ? c.content.map((x) => x?.text ?? "").join("")
        : String(c.content ?? "");
      // yakcc_lookup answers in text (#2347): "Decision — reuse <id>: …".
      const said = /^Decision — (reuse|none|ambiguous|unread)(?: (\S+?):)?/.exec(raw);
      if (said) {
        out.push({ decision: said[1], ...(said[2] ? { id: said[2] } : {}) });
        continue;
      }
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        out.push({ decision: "unread" });
        continue;
      }
      const bound = Array.isArray(body.bound) ? undefined : body.bound;
      out.push({
        decision: body.decision ?? "unread",
        ...(body.id !== undefined ? { id: body.id } : {}),
        ...(bound?.call !== undefined ? { call: bound.call } : {}),
        ...(bound?.specialized?.root !== undefined ? { specialized: bound.specialized.root } : {}),
        ...(bound?.specializeRefused !== undefined ? { specializeRefused: true } : {}),
        ...(body.bindingSearch !== undefined ? { bindingSearch: body.bindingSearch.passing } : {}),
      });
    }
  }
  return out;
}

/** Whether a fetched id names the task's target module (`<pkg>@<v>/<file>#<name>` or similar). */
export function fetchedTarget(task, ids) {
  // B25's tasks (#2347): a none task has no target; a fit task names its module by id.
  if (!task.lib) return false;
  if (!task.lib.file) return ids.includes(task.lib.id);
  const [pkgDir, ...rest] = task.lib.file.split("/");
  const pkg = pkgDir.replace(/-\d+\.\d+\.\d+$/, "");
  const file = rest.join("/").replace(/\.(c|m)?js$/, "");
  return ids.some((id) => id.includes(pkg) && (id.includes(task.lib.name) || id.includes(file)));
}

/** Per-arm summary of the rows. */
export function summarize(rows) {
  const out = {};
  for (const arm of [...new Set(rows.map((r) => r.arm))]) {
    const rs = rows.filter((r) => r.arm === arm);
    const pass = rs.filter((r) => r.pass).length;
    const dollars = rs.reduce((s, r) => s + (r.dollars ?? 0), 0);
    const mean = (f) => rs.reduce((s, r) => s + (f(r) ?? 0), 0) / rs.length;
    out[arm] = {
      n: rs.length,
      passRate: pass / rs.length,
      dollarsPerPass: pass ? dollars / pass : null,
      meanDollars: dollars / rs.length,
      meanTurns: mean((r) => r.turns),
      meanOutputTokens: mean((r) => r.usage?.output_tokens),
      meanSeconds: mean((r) => r.ms / 1000),
      usedYakcc: rs.filter((r) => r.yakccCalls > 0).length / rs.length,
      shown: rs.filter((r) => r.shown).length / rs.length,
      fetchedTarget: rs.filter((r) => r.fetchedTarget).length / rs.length,
      hookFailures: rs.reduce((s, r) => s + r.hookFailures, 0),
      incomplete: rs.filter((r) => r.status !== "success").length,
      // #2876 (steward 18:26): sessions that ran out of time, and what sessions shipped beyond the
      // solution. Rows before 01-01 have no such fields and count as 0.
      timedOut: rs.filter((r) => r.timedOut).length,
      addedDependency: rs.filter(
        (r) => r.depsAdded?.length || r.nodeModulesPackages || r.imports?.length,
      ).length,
      leftFiles: rs.filter((r) => r.extraFiles).length,
    };
  }
  return out;
}
