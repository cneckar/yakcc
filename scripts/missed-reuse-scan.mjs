#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// The missed-reuse scan (#2793 P3, DEC-MCP-MISSED-REUSE-001) over benchmark rows: for each
// session, every function it wrote whose closure is over the 15-line rule is checked against the
// pinned registry with yakcc_check_duplicates; one an atom reproduces, and that the session did not
// fetch, is a missed reuse. No model is called.
//
//   node scripts/missed-reuse-scan.mjs --registry <dir with registry.sqlite and module-index.cache.json>
//        --rows <a.jsonl>[,<b.jsonl>...] [--tasks <tasks.mjs>] [--out <scan.jsonl>]
//
// The fetch text of each pinned root (what yakcc_get_module writes) is read once and kept beside
// the registry as missed-reuse-texts.json. Needs packages/mcp-registry built.
process.env.TZ = "UTC";

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    registry: { type: "string" },
    rows: { type: "string" },
    tasks: { type: "string" },
    out: { type: "string" },
  },
});
if (!values.registry || !values.rows) {
  console.error("usage: --registry <dir> --rows <a.jsonl>[,...] [--tasks tasks.mjs] [--out file]");
  process.exit(2);
}
const dir = resolve(values.registry);
const { pinBehaviorIndex, scanWritten } = await import(
  pathToFileURL(resolve("packages/mcp-registry/dist/missed-reuse.js")).href
);
const modules = JSON.parse(readFileSync(join(dir, "module-index.cache.json"), "utf8"));

const textsFile = join(dir, "missed-reuse-texts.json");
// Kept as made, so an interrupted read resumes; a root whose fetch gives no text is kept as null.
const texts = existsSync(textsFile) ? JSON.parse(readFileSync(textsFile, "utf8")) : {};
const todo = modules.entries.filter((e) => !(e.id in texts));
if (todo.length > 0) {
  const { emittedRoot } = await import(
    pathToFileURL(resolve("packages/mcp-registry/dist/tools/modules.js")).href
  );
  for (const [i, e] of todo.entries()) {
    const t0 = Date.now();
    const t = await emittedRoot(e, join(dir, "registry.sqlite"), true).catch(() => null);
    texts[e.id] = typeof t === "string" ? t : null;
    writeFileSync(textsFile, JSON.stringify(texts));
    console.error(
      `fetch text ${i + 1}/${todo.length} ${e.id}: ${t ? "ok" : "none"} ${Date.now() - t0} ms`,
    );
  }
}
for (const k of Object.keys(texts)) if (texts[k] === null) delete texts[k];
const { index, skipped } = pinBehaviorIndex(modules, texts);
console.error(
  `pin: ${index.entries.length} roots indexed (${index.entries.filter((e) => e.examples.length > 0).length} with own examples), ${skipped.length} left out`,
);

const tasks = values.tasks
  ? new Map(
      ((await import(pathToFileURL(resolve(values.tasks)).href)).tasks ?? []).map((t) => [t.id, t]),
    )
  : new Map();

const out = [];
for (const file of values.rows.split(",")) {
  const arm = basename(file).replace(/\.jsonl$/, "");
  for (const line of readFileSync(file, "utf8").trim().split("\n")) {
    const r = JSON.parse(line);
    if (typeof r.code !== "string") continue;
    const s = await scanWritten(r.code, index, r.fetched ?? [], undefined, texts);
    const t = tasks.get(r.task);
    out.push({
      arm,
      task: r.task,
      seed: r.seed,
      class: t?.class ?? null,
      lib: t?.lib?.id ?? null,
      pass: r.pass === true,
      fetched: r.fetched ?? [],
      functions: s.functions,
      missed: s.missed,
    });
  }
}
if (values.out) writeFileSync(values.out, `${out.map((o) => JSON.stringify(o)).join("\n")}\n`);

// Per arm and task: sessions, sessions with a function over the rule, missed, and which atoms.
const key = (o) => `${o.arm}\t${o.task}`;
const groups = new Map();
for (const o of out) {
  const g = groups.get(key(o)) ?? {
    arm: o.arm,
    task: o.task,
    class: o.class,
    n: 0,
    over: 0,
    missed: 0,
    missedLib: 0,
    reused: 0,
    atoms: {},
  };
  g.n++;
  if (o.functions.some((f) => f.unchecked === undefined)) g.over++;
  if (o.functions.some((f) => f.fetched === true || f.fromFetch === true)) g.reused++;
  if (o.missed.length > 0) {
    g.missed++;
    if (o.lib !== null && o.missed.some((m) => m.atom === o.lib)) g.missedLib++;
    for (const m of o.missed) g.atoms[m.atom] = (g.atoms[m.atom] ?? 0) + 1;
  }
  groups.set(key(o), g);
}
console.log(
  "arm\ttask\tclass\tsessions\tover 15 lines\tmissed\tof which the task's module\tfetched and kept\tatoms",
);
for (const g of groups.values())
  console.log(
    [
      g.arm,
      g.task,
      g.class ?? "",
      g.n,
      g.over,
      g.missed,
      g.missedLib,
      g.reused,
      Object.entries(g.atoms)
        .map(([a, n]) => `${a} ×${n}`)
        .join("; "),
    ].join("\t"),
  );
