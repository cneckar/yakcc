// SPDX-License-Identifier: Apache-2.0
//
// bench/B10-import-replacement/harness/arm-a-origins.mjs
//
// Where each function the counter counts in an emitted arm A comes from (#1997):
//   (a) the package's own functions, per source file, at most that file's own count;
//   (b) what the lifted form adds: the two closures of each `try` (handed to `__yakccTry`), and the
//       functions emitted more times than their source file has them;
//   (c) emit's loader (one function per module, `__yk_require`, export getters, require tables)
//       and `@yakcc/duc/runtime`, which the counter follows.
// (a) + (b) + (c) is the counter's own arm A total.
// `own` is the part of the total emitted from the task's own file (rooted at the task, the file
// shave-emit.mjs shaves under <arm-a>/registries/<pkg>/tasks/<task>/): B10's Tight leaves it out of
// shipped, since the need has no task (DEC-BENCH-B10-V2-001, amended 2026-12-21).
//
// Emitted modules are named `module_<12 hex>`: a module's root, or the contract of a statement of a
// split module. Both are found in the per-package registries shave-emit.mjs leaves, and from there
// the source file the shave read.
//
// Usage:
//   node harness/arm-a-origins.mjs --arm-a <shave-emit dir> [--results <results.json>] [--json]
// The arm B count, for the last columns, is read from a results file of run.mjs. run.mjs imports
// armAOrigins for column (a), "reached", in B10's bars (DEC-BENCH-B10-V2-001).

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const { ts } = await import("ts-morph");

const isFn = (n) =>
  (ts.isFunctionDeclaration(n) ||
    ts.isFunctionExpression(n) ||
    ts.isArrowFunction(n) ||
    ts.isMethodDeclaration(n) ||
    ts.isConstructorDeclaration(n) ||
    ts.isGetAccessorDeclaration(n) ||
    ts.isSetAccessorDeclaration(n)) &&
  n.body !== undefined;
const parse = (file) =>
  ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
function countFns(file) {
  let c = 0;
  const v = (n) => {
    if (isFn(n)) c++;
    ts.forEachChild(n, v);
  };
  v(parse(file));
  return c;
}
const callee = (call) =>
  ts.isIdentifier(call.expression) || ts.isPropertyAccessExpression(call.expression)
    ? call.expression.getText()
    : "";
// A module is its loader, `function module_<hex>() {…}`, or, hoisted (#2124), its block, which
// opens by binding its own object: `{ let module = module_<hex>; …}`. The nearest one is the module.
const hoistedModule = (q) => {
  if (!ts.isBlock(q)) return undefined;
  for (const st of q.statements) {
    if (!ts.isVariableStatement(st)) continue;
    for (const d of st.declarationList.declarations)
      if (
        ts.isIdentifier(d.name) &&
        d.name.text === "module" &&
        d.initializer &&
        ts.isIdentifier(d.initializer) &&
        /^module_[0-9a-f]+/.test(d.initializer.text)
      )
        return d.initializer.text.slice(7, 19);
  }
  return undefined;
};
const moduleOf = (n) => {
  for (let q = n.parent; q; q = q.parent) {
    if (ts.isFunctionDeclaration(q) && q.name && /^module_[0-9a-f]+/.test(q.name.text))
      return q.name.text.slice(7, 19);
    const h = hoistedModule(q);
    if (h !== undefined) return h;
  }
  return undefined;
};
const insideCall = (n, name) => {
  for (let q = n.parent; q; q = q.parent) {
    if (isFn(q)) return false;
    if (ts.isCallExpression(q) && callee(q) === name) return true;
  }
  return false;
};
const boundName = (n) => {
  let q = n.parent;
  while (
    q &&
    (ts.isParenthesizedExpression(q) ||
      (ts.isBinaryExpression(q) && q.operatorToken.kind === ts.SyntaxKind.CommaToken))
  )
    q = q.parent;
  return q && ts.isVariableDeclaration(q) && ts.isIdentifier(q.name) ? q.name.text : undefined;
};

/** Module names → the source file the shave read, from every registry under <arm-a>/registries. */
function sourcesOf(armA) {
  const sourceOf = new Map();
  const regDir = join(armA, "registries");
  for (const pkg of existsSync(regDir) ? readdirSync(regDir) : []) {
    const file = join(regDir, pkg, "registry.sqlite");
    if (!existsSync(file)) continue;
    const db = new DatabaseSync(file, { readOnly: true });
    const roots = new Map();
    for (const { pkg: p, file: f, root_path } of db
      .prepare("select pkg, file, root_path from shaved_sources")
      .all())
      roots.set(`${p}/${f}`, join(root_path, f));
    const byIdentity = new Map();
    for (const { module_root, record } of db
      .prepare("select module_root, record from duc_modules")
      .all()) {
      const r = JSON.parse(record);
      const path = roots.get(r.id);
      if (!path) continue;
      sourceOf.set(module_root.slice(0, 12), path);
      for (const st of r.statements ?? []) if (st.identity) byIdentity.set(st.identity, path);
    }
    for (const { spec_hash, graph_identity, graph_root } of db
      .prepare("select spec_hash, graph_identity, graph_root from duc_implementations")
      .all()) {
      const path = byIdentity.get(graph_identity) ?? byIdentity.get(graph_root);
      if (path && !sourceOf.has(spec_hash.slice(0, 12))) sourceOf.set(spec_hash.slice(0, 12), path);
    }
    db.close();
  }
  return sourceOf;
}

/** A task's own file, as shave-emit.mjs shaves it: <arm-a>/registries/<pkg>/tasks/<task>/…. */
const isTaskFile = (file) => /\/registries\/[^/]+\/tasks\/[^/]+\//.test(file);

function origins(closure, sourceOf) {
  const sf = parse(closure);
  const r = {
    loaders: 0,
    getters: 0,
    requireTables: 0,
    requireFns: 0,
    tryClosures: 0,
    perFile: new Map(),
    root: 0,
    unmapped: 0,
  };
  const tryArgs = new Set();
  const scan = (n) => {
    if (ts.isCallExpression(n) && callee(n) === "__yakccTry")
      for (const a of n.arguments) if (ts.isIdentifier(a)) tryArgs.add(a.text);
    ts.forEachChild(n, scan);
  };
  scan(sf);
  const visit = (n, inRequire) => {
    if (isFn(n)) {
      const p = n.parent;
      if (ts.isFunctionDeclaration(n) && /^module_[0-9a-f]+/.test(n.name?.text ?? "")) r.loaders++;
      else if (inRequire || (ts.isFunctionDeclaration(n) && n.name?.text === "__yk_require"))
        r.requireFns++;
      else if (
        ts.isPropertyAssignment(p) &&
        p.name.getText() === "get" &&
        insideCall(n, "Object.defineProperties")
      )
        r.getters++;
      else if (
        ts.isPropertyAssignment(p) &&
        ts.isVariableDeclaration(p.parent.parent) &&
        p.parent.parent.name.getText() === "__yk_requires"
      )
        r.requireTables++;
      else if (tryArgs.has(boundName(n))) r.tryClosures++;
      else {
        const m = moduleOf(n);
        if (m === undefined) r.root++;
        else if (!sourceOf.has(m)) r.unmapped++;
        else r.perFile.set(sourceOf.get(m), (r.perFile.get(sourceOf.get(m)) ?? 0) + 1);
      }
    }
    const nowInRequire =
      inRequire || (ts.isFunctionDeclaration(n) && n.name?.text === "__yk_require");
    ts.forEachChild(n, (c) => visit(c, nowInRequire));
  };
  visit(sf, false);
  let a = r.root;
  let duplicated = 0;
  let ownOfTask = 0;
  const files = [];
  for (const [file, n] of r.perFile) {
    if (isTaskFile(file)) ownOfTask += n;
    const own = countFns(file);
    a += Math.min(n, own);
    duplicated += Math.max(0, n - own);
    files.push({ file: file.slice(file.indexOf("/registries/") + 12), emitted: n, source: own });
  }
  const text = readFileSync(closure, "utf8");
  const runtimeFile = join(closure, "..", "node_modules", "@yakcc", "duc", "dist", "runtime.js");
  const runtime =
    /from "@yakcc\/duc\/runtime"/.test(text) && existsSync(runtimeFile) ? countFns(runtimeFile) : 0;
  const wrap = r.loaders + r.getters + r.requireTables + r.requireFns;
  return {
    a,
    b: r.tryClosures + duplicated,
    tryClosures: r.tryClosures,
    duplicated,
    c: wrap + runtime,
    loaders: wrap,
    runtime,
    unmapped: r.unmapped,
    own: ownOfTask,
    total: a + r.tryClosures + duplicated + wrap + runtime + r.unmapped,
    files: files.filter((f) => f.emitted !== f.source),
  };
}

/** Each task's origins under a shave-emit directory: task id → origins (`a` is "reached"). */
export function armAOrigins(armA) {
  const sourceOf = sourcesOf(armA);
  const out = new Map();
  for (const task of readdirSync(armA).sort()) {
    const closure = join(armA, task, "closure.ts");
    if (existsSync(closure)) out.set(task, origins(closure, sourceOf));
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { values } = parseArgs({
    options: {
      "arm-a": { type: "string" },
      results: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  if (!values["arm-a"]) throw new Error("--arm-a <shave-emit dir> is required");
  const armB = new Map();
  if (values.results)
    for (const t of JSON.parse(readFileSync(values.results, "utf8")).task_results ?? [])
      armB.set(t.task_id, t.classification?.arm_b?.median_reachable_functions);
  const rows = [...armAOrigins(values["arm-a"])].map(([task, o]) => ({
    task,
    armB: armB.get(task),
    ...o,
  }));
  if (values.json) console.log(JSON.stringify(rows, null, 2));
  else {
    console.log(
      "| Task | Arm B | Arm A | (a) | (b) try + duplicated | (c) loaders + runtime | A at (a) |",
    );
    console.log("|---|---:|---:|---:|---|---|---:|");
    for (const r of rows) {
      const at = r.armB ? `${(100 * (1 - r.a / r.armB)).toFixed(1)}%` : "";
      console.log(
        `| ${r.task} | ${r.armB ?? ""} | ${r.total} | ${r.a} | ${r.b} = ${r.tryClosures} + ${r.duplicated} | ${r.c} = ${r.loaders} + ${r.runtime} | ${at} |`,
      );
    }
  }
}
