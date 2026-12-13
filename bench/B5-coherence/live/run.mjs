#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// B5 live (#1807, part of #1666): B5's iterative-refinement shape on the real hook behavior.
// One Claude Code session per task, seed and arm, three requests in it: the B14 task, then the
// two follow-ups in followups.mjs, each resumed in the same session and project. After every
// turn, solution.ts is scored by that turn's held-out cases. Arms and setup are B18's
// (plain; yakcc init over the bench registry).
//
//   node live/run.mjs --dry-run
//   node live/run.mjs [--model claude-haiku-5-5] [--seeds 3] [--arms plain,yakcc]
//     [--concurrency 4] [--max-dollars 6] [--out live/results/<model>.jsonl]
// Needs B18's registry: node bench/B18-claude-code-session/harness/run.mjs --build-registry.
process.env.TZ = "UTC";

import { spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tasks as allTasks } from "../../B14-module-reuse/tasks.mjs";
import {
  SOLUTION_FILE,
  claudeArgs,
  fetchedTarget,
  readStream,
  scoreSession,
  setupProject,
  taskPrompt,
  writeYakccShim,
} from "../../B18-claude-code-session/harness/session.mjs";
import { followups } from "./followups.mjs";
import { keptShare, summarizeLive } from "./summary.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..", "..");
const b18 = join(repo, "bench", "B18-claude-code-session", ".cache");
const registry = join(b18, "registry.sqlite");
const moduleIndexCache = join(b18, "module-index.cache.json");

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const model = arg("model", "claude-haiku-5-5");
const seeds = Number(arg("seeds", "3"));
const arms = arg("arms", "plain,yakcc").split(",");
const concurrency = Number(arg("concurrency", "4"));
const maxDollars = Number(arg("max-dollars", "6"));
const out = resolve(arg("out", join(here, "results", `${model}.jsonl`)));

const plan = [];
for (let seed = 0; seed < seeds; seed++)
  for (const f of followups) for (const arm of arms) plan.push({ seed, f, arm });
if (argv.includes("--dry-run")) {
  console.log(
    `${plan.length} sessions of 3 turns (${followups.length} tasks x ${seeds} seeds x ${arms.join("+")}), ${model}`,
  );
  process.exit(0);
}
if (arms.includes("yakcc") && !existsSync(registry))
  throw new Error("no bench registry: run B18's --build-registry first");

function run(cmd, args, opts) {
  return new Promise((res) => {
    const p = spawn(cmd, args, { ...opts, stdio: ["ignore", "pipe", "pipe"] });
    let o = "";
    p.stdout.on("data", (d) => {
      o += d;
    });
    p.stderr.on("data", () => {});
    const timer = setTimeout(() => p.kill("SIGTERM"), 15 * 60 * 1000);
    p.on("close", (code) => {
      clearTimeout(timer);
      res({ code, out: o });
    });
  });
}

const shim = writeYakccShim(join(b18, "bin"), join(repo, "packages", "cli", "dist", "bin.js"));
mkdirSync(dirname(out), { recursive: true });
const done = new Map();
if (existsSync(out))
  for (const l of readFileSync(out, "utf8").split("\n").filter(Boolean)) {
    const r = JSON.parse(l);
    done.set(`${r.task}|${r.seed}|${r.arm}`, r);
  }
let spent = [...done.values()].reduce((s, r) => s + r.dollars, 0);
const todo = plan.filter((p) => !done.has(`${p.f.task}|${p.seed}|${p.arm}`));
console.log(`${todo.length} of ${plan.length} sessions to run; $${spent.toFixed(3)} spent`);

async function conversation({ seed, f, arm }) {
  const task = allTasks.find((t) => t.id === f.task);
  const dir = mkdtempSync(join(tmpdir(), `b5live-${task.id}-${arm}-`));
  const turns = [
    { prompt: taskPrompt(task), task },
    ...f.turns.map((t) => ({
      prompt: t.prompt,
      task: { ...task, cases: t.cases, check: undefined },
    })),
  ];
  try {
    const { mcpConfig } = setupProject({ dir, arm, shim, registry, moduleIndexCache });
    const rows = [];
    let sessionId = null;
    let previous = null;
    for (const [i, t] of turns.entries()) {
      const t0 = Date.now();
      const r = await run(
        "claude",
        claudeArgs({ prompt: t.prompt, model, mcpConfig, persist: true, resume: sessionId }),
        { cwd: dir },
      );
      const s = readStream(r.out);
      sessionId = s.sessionId ?? sessionId;
      const file = join(dir, SOLUTION_FILE);
      const code = existsSync(file) ? readFileSync(file, "utf8") : null;
      // Scored as B18 scores a session (DEC-B18-SCORER-GLOBALS-001): run 2 scored without the
      // standard host globals, so a solution using TextEncoder failed in the scorer alone.
      const score =
        code === null ? { pass: false, error: "no solution.ts" } : scoreSession(t.task, code);
      rows.push({
        turn: i + 1,
        pass: score.pass,
        error: score.error,
        ms: Date.now() - t0,
        status: s.status,
        dollars: s.dollars ?? 0,
        turns: s.turns,
        outputTokens: s.usage?.output_tokens ?? null,
        yakccCalls: s.yakccCalls,
        toolNames: s.toolNames,
        shown: s.shown,
        fetched: s.fetched,
        fetchedTarget: fetchedTarget(task, s.fetched),
        hookFailures: s.hookFailures,
        lines: code === null ? 0 : code.split("\n").length,
        // How much of the previous turn's file this turn kept, by distinct non-blank lines.
        kept: keptShare(previous, code),
        code,
      });
      previous = code;
    }
    return {
      task: task.id,
      seed,
      arm,
      model,
      dollars: rows.reduce((s, r) => s + r.dollars, 0),
      turns: rows,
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
    const row = await conversation(todo[next++]);
    spent += row.dollars;
    appendFileSync(out, `${JSON.stringify(row)}\n`);
    done.set(`${row.task}|${row.seed}|${row.arm}`, row);
    console.log(
      `${row.task} s${row.seed} ${row.arm}: ${row.turns.map((t) => (t.pass ? "P" : "F")).join("")} $${row.dollars.toFixed(4)} yakcc calls ${row.turns.map((t) => t.yakccCalls).join("/")} [$${spent.toFixed(2)}]`,
    );
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));

const rows = [...done.values()].filter((r) => r.model === model);
const summary = summarizeLive(rows);
writeFileSync(
  out.replace(/\.jsonl$/, ".summary.json"),
  JSON.stringify({ model, seeds, summary }, null, 2),
);
console.log(JSON.stringify(summary, null, 2));
