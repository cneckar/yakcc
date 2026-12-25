// SPDX-License-Identifier: Apache-2.0
// Checks held-out set 3's tasks before any session runs (#2347; steward 05:45 UTC 12-25 on #2347, ruling 5):
//   - every task has B25's shape (`id`, `class`, `size`, `spec`, `cases`; fit: `lib` + `referenceGlue`,
//     none: `referenceScratch`), and ids are unique;
//   - a fit task's `lib.id` is an admitted root of the pin (`bench/starter-pack/admitted.json`), and the
//     module as the product serves it, with the reference glue, passes every case (B25's job check on
//     this set's registry);
//   - a fit task's `shape` is "glue" or "direct", and holds: the module called as `solve` itself, with no
//     glue, passes every case when "direct" and fails at least one when "glue";
//   - the set has at least 4 fit tasks of each shape and 6 none tasks (the steward's condition);
//   - a none task's `lib`-less reference solution passes every case, and the task names no admitted root.
// Exits 1 on any failure, naming it.
//   node bench/B27-held-out-3/harness/check-tasks.mjs
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const bench = resolve(here, "..");
const repo = resolve(bench, "..", "..");
const { tasks, frozen } = await import(pathToFileURL(join(bench, "tasks.mjs")).href);
if (frozen === null || tasks.length === 0) {
  console.error("set 3 is not written: no freeze named (tasks.mjs)");
  process.exit(1);
}
process.env.YAKCC_REGISTRY_PATH ??= join(bench, ".cache", "registry.sqlite");
const { doesJob } = await import(
  pathToFileURL(join(repo, "bench", "B25-held-out-lift", "harness", "job.mjs")).href
);
const { scoreSolution } = await import(
  pathToFileURL(join(repo, "bench", "B14-module-reuse", "harness", "lib.mjs")).href
);
// admitted.json names a root without its version (`fnv1a-64/dist/index.mjs#fnv1a64Hex`) beside its
// `package` (`fnv1a-64@0.1.2`); the index and a task's lib.id carry the version.
const admitted = new Set(
  JSON.parse(readFileSync(join(repo, "bench", "starter-pack", "admitted.json"), "utf8")).roots.map(
    (r) => `${r.package}${r.root.slice(r.package.slice(0, r.package.lastIndexOf("@")).length)}`,
  ),
);

const failures = [];
const ids = new Set();
for (const t of tasks) {
  const fail = (why) => failures.push(`${t.id ?? "(no id)"}: ${why}`);
  for (const k of ["id", "class", "size", "spec", "cases"]) if (t[k] === undefined) fail(`no ${k}`);
  if (ids.has(t.id)) fail("duplicate id");
  ids.add(t.id);
  if (!["small", "medium", "large"].includes(t.size)) fail(`size ${t.size}`);
  if (!Array.isArray(t.cases) || t.cases.length === 0) fail("no cases");
  if (t.class === "fit") {
    if (!t.lib?.id || !t.lib?.name || !t.referenceGlue) {
      fail("a fit task needs lib.id, lib.name and referenceGlue");
      continue;
    }
    if (!admitted.has(t.lib.id)) fail(`lib ${t.lib.id} is not an admitted root of the pin`);
    const r = await doesJob(t, t.lib.id);
    if (!r.pass)
      fail(
        `the served module with the reference glue fails: ${r.error ?? JSON.stringify(r).slice(0, 200)}`,
      );
    if (t.shape !== "glue" && t.shape !== "direct") fail(`shape ${t.shape}`);
    else {
      // doesJob memoizes by task id: the bare call is its own task.
      const bare = await doesJob(
        {
          ...t,
          id: `${t.id} (bare)`,
          referenceGlue: `export function solve(...a: any[]) { return (lib.${t.lib.name} as any)(...a); }`,
        },
        t.lib.id,
      );
      if (t.shape === "direct" && !bare.pass)
        fail("shape direct, but the module as solve fails a case");
      if (t.shape === "glue" && bare.pass)
        fail("shape glue, but the module as solve passes every case");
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
  } else fail(`class ${t.class}`);
}
const count = (c) => tasks.filter((t) => t.class === c).length;
const shaped = (sh) => tasks.filter((t) => t.class === "fit" && t.shape === sh).length;
if (shaped("glue") < 4 || shaped("direct") < 4 || count("none") < 6)
  failures.push(
    `the set needs at least 4 glue and 4 direct fit tasks and 6 none tasks: ${shaped("glue")}, ${shaped("direct")}, ${count("none")}`,
  );
console.log(
  `${tasks.length} tasks (${count("fit")} fit, ${count("none")} none), frozen at ${frozen.commit}, pin ${frozen.pin}`,
);
for (const f of failures) console.error(`FAIL ${f}`);
process.exit(failures.length ? 1 : 0);
