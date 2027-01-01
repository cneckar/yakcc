#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// B18 (#1806, part of #1666): real Claude Code sessions on the B14 tasks, with and without
// yakcc installed. Per task and seed, two arms, same model:
//   plain   an empty git repository
//   yakcc   the same after `yakcc init` (MCP server, discovery prompt, both hooks), over a
//           registry with the B14 corpus packages shaved into it
// Each session is headless (`claude -p`), with file tools and yakcc's MCP tools allowed and
// nothing else. It must write a self-contained solution.ts, scored by B14's held-out tests.
// Dollars are Claude Code's own total_cost_usd.
//
//   node harness/run.mjs --build-registry            shave the corpus into .cache/registry.sqlite
//   node harness/run.mjs --dry-run                   the plan, no sessions
//   node harness/run.mjs [--model claude-haiku-5-5] [--seeds 3] [--arms plain,yakcc]
//     [--tasks id,id] [--concurrency 1] [--max-dollars 8] [--out results/<name>.jsonl]
// One session at a time by default (#2347, 12-25). With eight sessions at once (two arms of four), a
// lookup ran out of its time budget on 32 of 61 none-task calls and answered "unread". One at a
// time, all 60 answered none. Cost over plain was the same either way (1.27x against 1.26x). Each
// row records the concurrency it ran at; raise it only for runs whose answers are not read.
// Rows are appended as sessions finish, so a stopped run resumes where it left off.
process.env.TZ = "UTC";

import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tasks as b14Tasks } from "../../B14-module-reuse/tasks.mjs";
import {
  ARMS,
  SOLUTION_FILE,
  claudeArgs,
  fetchedTarget,
  harness,
  hookTarball,
  outsideLooks,
  readStream,
  scoreSession,
  sessionEnv,
  setupProject,
  shipped,
  summarize,
  taskPrompt,
  writeYakccShim,
} from "./session.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bench = resolve(here, "..");
const repo = resolve(bench, "..", "..");
const cache = join(bench, ".cache");
const cliBin = join(repo, "packages", "cli", "dist", "bin.js");
// Each session's funnel events, as the MCP server and hooks record them on a user's machine (#2032):
// read back with the field's reader, so analyze.mjs computes the north stars the field does.
const { readFunnelEnvelopes } = await import(
  join(repo, "packages", "hooks-base", "dist", "index.js")
);
// B18_REGISTRY, B18_MODULE_INDEX, B18_TASKS (B25, #2347 item 4): the same sessions over another
// registry (the starter pack as a fresh init installs it) and another task set (B14's shape).
const registry = process.env.B18_REGISTRY ?? join(cache, "registry.sqlite");
const moduleIndexCache = process.env.B18_MODULE_INDEX ?? join(cache, "module-index.cache.json");
const allTasks = process.env.B18_TASKS
  ? (await import(pathToFileURL(resolve(process.env.B18_TASKS)).href)).tasks
  : b14Tasks;

import { CORPUS } from "./corpus.mjs";
import { removeProject, run } from "./proc.mjs";

export { CORPUS };

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};

const shim = writeYakccShim(join(cache, "bin"), cliBin);

if (argv.includes("--build-registry")) {
  const fixtures = join(repo, "packages", "shave", "src", "__fixtures__", "module-graph");
  mkdirSync(cache, { recursive: true });
  for (const p of CORPUS) {
    const r = await run(shim, ["shave", join(fixtures, p), "--registry", registry], {
      timeoutMs: 60 * 60 * 1000,
    });
    const roots = /roots: .*/.exec(r.out)?.[0] ?? `exit ${r.code}`;
    console.log(`${p}: ${roots}`);
  }
  const r = await run(shim, ["hook-prompt", "--build"], {
    env: { ...process.env, YAKCC_REGISTRY_PATH: registry },
  });
  console.log(r.out.trim() || r.err.trim());
  process.exit(0);
}

const model = arg("model", "claude-haiku-5-5");
const seeds = Number(arg("seeds", "3"));
// --first-seed (B32, #2876 item 1): the frontier arm runs seeds 15-24, the half that scores; default 0.
const firstSeed = Number(arg("first-seed", "0"));
const arms = arg("arms", "plain,yakcc").split(",");
for (const a of arms)
  if (!ARMS.includes(a)) throw new Error(`--arms: ${a} is not one of ${ARMS.join(", ")}`);
const only = arg("tasks", "") ? arg("tasks").split(",") : null;
const tasks = allTasks.filter((t) => !only || only.includes(t.id));
const concurrency = Number(arg("concurrency", "1"));
const maxDollars = Number(arg("max-dollars", "8"));
const out = resolve(arg("out", join(bench, "results", `${model}.jsonl`)));

// A session's clock: proc.mjs's default, named here so a row can say it ran out.
const SESSION_TIMEOUT_MS = 15 * 60 * 1000;

const plan = [];
for (let seed = firstSeed; seed < firstSeed + seeds; seed++)
  for (const task of tasks) for (const arm of arms) plan.push({ seed, task, arm });

if (argv.includes("--dry-run")) {
  console.log(
    `${plan.length} sessions (${tasks.length} tasks x ${seeds} seeds x ${arms.join("+")}), ${model}; about $0.04 each`,
  );
  process.exit(0);
}
if (arms.includes("yakcc") && (!existsSync(registry) || !existsSync(moduleIndexCache)))
  throw new Error("no bench registry: run `node harness/run.mjs --build-registry` first");

mkdirSync(dirname(out), { recursive: true });
const done = new Map();
if (existsSync(out))
  for (const line of readFileSync(out, "utf8").split("\n").filter(Boolean)) {
    const r = JSON.parse(line);
    done.set(`${r.task}|${r.seed}|${r.arm}`, r);
  }
let spent = [...done.values()].reduce((s, r) => s + (r.dollars ?? 0), 0);
const todo = plan.filter((p) => !done.has(`${p.task.id}|${p.seed}|${p.arm}`));
console.log(`${todo.length} of ${plan.length} sessions to run; $${spent.toFixed(3)} spent so far`);

// The packed build is installed into the npx cache once, here, before any session starts. When
// several sessions start together on a new tarball, each `npx -y file:<tgz>` installs into the same
// cache entry at once, and the entry can be left without files (held-out set 2's first default rows,
// 12-25: `@modelcontextprotocol/sdk/dist/esm/server` missing, the MCP server failing in every later
// session). One install first, and every session reads a complete entry.
if (todo.some((p) => p.arm === "yakcc")) {
  const tgz = hookTarball();
  if (tgz !== undefined)
    execFileSync("npx", ["-y", `file:${tgz}`, "--version"], {
      stdio: "ignore",
      timeout: 600_000,
    });
}

/**
 * The task the preflight looks up: one with a module to reuse and at least two cases, a direct fit
 * before anything else. A held-out set lists glue-shaped and nothing-to-reuse tasks too (set 3's
 * first `lib` task is glue-shaped: its lookup need not decide, and 12-26 it refused every new-build
 * run of the direct-call check). `taskList` comes in the run's own order (the tasks it will run first).
 */
/** A lookup's answer shows a candidate run against the examples: the server, the registry and the model work. */
export function candidateRan(text) {
  return /passes \d+\/\d+ of your examples/.test(text);
}

export function pickProbe(taskList) {
  const usable = taskList.filter(
    (t) => t.lib && Array.isArray(t.cases) && t.cases.length >= 2 && t.class !== "none",
  );
  return usable.find((t) => t.shape !== "glue") ?? usable[0];
}

// Before the first session, one lookup must decide (steward, 15:40 UTC 12-26, #1667). (b)'s first
// pass ran sixty sessions with the embedding model's cache missing: every lookup ran out of its
// budget ("unread") and nothing was fetched, on both builds, before it was seen. So one lookup, on
// a fit task from this run's own task set, goes through a project set up exactly as a session's
// and the server its MCP config starts, with this process's environment (YAKCC_MODEL_CACHE,
// YAKCC_ARM). Anything but reuse or ambiguous, after one retry once the server is warm, refuses
// the run, unless a candidate ran against the examples (`passes n/m of your examples`): then the
// setup works and only this task's lookup is undecided. (b) on the ladder runs one task at a time,
// so the probe is the task itself; on 12-26 three tasks answered `unread` with candidates run on a
// loaded machine, and the preflight refused the new build's sessions while the old build's ran.
export async function preflightLookup({ taskList, setup, timeoutMs = 600_000 }) {
  const probe = pickProbe(taskList);
  if (probe === undefined) return { ok: true, skipped: "no fit task with cases in this task set" };
  const dir = mkdtempSync(join(tmpdir(), "b18-preflight-"));
  try {
    const { mcpConfig } = setup(dir);
    const servers = Object.values(JSON.parse(readFileSync(mcpConfig, "utf8")).mcpServers ?? {});
    if (servers.length === 0) return { ok: false, why: "the project's MCP config has no server" };
    const sdk = join(
      repo,
      "packages",
      "mcp-registry",
      "node_modules",
      "@modelcontextprotocol",
      "sdk",
      "dist",
      "esm",
      "client",
    );
    const { Client } = await import(pathToFileURL(join(sdk, "index.js")).href);
    const { StdioClientTransport } = await import(pathToFileURL(join(sdk, "stdio.js")).href);
    const server = servers[0];
    const client = new Client({ name: "b18-preflight", version: "0" });
    await client.connect(
      new StdioClientTransport({
        command: server.command,
        args: server.args ?? [],
        cwd: dir,
        env: {
          ...process.env,
          ...(server.env ?? {}),
          YAKCC_TELEMETRY_DIR: join(dir, ".yakcc-telemetry"),
        },
      }),
    );
    try {
      const args = {
        need: probe.spec,
        examples: probe.cases
          .slice(0, 4)
          .map((c) =>
            "throws" in c ? { args: c.args, throws: true } : { args: c.args, returns: c.returns },
          ),
      };
      let text = "";
      for (let attempt = 0; attempt < 2; attempt++) {
        const res = await client.callTool({ name: "yakcc_lookup", arguments: args }, undefined, {
          timeout: timeoutMs,
        });
        text = res.content?.map((c) => c.text ?? "").join("\n") || JSON.stringify(res);
        const decision = /Decision — (\w+)/.exec(text)?.[1];
        if (decision === "reuse" || decision === "ambiguous")
          return { ok: true, task: probe.id, decision, attempt };
      }
      if (candidateRan(text))
        return {
          ok: true,
          task: probe.id,
          decision: /Decision — (\w+)/.exec(text)?.[1],
          ran: true,
        };
      return { ok: false, task: probe.id, why: text.slice(0, 600) };
    } finally {
      await client.close();
    }
  } finally {
    removeProject(dir);
  }
}

if (todo.some((p) => p.arm === "yakcc")) {
  const runIds = new Set(todo.map((p) => p.task.id));
  const pre = await preflightLookup({
    // This run's own tasks first, then the rest of the set.
    taskList: [
      ...allTasks.filter((t) => runIds.has(t.id)),
      ...allTasks.filter((t) => !runIds.has(t.id)),
    ],
    setup: (dir) => setupProject({ dir, arm: "yakcc", shim, registry, moduleIndexCache }),
  });
  if (!pre.ok) {
    console.error(
      `preflight: one lookup on ${pre.task ?? "a fit task"} did not decide, so no session runs. The answer:\n${pre.why}`,
    );
    process.exit(2);
  }
  console.log(
    pre.skipped
      ? `preflight: skipped (${pre.skipped})`
      : pre.ran
        ? `preflight: ${pre.task} answered ${pre.decision}, with candidates run (the setup works)`
        : `preflight: ${pre.task} decided ${pre.decision}${pre.attempt ? " (after one retry)" : ""}`,
  );
}

// The embedding model's cache: the one per-user cache every arm's server reads, `~/.yakcc/models`
// (#2555), or YAKCC_MODEL_CACHE if set. Bench projects are airgapped (`init --airgapped`), so the
// model must already be there (a `yakcc init` without --airgapped puts it there). Before #2555 a
// server installed through npx looked in the npx cache's own node_modules and this harness pointed
// it at the build's copy (4 arms of the #2346 paired run searched nothing, 12-24).

async function session({ seed, task, arm }) {
  const dir = mkdtempSync(join(tmpdir(), `b18-${task.id}-${arm}-`));
  try {
    const { mcpConfig } = setupProject({ dir, arm, shim, registry, moduleIndexCache });
    const t0 = Date.now();
    const telemetry = join(dir, ".yakcc-telemetry");
    const r = await run(
      "claude",
      claudeArgs({
        prompt: taskPrompt(task),
        model,
        mcpConfig,
        persist: true,
        offline: arm === "plain-offline",
      }),
      {
        cwd: dir,
        env: { ...sessionEnv(arm), YAKCC_TELEMETRY_DIR: telemetry },
        timeoutMs: SESSION_TIMEOUT_MS,
      },
    );
    const funnel = readFunnelEnvelopes(telemetry).envelopes;
    const ms = Date.now() - t0;
    const s = readStream(r.out);
    const file = join(dir, SOLUTION_FILE);
    const code = existsSync(file) ? readFileSync(file, "utf8") : null;
    const score =
      code === null ? { pass: false, error: "no solution.ts" } : scoreSession(task, code);
    return {
      task: task.id,
      size: task.size,
      seed,
      arm,
      model,
      // The experiment arm a yakcc session ran under (#2129): YAKCC_ARM, inherited by the session.
      // The harness the session ran on (#2347): 2 lets it run its own code; 1 is every row before.
      harness: harness(),
      // Sessions running at once (#2347): above 1, a lookup can run out of its budget (unread).
      concurrency,
      ...(arm === "yakcc"
        ? {
            yakccArm: process.env.YAKCC_ARM || null,
            rules: process.env.B18_RULES ? process.env.B18_RULES.split("/").pop() : null,
            tools: process.env.YAKCC_MCP_TOOLS || null,
          }
        : {}),
      pass: score.pass,
      error: score.error,
      ms,
      // Stopped by the runner's clock (#2876, steward 18:26: sessions that hit the time limit).
      timedOut: ms >= SESSION_TIMEOUT_MS,
      exit: r.code,
      // What it shipped (#2876): a dependency added, packages installed, files downloaded.
      ...shipped(dir, code),
      // Looks at the machine's disk outside the project (#2876): a global install can stand in for
      // the web, in every arm.
      outsideLooks: outsideLooks(r.out, dir).slice(0, 20),
      ...s,
      fetchedTarget: fetchedTarget(task, s.fetched),
      funnel,
      solutionLines: code === null ? 0 : code.split("\n").length,
      // Marker comments left in the final code (#2346 item 2): the no-marker arm's bar is 0.
      markers: code === null ? 0 : (code.match(/yakcc:\s*NONE/g) ?? []).length,
      code,
    };
  } finally {
    removeProject(dir);
  }
}

let next = 0;
async function worker() {
  while (next < todo.length) {
    if (spent >= maxDollars) {
      console.log(`stopped: $${spent.toFixed(2)} spent, cap $${maxDollars}`);
      return;
    }
    const p = todo[next++];
    const row = await session(p);
    spent += row.dollars ?? 0;
    appendFileSync(out, `${JSON.stringify(row)}\n`);
    done.set(`${row.task}|${row.seed}|${row.arm}`, row);
    console.log(
      `${row.task} s${row.seed} ${row.arm}: ${row.pass ? "pass" : `FAIL (${row.error})`} $${(row.dollars ?? 0).toFixed(4)} ${row.turns} turns, yakcc calls ${row.yakccCalls}, shown ${row.shown}${row.hookFailures ? `, hook failures ${row.hookFailures}` : ""} [$${spent.toFixed(2)}]`,
    );
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));

const rows = [...done.values()].filter((r) => r.model === model);
const summary = summarize(rows);
writeFileSync(
  out.replace(/\.jsonl$/, ".summary.json"),
  JSON.stringify({ model, seeds, summary }, null, 2),
);
console.log(JSON.stringify(summary, null, 2));
