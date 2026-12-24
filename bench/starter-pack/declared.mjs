// SPDX-License-Identifier: Apache-2.0
// The admission funnel for the pack's unit (cneckar/yakcc#2348, the steward's ruling of 06:35 UTC
// 12-22): a package's exported, declared functions, not its internal helpers.
//
// A declared function is a function the declaration of one of the package's public entry points
// exports (`entries`, below): its own declarations, or, when it ships none, `@types/<package>` at
// the paired version (as the surface stage pins it). One declaration exported from several entries
// (a re-export) is one function. Each is matched to the package's pure roots by the lookup the surface
// stage uses (the declaration beside the root's file, the one its `exports` map pairs it with, the
// package's types entry, then `@types`), and takes the furthest stage any root matching it reached
// in `emit-check.json`. One no pure root matches is looked up among the top-level statements of the
// package's modules, split as yield.mjs splits them (the file its declaration is beside first): a
// statement declaring its name that is impure (with the reason, as the yield gives it), or none
// declaring it (a function assigned to a property, made inside a factory, or named otherwise).
//
// Usage: node bench/starter-pack/declared.mjs --work <dir> [--out declared.json]
//   [--list list.json] [--emit-check emit-check.json] [--admitted admitted.json]
//   (<dir> as emit-check.mjs's: `pkgs/<name>@<version>/x`, `types/`.)
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { besideDeclaration, definitelyTyped, pairedDeclaration, typesEntry } from "./surface.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const ts = createRequire(join(REPO, "packages", "cli", "package.json"))("typescript");
const { moduleImplementations } = await import(
  pathToFileURL(join(REPO, "packages", "shave", "dist", "names", "root-graphs.js")).href
);
const { namePackage } = await import(
  pathToFileURL(join(REPO, "packages", "shave", "dist", "names", "root-names.js")).href
);
const { requireClosure } = await import(
  pathToFileURL(join(REPO, "bench", "B10-import-replacement", "harness", "shave-emit.mjs")).href
);
const { ambientOf, entriesOf, entryOf, reachOf } = await import(
  pathToFileURL(join(HERE, "ambient.mjs")).href
);
const { values } = parseArgs({
  options: {
    work: { type: "string" },
    out: { type: "string" },
    "emit-check": { type: "string" },
    admitted: { type: "string" },
    list: { type: "string" },
  },
});
const work = resolve(values.work ?? join(HERE, "tmp"));
const check = JSON.parse(
  readFileSync(resolve(values["emit-check"] ?? join(HERE, "emit-check.json")), "utf8"),
);
const admittedRoots = new Set(
  JSON.parse(
    readFileSync(resolve(values.admitted ?? join(HERE, "admitted.json")), "utf8"),
  ).roots.map((r) => r.root),
);
const OPTIONS = {
  noEmit: true,
  skipLibCheck: true,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
};

/** The stages in order: a function's is the furthest any of its roots reached. */
const ORDER = [
  "no pure root: not a top-level declaration",
  "no pure root: impure",
  "catalog",
  "emit",
  "deterministic",
  "imports",
  "strict",
  "surface: declared any",
  "surface: overloaded",
  "surface: the lookup missed it",
  "surface: fails its declaration",
  "surface: other",
  "differential",
  "exercise",
  "machine",
  "admitted",
];

/**
 * The declaration files of a package's public entry points: each subpath of its `exports` map
 * (its `types`, or the declaration beside or paired with the file it names), its `types` or
 * `typings`, and its `index.d.ts`. What a deep import of an unlisted file reaches is not counted.
 */
function entries(root) {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const out = new Set();
  const add = (spec) => {
    if (typeof spec !== "string" || spec.includes("*")) return;
    const f = join(root, spec);
    if (!existsSync(f)) return;
    if (/\.d\.[cm]?ts$/.test(f)) out.add(f);
    else if (/\.[cm]?js$/.test(f)) {
      const d = besideDeclaration(f) ?? pairedDeclaration(root, f);
      if (d !== undefined) out.add(d);
    }
  };
  const walk = (e) => {
    if (typeof e === "string") add(e);
    else if (Array.isArray(e)) e.forEach(walk);
    else if (e !== null && typeof e === "object") Object.values(e).forEach(walk);
  };
  walk(pkg.exports);
  add(pkg.types);
  add(pkg.typings);
  if (pkg.exports === undefined) add(pkg.main ?? "index.js");
  const entry = typesEntry(root);
  if (entry !== undefined) out.add(entry);
  return [...out].sort();
}

/** A declaration's identity: its file and position, after aliases. */
const keyOf = (decl) => `${decl.getSourceFile().fileName}:${decl.pos}`;

/** The functions each declaration file exports, by declaration, with the names they go by. */
function declaredFunctions(program, files, pkgName) {
  const checker = program.getTypeChecker();
  const found = new Map();
  for (const f of files) {
    const sf = program.getSourceFile(f);
    // A file that is a module, or one declaring the package as an ambient module
    // (`declare module "fast-json-stable-stringify" { … }`).
    const ambient = sf?.statements.find(
      (st) => ts.isModuleDeclaration(st) && ts.isStringLiteral(st.name) && st.name.text === pkgName,
    );
    const module =
      sf === undefined
        ? undefined
        : (checker.getSymbolAtLocation(sf) ??
          (ambient === undefined ? undefined : checker.getSymbolAtLocation(ambient.name)));
    if (module === undefined) continue;
    const named = checker.getExportsOfModule(module).map((x) => [x.name, x]);
    const assigned = checker.resolveExternalModuleSymbol(module);
    if (assigned !== undefined && assigned !== module) named.push(["=", assigned]);
    for (const [name, x] of named) {
      const s = x.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(x) : x;
      const decl = s.valueDeclaration ?? s.declarations?.[0];
      if (decl === undefined || !(s.flags & ts.SymbolFlags.Value)) continue;
      const signatures = checker.getTypeOfSymbolAtLocation(s, decl).getCallSignatures();
      if (signatures.length === 0) continue;
      const isAny = (t) => (t.flags & ts.TypeFlags.Any) !== 0;
      const sig = signatures[0];
      const anyTyped =
        signatures.length === 1 &&
        (isAny(sig.getReturnType()) ||
          sig.getParameters().some((p) => isAny(checker.getTypeOfSymbolAtLocation(p, decl))));
      const k = keyOf(decl);
      const had = found.get(k) ?? {
        keys: new Set([k]),
        names: [],
        declared: s.name,
        overloads: signatures.length,
        anyTyped,
      };
      had.names.push(`${relative(dirname(files[0]), f)}#${name}`);
      found.set(k, had);
    }
  }
  // A package that ships its declarations twice (`libesm/` and `libcjs/`, `dist/esm/` and
  // `dist/cjs/`) declares each function twice: one function, by its name and the names it is
  // exported as.
  const merged = new Map();
  for (const d of found.values()) {
    const as = [...new Set(d.names.map((n) => n.slice(n.lastIndexOf("#") + 1)))].sort();
    const g = `${d.declared}|${as.join(",")}`;
    const had = merged.get(g);
    if (had === undefined) merged.set(g, d);
    else {
      for (const k of d.keys) had.keys.add(k);
      had.names.push(...d.names);
    }
  }
  return merged;
}

/** The declaration a root's surface is looked up in, as the surface stage looks it up. */
function rootDeclaration(program, dts, name, locals) {
  const checker = program.getTypeChecker();
  const sf = program.getSourceFile(dts);
  const module = sf === undefined ? undefined : checker.getSymbolAtLocation(sf);
  const exports = module === undefined ? [] : checker.getExportsOfModule(module);
  let symbol = exports.find((x) => x.name === name);
  const assigned = module === undefined ? undefined : checker.resolveExternalModuleSymbol(module);
  if (
    symbol === undefined &&
    assigned !== undefined &&
    assigned !== module &&
    assigned.name === name
  )
    symbol = assigned;
  if (symbol === undefined && locals && sf !== undefined)
    for (const st of sf.statements)
      if (ts.isFunctionDeclaration(st) && st.name?.text === name)
        symbol = checker.getSymbolAtLocation(st.name);
  if (symbol === undefined) return undefined;
  if (symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  const decl = symbol.valueDeclaration ?? symbol.declarations?.[0];
  return decl === undefined ? undefined : keyOf(decl);
}

/**
 * The top-level statements of the package's modules, as yield.mjs splits them, each with the
 * reason it is impure (undefined: pure), by module file.
 */
function statementsOf(name, root) {
  const entries = entriesOf(root);
  if (entries.length === 0) return new Map();
  const files = requireClosure(root, entries).filter((f) => !f.endsWith(".json"));
  const sources = files.map((path) => ({
    file: relative(root, path),
    path,
    source: readFileSync(path, "utf8"),
  }));
  const { byId, why } = ambientOf(moduleImplementations(name, sources, root, { split: true }));
  const reach = reachOf(byId);
  const out = new Map();
  for (const [id, mod] of byId)
    out.set(
      id.slice(name.length + 1),
      (mod.statements ?? []).map((st) => ({
        declares: st.declares ?? [],
        why: why.get(st),
        reaches: [...(reach.get(st) ?? [])].sort(),
      })),
    );
  return out;
}

/** The package's root records, as the shave names them (with the names each is exported as). */
function recordsOf(name, root) {
  const entries = entriesOf(root);
  if (entries.length === 0) return [];
  const files = requireClosure(root, entries).filter((f) => !f.endsWith(".json"));
  return namePackage(root, files, name);
}

/**
 * The groups of what an impure function reaches (the steward's question of 06:55 UTC 12-22 on
 * #2348), most severe last: each reach is put in one, and a function in the most severe it reaches.
 */
const GROUPS = [
  "(i) a deterministic standard global",
  "(ii) Date, as arithmetic on a value passed in",
  "(iii) the clock or randomness",
  "(iv) Node-only API",
  "(v) the file system, network, environment or process",
  "(vi) ambient mutation: a module binding another statement reassigns",
  "(vii) other: dynamic code, a name nothing declares, a package outside it",
];
const STANDARD =
  /^(?:TextEncoder|TextDecoder|URL|URLSearchParams|atob|btoa|Intl|structuredClone)(?:\.|$)/;
const CLOCK =
  /^(?:Date \(clock\)|Math\.random|crypto\.(?:getRandomValues|randomUUID)|performance|setTimeout|setInterval|setImmediate|clearTimeout|clearInterval|queueMicrotask)(?:\.|$)/;
const OUTSIDE =
  /^(?:fs|fs\/promises|net|http|https|http2|child_process|os|dgram|dns|tls|worker_threads|cluster|readline|tty|v8|vm|inspector|perf_hooks)$/;
const HOST =
  /^(?:process|console|fetch|XMLHttpRequest|WebSocket|localStorage|document|window|navigator)(?:\.|$)/;
/** The group of one reach. */
function groupOfReach(r) {
  if (STANDARD.test(r)) return 0;
  if (r === "Date") return 1;
  if (CLOCK.test(r)) return 2;
  if (r === "Date (local time)") return 4;
  if (HOST.test(r)) return 4;
  if (r.startsWith("reassigned binding ")) return 5;
  if (/^(?:Buffer|crypto)(?:\.|$)/.test(r)) return 3;
  const required = /^requires (?:node:)?(.+)$/.exec(r);
  if (required !== null && isBuiltin(required[1])) return OUTSIDE.test(required[1]) ? 4 : 3;
  return 6;
}
/** The groups by severity, least first: the file system, network and process last. */
const SEVERITY = [0, 1, 2, 3, 5, 6, 4];
/** The most severe group of what a function reaches. */
function groupOf(reaches) {
  const gs = (reaches ?? []).map(groupOfReach);
  if (gs.length === 0) return GROUPS[6];
  return GROUPS[gs.reduce((a, b) => (SEVERITY.indexOf(b) > SEVERITY.indexOf(a) ? b : a))];
}

/**
 * The roots a declared function is exported as, by `file#name` (lane:core's finding of 14:10 UTC
 * 12-22 on #2348): a root whose module exports it under the declared name (its record's
 * `exportedAs`: fnv-plus's `_hash32_1a_fast`, exported as `fast1a32`), and, for the module's own
 * export (`export =`, `default`), the root that export is: the function it names, or the one it
 * defines (named after the file when it has no name, as the shave names it).
 */
function exportedRoots(records, jsFile, names, pkgRoot) {
  const out = new Set();
  for (const r of records)
    if ((r.exportedAs ?? []).some((a) => names.has(a))) out.add(`${r.file}#${r.name}`);
  if (names.has("=") || names.has("default")) {
    const local = defaultExport(join(pkgRoot, jsFile));
    if (local !== undefined) out.add(`${jsFile}#${local}`);
  }
  return out;
}

/** The name of the root a module's own export is (`module.exports = f`, `export default f`). */
function defaultExport(path) {
  if (!existsSync(path)) return undefined;
  const sf = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
  const stem = path.slice(path.lastIndexOf("/") + 1).replace(/\.[cm]?js$/, "");
  const named = (expression) => {
    let e = expression;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (ts.isIdentifier(e)) return e.text;
    if (ts.isFunctionExpression(e) || ts.isClassExpression(e)) return e.name?.text ?? stem;
    if (ts.isArrowFunction(e)) return stem;
    return undefined;
  };
  let found;
  for (const st of sf.statements) {
    if (ts.isExportAssignment(st)) found = named(st.expression) ?? found;
    else if (
      (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) &&
      st.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)
    )
      found = st.name?.text ?? stem;
    else if (
      ts.isExpressionStatement(st) &&
      ts.isBinaryExpression(st.expression) &&
      st.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      st.expression.left.getText(sf) === "module.exports"
    )
      found = named(st.expression.right) ?? found;
  }
  return found;
}

/**
 * Why a declared function has no pure root: the impurity of the statement declaring a root it is
 * exported as, or of one declaring its name; or no statement.
 */
function noPureRoot(statements, jsFile, declaredName, exported = new Set()) {
  for (const id of exported) {
    const at = id.lastIndexOf("#");
    const st = statements.get(id.slice(0, at))?.find((x) => x.declares.includes(id.slice(at + 1)));
    if (st !== undefined && st.why !== undefined)
      return {
        stage: "no pure root: impure",
        why: st.why,
        reaches: st.reaches,
        group: groupOf(st.reaches),
      };
  }
  const files = [jsFile, ...[...statements.keys()].filter((f) => f !== jsFile)];
  for (const f of files) {
    const st = statements.get(f)?.find((x) => x.declares.includes(declaredName));
    if (st !== undefined && st.why !== undefined)
      return {
        stage: "no pure root: impure",
        why: st.why,
        reaches: st.reaches,
        group: groupOf(st.reaches),
      };
    if (st !== undefined)
      return {
        stage: "no pure root: not a top-level declaration",
        why: "pure, not a catalog root",
      };
  }
  return { stage: "no pure root: not a top-level declaration" };
}

/** The stage a root of a declared function stopped at (or `admitted`), by emit-check's record. */
function stageOf(failure, fn) {
  if (failure === undefined) return "admitted";
  if (failure.stage !== "untyped surface") return failure.stage;
  if (/^the body does not check/.test(failure.why))
    return /rest parameter|no function declaration/.test(failure.why)
      ? "surface: other"
      : "surface: fails its declaration";
  // The surface stage found no typed declaration: one that types nothing, one with overloads, or
  // one its lookup did not reach.
  if (fn.overloads > 1) return "surface: overloaded";
  if (fn.anyTyped) return "surface: declared any";
  return "surface: the lookup missed it";
}

const list = JSON.parse(readFileSync(resolve(values.list ?? join(HERE, "list.json")), "utf8"));
const taken = list.topics.flatMap((t) => t.looked.filter((e) => e.taken));
const packages = [];
for (const e of taken) {
  const name = e.name;
  const version = e.version;
  const p = check.packages.find((r) => r.package === `${name}@${version}`) ?? {
    package: `${name}@${version}`,
    failures: [],
  };
  const x = join(work, "pkgs", `${name.replace("/", "__")}@${version}`, "x");
  if (!existsSync(x)) continue;
  const top = readdirSync(x);
  const pkgRoot = realpathSync(join(x, top.length === 1 ? top[0] : "package"));
  let files = entries(pkgRoot);
  let source = "bundled";
  let typesRoot;
  if (files.length === 0) {
    const dt = definitelyTyped(name, version, work);
    if (dt !== undefined) {
      typesRoot = dt.root;
      files = entries(dt.root);
      source = `@types@${dt.version}`;
    }
  }
  const row = {
    package: p.package,
    pure: check.packages.includes(p),
    source: files.length > 0 ? source : "none",
    declared: 0,
  };
  packages.push(row);
  if (files.length === 0) continue;
  const program = ts.createProgram(files, OPTIONS);
  const declared = declaredFunctions(program, files, name);
  row.declared = declared.size;
  // Each root of the package, the declaration its surface is looked up in, and where it stopped.
  const roots = [
    ...p.failures.map((f) => ({ root: f.root, failure: f })),
    ...[...admittedRoots]
      .filter((r) => r.startsWith(`${name}/`) && !p.failures.some((f) => f.root === r))
      .map((root) => ({ root, failure: undefined })),
  ];
  const keys = new Set([...declared.values()].flatMap((d) => [...d.keys]));
  const byDecl = new Map();
  const unmatched = [];
  for (const { root, failure } of roots) {
    const [rel, fn] = root.slice(name.length + 1).split("#");
    const file = join(pkgRoot, rel);
    let k;
    if (typesRoot === undefined) {
      const beside = besideDeclaration(file) ?? pairedDeclaration(pkgRoot, file);
      if (beside !== undefined) k = rootDeclaration(program, beside, fn, true);
      const entry = typesEntry(pkgRoot);
      if (k === undefined && entry !== undefined && entry !== beside)
        k = rootDeclaration(program, entry, fn, false);
    } else {
      const entry = typesEntry(typesRoot);
      if (entry !== undefined) k = rootDeclaration(program, entry, fn, false);
    }
    const r = { root, failure };
    if (k === undefined || !keys.has(k)) unmatched.push(r);
    else (byDecl.get(k) ?? byDecl.set(k, []).get(k)).push(r);
  }
  let statements;
  let records;
  row.functions = [...declared.values()].map((d) => {
    // Its roots, by its declarations; else, for a package whose roots are looked up in a copy of
    // its declarations its entries do not reach, by its name among the roots no declaration matched.
    const direct = [...d.keys].flatMap((k) => byDecl.get(k) ?? []);
    const names = new Set([d.declared, ...d.names.map((n) => n.slice(n.lastIndexOf("#") + 1))]);
    const byName = direct.length === 0;
    // The JavaScript file a bundled declaration is beside (`x.d.ts` for `x.js`), else the entry.
    const k = [...d.keys][0];
    const dts = k.slice(0, k.lastIndexOf(":"));
    const js =
      typesRoot === undefined
        ? relative(pkgRoot, dts).replace(/\.d\.([cm]?)ts$/, ".$1js")
        : (entryOf(pkgRoot) ?? "");
    // The roots it is exported as, by their records (`exportedAs`) or as the module's own export.
    let exported = new Set();
    if (byName) {
      records ??= recordsOf(name, pkgRoot);
      exported = exportedRoots(
        records,
        existsSync(join(pkgRoot, js)) ? js : (entryOf(pkgRoot) ?? js),
        names,
        pkgRoot,
      );
    }
    const matched = byName
      ? unmatched.filter(
          (r) =>
            names.has(r.root.slice(r.root.lastIndexOf("#") + 1)) ||
            exported.has(r.root.slice(name.length + 1)),
        )
      : direct;
    const typing = { overloads: d.overloads, anyTyped: d.anyTyped };
    if (matched.length === 0) {
      statements ??= statementsOf(name, pkgRoot);
      return {
        exported: d.names,
        ...typing,
        roots: [],
        ...noPureRoot(statements, js, d.declared, exported),
      };
    }
    const stages = matched.map((m) => stageOf(m.failure, d));
    const stage = stages.reduce((best, x) => (ORDER.indexOf(x) > ORDER.indexOf(best) ? x : best));
    return {
      exported: d.names,
      ...typing,
      roots: matched.map((m) => m.root),
      ...(byName ? { byName } : {}),
      stage,
    };
  });
  const declaredRoots = new Set(row.functions.flatMap((f) => f.roots));
  row.helpers = roots.filter((r) => !declaredRoots.has(r.root)).length;
}

const overall = {
  packages: packages.length,
  withDeclarations: 0,
  declared: 0,
  stoppedAt: {},
  impure: {},
  reach: {},
};
for (const s of ORDER) overall.stoppedAt[s] = 0;
for (const r of packages) {
  if (r.declared > 0) overall.withDeclarations++;
  overall.declared += r.declared;
  for (const f of r.functions ?? []) {
    overall.stoppedAt[f.stage]++;
    if (f.why !== undefined && f.stage === "no pure root: impure") {
      overall.impure[f.why] = (overall.impure[f.why] ?? 0) + 1;
      overall.reach[f.group] = (overall.reach[f.group] ?? 0) + 1;
    }
  }
}
overall.helperRoots = packages.reduce((n, r) => n + (r.helpers ?? 0), 0);
const out = { overall, packages };
writeFileSync(
  resolve(values.out ?? join(HERE, "declared.json")),
  `${JSON.stringify(out, null, 2)}\n`,
);
console.log(JSON.stringify(overall, null, 2));
