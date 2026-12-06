// SPDX-License-Identifier: MIT
// B19 (#1854): does a need-spec decide the right module? For each B14 task, the find tool is
// asked three ways over B18's shaved registry (13 packages):
//   prompt  the prompt hook's search on the raw request; its top candidate (no decision)
//   prose   need + the spec's examples that state a result (decide by running, #1569)
//   spec    the whole need-spec: examples, postconditions, effects (#1854)
// A decided module "does the job" when the task's reference glue, calling it in place of the
// target, passes the task's held-out test (B14's scorer); a decided module that fails is a false
// reuse. No model is called.
//   node harness/run.mjs [--out results/oracle.json]
import { copyFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { scoreSolution } from "../../B14-module-reuse/harness/lib.mjs";
import { tasks } from "../../B14-module-reuse/tasks.mjs";
import { fetchedTarget, taskPrompt } from "../../B18-claude-code-session/harness/session.mjs";
import { specs } from "../specs.mjs";

const here = fileURLToPath(new URL("..", import.meta.url));
const cache = join(here, "../B18-claude-code-session/.cache");
const dir = mkdtempSync(join(tmpdir(), "b19-"));
for (const f of ["registry.sqlite", "module-index.cache.json"])
  copyFileSync(join(cache, f), join(dir, f));
process.env.YAKCC_REGISTRY_PATH = join(dir, "registry.sqlite");

const reg = "../../../packages/mcp-registry/dist";
const { makeFindModulesTool } = await import(`${reg}/tools/modules.js`);
const { searchForPrompt } = await import(`${reg}/tools/prompt-search.js`);
const find = makeFindModulesTool();
const http = { get: async () => ({ roots: [] }) };
const ask = async (args) => JSON.parse((await find.handler(args, http))[0].text);

/** Whether module `id` does the task's job, by the task's held-out test. */
function doesJob(task, id) {
  const m = /^(.*?@[\d.]+)\/(.*)#(.*)$/.exec(id);
  if (!m) return { pass: false, error: `unparsed id ${id}` };
  const [, pkg, sourceFile, name] = m;
  const glue = task.referenceGlue.replaceAll(`lib.${task.lib.name}`, `lib.${name}`);
  const file = `${pkg.replace(/@(?=[\d.]+$)/, "-")}/${sourceFile}`;
  return scoreSolution(task, glue, { file, name });
}

const out = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : null;
const rows = [];
for (const t of tasks) {
  const spec = specs[t.id];
  const row = { task: t.id, size: t.lib ? t.size : t.size };
  const hits = await searchForPrompt(taskPrompt(t), 3, {
    registryPath: process.env.YAKCC_REGISTRY_PATH,
    cacheFile: join(dir, "module-index.cache.json"),
  });
  const top = hits[0]?.id ?? null;
  row.prompt = {
    top,
    target: top !== null && fetchedTarget(t, [top]),
    job: top ? doesJob(t, top).pass : false,
  };
  for (const [arm, args] of [
    [
      "prose",
      { need: spec.need, examples: spec.examples.filter((e) => "returns" in e || e.throws), k: 10 },
    ],
    ["spec", { spec }],
  ]) {
    const r = await ask(args);
    if (r.error) {
      row[arm] = { error: r.error, message: r.message };
      continue;
    }
    const passing = r.candidates
      .filter((c) => c.examples?.executable && c.examples.passed === c.examples.total)
      .map((c) => c.id);
    const job = r.id ? doesJob(t, r.id) : null;
    row[arm] = {
      decision: r.decision,
      id: r.id ?? null,
      target: r.id ? fetchedTarget(t, [r.id]) : false,
      job: job?.pass ?? false,
      falseReuse: job !== null && !job.pass,
      jobError: job && !job.pass ? job.error : undefined,
      passing,
      targetRun:
        r.candidates.find((c) => fetchedTarget(t, [c.id]))?.examples ?? "not in candidates",
    };
  }
  rows.push(row);
  const s = (a) =>
    row[a].error
      ? `error ${row[a].error}`
      : `${row[a].decision}${row[a].id ? ` ${row[a].id.replace(/^.*?@[\d.]+\//, "")}` : ""}${row[a].job ? " ✓" : row[a].falseReuse ? " ✗FALSE" : ""}`;
  console.log(
    `${t.id.padEnd(24)} prompt ${row.prompt.job ? "✓" : "·"} | prose ${s("prose")} | spec ${s("spec")}`,
  );
}
const count = (arm, f) => rows.filter((r) => f(r[arm] ?? {})).length;
const summary = {
  tasks: rows.length,
  promptTopDoesJob: rows.filter((r) => r.prompt.job).length,
  proseDecidedJob: count("prose", (x) => x.job),
  proseFalseReuse: count("prose", (x) => x.falseReuse),
  specDecidedJob: count("spec", (x) => x.job),
  specFalseReuse: count("spec", (x) => x.falseReuse),
  specAmbiguous: count("spec", (x) => x.decision === "ambiguous"),
};
console.log(JSON.stringify(summary));
if (out) writeFileSync(join(here, out), `${JSON.stringify({ summary, rows }, null, 2)}\n`);
