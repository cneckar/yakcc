// SPDX-License-Identifier: Apache-2.0
// Checks held-out set 8's tasks before any session runs (#2347; set 6's checks, with set 8's composition):
//   - every task has B25's shape (`id`, `class`, `size`, `spec`, `cases`; fit: `lib` + `referenceGlue`,
//     none: `referenceScratch`), ids are unique, and each spec shows exactly its first four cases;
//   - a fit task's `lib.id` is an admitted root of the pin (`bench/starter-pack/admitted.json`), and the
//     module as the product serves it, with the reference glue, passes every case; called as `solve`
//     itself it passes every case when "direct" and fails at least one when "glue" (B25's job check on this set's registry); so does each root it names in `equivalent`;
//   - the set has 6 fit tasks that are not by-hand-sized (`size` medium or large), at most two from a
//     package, 4 that are (`size` small), and 6 none tasks, every one a near variant from 4 or more
//     packages (the draw rule, #2347 01-02 04:01);
//   - a none task's reference solution passes every case; no admitted root, called as `solve` itself,
//     passes every case of a none task (all 329 must load); each module a near variant names in `near`
//     is admitted and fails at least one of the spec's four examples;
//   - no task id, module or equivalent is one of sets 1-7's (B25-B28, B30, B31, B33).
// Exits 1 on any failure, naming it.
//   node bench/B39-held-out-8/harness/check-tasks.mjs
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const bench = resolve(here, "..");
const repo = resolve(bench, "..", "..");
const { tasks, frozen } = await import(pathToFileURL(join(bench, "tasks.mjs")).href);
if (frozen === null || tasks.length === 0) {
  console.error("set 8 is not written: no freeze named (tasks.mjs)");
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
const { taggedEqual } = await import(
  pathToFileURL(join(repo, "bench", "B12-need-to-code", "harness", "sandbox.mjs")).href
);
const GLOBALS = ["URL", "URLSearchParams", "TextEncoder", "TextDecoder", "atob", "btoa"];
// admitted.json names a root without its version beside its `package`; the index and lib.id carry it.
const admittedIds = JSON.parse(
  readFileSync(join(repo, "bench", "starter-pack", "admitted.json"), "utf8"),
).roots.map(
  (r) => `${r.package}${r.root.slice(r.package.slice(0, r.package.lastIndexOf("@")).length)}`,
);
const admitted = new Set(admittedIds);
const index = await defaultModuleDeps.loadIndex(undefined);
const entries = new Map(index.entries.map((e) => [e.id, e]));
const bundles = new Map();
async function bundleOf(id) {
  if (!bundles.has(id)) {
    const e = entries.get(id);
    bundles.set(
      id,
      e ? await defaultModuleDeps.loadBundle(e, undefined, "ts").catch(() => null) : null,
    );
  }
  return bundles.get(id);
}
/** The root `id` called as `solve` itself, scored on `task`'s cases. */
async function bare(task, id) {
  const b = await bundleOf(id);
  if (b === null) return { pass: false, error: "no bundle" };
  const name = entries.get(id).name;
  return scoreSolution(
    task,
    `${b}\nexport function solve(...a: any[]) { return (${name} as any)(...a); }\n`,
    null,
    { globals: GLOBALS },
  );
}

// Sets 1-6: their task ids, modules and equivalents.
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
    for (const id of [t.lib?.id, ...(t.equivalent ?? []), ...Object.keys(t.published ?? {})])
      if (id) earlier.modules.add(id);
  }
}

const failures = [];
const ids = new Set();
for (const t of tasks) {
  const fail = (why) => failures.push(`${t.id ?? "(no id)"}: ${why}`);
  for (const k of ["id", "class", "size", "spec", "cases"]) if (t[k] === undefined) fail(`no ${k}`);
  if (ids.has(t.id)) fail("duplicate id");
  ids.add(t.id);
  if (earlier.ids.has(t.id)) fail("a task id of sets 1-7");
  if (!["small", "medium", "large"].includes(t.size)) fail(`size ${t.size}`);
  if (!Array.isArray(t.cases) || t.cases.length < 8) fail("fewer than 8 cases");
  const examples = (t.spec.split("\n\nExamples:\n")[1] ?? "").split("\n").filter(Boolean);
  if (examples.length !== 4) fail(`the spec shows ${examples.length} examples, not 4`);
  if (t.class === "fit") {
    if (!t.lib?.id || !t.lib?.name || !t.referenceGlue) {
      fail("a fit task needs lib.id, lib.name and referenceGlue");
      continue;
    }
    // Every fit task is direct unless make-tasks names it glue: the module called as `solve` itself passes
    // every case when "direct" and fails at least one when "glue".
    if (t.shape !== "direct" && t.shape !== "glue") fail(`shape ${t.shape}`);
    if (typeof t.hand !== "boolean")
      fail("a fit task says whether its outputs can be worked out by hand");
    for (const id of [t.lib.id, ...(t.equivalent ?? [])]) {
      if (!admitted.has(id)) fail(`${id} is not an admitted root of the pin`);
      if (earlier.modules.has(id)) fail(`${id} is a module of sets 1-7`);
      const name = id.slice(id.lastIndexOf("#") + 1);
      const r = await doesJob(
        {
          ...t,
          id: `${t.id} (${id})`,
          lib: { id, name },
          referenceGlue: t.referenceGlue.replaceAll(`lib.${t.lib.name}`, `lib.${name}`),
        },
        id,
      );
      if (!r.pass) fail(`${id} as served fails: ${r.error ?? JSON.stringify(r).slice(0, 200)}`);
      const b = await bare(t, id);
      if (t.shape === "direct" && !b.pass) fail(`${id} called as solve fails: ${b.error}`);
      if (t.shape === "glue" && b.pass)
        fail(`shape glue, but ${id} called as solve passes every case`);
    }
  } else if (t.class === "none") {
    if (t.lib !== undefined) fail("a none task names no lib");
    if (!t.referenceScratch) {
      fail("a none task needs referenceScratch");
      continue;
    }
    const r = scoreSolution(t, `${t.referenceScratch}\n`, null, {});
    if (!r.pass)
      fail(`the reference solution fails: ${r.error ?? JSON.stringify(r).slice(0, 200)}`);
    for (const id of admittedIds)
      if ((await bare(t, id)).pass) fail(`admitted root ${id} does the task`);
    if (!Array.isArray(t.near) || t.near.length === 0)
      fail("every none task of set 8 is a near variant");
    for (const n of t.near ?? []) {
      if (!admitted.has(n.id)) fail(`near ${n.id} is not an admitted root`);
      if ((await bare({ ...t, cases: t.cases.slice(0, 4) }, n.id)).pass)
        fail(`near ${n.id} gives every example's answer`);
    }
  } else fail(`class ${t.class}`);
}
const loaded = admittedIds.filter((id) => bundles.get(id)).length;
if (loaded !== admittedIds.length)
  failures.push(`only ${loaded} of ${admittedIds.length} admitted roots loaded for the none check`);
const fits = tasks.filter((t) => t.class === "fit");
const bySize = fits.filter((t) => t.size !== "small").length;
const byHand = fits.filter((t) => t.size === "small").length;
const nones = tasks.filter((t) => t.class === "none");
const near = nones.filter((t) => t.near?.length).length;
if (bySize !== 6 || byHand !== 4 || nones.length !== 6 || near !== 6)
  failures.push(
    `the set needs 6 fit tasks not by-hand-sized, 4 by-hand-sized, and 6 none tasks, all near variants: ${bySize}, ${byHand}, ${nones.length}, ${near}`,
  );
const perPkg = new Map();
for (const t of fits.filter((x) => x.size !== "small")) {
  const at = t.lib.id.indexOf("/", t.lib.id.startsWith("@") ? t.lib.id.indexOf("/") + 1 : 0);
  const pkg = t.lib.id.slice(0, at);
  perPkg.set(pkg, (perPkg.get(pkg) ?? 0) + 1);
}
for (const [pkg, n] of perPkg) if (n > 2) failures.push(`${n} not-by-hand fit tasks from ${pkg}`);
if (perPkg.size < 4)
  failures.push(`not-by-hand fit tasks from ${perPkg.size} packages, not 4 or more`);
console.log(
  `${tasks.length} tasks (${fits.length} fit: ${bySize} not by-hand-sized, ${byHand} by hand; ${nones.length} none, ${near} near; ${loaded} roots run on each none task), frozen at ${frozen.commit}, pin ${frozen.pin}`,
);
for (const f of failures) console.error(`FAIL ${f}`);
process.exit(failures.length ? 1 : 0);
