// SPDX-License-Identifier: Apache-2.0
// Checks held-out set 4's tasks before any session runs (#2347; steward 00:05 UTC 12-28):
//   - every task has B25's shape (`id`, `class`, `size`, `spec`, `cases`; fit: `lib` + `referenceGlue`,
//     none: `referenceScratch`), and ids are unique;
//   - a fit task's `lib.id` is an admitted root of the pin (`bench/starter-pack/admitted.json`), and the
//     module as the product serves it, with the reference glue, passes every case (B25's job check on
//     this set's registry);
//   - a fit task's `shape` is "glue" or "direct", and holds: the module called as `solve` itself, with no
//     glue, passes every case when "direct" and fails at least one when "glue";
//   - every root a fit task names in `equivalent` is admitted and also passes every case with the same
//     glue (the task has two equivalent packages in the pack);
//   - the set has at least 6 direct fit tasks, at least 3 of them with `hand: false` (outputs that cannot
//     be worked out by hand), at least 1 with an `equivalent`, and 4 none tasks (the steward's condition);
//   - a none task's `lib`-less reference solution passes every case, and the task names no admitted root.
// Exits 1 on any failure, naming it.
//   node bench/B28-held-out-4/harness/check-tasks.mjs
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const bench = resolve(here, "..");
const repo = resolve(bench, "..", "..");
const { tasks, frozen } = await import(pathToFileURL(join(bench, "tasks.mjs")).href);
if (frozen === null || tasks.length === 0) {
  console.error("set 4 is not written: no freeze named (tasks.mjs)");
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
    if (typeof t.hand !== "boolean")
      fail("a fit task says whether its outputs can be worked out by hand");
    for (const id of t.equivalent ?? []) {
      if (!admitted.has(id)) fail(`equivalent ${id} is not an admitted root of the pin`);
      const name = id.slice(id.lastIndexOf("#") + 1);
      const e = await doesJob(
        {
          ...t,
          id: `${t.id} (${id})`,
          lib: { id, name },
          referenceGlue: t.referenceGlue.replaceAll(`lib.${t.lib.name}`, `lib.${name}`),
        },
        id,
      );
      if (!e.pass) fail(`equivalent ${id} fails: ${e.error ?? JSON.stringify(e).slice(0, 200)}`);
    }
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
const direct = tasks.filter((t) => t.class === "fit" && t.shape === "direct");
const byMachine = direct.filter((t) => t.hand === false).length;
const paired = direct.filter((t) => (t.equivalent ?? []).length > 0).length;
if (direct.length < 6 || byMachine < 3 || paired < 1 || count("none") !== 4)
  failures.push(
    `the set needs at least 6 direct fit tasks, 3 of them not by hand and 1 with an equivalent, and 4 none tasks: ${direct.length}, ${byMachine}, ${paired}, ${count("none")}`,
  );
console.log(
  `${tasks.length} tasks (${count("fit")} fit, ${count("none")} none), frozen at ${frozen.commit}, pin ${frozen.pin}`,
);
for (const f of failures) console.error(`FAIL ${f}`);
process.exit(failures.length ? 1 : 0);
