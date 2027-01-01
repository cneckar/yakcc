// SPDX-License-Identifier: Apache-2.0
// Checks item 1's tasks before any session runs (#2876; set 7's fit checks, with this set's composition):
//   - every task has B25's shape (`id`, `class` fit, `size`, `spec`, `cases`, `lib`, `referenceGlue`,
//     `shape` direct, `hand`), ids are unique, each spec shows exactly its first four cases, and there are
//     8 to 16 cases;
//   - its `lib.id` is its candidate's root, admitted by the pin, and the module as the product serves it,
//     with the reference glue, passes every case; called as `solve` itself it passes every case (B25's job
//     check, on this set's registry);
//   - no task id or module is one of sets 1-7's (B25-B28, B30, B31, B33).
// Exits 1 on any failure, naming it.
//   node bench/B34-frontier-set/harness/check-tasks.mjs
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const bench = resolve(here, "..");
const repo = resolve(bench, "..", "..");
const { tasks, frozen } = await import(pathToFileURL(join(bench, "tasks.mjs")).href);
const { candidates } = await import(pathToFileURL(join(bench, "candidates.mjs")).href);
if (frozen === null || tasks.length === 0) {
  console.error("item 1's set is not written (tasks.mjs)");
  process.exit(1);
}
process.env.YAKCC_REGISTRY_PATH ??= join(bench, ".cache", "registry.sqlite");
process.env.YAKCC_AIRGAP = "1";
const { doesJob } = await import(
  pathToFileURL(join(repo, "bench", "B25-held-out-lift", "harness", "job.mjs")).href
);
const { scoreSolution } = await import(
  pathToFileURL(join(repo, "bench", "B14-module-reuse", "harness", "lib.mjs")).href
);
const { defaultModuleDeps } = await import(
  pathToFileURL(join(repo, "packages", "mcp-registry", "dist", "tools", "modules.js")).href
);
const GLOBALS = ["URL", "URLSearchParams", "TextEncoder", "TextDecoder", "atob", "btoa"];
const admitted = new Set(
  JSON.parse(readFileSync(join(repo, "bench", "starter-pack", "admitted.json"), "utf8")).roots.map(
    (r) => `${r.package}${r.root.slice(r.package.slice(0, r.package.lastIndexOf("@")).length)}`,
  ),
);
const index = await defaultModuleDeps.loadIndex(undefined);
const entries = new Map(index.entries.map((e) => [e.id, e]));
/** The root `id` called as `solve` itself, scored on `task`'s cases. */
async function bare(task, id) {
  const e = entries.get(id);
  const b = e ? await defaultModuleDeps.loadBundle(e, undefined, "ts").catch(() => null) : null;
  if (!b) return { pass: false, error: "no bundle" };
  return scoreSolution(
    task,
    `${b}\nexport function solve(...a: any[]) { return (${e.name} as any)(...a); }\n`,
    null,
    { globals: GLOBALS },
  );
}

const earlier = { ids: new Set(), modules: new Set() };
for (const b of [
  "B25-held-out-lift",
  "B26-held-out-2",
  "B27-held-out-3",
  "B28-held-out-4",
  "B30-held-out-5",
  "B31-held-out-6",
  "B33-held-out-7",
]) {
  const m = await import(pathToFileURL(join(repo, "bench", b, "tasks.mjs")).href);
  for (const t of m.tasks) {
    earlier.ids.add(t.id);
    for (const id of [
      t.lib?.id,
      ...(t.equivalent ?? []),
      ...(Array.isArray(t.near) ? t.near.map((n) => n.id) : []),
    ])
      if (id) earlier.modules.add(id);
  }
}
const rootOf = (id) => id.replace(/^((?:@[^/]+\/)?[^@/]+)@[^/]+/, "$1");

const failures = [];
const ids = new Set();
for (const t of tasks) {
  const fail = (why) => failures.push(`${t.id ?? "(no id)"}: ${why}`);
  for (const k of ["id", "class", "size", "spec", "cases", "lib", "referenceGlue", "candidate"])
    if (t[k] === undefined) fail(`no ${k}`);
  if (ids.has(t.id)) fail("duplicate id");
  ids.add(t.id);
  if (earlier.ids.has(t.id)) fail("a task id of sets 1-7");
  if (t.class !== "fit") fail(`class ${t.class}: every task of this set is fit`);
  if (t.shape !== "direct") fail(`shape ${t.shape}: every task of this set is direct`);
  if (typeof t.hand !== "boolean") fail("no hand");
  if (!["small", "medium", "large"].includes(t.size)) fail(`size ${t.size}`);
  if (!Array.isArray(t.cases) || t.cases.length < 8 || t.cases.length > 16)
    fail(`${t.cases?.length} cases, not 8 to 16`);
  const examples = (t.spec.split("\n\nExamples:\n")[1] ?? "").split("\n").filter(Boolean);
  if (examples.length !== 4) fail(`the spec shows ${examples.length} examples, not 4`);
  const c = candidates[t.candidate - 1];
  if (!c || rootOf(t.lib.id) !== c.root)
    fail(`lib ${t.lib.id} is not candidate ${t.candidate}'s root`);
  if (!admitted.has(t.lib.id)) fail(`${t.lib.id} is not an admitted root of the pin`);
  if (earlier.modules.has(t.lib.id)) fail(`${t.lib.id} is a module of sets 1-7`);
  const r = await doesJob(t, t.lib.id);
  if (!r.pass) fail(`as served, fails: ${r.error ?? JSON.stringify(r).slice(0, 300)}`);
  const b = await bare(t, t.lib.id);
  if (!b.pass) fail(`called as solve, fails: ${b.error ?? JSON.stringify(b).slice(0, 300)}`);
}
console.log(`${tasks.length} tasks, frozen at ${frozen.commit}, pin ${frozen.pin}`);
for (const f of failures) console.error(`FAIL ${f}`);
process.exit(failures.length ? 1 : 0);
