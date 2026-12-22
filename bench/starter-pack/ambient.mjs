// SPDX-License-Identifier: Apache-2.0
//
// bench/starter-pack/ambient.mjs
//
// The starter pack's purity check (cneckar/yakcc#2348), shared by yield.mjs (how many atoms each
// candidate package yields) and emit-check.mjs (whether each such atom emits): which statements of
// a package's split modules reach no host global, capability or nondeterministic primitive.

import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const { unpackGraph, ECMASCRIPT } = await import(
  pathToFileURL(join(REPO, "packages", "duc", "dist", "index.js")).href
);

/**
 * The language's own globals, as duc's ECMAScript base set labels them (base-set.ts): a platform
 * primitive outside it (`process`, `Buffer`, `crypto`, `console`, `setTimeout`, `fetch`, ...), or
 * in it with a capability (`Function`, `eval`) or nondeterministic (`Date`, `Math.random`,
 * `WeakRef`), is ambient. A member of `globalThis` counts as the global of that name.
 */
export function primitiveWhy(name, members) {
  // The global object: a member it is read by is that global (`globalThis.crypto` is `crypto`),
  // and the object itself, passed on whole, reaches every global.
  if (name === "globalThis") {
    if (members.length === 0) return "reads the global object globalThis";
    for (const m of members) {
      const why = primitiveWhy(m, []);
      if (why !== undefined) return why;
    }
    return undefined;
  }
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
export function freeNames(g) {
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
/** Whether a statement's graph writes the member `m` of the module object (`exports.m = …`). */
export function writesExport(g, m) {
  const cells = new Set();
  for (const n of allNodes(g))
    if (n.kind === "diamond-source" && MODULE.has(n.diamond?.symbol)) cells.add(n.outputs[0]);
  for (const n of allNodes(g)) if (n.label === `.${m}=` && cells.has(n.inputs[0])) return true;
  return false;
}
/** Whether a statement's graph assigns the module binding `name`. */
export function rebinds(g, name) {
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
export const functionsOf = (st, g) =>
  st.kind === "function" ? 1 : g.nodes.filter((n) => n.closure !== undefined).length;

/**
 * Each statement of the package's split modules, ambient-free or why not: by a fixpoint that starts
 * every statement free and marks one ambient when a free name it reads is ambient: not a language
 * global (or an ambient member of one), not the module object, and neither a binding of its module
 * that no other statement assigns and whose declaring statement is free, nor a binding of a module
 * of the package it requires, all of whose statements are free. A module stored whole is ambient.
 */
export function ambientOf(modules) {
  const byId = new Map();
  for (const m of modules) {
    const record = JSON.parse(m.record.record);
    const statements =
      m.parts === undefined
        ? undefined
        : record.statements.map((st, i) => {
            // A stored row holds no annotations as null; a packed graph as undefined.
            const part = m.parts[i];
            return {
              ...st,
              graph: unpackGraph({ ...part, annotations: part.annotations ?? undefined }),
            };
          });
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
          if (MODULE.has(name)) {
            // A read of `exports.m` runs what the module put there: the statements that write
            // `exports.m`, or that declare `m`.
            for (const m of name === "exports" ? members : []) {
              const bad = mod.statements.find(
                (o) => why.has(o) && (o.declares.includes(m) || writesExport(o.graph, m)),
              );
              if (bad !== undefined) reason = `reads exports.${m}, which ${why.get(bad)}`;
              if (reason !== undefined) break;
            }
            if (reason !== undefined) break;
            continue;
          }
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
            : `reads ${name}, a name nothing in the package declares`;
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
export function entryOf(root) {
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
