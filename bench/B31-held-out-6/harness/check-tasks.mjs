// SPDX-License-Identifier: Apache-2.0
// Checks held-out set 6's tasks before any session runs (#2347; the steward, #1667 12-28 21:50):
//   - every task has B25's shape (`id`, `class`, `size`, `spec`, `cases`; fit: `lib` + `referenceGlue`,
//     none: `referenceScratch`), ids are unique, and each spec shows exactly its first four cases;
//   - a fit task's `lib.id` is an admitted root of the pin (`bench/starter-pack/admitted.json`), and the
//     module as the product serves it, called as `solve` itself (every fit task is "direct"), passes
//     every case (B25's job check on this set's registry); so does each root it names in `equivalent`;
//   - the set has 4 fit tasks that are not by-hand-sized (`size` medium or large: every such task the
//     refilled pack holds that no earlier set used; the steward, #1667 12-30 03:55), 8 that are (`size`
//     small), and 6 none tasks, at least 4 of them near variants;
//   - a none task's reference solution passes every case; no admitted root, called as `solve` itself,
//     passes every case of a none task (all 205 must load); a near variant's `near` module (and each in `also`) is admitted
//     and answers differently from the need on the input it names, which is one of the spec's examples;
//   - no task id, module or equivalent is one of sets 1-5's (B25-B28, B30).
// Exits 1 on any failure, naming it.
//   node bench/B31-held-out-6/harness/check-tasks.mjs
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const bench = resolve(here, "..");
const repo = resolve(bench, "..", "..");
const { tasks, frozen } = await import(pathToFileURL(join(bench, "tasks.mjs")).href);
if (frozen === null || tasks.length === 0) {
  console.error("set 6 is not written: no freeze named (tasks.mjs)");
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

// Sets 1-5: their task ids, modules and equivalents.
const earlier = { ids: new Set(), modules: new Set() };
for (const b of [
  "B25-held-out-lift",
  "B26-held-out-2",
  "B27-held-out-3",
  "B28-held-out-4",
  "B30-held-out-5",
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
  if (earlier.ids.has(t.id)) fail("a task id of sets 1-5");
  if (!["small", "medium", "large"].includes(t.size)) fail(`size ${t.size}`);
  if (!Array.isArray(t.cases) || t.cases.length < 8) fail("fewer than 8 cases");
  const examples = (t.spec.split("\n\nExamples:\n")[1] ?? "").split("\n").filter(Boolean);
  if (examples.length !== 4) fail(`the spec shows ${examples.length} examples, not 4`);
  if (t.class === "fit") {
    if (!t.lib?.id || !t.lib?.name || !t.referenceGlue) {
      fail("a fit task needs lib.id, lib.name and referenceGlue");
      continue;
    }
    if (t.shape !== "direct") fail(`shape ${t.shape}: every fit task is direct`);
    if (typeof t.hand !== "boolean")
      fail("a fit task says whether its outputs can be worked out by hand");
    for (const id of [t.lib.id, ...(t.equivalent ?? [])]) {
      if (!admitted.has(id)) fail(`${id} is not an admitted root of the pin`);
      if (earlier.modules.has(id)) fail(`${id} is a module of sets 1-5`);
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
      if (!b.pass) fail(`${id} called as solve fails: ${b.error}`);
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
    if (t.near) {
      const shown = t.cases.slice(0, 4).find((c) => taggedEqual(c.args, t.near.differs));
      if (!shown) fail("the near input is not among the spec's four examples");
      for (const id of [t.near.id, ...(t.near.also ?? [])]) {
        if (!admitted.has(id)) fail(`near ${id} is not an admitted root`);
        const one = { ...t, cases: shown ? [shown] : [] };
        if (shown && (await bare(one, id)).pass)
          fail(`near ${id} answers the need on the near input`);
      }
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
const near = nones.filter((t) => t.near).length;
if (bySize !== 4 || byHand !== 8 || nones.length !== 6 || near < 4)
  failures.push(
    `the set needs 4 fit tasks not by-hand-sized, 8 by-hand-sized, and 6 none tasks with at least 4 near variants: ${bySize}, ${byHand}, ${nones.length}, ${near}`,
  );
console.log(
  `${tasks.length} tasks (${fits.length} fit: ${bySize} not by-hand-sized, ${byHand} by hand; ${nones.length} none, ${near} near; ${loaded} roots run on each none task), frozen at ${frozen.commit}, pin ${frozen.pin}`,
);
for (const f of failures) console.error(`FAIL ${f}`);
process.exit(failures.length ? 1 : 0);
