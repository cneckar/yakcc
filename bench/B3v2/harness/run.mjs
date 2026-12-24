#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// B3 v2 steps 4-5 (DEC-BENCH-B3-V2-001 §4-6): Claude Code sessions on the picked pull requests,
// built on B18's session runner. Per task, two arms, one session each, in a committed seeded order:
//   plain   the parent commit, installed by its lockfile with the toolchain it names
//   yakcc   the same, then `yakcc init` (a fresh init, as a user runs it) and the project's own
//           source shaved into its registry (§4)
// The request is the pull request's title and description, then "Make this change in this
// repository." The check is the pull request's own test files laid over the session's final tree
// and the test command run; a task that changed no test file gets the test command and the type
// check instead, and is reported apart. Kept is read from the session's funnel events.
//
//   node harness/run.mjs --requests                 the pull requests' texts → step2/requests.jsonl
//   node harness/run.mjs --plan --model <m> --seed <n>   the run plan → step4/plan.json
//   node harness/run.mjs --preflight [--repo owner/name]   each check on its unchanged parent tree
//                                                          → step5/preflight.jsonl (#2089)
//   node harness/run.mjs --dry-run <owner/repo#N>   both arms on one task outside the plan
//   node harness/run.mjs --shave-cache [--repo owner/name]   run 2's one shave per repository
//   node harness/run.mjs --run [--shard i/n] [--max-dollars 40] [--start-by-minutes 60] [--shave-once]
//     (one process per shard; no task starts after --start-by-minutes)
// Rows are appended as sessions finish, so a stopped run resumes.
process.env.TZ = "UTC";

import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CORPUS } from "../../B18-claude-code-session/harness/corpus.mjs";
import { writeYakccShim } from "../../B18-claude-code-session/harness/session.mjs";
import {
  INSTALL_MS,
  LOCKS,
  TEST_MS,
  gh,
  git,
  projectEnv,
  readJson,
  removeTree,
  tail,
} from "./pick-repos.mjs";
import { checkout, isTest } from "./pick-tasks.mjs";
import {
  BUDGET,
  armOrder,
  byPathArgs,
  changedPaths,
  claudeArgs,
  keptOf,
  requestText,
  sessionChanges,
  testGroups,
  testsRun,
  treeState,
  typeCheckCommand,
} from "./session.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bench = resolve(here, "..");
const repoRoot = resolve(bench, "..", "..");
const cliBin = join(repoRoot, "packages", "cli", "dist", "bin.js");
const { readFunnelEnvelopes } = await import(
  join(repoRoot, "packages", "hooks-base", "dist", "index.js")
);

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const WORK = arg("work", join(tmpdir(), "b3v2-run"));
// Run 2 (#2089): one shave per repository at its earliest task's parent, copied into each session.
const SHAVE_ONCE = argv.includes("--shave-once");
// #2232 step 1: a fed commons. The session's registry is the repository's run 2 shave plus B18's
// package corpus (18 npm packages, the same shave B18 runs on), and the seed init installs. Run 2's
// sessions had the shave and the seed only, with the commons off: what an outside user has today.
const WITH_CORPUS = argv.includes("--corpus");
const cache = join(bench, ".cache");
const shim = writeYakccShim(join(cache, "bin"), cliBin);
const readRows = (f) =>
  existsSync(f)
    ? readFileSync(f, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
const key = (t) => `${t.repo}#${t.number}`;

/** The picked tasks, by repository in step 1's order, each list in step 2's order. */
export function pickedTasks() {
  const repos = readRows(join(bench, "step1", "candidates.jsonl")).filter((r) => r.passed);
  return repos.flatMap((r) =>
    readRows(join(bench, "step2", `${r.repo.replace("/", "__")}.jsonl`)).filter((t) => t.passed),
  );
}

/** The pull request's title and body as written, read by issue search on its merge day. */
function fetchRequest(t) {
  const day = t.mergedAt.slice(0, 10);
  for (let page = 1; page <= 10; page++) {
    const r = gh([
      "-X",
      "GET",
      "search/issues",
      "-f",
      `q=repo:${t.repo} is:pr is:merged merged:${day}..${day}`,
      "-f",
      "per_page=100",
      "-f",
      `page=${page}`,
    ]);
    const hit = r.items.find((p) => p.number === t.number);
    if (hit) return { repo: t.repo, number: t.number, title: hit.title, body: hit.body ?? "" };
    if (r.items.length < 100) break;
  }
  throw new Error(`${key(t)}: not found by search on ${day}`);
}

function run(cmd, args, opts) {
  return new Promise((res) => {
    const p = spawn(cmd, args, { ...opts, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    // When each stdout chunk arrived: [offset in out, ms] (#2232: each request's own timing).
    const marks = [];
    p.stdout.on("data", (d) => {
      marks.push([out.length, Date.now()]);
      out += d;
    });
    p.stderr.on("data", (d) => {
      err += d;
    });
    const timer = setTimeout(() => p.kill("SIGTERM"), opts.timeoutMs);
    p.on("close", (code, signal) => {
      clearTimeout(timer);
      res({ code, signal, out, err, marks });
    });
  });
}

/** Claude Code's stream-json lines: the result, the tools called, the MCP servers' state. */
function readStream(text, marks = []) {
  const events = [];
  const arrived = [];
  let at = 0;
  let m = 0;
  for (const line of text.split("\n")) {
    const end = at + line.length;
    at = end + 1;
    if (!line.trim()) continue;
    while (m + 1 < marks.length && marks[m + 1][0] <= end) m++;
    try {
      events.push(JSON.parse(line));
      arrived.push(marks[m]?.[1] ?? null);
    } catch {
      // A partial last line from a killed session.
    }
  }
  // Each model request's own usage and when its message arrived, in order (#2232: the cost per
  // request against that request's context, and the wait before it, to test cache expiry).
  const requests = [];
  const byId = new Map();
  const t0 = marks[0]?.[1] ?? null;
  events.forEach((e, i) => {
    if (e.type !== "assistant" || !e.message?.usage) return;
    const u = e.message.usage;
    const r = {
      id: e.message.id ?? null,
      ms: arrived[i] != null && t0 != null ? arrived[i] - t0 : null,
      input: u.input_tokens ?? 0,
      cacheWrite: u.cache_creation_input_tokens ?? 0,
      cacheRead: u.cache_read_input_tokens ?? 0,
      output: u.output_tokens ?? 0,
      cacheWrite5m: u.cache_creation?.ephemeral_5m_input_tokens ?? null,
      cacheWrite1h: u.cache_creation?.ephemeral_1h_input_tokens ?? null,
    };
    // One request streams as one assistant event per content block, all with its id.
    if (r.id && byId.has(r.id)) Object.assign(byId.get(r.id), { ...r, ms: byId.get(r.id).ms });
    else {
      requests.push(r);
      if (r.id) byId.set(r.id, r);
    }
  });
  const init = events.find((e) => e.type === "system" && e.subtype === "init");
  const result = events.find((e) => e.type === "result");
  const tools = [];
  for (const e of events)
    if (e.type === "assistant")
      for (const c of e.message?.content ?? []) if (c.type === "tool_use") tools.push(c.name);
  // Each yakcc tool call's input and answer, cut short (#2232 step 2: which candidates a search
  // recalled and ran, and what was fetched, read from the session itself).
  const results = new Map();
  for (const e of events)
    if (e.type === "user")
      for (const c of e.message?.content ?? [])
        if (c.type === "tool_result") {
          const text = Array.isArray(c.content)
            ? c.content.map((x) => x.text ?? "").join("\n")
            : String(c.content ?? "");
          results.set(c.tool_use_id, text);
        }
  const yakccTrace = [];
  for (const e of events)
    if (e.type === "assistant")
      for (const c of e.message?.content ?? [])
        if (c.type === "tool_use" && c.name.startsWith("mcp__yakcc__"))
          yakccTrace.push({
            tool: c.name.slice("mcp__yakcc__".length),
            input: JSON.stringify(c.input).slice(0, 3000),
            answer: (results.get(c.id) ?? "").slice(0, 12000),
          });
  return {
    requests,
    yakccTrace,
    // Claude Code transcript name: scripts/spend-report.mjs --transcripts prices the row from it.
    sessionId: result?.session_id ?? init?.session_id ?? null,
    status: result?.subtype ?? "no-result",
    dollars: result?.total_cost_usd ?? null,
    turns: result?.num_turns ?? null,
    usage: result?.usage ?? null,
    // The cost by model, subagents and side calls included (usage is the main conversation only),
    // and every tool call in order (#2232: what the extra turns of the costliest tasks were).
    modelUsage: result?.modelUsage ?? null,
    toolSequence: tools,
    mcp: init?.mcp_servers?.map((s) => `${s.name}:${s.status}`) ?? [],
    toolCalls: tools.length,
    yakccCalls: tools.filter((n) => n.startsWith("mcp__yakcc__")).length,
    bashCalls: tools.filter((n) => n === "Bash").length,
    hookFailures: events.filter(
      (e) => e.subtype === "hook_response" && /^exit [1-9]/.test(e.output ?? ""),
    ).length,
  };
}

/**
 * The starting tree: the parent commit alone, with no remote, so the merged change is not in the
 * checkout's history. Installed by its lockfile in the project's environment.
 */
function prepare(task, dir, storeDir) {
  checkout(task.repo, dir, task.parent);
  git(dir, ["remote", "remove", "origin"]);
  const root = readJson(dir, "package.json");
  const lock = LOCKS.find(([f]) => existsSync(join(dir, f)));
  const pe = projectEnv(dir, root, lock, storeDir);
  if (pe.failed) throw new Error(`setup: ${pe.failed}`);
  const inst = spawnSync(pe.pm, lock[2], {
    cwd: dir,
    env: pe.env,
    encoding: "utf8",
    timeout: INSTALL_MS,
    maxBuffer: 1 << 28,
  });
  if (inst.status !== 0 || inst.error !== undefined)
    throw new Error(`setup: install exited ${inst.status}: ${tail(inst.stderr ?? "", 600)}`);
  return { root, lock, pe };
}

/**
 * The yakcc arm's additions (§4): a fresh `yakcc init` for Claude Code, then the project's own
 * application source at the parent shaved into the project registry, file by file, and the prompt
 * hook's index built. The installed commands are pointed at the workspace build, as in B18.
 */
/**
 * Sends to the commons go nowhere: a benchmark run does not publish other people's code to the
 * public commons. Only sending reads this variable after `init` (commons-submit.ts); search and
 * the hooks read the local registry, so what the session sees is the default arm's.
 */
const NO_SEND = { YAKCC_COMMONS_URL: "http://127.0.0.1:9" };

/** `yakcc init` for Claude Code in a prepared tree. */
function initYakcc(dir, { seed = true } = {}) {
  // seed: false when the registry init writes is replaced next by a cached copy (installYakcc's
  // shave-once and corpus paths). The seed only fills that registry, so skipping it leaves the session
  // the same, and saves copying the ~0.5 GB corpus that then is thrown away (12-21: that copy filled
  // the disk now and then, "seed failed: database or disk is full").
  const init = spawnSync(shim, ["init", "--ide", "claude-code", ...(seed ? [] : ["--no-seed"])], {
    cwd: dir,
    encoding: "utf8",
    timeout: 20 * 60 * 1000,
  });
  if (init.status !== 0)
    throw new Error(
      `setup: yakcc init exited ${init.status}${init.signal ? ` (${init.signal})` : ""}: ${(init.stderr ?? "").trim().slice(0, 600)} | ${(init.stdout ?? "").trim().slice(-300)}`,
    );
  return init;
}

/**
 * The project's own code in `dir` (DEC-BENCH-B3-V2-001 §4), shaved as a directory in one process
 * (DEC-CLI-SHAVE-DIR-001) into `registry`: its files, its roots catalog and its modules.
 */
function shaveInto(dir, registry) {
  const t0 = Date.now();
  const sh = spawnSync(shim, ["shave", ".", "--registry", registry, "--offline"], {
    cwd: dir,
    env: { ...process.env, ...NO_SEND },
    encoding: "utf8",
    timeout: 120 * 60 * 1000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const shOut = `${sh.stdout ?? ""}\n${sh.stderr ?? ""}`;
  const num = (re) => Number(re.exec(shOut)?.[1] ?? Number.NaN);
  return {
    status: sh.status,
    files: num(/files: (\d+) TypeScript/),
    stored: num(/stored: (\d+) new/),
    present: num(/(\d+) already present/),
    refused: num(/^ {2}refused: (\d+)$/m),
    seconds: Math.round((Date.now() - t0) / 1000),
    out: tail(shOut, 1500),
  };
}

/**
 * Run 2's departure from §4 (#2089, the steward's decision of 12-17, option b): each repository is
 * shaved once, at the parent commit of its earliest-merged picked task, and every yakcc session of
 * that repository starts from a copy of that registry. It holds no task's answer (every task merged
 * after it); for later tasks it is older than the tree, which can only cost the yakcc arm.
 * Built once and kept beside the repository's store; `--shave-cache` builds it ahead of a run.
 */
export function earliestTask(repo, tasks = pickedTasks()) {
  return tasks
    .filter((t) => t.repo === repo)
    .sort((a, b) => a.mergedAt.localeCompare(b.mergedAt) || a.number - b.number)[0];
}

function repoRegistry(repo) {
  const first = earliestTask(repo);
  if (first === undefined) throw new Error(`${repo}: no picked task`);
  const cacheDir = join(WORK, `${repo.replace("/", "__")}.shaved-${first.parent.slice(0, 12)}`);
  const registry = join(cacheDir, "registry.sqlite");
  const metaFile = join(cacheDir, "shave.json");
  if (existsSync(metaFile)) return { registry, meta: JSON.parse(readFileSync(metaFile, "utf8")) };
  mkdirSync(WORK, { recursive: true });
  const dir = mkdtempSync(join(WORK, `${repo.replace("/", "__")}-${first.number}-shave-`));
  try {
    prepare(first, dir, join(WORK, `${repo.replace("/", "__")}.store`));
    initYakcc(dir);
    const shave = shaveInto(dir, join(dir, ".yakcc", "registry.sqlite"));
    if (shave.status !== 0)
      throw new Error(`setup: shave of ${key(first)}'s parent exited ${shave.status}`);
    mkdirSync(cacheDir, { recursive: true });
    // Moved, not copied: the shave tree is removed next, and a copy needs the registry's size free again.
    renameSync(join(dir, ".yakcc", "registry.sqlite"), registry);
    const meta = { cached: true, from: key(first), parent: first.parent, ...shave };
    writeFileSync(metaFile, `${JSON.stringify(meta)}\n`);
    return { registry, meta };
  } finally {
    for (const p of [dir, `${dir}.tools`]) removeTree(p);
  }
}

/**
 * #2232 step 1: run 2's registry of `repo` with B18's package corpus shaved into a copy of it, and
 * the prompt hook's module index built over both. Built once beside run 2's and kept; a session
 * copies the registry and the index. Shaved offline, as B18's --build-registry shaves it.
 */
function corpusRegistry(repo) {
  const base = repoRegistry(repo);
  const cacheDir = `${dirname(base.registry)}+corpus`;
  const registry = join(cacheDir, "registry.sqlite");
  const moduleIndex = join(cacheDir, "module-index.cache.json");
  const metaFile = join(cacheDir, "shave.json");
  if (existsSync(metaFile))
    return { registry, moduleIndex, meta: JSON.parse(readFileSync(metaFile, "utf8")) };
  mkdirSync(cacheDir, { recursive: true });
  copyFileSync(base.registry, registry);
  const fixtures = join(repoRoot, "packages", "shave", "src", "__fixtures__", "module-graph");
  const corpus = [];
  for (const p of CORPUS) {
    const t0 = Date.now();
    const sh = spawnSync(shim, ["shave", join(fixtures, p), "--registry", registry, "--offline"], {
      env: { ...process.env, ...NO_SEND },
      encoding: "utf8",
      timeout: 60 * 60 * 1000,
      maxBuffer: 64 * 1024 * 1024,
    });
    const out = `${sh.stdout ?? ""}\n${sh.stderr ?? ""}`;
    if (sh.status !== 0)
      throw new Error(`setup: corpus shave of ${p} exited ${sh.status}: ${tail(out, 400)}`);
    corpus.push({
      package: p,
      roots: /roots: .*/.exec(out)?.[0] ?? null,
      seconds: Math.round((Date.now() - t0) / 1000),
    });
  }
  const idx = spawnSync(shim, ["hook-prompt", "--build"], {
    cwd: cacheDir,
    env: { ...process.env, ...NO_SEND, YAKCC_REGISTRY_PATH: registry },
    encoding: "utf8",
    timeout: 60 * 60 * 1000,
  });
  if (idx.status !== 0 || !existsSync(moduleIndex))
    throw new Error(`setup: module index over the corpus registry exited ${idx.status}`);
  const meta = { ...base.meta, corpus };
  writeFileSync(metaFile, `${JSON.stringify(meta)}\n`);
  return { registry, moduleIndex, meta };
}

function installYakcc(dir, task, { shaveOnce = false } = {}) {
  const init = initYakcc(dir, { seed: !(WITH_CORPUS || shaveOnce) });
  const registry = join(dir, ".yakcc", "registry.sqlite");
  let shave;
  if (WITH_CORPUS) {
    const cached = corpusRegistry(task.repo);
    for (const side of ["-wal", "-shm"]) removeTree(`${registry}${side}`);
    copyFileSync(cached.registry, registry);
    copyFileSync(cached.moduleIndex, join(dir, ".yakcc", "module-index.cache.json"));
    shave = cached.meta;
  } else if (shaveOnce) {
    const cached = repoRegistry(task.repo);
    for (const side of ["-wal", "-shm"]) removeTree(`${registry}${side}`);
    copyFileSync(cached.registry, registry);
    shave = cached.meta;
  } else shave = shaveInto(dir, registry);
  spawnSync(shim, ["hook-prompt", "--build"], {
    cwd: dir,
    env: { ...process.env, ...NO_SEND, YAKCC_REGISTRY_PATH: registry },
    timeout: 20 * 60 * 1000,
  });
  const settingsFile = join(dir, ".claude", "settings.json");
  writeFileSync(
    settingsFile,
    // The build under test, not a published one: init writes `npx -y @yakcc/cli@<v> <hook>` (a bare
    // `yakcc <hook>` before #1667 12-23 16:10 item 3), which npx would answer from the registry.
    // Since #1667 12-23 20:40 ruling 2: `node .yakcc/hook.mjs <hook> || npx -y @yakcc/cli@<v> <hook>`.
    readFileSync(settingsFile, "utf8").replace(
      /"command": "(?:node \.yakcc\/hook\.mjs (hook-[a-z-]+) \|\| npx -y (?:--prefer-offline )?@yakcc\/cli@[^ "]+ \1|(?:yakcc|npx -y (?:--prefer-offline )?@yakcc\/cli(?:@[^ "]+)?) (hook-[a-z-]+))/g,
      (_m, launched, bare) => `"command": "${shim} ${launched ?? bare}`,
    ),
  );
  const mcp = JSON.parse(readFileSync(join(dir, ".mcp.json"), "utf8"));
  mcp.mcpServers.yakcc = { command: shim, args: ["mcp"] };
  const mcpConfig = join(dir, "..", `${dir.split("/").pop()}.mcp.json`);
  writeFileSync(mcpConfig, JSON.stringify(mcp));
  return {
    mcpConfig,
    shave,
    initOut: tail(`${init.stdout}\n${init.stderr}`, 1500),
  };
}

/** A runner's binary, from `node_modules/.bin` in `from` or the nearest directory above it. */
function runnerBin(dir, from, runner) {
  const parts = from === "" ? [] : from.split("/");
  for (let i = parts.length; i >= 0; i--) {
    const bin = join(dir, ...parts.slice(0, i), "node_modules", ".bin", runner);
    if (existsSync(bin)) return bin;
  }
  return null;
}

/**
 * The check on the session's final tree (§2). With test files in the pull request: they are laid
 * over the tree from the merge commit and run by path with the runner that owns them (run 3); a
 * file no runner claims falls back to the test command, counted only if its output names the file.
 * Without: the test command and the type check run on the tree as it is. `changed` is the
 * session's own change; when given and empty, the check fails without running (run 3). Preflight
 * leaves it out: it checks the unchanged tree on purpose.
 */
function check(task, dir, { root, pe }, changed) {
  if (changed !== undefined && changed.length === 0)
    return { kind: task.tests.length > 0 ? "tests" : "weak", pass: false, noChange: true };
  const runIn = (cmd, args) =>
    spawnSync(cmd, args, {
      cwd: dir,
      env: pe.env,
      encoding: "utf8",
      timeout: TEST_MS,
      maxBuffer: 1 << 28,
    });
  const out = { kind: task.tests.length > 0 ? "tests" : "weak" };
  if (out.kind === "tests") {
    const f = spawnSync(
      "git",
      [
        "-C",
        dir,
        "fetch",
        "--quiet",
        "--depth",
        "1",
        `https://github.com/${task.repo}`,
        task.mergeCommit,
      ],
      { encoding: "utf8", timeout: 15 * 60 * 1000 },
    );
    if (f.status !== 0)
      return { ...out, pass: false, error: "the merge commit could not be fetched" };
    git(dir, ["checkout", task.mergeCommit, "--", ...task.tests]);
    const rel = (f) => join(dir, f);
    const { groups, unrunnable } = testGroups(
      task.tests,
      (f) => existsSync(rel(f)),
      (f) => {
        try {
          return JSON.parse(readFileSync(rel(f), "utf8"));
        } catch {
          return null;
        }
      },
    );
    const runs = [];
    for (const g of groups) {
      const bin = runnerBin(dir, g.dir, g.runner);
      if (bin === null) {
        unrunnable.push(...g.files.map((f) => (g.dir === "" ? f : `${g.dir}/${f}`)));
        continue;
      }
      const r = spawnSync(bin, byPathArgs(g.runner, g.files), {
        cwd: join(dir, g.dir),
        env: { ...pe.env, CI: "1" },
        encoding: "utf8",
        timeout: TEST_MS,
        maxBuffer: 1 << 28,
      });
      runs.push({
        runner: g.runner,
        dir: g.dir,
        files: g.files,
        exit: r.status,
        timedOut: r.error !== undefined,
        log: tail(`${r.stdout}\n${r.stderr}`, 3000),
      });
    }
    if (runs.length > 0) {
      out.byPath = runs;
      out.unrunnable = unrunnable;
      out.ranTests = runs.flatMap((r) => r.files.map((f) => (r.dir === "" ? f : `${r.dir}/${f}`)));
      out.pass = runs.every((r) => r.exit === 0 && !r.timedOut);
      return out;
    }
  }
  const t = runIn(pe.pm, ["test"]);
  out.test = {
    exit: t.status,
    timedOut: t.error !== undefined,
    log: tail(`${t.stdout}\n${t.stderr}`, 4000),
  };
  if (out.kind === "tests") {
    // The pull request's tests count only if the test command ran them: its output names the file.
    // A root test script that covers part of the repository (moeru-ai/airi's runs only its CI
    // scripts' tests) would otherwise pass a task whose own tests never ran.
    out.ranTests = testsRun(task.tests, `${t.stdout}\n${t.stderr}`);
    if (out.ranTests.length === 0) out.kind = "weak";
  }
  if (out.kind === "weak") {
    const tc = typeCheckCommand(root, existsSync(join(dir, "tsconfig.json")));
    if (tc !== null) {
      const r = tc.script
        ? runIn(pe.pm, ["run", tc.script])
        : runIn("npx", ["--no-install", ...tc.bin]);
      out.typeCheck = {
        command: tc.script ?? tc.bin.join(" "),
        exit: r.status,
        timedOut: r.error !== undefined,
        log: tail(`${r.stdout}\n${r.stderr}`, 2000),
      };
    }
  }
  out.pass =
    out.test.exit === 0 &&
    !out.test.timedOut &&
    (out.typeCheck === undefined || (out.typeCheck.exit === 0 && !out.typeCheck.timedOut));
  return out;
}

async function session({ task, request, arm, model, order, rep }) {
  mkdirSync(WORK, { recursive: true });
  const dir = mkdtempSync(join(WORK, `${task.repo.replace("/", "__")}-${task.number}-${arm}-`));
  const store = join(WORK, `${task.repo.replace("/", "__")}.store`);
  const row = { task: key(task), repo: task.repo, number: task.number, arm, order, model };
  if (rep !== undefined) row.rep = rep;
  if (WITH_CORPUS && arm === "yakcc") row.corpus = true;
  try {
    const prep = prepare(task, dir, store);
    let mcpConfig = `${dir}.mcp.json`;
    if (arm === "yakcc") {
      const y = installYakcc(dir, task, { shaveOnce: SHAVE_ONCE });
      mcpConfig = y.mcpConfig;
      row.shave = y.shave;
      row.init = y.initOut;
    } else writeFileSync(mcpConfig, JSON.stringify({ mcpServers: {} }));
    const before = treeState(dir);
    const telemetry = `${dir}.telemetry`;
    // The session's commands run with the project's toolchain and stores, and Claude Code's own
    // credentials: the same for both arms.
    const env = {
      ...process.env,
      PATH: prep.pe.env.PATH,
      npm_config_store_dir: prep.pe.env.npm_config_store_dir,
      pnpm_config_store_dir: prep.pe.env.pnpm_config_store_dir,
      npm_config_cache: prep.pe.env.npm_config_cache,
      YARN_CACHE_FOLDER: prep.pe.env.YARN_CACHE_FOLDER,
      COREPACK_ENABLE_STRICT: "0",
      YAKCC_TELEMETRY_DIR: telemetry,
      ...NO_SEND,
    };
    const t0 = Date.now();
    const r = await run("claude", claudeArgs({ prompt: requestText(request), model, mcpConfig }), {
      cwd: dir,
      env,
      timeoutMs: BUDGET.minutes * 60 * 1000,
    });
    row.ms = Date.now() - t0;
    row.timedOut = r.signal === "SIGTERM";
    Object.assign(row, readStream(r.out, r.marks));
    row.funnel = readFunnelEnvelopes(telemetry).envelopes;
    Object.assign(row, keptOf(row.funnel));
    row.diff = tail(git(dir, ["diff", "--stat"]), 3000);
    // Every file the session changed, tracked or new, and not what setup wrote: a session that
    // changed nothing fails, whatever the check says (#2089: a check an unchanged tree passes).
    const changed = changedPaths(before, treeState(dir));
    row.changed = changed.slice(0, 50);
    row.changedCount = changed.length;
    const own = sessionChanges(changed);
    // The session's own change in full (#2232 order 2: the functions a session writes), new files
    // included; before the check runs, so nothing the check writes is in it.
    if (own.length > 0) {
      try {
        const present = own.filter((p) => existsSync(join(dir, p)));
        if (present.length > 0) git(dir, ["add", "-N", "--", ...present]);
        row.patch = tail(git(dir, ["diff", "--no-color", "--no-renames", "--", ...own]), 400000);
      } catch (e) {
        row.patchError = String(e.message).slice(0, 300);
      }
    }
    row.check = check(task, dir, prep, own);
    row.pass = row.check.pass && own.length > 0;
    if (own.length === 0) row.noChange = true;
  } catch (e) {
    row.error = String(e.message).slice(0, 1000);
    row.pass = false;
    // Before the model started, a failure is the harness's, not the arm's (run 3): retried once,
    // then the run stops; it is never scored.
    if (row.ms === undefined) row.setupError = true;
  } finally {
    for (const p of [dir, `${dir}.tools`, `${dir}.mcp.json`, `${dir}.telemetry`]) removeTree(p);
  }
  return row;
}

async function runAll(items, out, concurrency, maxDollars, startBy = Number.POSITIVE_INFINITY) {
  // `rep`: --repeat's sessions of one task and arm (#2232 step 2); absent elsewhere.
  const doneKey = (task, arm, rep) => `${task}|${arm}${rep === undefined ? "" : `|${rep}`}`;
  const done = new Set(readRows(out).map((r) => doneKey(r.task, r.arm, r.rep)));
  const setupErrors = join(dirname(out), "setup-errors.jsonl");
  let halted = false;
  let spent = readRows(out).reduce((s, r) => s + (r.dollars ?? 0), 0);
  // Both arms of a task run one after the other, in the drawn order; tasks run side by side.
  const todo = items.filter((it) =>
    it.arms.some((a) => !done.has(doneKey(key(it.task), a, it.rep))),
  );
  let next = 0;
  async function worker() {
    while (next < todo.length && !halted) {
      if (spent >= maxDollars) {
        console.log(`stopped: $${spent.toFixed(2)} spent, cap $${maxDollars}`);
        return;
      }
      // A task is not started past this time, so a process with a wall-clock limit ends between
      // tasks instead of in one; run it again and it resumes.
      if (Date.now() > startBy) {
        console.log("stopped: no task starts after --start-by-minutes");
        return;
      }
      const it = todo[next++];
      for (const [i, arm] of it.arms.entries()) {
        if (done.has(doneKey(key(it.task), arm, it.rep))) continue;
        let row = await session({ ...it, arm, order: i });
        if (row.setupError) {
          appendFileSync(setupErrors, `${JSON.stringify({ ...row, attempt: 1 })}\n`);
          console.log(
            `${row.task} ${arm}: setup failed, retrying once (${row.error.slice(0, 120)})`,
          );
          row = await session({ ...it, arm, order: i });
        }
        if (row.setupError) {
          appendFileSync(setupErrors, `${JSON.stringify({ ...row, attempt: 2 })}\n`);
          console.log(`${row.task} ${arm}: setup failed twice; the run stops, nothing scored`);
          halted = true;
          process.exitCode = 2;
          return;
        }
        spent += row.dollars ?? 0;
        appendFileSync(out, `${JSON.stringify(row)}\n`);
        console.log(
          `${row.task} ${arm}: ${row.pass ? "pass" : `FAIL${row.error ? ` (${row.error.slice(0, 120)})` : ""}`} $${(row.dollars ?? 0).toFixed(3)} ${row.turns} turns, ${Math.round((row.ms ?? 0) / 1000)}s, yakcc calls ${row.yakccCalls ?? "-"}, kept ${row.kept ?? "-"} [$${spent.toFixed(2)}]`,
        );
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const requestsFile = join(bench, "step2", "requests.jsonl");
  const planFile = join(bench, "step4", "plan.json");
  if (argv.includes("--requests")) {
    const have = new Set(readRows(requestsFile).map((r) => `${r.repo}#${r.number}`));
    for (const t of pickedTasks()) {
      if (have.has(key(t))) continue;
      appendFileSync(requestsFile, `${JSON.stringify(fetchRequest(t))}\n`);
      console.log(`${key(t)}: request read`);
    }
  } else if (argv.includes("--plan")) {
    const model = arg("model");
    const seed = Number(arg("seed"));
    if (!model || !Number.isInteger(seed)) throw new Error("--plan needs --model and --seed");
    const classes = new Map(
      readRows(join(bench, "step3", "classes.jsonl")).map((c) => [
        c.task ?? `${c.repo}#${c.number}`,
        c,
      ]),
    );
    const tasks = pickedTasks().map((t) => ({
      task: key(t),
      class: classes.get(key(t))?.class ?? null,
      check: t.tests.length > 0 ? "tests" : "weak",
    }));
    mkdirSync(dirname(planFile), { recursive: true });
    writeFileSync(
      planFile,
      `${JSON.stringify(
        {
          model,
          seed,
          budget: BUDGET,
          order: armOrder(
            tasks.map((t) => t.task),
            seed,
          ),
          tasks,
        },
        null,
        2,
      )}\n`,
    );
    console.log(`${tasks.length} tasks planned, ${model}, seed ${seed}`);
  } else if (argv.includes("--shave-cache")) {
    // Run 2's registry of each repository (or `--repo`'s), built ahead of the sessions.
    const repos = [...new Set(pickedTasks().map((t) => t.repo))].filter(
      (r) => !arg("repo") || r === arg("repo"),
    );
    for (const repo of repos) {
      const { meta } = WITH_CORPUS ? corpusRegistry(repo) : repoRegistry(repo);
      console.log(
        `${repo}: shaved at ${meta.from}'s parent ${meta.parent.slice(0, 12)}, ${meta.stored} stored, ${meta.seconds}s`,
      );
    }
  } else if (argv.includes("--preflight")) {
    // Each task's check on its unchanged parent tree, as a session's check runs it (#2089): a task
    // whose check passes there is not a task, and run 2 drops it. Resumable; `--repo` as for --run.
    // `--out` and `--task owner/name#N` check some tasks elsewhere (run 3's by-path check, tried
    // on unchanged trees before any session).
    const out = arg("out", join(bench, "step5", "preflight.jsonl"));
    mkdirSync(dirname(out), { recursive: true });
    const done = new Set(readRows(out).map((r) => r.task));
    const only = arg("task") ? arg("task").split(",") : null;
    for (const task of pickedTasks()) {
      if (done.has(key(task)) || (arg("repo") && task.repo !== arg("repo"))) continue;
      if (only !== null && !only.includes(key(task))) continue;
      mkdirSync(WORK, { recursive: true });
      const dir = mkdtempSync(join(WORK, `${task.repo.replace("/", "__")}-${task.number}-pre-`));
      const store = join(WORK, `${task.repo.replace("/", "__")}.store`);
      const row = { task: key(task), repo: task.repo, number: task.number };
      const t0 = Date.now();
      try {
        const prep = prepare(task, dir, store);
        const c = check(task, dir, prep);
        Object.assign(row, {
          kind: c.kind,
          ranTests: c.ranTests,
          byPath: c.byPath?.map(({ log, ...r }) => ({ ...r, log: tail(log, 800) })),
          unrunnable: c.unrunnable,
          testExit: c.test?.exit ?? null,
          typeCheckExit: c.typeCheck?.exit ?? null,
          error: c.error,
          unchangedPasses: c.pass,
          log: tail(`${c.test?.log ?? ""}\n${c.typeCheck?.log ?? ""}`, 1500),
        });
      } catch (e) {
        row.error = String(e.message).slice(0, 1000);
        row.unchangedPasses = null;
      } finally {
        for (const p of [dir, `${dir}.tools`]) removeTree(p);
      }
      row.ms = Date.now() - t0;
      appendFileSync(out, `${JSON.stringify(row)}\n`);
      console.log(
        `${row.task}: ${row.kind ?? "-"} ${row.unchangedPasses === null ? `setup failed (${row.error?.slice(0, 120)})` : row.unchangedPasses ? "PASSES unchanged → dropped" : "fails unchanged → kept"} ${Math.round(row.ms / 1000)}s`,
      );
    }
  } else if (argv.includes("--repeat")) {
    // #2232 step 2: `--repeat <n> --task owner/name#N [--arms yakcc] --results <dir>`, the same task
    // n times on run 2's protocol (one shave per repository, its request as written), with
    // --corpus or without. Resumable.
    const n = Number(arg("repeat"));
    const which = arg("task");
    const t = pickedTasks().find((p) => key(p) === which);
    if (!Number.isInteger(n) || n < 1 || t === undefined)
      throw new Error("--repeat needs a count and --task, one of the picked tasks");
    if (!arg("results")) throw new Error("--repeat needs --results <dir>");
    const request = readRows(requestsFile).find((r) => `${r.repo}#${r.number}` === which);
    const model = arg("model", "claude-haiku-5-5");
    const arms = arg("arms", "yakcc").split(",");
    const out = join(bench, "results", arg("results"), `${model}.jsonl`);
    mkdirSync(dirname(out), { recursive: true });
    await runAll(
      Array.from({ length: n }, (_, rep) => ({ task: t, request, model, arms, rep })),
      out,
      1,
      Number(arg("max-dollars", "5")),
    );
  } else if (argv.includes("--dry-run")) {
    const which = argv[argv.indexOf("--dry-run") + 1];
    const [repo, num] = which.split("#");
    const t = JSON.parse(readFileSync(arg("task-file"), "utf8"));
    if (t.repo !== repo || t.number !== Number(num))
      throw new Error("--task-file is not that task");
    if (pickedTasks().some((p) => key(p) === which)) throw new Error(`${which} is in the plan`);
    const model = arg("model", "claude-haiku-5-5");
    await runAll(
      [{ task: t, request: fetchRequest(t), model, arms: ["plain", "yakcc"] }],
      join(bench, "step4", "dry-run.jsonl"),
      1,
      Number(arg("max-dollars", "3")),
    );
  } else if (argv.includes("--run")) {
    const plan = JSON.parse(readFileSync(planFile, "utf8"));
    const requests = new Map(readRows(requestsFile).map((r) => [`${r.repo}#${r.number}`, r]));
    const byKey = new Map(pickedTasks().map((t) => [key(t), t]));
    // Setup and checks block (spawnSync), so tasks in one process do not overlap: run side by side
    // as shards, one process each (`--shard 0/2` and `--shard 1/2`), appending to the same file.
    const [shard, shards] = arg("shard", "0/1").split("/").map(Number);
    const items = plan.tasks
      .map((p) => ({
        task: byKey.get(p.task),
        request: requests.get(p.task),
        model: plan.model,
        // `--arms plain` runs only those arms of each task (#2232 order 2: run 2's plain arm again).
        arms: plan.order[p.task].filter((a) => !arg("arms") || arg("arms").split(",").includes(a)),
      }))
      .filter((_, i) => i % shards === shard)
      // `--repo owner/name` runs only that repository's tasks of the shard (e.g. to finish one
      // repository while disk space is short); the rows are the same as without it.
      .filter((it) => !arg("repo") || it.task.repo === arg("repo"));
    // Run 2 (#2089) leaves out each task whose check its unchanged parent tree passes, and each
    // whose parent could not be set up, as --preflight found; every task must have been checked.
    let run = items;
    if (SHAVE_ONCE) {
      const pre = new Map(
        readRows(join(bench, "step5", "preflight.jsonl")).map((r) => [r.task, r]),
      );
      const unchecked = items.filter((it) => !pre.has(key(it.task)));
      if (unchecked.length > 0)
        throw new Error(
          `--preflight has not checked ${unchecked.map((it) => key(it.task)).join(", ")}`,
        );
      run = items.filter((it) => pre.get(key(it.task)).unchangedPasses === false);
      console.log(
        `run 2: ${run.length} of ${items.length} tasks; ${items.length - run.length} left out by --preflight`,
      );
    }
    // `--results run3` writes beside run 2 rather than over it (run 3, #1667: in-sample for the gate floor).
    const out = join(
      bench,
      "results",
      arg("results", SHAVE_ONCE ? "run2" : ""),
      `${plan.model}.jsonl`,
    );
    mkdirSync(dirname(out), { recursive: true });
    const startBy = Date.now() + Number(arg("start-by-minutes", "Infinity")) * 60 * 1000;
    await runAll(run, out, 1, Number(arg("max-dollars", "40")), startBy);
  }
}
