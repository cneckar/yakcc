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
/**
 * The modules a statement requires, by specifier, read from its graph (its own and its functions'):
 * each call of the free `require` on a string literal. The record's `runs` lists them only where
 * the shaver proved the statement's effects (`effect: "none"`); a statement it could not
 * (`base_js_1 = __importDefault(require("./base.js"))`) lists none, and a check that went by `runs`
 * alone followed nothing it requires. Undefined when `require` is read other than called on a
 * literal: what it runs is then not known.
 */
function requiredBy(st) {
  const specs = new Set(st.runs ?? []);
  const nodes = [...allNodes(st.graph)];
  const requires = new Set(
    nodes
      .filter((n) => n.kind === "diamond-source" && n.diamond?.symbol === "require")
      .map((n) => n.outputs[0]),
  );
  if (requires.size === 0) return [...specs];
  const literals = new Map(
    nodes.filter((n) => n.kind === "literal-source").map((n) => [n.outputs[0], n.label]),
  );
  for (const n of nodes) {
    const at = n.inputs.findIndex((v) => requires.has(v));
    if (at === -1) continue;
    const literal = literals.get(n.inputs[1]);
    if (
      n.label !== "CallExpression" ||
      at !== 0 ||
      n.inputs.length !== 2 ||
      !/^["']/.test(literal ?? "")
    )
      return undefined;
    specs.add(literal.startsWith("'") ? literal.slice(1, -1) : JSON.parse(literal));
  }
  return [...specs];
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
            const runs = requiredBy(st);
            if (runs === undefined) {
              reason = "reads require other than called on a string";
              break;
            }
            const outside = runs.find((spec) => mod.record.requires?.[spec] === undefined);
            if (outside !== undefined) reason = `requires ${outside}`;
            else for (const spec of runs) reason ??= moduleWhy(mod.record.requires[spec]);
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
          // A deterministic standard global, or `Date` on a value passed in, is admitted with its
          // reach on the card (the steward's ruling of 07:35 UTC 12-22 on #2348): not a reason.
          if (free.primitive.has(name) && usesOf(name, st.graph) !== undefined) continue;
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

/**
 * The package's public entry points, built: its main entry (`entryOf`), then each other subpath of
 * its `exports` map (`./disposable`, `./parse`), by the same conditions; a pattern (`./*`) and
 * `./package.json` are not entries. A function the package exports only from a subpath is declared
 * by it (declared.mjs counts every public entry), so its module is read too.
 */
export function entriesOf(root) {
  const main = entryOf(root);
  const out = main === undefined ? [] : [main];
  const ex = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).exports;
  if (ex === null || typeof ex !== "object" || Array.isArray(ex)) return out;
  for (const [k, v] of Object.entries(ex)) {
    if (!k.startsWith("./") || k.includes("*") || k === "./package.json") continue;
    const spec = condition(v);
    if (typeof spec !== "string") continue;
    const f = resolve(root, spec);
    if (!/\.[cm]?js$/.test(f) || !existsSync(f) || !statSync(f).isFile()) continue;
    const rel = relative(root, f);
    if (!out.includes(rel)) out.push(rel);
  }
  return out;
}

/**
 * The globals a function may read and still be admitted, with the reach written on its card (the
 * steward's ruling of 07:35 UTC 12-22 on #2348): a deterministic standard global present in Node
 * and browsers, and `Date` as arithmetic on a value passed in.
 */
const STANDARD_GLOBALS = new Set([
  "TextEncoder",
  "TextDecoder",
  "URL",
  "URLSearchParams",
  "atob",
  "btoa",
  "structuredClone",
]);
/** The members of a date that read the host's time zone or locale. */
const LOCAL_TIME =
  /^(?:get|set)(?:FullYear|Month|Date|Day|Hours|Minutes|Seconds|Milliseconds)$|^getTimezoneOffset$|^to(?:Date|Time|Locale\w*)String$|^getYear$/;

/**
 * What a statement's read of the global `name` is written as on its card (`TextEncoder`, `Date on
 * its argument`), or undefined when the read is not one admitted with its reach: `Date` that reads
 * the clock (`new Date()`, `Date.now()`) or the host's time zone (`getHours`, `toLocaleString`).
 */
export function usesOf(name, g) {
  if (STANDARD_GLOBALS.has(name)) return name;
  if (name !== "Date") return undefined;
  if (clockReads(g)) return undefined;
  for (const n of allNodes(g)) {
    const m = n.kind === "op" ? /^\??\.([\w$]+)$/.exec(n.label ?? "") : null;
    if (m !== null && LOCAL_TIME.test(m[1])) return undefined;
  }
  return "Date on its argument";
}

/** The `new` expressions of a graph that construct `Date` with no argument: a read of the clock. */
function clockReads(g) {
  const dates = new Set();
  for (const n of allNodes(g))
    if (n.kind === "diamond-source" && n.diamond?.symbol === "Date") dates.add(n.outputs[0]);
  let clock = false;
  for (const n of allNodes(g)) {
    if (n.label === "NewExpression" && n.inputs.length === 1 && dates.has(n.inputs[0]))
      clock = true;
    if (n.label === ".now" && dates.has(n.inputs[0])) clock = true;
  }
  return clock;
}

/**
 * Everything each statement reaches, not only the first cause ambientOf keeps: the host globals it
 * reads (with the members read off them), the modules outside the package it requires, the module
 * bindings it reads that another statement reassigns, and the names nothing declares, through the
 * bindings, exports and package modules it reads, as ambientOf follows them. `Date` is split into
 * `Date (clock)`, a `new Date()` or `Date.now()`, and `Date`, arithmetic on a value passed in.
 */
export function reachOf(byId) {
  const reach = new Map();
  const deps = new Map();
  for (const [, mod] of byId) {
    if (mod.statements === undefined) continue;
    for (const st of mod.statements) {
      const own = new Set();
      const on = [];
      const free = freeNames(st.graph);
      const moduleDeps = (id) => {
        const m = byId.get(id);
        if (m === undefined) own.add(`module ${id} (not shaved)`);
        else if (m.statements === undefined) own.add(`module ${id} (stored whole)`);
        else on.push(...m.statements);
      };
      for (const [name, members] of free.names) {
        if (MODULE.has(name)) {
          for (const m of name === "exports" ? members : [])
            on.push(
              ...mod.statements.filter((o) => o.declares.includes(m) || writesExport(o.graph, m)),
            );
          continue;
        }
        if (name === "require") {
          const runs = requiredBy(st);
          if (runs === undefined) own.add("require, other than called on a string");
          for (const spec of runs ?? []) {
            const id = mod.record.requires?.[spec];
            if (id === undefined) own.add(`requires ${spec}`);
            else moduleDeps(id);
          }
          continue;
        }
        const decl = mod.statements.find((d) => d.declares.includes(name));
        if (decl !== undefined) {
          if (mod.statements.some((o) => o !== decl && rebinds(o.graph, name)))
            own.add(`reassigned binding ${name}`);
          on.push(decl);
          continue;
        }
        const imported = (mod.record.imports ?? []).find((im) => im.local === name);
        if (imported !== undefined) {
          moduleDeps(imported.from ?? imported.module);
          continue;
        }
        if (!free.primitive.has(name)) {
          own.add(`undeclared ${name}`);
          continue;
        }
        if (name === "Date") {
          own.add(
            clockReads(st.graph)
              ? "Date (clock)"
              : usesOf(name, st.graph)
                ? "Date"
                : "Date (local time)",
          );
          continue;
        }
        // The global object: a member read off it is the global of that name; read whole, it is
        // the global object (feature detection, `typeof window`).
        if (["globalThis", "global", "self", "window"].includes(name)) {
          const ms = [...members].filter((m) => !/[^\w$]/.test(m));
          for (const m of ms) if (primitiveWhy(m, []) !== undefined) own.add(m);
          if (ms.length === 0) own.add("the global object");
          continue;
        }
        // A host global by the members read off it; a language global by its ambient members.
        const ms = [...members].filter((m) => !/[^\w$]/.test(m) && primitiveWhy(name, [m]));
        for (const m of ms) own.add(`${name}.${m}`);
        if (ms.length === 0 && primitiveWhy(name, []) !== undefined) own.add(name);
      }
      reach.set(st, own);
      deps.set(st, on);
    }
  }
  for (let changed = true; changed; ) {
    changed = false;
    for (const [st, on] of deps) {
      const own = reach.get(st);
      for (const d of on)
        for (const r of reach.get(d) ?? [])
          if (!own.has(r)) {
            own.add(r);
            changed = true;
          }
    }
  }
  return reach;
}
