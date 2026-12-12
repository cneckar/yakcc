#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// B22 stages 3 and 4, unit and end to end (#2008). Claude Code itself, headless, on each job of
// jobs.mjs (a narrow need as one part of a job of three or four parts), through the product as
// shipped: B18's project after `yakcc init` (MCP server, discovery prompt, prompt hook, edit hook
// with the reuse gate), B18's bench registry, Haiku 5.5. Nothing tells it to search.
//   stage 3: for each yakcc_find_modules call, whether it was for the narrow part. A call is for
//            the narrow part when a module it returned that passes its own examples also passes
//            the narrow task's held-out cases (tasks.mjs); the rest keep their need text for a
//            reading by hand. Whether the narrow part was searched by itself at all.
//   stage 4: fit of what the session used for the narrow part: the least closure among fetched
//            modules that pass the narrow task's cases, over stage 0's floor.
// The job itself is scored as B18 scores a session (scoreSession).
//   node harness/stage3.mjs [--seeds 3] [--jobs a,b] [--concurrency 3] [--max-dollars 10]
//        [--out results/stage3.jsonl]
// Rows are appended as sessions finish, so a stopped run resumes. Summarize with --summary.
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
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveCallable } from "../../B12-need-to-code/harness/sandbox.mjs";
import {
  SOLUTION_FILE,
  claudeArgs,
  readStream,
  scoreSession,
  setupProject,
  taskPrompt,
  writeYakccShim,
} from "../../B18-claude-code-session/harness/session.mjs";
import { jobs as allJobs } from "../jobs.mjs";
import { pairs, tasks } from "../tasks.mjs";
import { HOST_GLOBALS, catalogRoots, passes } from "./stage0.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bench = resolve(here, "..");
const repo = resolve(bench, "..", "..");
const b18Cache = join(repo, "bench", "B18-claude-code-session", ".cache");
const registry = join(b18Cache, "registry.sqlite");
const moduleIndexCache = join(b18Cache, "module-index.cache.json");
const shim = writeYakccShim(join(b18Cache, "bin"), join(repo, "packages", "cli", "dist", "bin.js"));
const MODEL = "claude-haiku-5-5";

const argv = process.argv.slice(2);
const arg = (k, d) => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : d);
const out = resolve(bench, arg("out", "results/stage3.jsonl"));
const stage0 = JSON.parse(readFileSync(join(bench, "results", "stage0.json"), "utf8"));
const roots = new Map(catalogRoots().map((r) => [r.id, r]));
const taskById = new Map(tasks.map((t) => [t.id, t]));

/** Does catalog root `id` pass narrow task `t`'s held-out cases, called directly? */
const passCache = new Map();
function rootPasses(id, t) {
  const key = `${id}|${t.id}`;
  if (passCache.has(key)) return passCache.get(key);
  const root = roots.get(id);
  let ok = false;
  if (root) {
    const c = resolveCallable(root.sourceFile, root.name, {
      globals: HOST_GLOBALS,
      defaultExport: root.name === basename(root.sourceFile).replace(/\.[cm]?[jt]s$/, ""),
    });
    try {
      ok = Boolean(c.callable) && passes(c, t);
    } catch {
      ok = false;
    }
  }
  passCache.set(key, ok);
  return ok;
}

/** Every yakcc tool call with its input and its answer (parsed when it is JSON). */
function yakccCalls(text) {
  const uses = new Map();
  const calls = [];
  for (const line of text.split("\n")) {
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    for (const c of e.message?.content ?? []) {
      if (e.type === "assistant" && c.type === "tool_use" && c.name.startsWith("mcp__yakcc__")) {
        const call = { tool: c.name.replace(/^mcp__yakcc__(yakcc_)?/, ""), input: c.input };
        uses.set(c.id, call);
        calls.push(call);
      }
      if (e.type === "user" && c.type === "tool_result" && uses.has(c.tool_use_id)) {
        const body = Array.isArray(c.content)
          ? c.content.map((x) => x.text ?? "").join("")
          : String(c.content ?? "");
        try {
          uses.get(c.tool_use_id).answer = JSON.parse(body);
        } catch {
          uses.get(c.tool_use_id).answer = body.slice(0, 500);
        }
      }
    }
  }
  return calls;
}

/** Stage 3 and 4 measures for one session of job `job`. */
export function measure(job, calls) {
  const narrow = taskById.get(job.narrow);
  const floor = stage0.tasks[job.narrow].least;
  const searches = calls
    .filter((c) => c.tool === "find_modules")
    .map((c) => {
      const a = typeof c.answer === "object" && c.answer !== null ? c.answer : {};
      const passing = (a.candidates ?? [])
        .filter((x) => x.examples?.executable && x.examples.passed === x.examples.total)
        .map((x) => x.id);
      const narrowIds = [...new Set([a.id, ...passing].filter(Boolean))].filter((id) =>
        rootPasses(id, narrow),
      );
      return {
        need: c.input?.spec?.need ?? c.input?.need ?? null,
        spec: c.input?.spec ? true : Boolean(c.input?.examples),
        decision: a.decision ?? null,
        decided: a.id ?? null,
        forNarrow: narrowIds.length > 0,
        // An answer that was not JSON (a refusal or a tool error), kept so it can be read.
        ...(typeof c.answer === "string" ? { answerText: c.answer.slice(0, 300) } : {}),
      };
    });
  const fetched = calls
    .filter((c) => c.tool === "get_module")
    .map((c) => String(c.input?.id ?? ""))
    .filter(Boolean);
  const narrowFetched = fetched
    .filter((id) => rootPasses(id, narrow))
    .map((id) => ({ id, closureSize: roots.get(id)?.closureSize ?? null }))
    .sort((x, y) => x.closureSize - y.closureSize);
  const used = narrowFetched[0] ?? null;
  return {
    floor: floor?.closureSize ?? null,
    searches,
    narrowSearched: searches.some((s) => s.forNarrow),
    fetched,
    narrowUsed: used?.id ?? null,
    fit: used && floor ? used.closureSize / floor.closureSize : null,
  };
}

function run(cmd, args, opts = {}) {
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

async function session({ seed, job }) {
  const dir = mkdtempSync(join(tmpdir(), `b22s3-${job.id}-`));
  try {
    const { mcpConfig } = setupProject({ dir, arm: "yakcc", shim, registry, moduleIndexCache });
    const t0 = Date.now();
    const r = await run(
      "claude",
      claudeArgs({ prompt: taskPrompt(job), model: MODEL, mcpConfig, persist: true }),
      { cwd: dir },
    );
    const s = readStream(r.out);
    const file = join(dir, SOLUTION_FILE);
    const code = existsSync(file) ? readFileSync(file, "utf8") : null;
    const score =
      code === null ? { pass: false, error: "no solution.ts" } : scoreSession(job, code);
    return {
      job: job.id,
      narrow: job.narrow,
      seed,
      model: MODEL,
      pass: score.pass,
      error: score.error ?? null,
      dollars: s.dollars ?? 0,
      ms: Date.now() - t0,
      turns: s.turns,
      status: s.status,
      shown: s.shown,
      hookFailures: s.hookFailures,
      toolNames: s.toolNames,
      ...measure(job, yakccCalls(r.out)),
      code,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function readRows() {
  return existsSync(out)
    ? readFileSync(out, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
}

/** Stage 3 and 4 against the bars pre-registered on #2008. */
function summarize(rows) {
  const stage1 = JSON.parse(readFileSync(join(bench, "results", "stage1.json"), "utf8")).summary;
  const withFloor = pairs.filter((p) => stage0.tasks[p.narrow.id].least !== null);
  const majority = (rs, f) => rs.length > 0 && rs.filter(f).length * 2 > rs.length;
  const perJob = allJobs.map((j) => {
    const rs = rows.filter((r) => r.job === j.id);
    return {
      job: j.id,
      narrow: j.narrow,
      floor: stage0.tasks[j.narrow].least?.closureSize ?? null,
      runs: rs.length,
      pass: rs.filter((r) => r.pass).length,
      searched: rs.filter((r) => r.searches.length > 0).length,
      narrowSearched: rs.filter((r) => r.narrowSearched).length,
      narrowUsed: rs.filter((r) => r.narrowUsed).length,
      fitWithin2: rs.filter((r) => r.fit !== null && r.fit <= 2).length,
      fits: majority(rs, (r) => r.fit !== null && r.fit <= 2),
    };
  });
  const count = withFloor.filter((p) => perJob.find((j) => j.narrow === p.narrow.id)?.fits).length;
  return {
    runs: rows.length,
    dollars: rows.reduce((s, r) => s + (r.dollars ?? 0), 0),
    jobsPass: rows.filter((r) => r.pass).length,
    sessionsNarrowSearched: rows.filter((r) => r.narrowSearched).length,
    stage4: {
      pairsWithFloor: withFloor.length,
      narrowFitWithin2: count,
      stage1Count: stage1.narrowFitWithin2,
      bar: 0.7 * stage1.narrowFitWithin2,
      holds: count >= 0.7 * stage1.narrowFitWithin2,
    },
    perJob,
  };
}

if (argv.includes("--summary")) {
  const s = summarize(readRows());
  console.log(JSON.stringify(s, null, 2));
  writeFileSync(out.replace(/\.jsonl$/, ".summary.json"), `${JSON.stringify(s, null, 2)}\n`);
  process.exit(0);
}

const seeds = Number(arg("seeds", "3"));
const only = arg("jobs", null)?.split(",");
const concurrency = Number(arg("concurrency", "3"));
const maxDollars = Number(arg("max-dollars", "10"));
const jobs = allJobs.filter((j) => !only || only.includes(j.id));
const plan = [];
for (let seed = 0; seed < seeds; seed++) for (const job of jobs) plan.push({ seed, job });
mkdirSync(dirname(out), { recursive: true });
const done = new Set(readRows().map((r) => `${r.job}|${r.seed}`));
let spent = readRows().reduce((s, r) => s + (r.dollars ?? 0), 0);
const todo = plan.filter((p) => !done.has(`${p.job.id}|${p.seed}`));
console.log(`${todo.length} of ${plan.length} sessions to run; $${spent.toFixed(3)} spent so far`);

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
      `${row.job} s${row.seed}: ${row.pass ? "pass" : `FAIL (${String(row.error).slice(0, 60)})`} $${row.dollars.toFixed(4)} searches ${row.searches.length}, narrow searched ${row.narrowSearched}, used ${row.narrowUsed ?? "-"}${row.fit !== null ? ` fit ${row.fit.toFixed(2)}` : ""} [$${spent.toFixed(2)}]`,
    );
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));
