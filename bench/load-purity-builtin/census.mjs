// SPDX-License-Identifier: Apache-2.0
//
// bench/load-purity-builtin/census.mjs
//
// The held-out test of two load-time purity units, `class-extends-builtin` and
// `builtin-method-read` (the steward, #1667 04:40 UTC 12-23), over the 20 packages of list.json
// (drawn first, by draw.mjs). The census of bench/load-purity-census, with the units under test in
// place of the census's rules: those stay as the shave has them throughout.
//
// For each package: the modules its built entry requires within the package (as B10's shave-emit
// reads them), split into their top-level statements as `YAKCC_SPLIT_MODULES=1` stores them
// (`moduleImplementations` of @yakcc/shave), with both units on (`YAKCC_PURITY_TRIAL`); with both
// off (the baseline, the shave as it is); and with each off alone (`YAKCC_PURITY_OFF`).
// A unit discharges a statement when the statement has no effect with both on and has one with
// that unit alone off. A module whose statements all have no effect is droppable (emit keeps
// none of them unless a root reads it). A module the shave stores whole counts each of its
// top-level statements as one with an effect. As emit reads them (emit-root.ts), a statement whose
// graph is only literals (a directive, `"use strict"`) runs nothing, and a module is droppable only
// when the modules its statements run (`runs`) are too, and runs none of another package's.
//
// Usage: node bench/load-purity-builtin/census.mjs --work <draw.mjs's work dir> [--out census.json]
//        (after `pnpm --filter @yakcc/shave build`)

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const { values } = parseArgs({
  options: {
    work: { type: "string" },
    out: { type: "string" },
    only: { type: "string" },
  },
});
const work = resolve(values.work ?? join(HERE, "tmp"));
const { moduleImplementations, PURITY_TRIAL } = await import(
  pathToFileURL(join(REPO, "packages", "shave", "dist", "names", "root-graphs.js")).href
);
const { requireClosure } = await import(
  pathToFileURL(join(REPO, "bench", "B10-import-replacement", "harness", "shave-emit.mjs")).href
);
const { unpackGraph } = await import(
  pathToFileURL(join(REPO, "packages", "duc", "dist", "index.js")).href
);
const { ts } = await import(
  pathToFileURL(join(REPO, "packages", "shave", "node_modules", "ts-morph", "dist", "ts-morph.js"))
    .href
);

const isBuiltinSpec = (spec) => isBuiltin(spec);
const list = JSON.parse(readFileSync(join(HERE, "list.json"), "utf8"));

function rootOf(p) {
  const x = join(work, "pkgs", `${p.name.replace("/", "__")}@${p.version}`, "x");
  const top = readdirSync(x);
  return join(x, top.length === 1 ? top[0] : "package");
}
const topLevel = (source) =>
  ts.createSourceFile("m.js", source, ts.ScriptTarget.Latest, false).statements.length;

const onlyLiterals = (row) =>
  unpackGraph(row).nodes.every(
    (n) =>
      n.kind === "literal-source" ||
      (n.kind === "op" && n.inputs.length === 0 && n.label?.startsWith("declares:")),
  );

/**
 * Each statement's effect under one setting (`file#i` → "none" | "some", a directive as "none"),
 * the modules stored whole, and the droppable modules.
 */
function effects(p, sources, root, on, off = []) {
  process.env.YAKCC_PURITY_TRIAL = on.join(",");
  process.env.YAKCC_PURITY_OFF = off.join(",");
  const out = new Map();
  const whole = new Set();
  const records = new Map();
  for (const m of moduleImplementations(p.name, sources, root, { split: true })) {
    const r = JSON.parse(m.record.record);
    records.set(r.id, { file: m.file, record: r, split: m.parts !== undefined });
    if (m.parts === undefined) {
      whole.add(m.file);
      continue;
    }
    r.statements.forEach((st, i) =>
      out.set(`${m.file}#${i}`, st.effect === "none" || onlyLiterals(m.parts[i]) ? "none" : "some"),
    );
  }
  const memo = new Map();
  const droppable = (id) => {
    if (memo.has(id)) return memo.get(id);
    memo.set(id, false);
    const m = records.get(id);
    let ok = m?.split === true;
    if (ok)
      m.record.statements.forEach((st, i) => {
        if (out.get(`${m.file}#${i}`) !== "none") ok = false;
        for (const spec of st.runs ?? []) {
          const target = m.record.requires?.[spec];
          if (target === undefined ? !isBuiltinSpec(spec) : !droppable(target)) ok = false;
        }
      });
    memo.set(id, ok);
    return ok;
  };
  const dropped = new Set([...records.keys()].filter(droppable).map((id) => records.get(id).file));
  return { out, whole, dropped };
}

const rows = [];
for (const p of list.packages) {
  if (values.only && !values.only.split(",").includes(p.name)) continue;
  const root = rootOf(p);
  const files = requireClosure(root, [p.entry]).filter((f) => !f.endsWith(".json"));
  const sources = files.map((path) => ({
    file: relative(root, path),
    path,
    source: readFileSync(path, "utf8"),
  }));
  const t0 = Date.now();
  const all = effects(p, sources, root, [...PURITY_TRIAL]);
  const base = effects(p, sources, root, []);
  // Statements per module: a split module's, as recorded; a whole module's, its top level.
  const statementsOf = new Map();
  for (const s of sources) statementsOf.set(s.file, topLevel(s.source));
  for (const k of all.out.keys()) {
    const f = k.slice(0, k.lastIndexOf("#"));
    statementsOf.set(f, 0);
  }
  for (const k of all.out.keys()) {
    const f = k.slice(0, k.lastIndexOf("#"));
    statementsOf.set(f, statementsOf.get(f) + 1);
  }
  const total = [...statementsOf.values()].reduce((a, b) => a + b, 0);
  const none = (e) => [...e.out.values()].filter((v) => v === "none").length;
  const droppable = (e) => e.dropped.size;
  const perRule = {};
  for (const rule of PURITY_TRIAL) {
    const without = effects(p, sources, root, [...PURITY_TRIAL], [rule]);
    const discharged = [...all.out]
      .filter(([k, v]) => v === "none" && without.out.get(k) !== "none")
      .map(([k]) => k);
    perRule[rule] = discharged.length;
  }
  const row = {
    package: `${p.name}@${p.version}`,
    modules: sources.length,
    whole: all.whole.size,
    statements: total,
    none: none(all),
    noneBaseline: none(base),
    droppable: droppable(all),
    droppableBaseline: droppable(base),
    perRule,
    seconds: Math.round((Date.now() - t0) / 1000),
  };
  rows.push(row);
  console.log(JSON.stringify(row));
}
Reflect.deleteProperty(process.env, "YAKCC_PURITY_OFF");
Reflect.deleteProperty(process.env, "YAKCC_PURITY_TRIAL");

const rules = Object.fromEntries(
  PURITY_TRIAL.map((r) => {
    const fired = rows.filter((x) => x.perRule[r] > 0);
    return [
      r,
      {
        packages: fired.length,
        statements: fired.reduce((a, x) => a + x.perRule[r], 0),
        in: fired.map((x) => x.package),
        decision: fired.length >= 2 ? "added, if no check fails" : "not added",
      },
    ];
  }),
);
const sum = (k) => rows.reduce((a, x) => a + x[k], 0);
const result = {
  list: "list.json",
  rules,
  overall: {
    packages: rows.length,
    modules: sum("modules"),
    modulesWhole: sum("whole"),
    statements: sum("statements"),
    none: sum("none"),
    noneBaseline: sum("noneBaseline"),
    droppable: sum("droppable"),
    droppableBaseline: sum("droppableBaseline"),
  },
  packages: rows,
};
writeFileSync(
  resolve(values.out ?? join(HERE, "census.json")),
  `${JSON.stringify(result, null, 2)}\n`,
);
console.log(JSON.stringify(result.rules, null, 1));
console.log(JSON.stringify(result.overall));
