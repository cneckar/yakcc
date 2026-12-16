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
//     [--tasks id,id] [--concurrency 4] [--max-dollars 8] [--out results/<name>.jsonl]
// Rows are appended as sessions finish, so a stopped run resumes where it left off.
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
const registry = join(cache, "registry.sqlite");
const moduleIndexCache = join(cache, "module-index.cache.json");

/** The corpus packages B14's tasks and distractors come from (the shave fixtures, less the synthetic ones). */
export const CORPUS = [
  "semver-7.8.0",
  "uuid-11.1.1",
  "base64-js-1.5.1",
  "toposort-2.0.2",
  "fastest-levenshtein-1.0.16",
  "validator-13.15.35",
  "ms-2.1.3",
  "nanoid-3.3.12",
  "jsonpointer-5.0.1",
  "p-limit-7.3.0",
  "p-throttle-8.1.0",
  "lru-cache-11.3.6",
  "csv-parse-6.2.1",
  "bcryptjs-2.4.3",
  "jsonwebtoken-9.0.2",
  "zod-3.25.76",
  "date-fns-4.1.0",
  "lodash-4.17.21",
];

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};

function run(cmd, args, opts) {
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
const arms = arg("arms", "plain,yakcc").split(",");
const only = arg("tasks", "") ? arg("tasks").split(",") : null;
const tasks = allTasks.filter((t) => !only || only.includes(t.id));
const concurrency = Number(arg("concurrency", "4"));
const maxDollars = Number(arg("max-dollars", "8"));
const out = resolve(arg("out", join(bench, "results", `${model}.jsonl`)));

const plan = [];
for (let seed = 0; seed < seeds; seed++)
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

async function session({ seed, task, arm }) {
  const dir = mkdtempSync(join(tmpdir(), `b18-${task.id}-${arm}-`));
  try {
    const { mcpConfig } = setupProject({ dir, arm, shim, registry, moduleIndexCache });
    const t0 = Date.now();
    const telemetry = join(dir, ".yakcc-telemetry");
    const r = await run(
      "claude",
      claudeArgs({ prompt: taskPrompt(task), model, mcpConfig, persist: true }),
      {
        cwd: dir,
        env: { ...process.env, YAKCC_TELEMETRY_DIR: telemetry },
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
      ...(arm === "yakcc" ? { yakccArm: process.env.YAKCC_ARM || null } : {}),
      pass: score.pass,
      error: score.error,
      ms,
      exit: r.code,
      ...s,
      fetchedTarget: fetchedTarget(task, s.fetched),
      funnel,
      solutionLines: code === null ? 0 : code.split("\n").length,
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
