// SPDX-License-Identifier: Apache-2.0
//
// bench/starter-pack/yield.mjs
//
// What each package of the starter pack's candidate list (list.json, drawn first by draw.mjs)
// yields, before anything is admitted (cneckar/yakcc#2348): the package at its pinned version
// (the tarball's integrity checked against list.json), its built entry and the modules it requires
// within the package, split into top-level statements as `YAKCC_SPLIT_MODULES=1` stores them
// (`moduleImplementations` of @yakcc/shave).
//
// Counted per package:
// - modules: the modules read; whole: those the shave stores whole (not split, not counted further);
// - functions: the functions the split modules' statements make at their top level (a function
//   declaration, `exports.f = function`, `const f = () => ...`, an object's methods), each an atom;
//   a statement's functions share its verdict;
// - pure: of those, the ones shown to touch no file system, network, clock, randomness or ambient
//   global (`ambientOf` below): every free name they read, transitively through the bindings of
//   their module and the modules of the package they require, is a global of the language with
//   no capability and not nondeterministic, as duc's ECMAScript base set labels it (`Math` but not
//   `Math.random`, `JSON`, `Uint8Array`; not `Date`, `process`, `Buffer`), or the module object. This is the admission
//   bar's purity half; licence, pin and property tests are the other half. It is not the stricter
//   no-effect rule `yakcc specialize` uses (`purityOf`), which also refuses a read of module data.
// - impure: why the others are not, by the first ambient name found, counted.
//
// Usage: node bench/starter-pack/yield.mjs [--work <dir>] [--out yield.json] [--only a,b]
//        (after `pnpm --filter @yakcc/shave... build`; needs the npm registry for the tarballs)

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const { values } = parseArgs({
  options: { work: { type: "string" }, out: { type: "string" }, only: { type: "string" } },
});
const work = resolve(values.work ?? join(HERE, "tmp"));
mkdirSync(work, { recursive: true });

const { moduleImplementations } = await import(
  pathToFileURL(join(REPO, "packages", "shave", "dist", "names", "root-graphs.js")).href
);
const { requireClosure } = await import(
  pathToFileURL(join(REPO, "bench", "B10-import-replacement", "harness", "shave-emit.mjs")).href
);
const { unpackGraph, ECMASCRIPT } = await import(
  pathToFileURL(join(REPO, "packages", "duc", "dist", "index.js")).href
);

const list = JSON.parse(readFileSync(join(HERE, "list.json"), "utf8"));
const taken = list.topics.flatMap((t) =>
  t.looked.filter((p) => p.taken).map((p) => ({ ...p, category: t.category, topic: t.topic })),
);

/** The package's directory, from its tarball at the pinned version, integrity checked. */
function fetchPackage(p) {
  const dir = join(work, "pkgs", `${p.name.replace("/", "__")}@${p.version}`);
  const x = join(dir, "x");
  if (!existsSync(x)) {
    mkdirSync(x, { recursive: true });
    const tgz = execFileSync("npm", ["pack", `${p.name}@${p.version}`, "--silent"], {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
      .trim()
      .split("\n")
      .pop();
    const [alg, want] = p.integrity.split("-");
    const got = createHash(alg)
      .update(readFileSync(join(dir, tgz)))
      .digest("base64");
    if (got !== want) throw new Error(`${p.name}@${p.version}: integrity ${got} is not ${want}`);
    execFileSync("tar", ["xzf", join(dir, tgz)], { cwd: x });
  }
  const top = readdirSync(x);
  return join(x, top.length === 1 ? top[0] : "package");
}

const condition = (e) => {
  if (typeof e === "string") return e;
  if (Array.isArray(e)) return e.map(condition).find((v) => v !== undefined);
  if (e === null || typeof e !== "object") return undefined;
  for (const k of ["require", "node", "import", "default"]) {
    const v = condition(e[k]);
    if (v !== undefined) return v;
  }
  return undefined;
};
/** The built entry: `exports["."]` (require, node, import, default), else `main`, else index.js. */
function entryOf(root) {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  let spec;
  const ex = pkg.exports;
  if (ex !== undefined) {
    const dot =
      typeof ex === "object" && !Array.isArray(ex) && Object.keys(ex).some((k) => k.startsWith("."))
        ? ex["."]
        : ex;
    spec = condition(dot);
  }
  spec ??= pkg.main ?? "index.js";
  const base = resolve(root, spec);
  for (const c of [base, `${base}.js`, `${base}.cjs`, `${base}.mjs`, join(base, "index.js")])
    if (existsSync(c) && statSync(c).isFile()) return relative(root, c);
  return undefined;
}

/**
 * The language's own globals, as duc's ECMAScript base set labels them (base-set.ts): a platform
 * primitive outside it (`process`, `Buffer`, `crypto`, `console`, `setTimeout`, `fetch`, ...), or
 * in it with a capability (`Function`, `eval`) or nondeterministic (`Date`, `Math.random`,
 * `WeakRef`), is ambient.
 */
function primitiveWhy(name, members) {
  const labels = ECMASCRIPT.primitives[name];
  if (labels === undefined) return `reads the host global ${name}`;
  if (labels.capability !== undefined) return `reads ${name} (${labels.capability})`;
  if (labels.nondeterministic) return `reads ${name} (nondeterministic)`;
  for (const m of members) {
    const ml = labels.members?.[m];
    if (ml?.capability !== undefined) return `reads ${name}.${m} (${ml.capability})`;
    if (ml?.nondeterministic) return `reads ${name}.${m} (nondeterministic)`;
  }
  return undefined;
}
/** The module object a CommonJS module's statements read and write to export. */
const MODULE = new Set(["module", "exports"]);

/** Every node of a graph and of the functions it makes. */
function* allNodes(g) {
  for (const n of g.nodes) {
    yield n;
    if (n.closure !== undefined) yield* allNodes(n.closure);
  }
}
/**
 * The free names a graph reads, with the members read off each, and which of them the lifter
 * classified as platform primitives.
 */
function freeNames(g) {
  const out = new Map();
  const primitive = new Set();
  for (const sub of [g, ...[...allNodes(g)].filter((n) => n.closure).map((n) => n.closure)]) {
    const byValue = new Map();
    for (const n of sub.nodes)
      if (n.kind === "diamond-source" && n.diamond?.symbol !== undefined) {
        const name = n.diamond.symbol;
        if (!out.has(name)) out.set(name, new Set());
        if (n.diamond.reason === "platform-primitive") primitive.add(name);
        byValue.set(n.outputs[0], name);
      }
    for (const n of sub.nodes) {
      const name = n.kind === "op" ? byValue.get(n.inputs[0]) : undefined;
      const m = name !== undefined ? /^\??\.([^=]+)$/.exec(n.label ?? "") : null;
      if (m !== null) out.get(name).add(m[1]);
    }
  }
  return { names: out, primitive };
}
/** Whether a statement's graph assigns the module binding `name`. */
function rebinds(g, name) {
  const cells = new Set();
  for (const n of allNodes(g))
    if (n.kind === "diamond-source" && n.diamond?.symbol === name) cells.add(n.outputs[0]);
  for (const n of allNodes(g)) if (n.label === "binding=" && cells.has(n.inputs[0])) return true;
  return false;
}
/**
 * The functions a statement makes: a function statement is one; any other statement, each function
 * it makes at its top level (`exports.validate = function`, `const f = () => ...`, an object of
 * methods). Functions inside functions are their maker's.
 */
const functionsOf = (st, g) =>
  st.kind === "function" ? 1 : g.nodes.filter((n) => n.closure !== undefined).length;

/**
 * Each statement of the package's split modules, ambient-free or why not: by a fixpoint that starts
 * every statement free and marks one ambient when a free name it reads is ambient: not a language
 * global (or an ambient member of one), not the module object, and neither a binding of its module
 * that no other statement assigns and whose declaring statement is free, nor a binding of a module
 * of the package it requires, all of whose statements are free. A module stored whole is ambient.
 */
function ambientOf(modules) {
  const byId = new Map();
  for (const m of modules) {
    const record = JSON.parse(m.record.record);
    const statements =
      m.parts === undefined
        ? undefined
        : record.statements.map((st, i) => ({ ...st, graph: unpackGraph(m.parts[i]) }));
    byId.set(record.id, { record, statements });
  }
  const why = new Map(); // statement → reason, for those found ambient
  const moduleWhy = (id) => {
    const mod = byId.get(id);
    if (mod === undefined) return "requires a module it does not shave";
    if (mod.statements === undefined) return `requires ${id}, stored whole`;
    const bad = mod.statements.find((st) => why.has(st));
    return bad !== undefined ? `requires ${id}, which ${why.get(bad)}` : undefined;
  };
  for (let changed = true; changed; ) {
    changed = false;
    for (const [, mod] of byId) {
      if (mod.statements === undefined) continue;
      for (const st of mod.statements) {
        if (why.has(st)) continue;
        let reason;
        const free = freeNames(st.graph);
        for (const [name, members] of free.names) {
          if (MODULE.has(name)) continue;
          if (name === "require") {
            const outside = (st.runs ?? []).find(
              (spec) => mod.record.requires?.[spec] === undefined,
            );
            if (outside !== undefined) reason = `requires ${outside}`;
            else for (const spec of st.runs ?? []) reason ??= moduleWhy(mod.record.requires[spec]);
            if (reason !== undefined) break;
            continue;
          }
          const decl = mod.statements.find((d) => d.declares.includes(name));
          if (decl !== undefined) {
            if (mod.statements.some((o) => o !== decl && rebinds(o.graph, name)))
              reason = `reads ${name}, a binding its module reassigns`;
            else if (why.has(decl)) reason = `reads ${name}, which ${why.get(decl)}`;
            if (reason !== undefined) break;
            continue;
          }
          const imported = (mod.record.imports ?? []).find((im) => im.local === name);
          if (imported !== undefined) {
            reason = moduleWhy(imported.from ?? imported.module);
            if (reason !== undefined) break;
            continue;
          }
          reason = free.primitive.has(name)
            ? primitiveWhy(name, members)
            : `reads ${name}, which nothing in the package declares`;
          if (reason !== undefined) break;
        }
        if (reason !== undefined) {
          // The first cause, not the chain: "reads x, which reads y, which ..." keeps the last.
          why.set(st, reason.replace(/^(?:reads \S+, which |requires \S+, which )+/, ""));
          changed = true;
        }
      }
    }
  }
  return { byId, why };
}

const rows = [];
for (const p of taken) {
  if (values.only && !values.only.split(",").includes(p.name)) continue;
  const row = { package: `${p.name}@${p.version}`, category: p.category, topic: p.topic };
  rows.push(row);
  const t0 = Date.now();
  try {
    const root = fetchPackage(p);
    const entry = entryOf(root);
    if (entry === undefined) throw new Error("no built entry");
    row.entry = entry;
    const files = requireClosure(root, [entry]).filter((f) => !f.endsWith(".json"));
    const sources = files.map((path) => ({
      file: relative(root, path),
      path,
      source: readFileSync(path, "utf8"),
    }));
    const modules = moduleImplementations(p.name, sources, root, { split: true });
    Object.assign(row, { modules: modules.length, whole: 0, functions: 0, pure: 0 });
    const { byId, why } = ambientOf(modules);
    const impure = {};
    for (const [, mod] of byId) {
      if (mod.statements === undefined) {
        row.whole++;
        continue;
      }
      for (const st of mod.statements) {
        const count = functionsOf(st, st.graph);
        if (count === 0) continue;
        row.functions += count;
        const reason = why.get(st);
        if (reason === undefined) row.pure += count;
        else impure[reason] = (impure[reason] ?? 0) + count;
      }
    }
    row.impure = impure;
  } catch (err) {
    row.error = String(err?.message ?? err).split("\n")[0];
  }
  row.seconds = Math.round((Date.now() - t0) / 1000);
  console.log(JSON.stringify(row));
}

const sum = (k) => rows.reduce((a, r) => a + (r[k] ?? 0), 0);
const byCategory = {};
for (const r of rows) {
  byCategory[r.category] ??= { packages: 0, functions: 0, pure: 0 };
  const c = byCategory[r.category];
  c.packages++;
  c.functions += r.functions ?? 0;
  c.pure += r.pure ?? 0;
}
const result = {
  list: "list.json",
  overall: {
    packages: rows.length,
    failed: rows.filter((r) => r.error !== undefined).length,
    modules: sum("modules"),
    whole: sum("whole"),
    functions: sum("functions"),
    pure: sum("pure"),
  },
  byCategory,
  packages: rows,
};
writeFileSync(
  resolve(values.out ?? join(HERE, "yield.json")),
  `${JSON.stringify(result, null, 2)}\n`,
);
console.log(JSON.stringify(result.overall));
console.log(JSON.stringify(byCategory));
