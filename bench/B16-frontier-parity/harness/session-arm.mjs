#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// B16 `G-haiku` (#2001): the routed arm through the product path as shipped. Claude Code itself,
// headless, in a fresh project after `yakcc init`: the MCP server, the discovery prompt, the prompt
// hook's module cards, and the edit hook's reuse gate (#1822) with need-spec search (#1854).
// Nothing in the request tells it to search; routing is whatever the product does. Session
// settings and the project are B18's (its harness/session.mjs); the registry is B18's bench
// registry (the 18 corpus packages, which hold all 9 packages B16's targets come from), with the
// module index rebuilt by the current CLI. The score is B16's `scoreSolution` in the bare context,
// as scratch code is scored. Dollars are Claude Code's own `total_cost_usd`.
//
//   node harness/session-arm.mjs --prepare               rebuild the bench registry's index cache
//   node harness/session-arm.mjs [--seeds 5] [--tasks a,b] [--concurrency 4] [--max-dollars 40]
// YAKCC_ARM=<arm> runs the sessions under an experiment arm (#2129); each row records it.
// Rows go to results/<run>/rows.jsonl (default run: phase3-session) as sessions finish, so a
// stopped run resumes. Analyze with B16_PRIMARY=G-haiku harness/analyze.mjs --run phase1-scratch
// --run phase2 --run phase3-session.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  SOLUTION_FILE,
  claudeArgs,
  harness,
  readStream,
  setupProject,
  taskPrompt,
  writeYakccShim,
} from "../../B18-claude-code-session/harness/session.mjs";
import { tasks as allTasks } from "../tasks.mjs";
import { scoreSolution } from "./score.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bench = resolve(here, "..");
const repo = resolve(bench, "..", "..");
const b18Cache = join(repo, "bench", "B18-claude-code-session", ".cache");
const registry = join(b18Cache, "registry.sqlite");
const moduleIndexCache = join(b18Cache, "module-index.cache.json");
const cliBin = join(repo, "packages", "cli", "dist", "bin.js");
const shim = writeYakccShim(join(b18Cache, "bin"), cliBin);

export const ARM = "G-haiku";
export const MODEL = "claude-haiku-5-5";

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};

function run(cmd, args, opts = {}) {
  return new Promise((res) => {
    const p = spawn(cmd, args, { ...opts, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => {
      out += d;
    });
    p.stderr.on("data", (d) => {
      err += d;
    });
    const timer = setTimeout(() => p.kill("SIGTERM"), opts.timeoutMs ?? 15 * 60 * 1000);
    p.on("close", (code) => {
      clearTimeout(timer);
      res({ code, out, err });
    });
  });
}

if (argv.includes("--prepare")) {
  if (!existsSync(registry))
    throw new Error("no B18 bench registry: run B18's `harness/run.mjs --build-registry` first");
  rmSync(moduleIndexCache, { force: true });
  const r = await run(shim, ["hook-prompt", "--build"], {
    env: { ...process.env, YAKCC_REGISTRY_PATH: registry },
    timeoutMs: 60 * 60 * 1000,
  });
  console.log(r.out.trim() || r.err.trim());
  process.exit(0);
}

const seeds = Number(arg("seeds", "5"));
const only = arg("tasks", "") ? arg("tasks").split(",") : null;
const tasks = allTasks.filter((t) => !only || only.includes(t.id));
const concurrency = Number(arg("concurrency", "4"));
const maxDollars = Number(arg("max-dollars", "40"));
const out = join(bench, "results", arg("run", "phase3-session"), "rows.jsonl");

if (!existsSync(registry) || !existsSync(moduleIndexCache))
  throw new Error("no bench registry or index cache: run `node harness/session-arm.mjs --prepare`");

const plan = [];
for (let seed = 0; seed < seeds; seed++) for (const task of tasks) plan.push({ seed, task });
mkdirSync(dirname(out), { recursive: true });
const done = new Map();
if (existsSync(out))
  for (const line of readFileSync(out, "utf8").split("\n").filter(Boolean)) {
    const r = JSON.parse(line);
    done.set(`${r.task}|${r.seed}`, r);
  }
let spent = [...done.values()].reduce((s, r) => s + (r.dollars ?? 0), 0);
const todo = plan.filter((p) => !done.has(`${p.task.id}|${p.seed}`));
console.log(`${todo.length} of ${plan.length} sessions to run; $${spent.toFixed(3)} spent so far`);

/** The yakcc calls of one session's stream-json, appended to the run's calls.jsonl. */
function keepCalls(stream, taskId, seed) {
  const uses = new Map();
  const calls = [];
  for (const line of String(stream).split("\n")) {
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      continue;
    }
    for (const b of m?.message?.content ?? []) {
      if (b.type === "tool_use" && String(b.name).startsWith("mcp__yakcc__")) uses.set(b.id, b);
      if (b.type === "tool_result" && uses.has(b.tool_use_id)) {
        const u = uses.get(b.tool_use_id);
        const text = Array.isArray(b.content)
          ? b.content.map((c) => c.text ?? "").join("")
          : String(b.content ?? "");
        calls.push({ tool: u.name.slice("mcp__yakcc__".length), input: u.input, answer: text.slice(0, 4000) });
      }
    }
  }
  appendFileSync(join(dirname(out), "calls.jsonl"), `${JSON.stringify({ task: taskId, seed, calls })}\n`);
}

async function session({ seed, task }) {
  const dir = mkdtempSync(join(tmpdir(), `b16g-${task.id}-`));
  try {
    const { mcpConfig } = setupProject({ dir, arm: "yakcc", shim, registry, moduleIndexCache });
    // B16_RULES=<file> (#2347): an A/B of the rules alone. The prompt init installed is replaced
    // by this file, as init writes it (HTML comments out, no run of blank lines).
    if (process.env.B16_RULES)
      writeFileSync(
        join(dir, ".yakcc", "discovery-prompt.md"),
        `${readFileSync(process.env.B16_RULES, "utf8").replace(/<!--[\s\S]*?-->/g, "").replace(/\n{3,}/g, "\n\n").trim()}\n`,
      );
    const t0 = Date.now();
    const r = await run(
      "claude",
      claudeArgs({ prompt: taskPrompt(task), model: MODEL, mcpConfig, persist: true }),
      { cwd: dir },
    );
    const s = readStream(r.out);
    // B16_KEEP_CALLS (#2347): each yakcc tool call's input and answer, beside the rows, to read
    // what a lookup was asked and what it said.
    if (process.env.B16_KEEP_CALLS) keepCalls(r.out, task.id, seed);
    const file = join(dir, SOLUTION_FILE);
    const code = existsSync(file) ? readFileSync(file, "utf8") : null;
    const score =
      code === null
        ? { pass: false, passed: 0, total: 0, error: "no solution.ts" }
        : scoreSolution(task, code);
    return {
      arm: ARM,
      task: task.id,
      seed,
      model: MODEL,
      pass: score.pass,
      passed: score.passed,
      total: score.total,
      error: score.error ?? null,
      dollars: s.dollars ?? 0,
      ms: Date.now() - t0,
      exit: r.code,
      turns: s.turns,
      status: s.status,
      mcp: s.mcp,
      yakccCalls: s.yakccCalls,
      searched: s.searched,
      skipped: s.skipped,
      fetched: s.fetched,
      decisions: s.decisions,
      // The experiment arm the sessions ran under (#2129): YAKCC_ARM, inherited by Claude Code
      // and the MCP server; null is the project's own, which `init --airgapped` leaves unset.
      yakccArm: process.env.YAKCC_ARM || null,
      // The harness (#2347): B18's, read from B18_HARNESS; 2 lets a session run its own code.
      harness: harness(),
      rules: process.env.B16_RULES ? process.env.B16_RULES.split("/").pop() : null,
      tools: process.env.YAKCC_MCP_TOOLS || null,
      shown: s.shown,
      hookFailures: s.hookFailures,
      toolNames: s.toolNames,
      code,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

let next = 0;
async function worker() {
  while (next < todo.length) {
    if (spent >= maxDollars) {
      console.log(`stopped: $${spent.toFixed(2)} spent, cap $${maxDollars}`);
      return;
    }
    const row = await session(todo[next++]);
    spent += row.dollars;
    appendFileSync(out, `${JSON.stringify(row)}\n`);
    console.log(
      `${row.task} s${row.seed}: ${row.pass ? "pass" : `FAIL (${row.error})`} $${row.dollars.toFixed(4)} ${row.turns} turns, yakcc ${row.yakccCalls}, searched ${row.searched}, fetched ${row.fetched.length} [$${spent.toFixed(2)}]`,
    );
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));
