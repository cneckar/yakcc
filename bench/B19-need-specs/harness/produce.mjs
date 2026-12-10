// SPDX-License-Identifier: MIT
// B19 S2 (#1854): do need-specs written by a model decide a module that does the job? For each
// B14 task, a model is given the task text (as a session would be) and asked, in one headless
// Claude Code call with no tools, for a need-spec for the part a library module could do. The
// spec is then run through yakcc_find_modules({ spec }) exactly as the oracle's (run.mjs).
//   node harness/produce.mjs [--task-set B14|B20|B21] [--writer v1|v2|v3] [--model claude-haiku-5-5] [--seeds 3] [--retries 1] [--out results/producer.<model>.json]
// r1 ran with no retry (--retries 0 reproduces it); r2 retries once with the refusal, as a session would.
import { spawn } from "node:child_process";
import { copyFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchedTarget } from "../../B18-claude-code-session/harness/session.mjs";
import { doesJob } from "./job.mjs";

const argv = process.argv.slice(2);
const arg = (k, d) => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : d);
const model = arg("model", "claude-haiku-5-5");
const seeds = Number(arg("seeds", "3"));
const only = arg("tasks", null)?.split(",");
const here = fileURLToPath(new URL("..", import.meta.url));
const out = arg("out", `results/producer.${model}.json`);
// --task-set: B14 (the 13 the writers were shaped on), B20 or B21 (held out, #1854).
const taskSet = arg("task-set", "B14");
const { tasks } = await import(
  taskSet === "B20" || taskSet === "B21"
    ? `../../${taskSet}-held-out-tasks/tasks.mjs`
    : "../../B14-module-reuse/tasks.mjs"
);

const cache = join(here, "../B18-claude-code-session/.cache");
const dir = mkdtempSync(join(tmpdir(), "b19p-"));
for (const f of ["registry.sqlite", "module-index.cache.json"])
  copyFileSync(join(cache, f), join(dir, f));
process.env.YAKCC_REGISTRY_PATH = join(dir, "registry.sqlite");
const { makeFindModulesTool } = await import(
  "../../../packages/mcp-registry/dist/tools/modules.js"
);
const { validateNeedSpec } = await import("../../../packages/contracts/dist/index.js");
const find = makeFindModulesTool();
const http = { get: async () => ({ roots: [] }) };

/** The spec writer's instructions. The format and a worked example on an unrelated need. */
export function writerPrompt(task) {
  return `You are about to implement this task:

<task>
${task.spec}
</task>

Before writing code, you will search a library of existing JavaScript modules (published npm packages) for a module that does the hard part of it. The search runs every candidate module on a need-spec you write and keeps only the ones that satisfy it, so the spec must state exactly the behavior you need from that module.

Reply with only a JSON object (no prose, no code fence) of this form:
{
  "need": "one or two sentences: what the module takes, what it returns, the behavior that matters",
  "inputs": [{ "name": "...", "type": "TypeScript type" }],
  "output": "TypeScript type",
  "effects": [],
  "examples": [{ "args": [...], "returns": ... }, { "args": [...], "throws": true }, { "args": [...] }],
  "postconditions": ["(out, ...args) => boolean"]
}

Rules:
- Spec the module you want to call, not the whole task: the task's own glue (looping over a list, sorting, filtering) is yours to write.
- examples: 2 to 5 calls. Give "returns" only when you are certain of the exact value; otherwise give args alone and let postconditions say what must hold. Values are JSON; a Date is {"$date": "ISO string"}, a Map {"$map": [[k, v]]}, a Set {"$set": [...]}, bytes {"$bytes": [...]}.
- postconditions: JavaScript function expressions (out, ...args) => boolean, checked on every example that does not throw; args are the very objects passed. Use them for what a value cannot say (identity, mutation, shape). Optional.
- effects: host APIs the module may use: "time" (any use of Date), "random", "io", "timers", "node:crypto", "node:buffer". [] for none. Omit the field if any is fine.

Example, for an unrelated need ("turn a title into a URL slug"):
{"need":"Turn a title into a lowercase URL slug: words joined by hyphens, punctuation dropped.","inputs":[{"name":"title","type":"string"}],"output":"string","effects":[],"examples":[{"args":["Hello, World!"],"returns":"hello-world"},{"args":["  Two  spaces "],"returns":"two-spaces"}],"postconditions":["(out) => /^[a-z0-9-]*$/.test(out)"]}`;
}

/**
 * Writer v2 (#1854 step 4): v1's prompt with the rules B18 S3's sessions showed a writer needs, and
 * one revision round on the tool's answer. Not blind: the rules come from transcripts of the same
 * 13 tasks.
 */
export function writerPromptV2(task) {
  return `${writerPrompt(task)}

More rules, from specs that failed:
- Every postcondition is checked on every example. Guard what an example may lack: "(out, v) => !v.nested || out.nested !== v.nested", not "(out, v) => out.nested !== v.nested".
- One item, not the list. If the task filters, maps, dedupes or sorts a list, spec the call on one element ("is this one URL valid", "canonicalize this one address"); the search also tries your examples elementwise.
- Give "throws": true only for a call you are sure throws. Library functions often return null, false or an invalid Date instead; when unsure, leave that case out.
- Dates: give date-times with an offset or "Z". A date without one is local time in many libraries.
- Prefer the library's usual argument order and names (object first, then path; value first, then options).
- 3 to 5 examples that a near-miss module would fail: include the case that tells your need from a similar one.`;
}

/**
 * Writer v3 (#1854, from B20's rows): v2 plus one rule. Both of v2's held-out misses specced the
 * whole task where the module does one call of it (a 4 / 6 / 0 classification from two boolean
 * calls; a lookup plus the task's fallback value). B20 is no longer held out for v3; B21 is.
 */
export function writerPromptV3(task) {
  return `${writerPromptV2(task)}
- Spec one call of the module, not the task built on it. Choosing between two calls' results, a default when nothing is found, a count or a format around the result: that is your glue. For "return the number of days in a month", spec "is this year a leap year" (year in, boolean out), not the days.`;
}

/** The revision prompt: the spec, and what the search said about it. */
function revisePrompt(task, text, r, base = writerPromptV2, show = 5) {
  const shown = (r.candidates ?? []).slice(0, show).map((c) => ({
    id: c.id,
    module: String(c.module).split("\n")[0],
    examples: c.examples,
  }));
  return `${base(task)}

You wrote this need-spec:
${text}

The search ran every candidate on it and decided: ${r.decision}${r.why ? ` (${r.why})` : ""}.${r.suspect ? `\n${r.suspect}` : ""}
The best candidates and how they did:
${JSON.stringify(shown, null, 1)}

If your spec is wrong (an expected value, a postcondition that does not hold on every example, the list instead of one item, the whole task instead of one call of a module above), reply with the corrected JSON object only. If it is right and no module does it, reply with the same JSON object.`;
}

function claude(prompt) {
  return new Promise((res) => {
    const cwd = mkdtempSync(join(tmpdir(), "b19w-"));
    const p = spawn(
      "claude",
      [
        "-p",
        prompt,
        "--model",
        model,
        "--output-format",
        "json",
        "--setting-sources",
        "project",
        "--strict-mcp-config",
        "--mcp-config",
        '{"mcpServers":{}}',
        "--tools",
        "",
        "--max-turns",
        "1",
        "--no-session-persistence",
      ],
      { cwd, stdio: ["ignore", "pipe", "pipe"] },
    );
    let o = "";
    let e = "";
    p.stdout.on("data", (d) => {
      o += d;
    });
    p.stderr.on("data", (d) => {
      e += d;
    });
    const t = setTimeout(() => p.kill("SIGTERM"), 5 * 60 * 1000);
    p.on("close", (code) => {
      clearTimeout(t);
      try {
        const j = JSON.parse(o);
        res({ text: String(j.result ?? ""), dollars: j.total_cost_usd ?? null });
      } catch {
        res({ text: "", dollars: null, error: `exit ${code}: ${(e || o).slice(0, 300)}` });
      }
    });
  });
}

/** Parse, validate and search a writer's reply: the find tool's answer, or why the spec failed. */
async function trySpec(text, k) {
  let spec;
  try {
    spec = JSON.parse(/\{[\s\S]*\}/.exec(text)?.[0] ?? "");
  } catch {
    return { outcome: "no-json", why: "the reply was not a JSON object" };
  }
  const v = validateNeedSpec(spec);
  if (!v.ok) return { outcome: "invalid", why: v.errors.join("; "), spec };
  const r = JSON.parse((await find.handler(k ? { spec, k } : { spec }, http))[0].text);
  if (r.error) return { outcome: "refused", why: r.message, spec };
  return { spec, r };
}

const retries = Number(arg("retries", "1"));
const writer = arg("writer", "v1");
const prompt = { v1: writerPrompt, v2: writerPromptV2, v3: writerPromptV3 }[writer];
if (!prompt) throw new Error(`--writer ${writer}: v1, v2 or v3`);
// v3 sees the 10 best candidates in its revision round (B20: isIP failed every example of a
// whole-task spec and was shown 6th), so a module one call of the task fits can be seen.
const revisionK = writer === "v3" ? 10 : undefined;
// --rescore <file>: run the specs a previous run stored through the current tool; no model call.
const rescore = arg("rescore", null);
const stored = rescore
  ? JSON.parse((await import("node:fs")).readFileSync(join(here, rescore), "utf8")).rows
  : null;
const rows = [];
for (const t of tasks.filter((x) => !only || only.includes(x.id))) {
  for (let seed = 0; seed < seeds; seed++) {
    const old = stored?.find((r) => r.task === t.id && r.seed === seed);
    if (stored && !old) continue;
    let w = old
      ? { text: old.spec ? JSON.stringify(old.spec) : old.raw, dollars: old.dollars }
      : await claude(prompt(t));
    let dollars = w.dollars ?? 0;
    let got = await trySpec(w.text, revisionK);
    // One retry with the error, as a session gets the tool's error back (r2, #1854).
    for (let i = 0; !old && i < retries && got.r === undefined; i++) {
      w = await claude(
        `${prompt(t)}\n\nYour previous reply:\n${w.text}\n\nIt was refused: ${got.why}\nReply with the corrected JSON object only.`,
      );
      dollars += w.dollars ?? 0;
      got = { ...(await trySpec(w.text, revisionK)), retried: true };
    }
    // v2: one revision round on the search's answer, when it decided nothing.
    if (!old && writer !== "v1" && got.r !== undefined && got.r.decision !== "reuse") {
      const v = await claude(
        writer === "v3"
          ? revisePrompt(t, w.text, got.r, writerPromptV3, 10)
          : revisePrompt(t, w.text, got.r),
      );
      dollars += v.dollars ?? 0;
      const again = await trySpec(v.text, revisionK);
      if (again.r !== undefined) {
        w = v;
        got = { ...again, revised: true };
      }
    }
    const row = { task: t.id, size: t.size, seed, dollars, raw: w.text.slice(0, 4000) };
    if (got.revised) row.revised = true;
    if (got.retried || old?.retried) row.retried = true;
    if (got.r === undefined) {
      row.outcome = got.outcome;
      row.errors = [got.why];
      if (got.spec) row.spec = got.spec;
    } else {
      const { spec, r } = got;
      row.spec = spec;
      const job = r.id ? doesJob(t, r.id) : null;
      row.outcome = r.decision;
      row.id = r.id ?? null;
      row.adapter = r.candidates.find((c) => c.id === r.id)?.examples?.adapter;
      row.target = r.id ? fetchedTarget(t, [r.id]) : false;
      row.job = job?.pass ?? false;
      row.falseReuse = job !== null && !job.pass;
      row.passing = r.candidates
        .filter((c) => c.examples?.executable && c.examples.passed === c.examples.total)
        .map((c) => c.id);
      // Was the target recalled, and did the spec fail it? A spec the target fails is a
      // wrong spec (or a target that differs from the task), not a retrieval miss.
      row.targetRun = r.candidates.find((c) => fetchedTarget(t, [c.id]))?.examples ?? "not shown";
    }
    if (w.error) row.error = w.error;
    rows.push(row);
    console.log(
      `${t.id.padEnd(24)} #${seed} ${row.outcome ?? row.error}${row.id ? ` ${row.id.replace(/^.*?@[\d.]+\//, "")}` : ""}${row.job ? " ✓" : row.falseReuse ? " ✗FALSE" : ""}`,
    );
  }
}
const n = rows.length;
const summary = {
  model,
  runs: n,
  decidedJob: rows.filter((r) => r.job).length,
  falseReuse: rows.filter((r) => r.falseReuse).length,
  tasksWithJobMajority: [...new Set(rows.map((r) => r.task))].filter(
    (id) =>
      rows.filter((r) => r.task === id && r.job).length * 2 >
      rows.filter((r) => r.task === id).length,
  ).length,
  outcomes: Object.fromEntries(
    [...new Set(rows.map((r) => r.outcome ?? "error"))].map((o) => [
      o,
      rows.filter((r) => (r.outcome ?? "error") === o).length,
    ]),
  ),
  dollars: rows.reduce((s, r) => s + (r.dollars ?? 0), 0),
};
console.log(JSON.stringify(summary));
writeFileSync(join(here, out), `${JSON.stringify({ summary, rows }, null, 2)}\n`);
