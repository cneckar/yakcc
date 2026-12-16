#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// B3 v2 step 3 (DEC-BENCH-B3-V2-001 §3): each task's class, decided from its merged diff by a
// mechanical rule and without yakcc. Writes step3/classes.jsonl: one row per task with its class
// (`package`, `helper` or `none`) and the diff lines that made it.
//
//   node harness/classify.mjs [--repo owner/name]
//
// (a) package: the diff adds an import, `require` or dynamic `import()` of a third-party npm
//     package that no application source imported at the parent commit, and that is not
//     type-only, not a workspace package, not the project's own scope, not a Node built-in and
//     not on harness/exclusions.json.
// (b) helper: the diff adds a function, arrow function or method of at least 15 non-blank lines
//     (every non-blank line of it added by the diff) that is self-contained: every identifier and
//     type it names resolves to its own parameters and locals, a global, or an import from a
//     third-party package. A name declared elsewhere in the project (this file or another) or
//     `this` makes it not self-contained. This covers §3(b)'s three conditions: nothing imported
//     from the project's own modules, no type the project declares, not `this`.

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Node, Project, ScriptKind, SyntaxKind } from "ts-morph";
import { isSource } from "./pick-tasks.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bench = resolve(here, "..");
const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const ONLY = arg("repo", null);
const WORK = arg("work", join(tmpdir(), "b3v2-classify"));

export const MIN_HELPER_LINES = 15;

const EXCLUDED = Object.values(
  JSON.parse(readFileSync(join(here, "exclusions.json"), "utf8")).kinds,
).flat();

/** A package an excluded entry names: exactly, or by an entry ending in `*`. */
export function excluded(name) {
  return EXCLUDED.some((e) => (e.endsWith("*") ? name.startsWith(e.slice(0, -1)) : name === e));
}

const BUILTIN = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));

/** The npm package a bare module specifier names, or null for a relative or aliased path. */
export function packageOf(spec) {
  if (
    spec.startsWith(".") ||
    spec.startsWith("/") ||
    (spec.includes(":") && !spec.startsWith("node:"))
  )
    return null;
  if (/^[@~#]\//.test(spec) || spec.startsWith("~") || spec.startsWith("#")) return null;
  const parts = spec.split("/");
  if (spec.startsWith("@")) return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : null;
  return parts[0];
}

const kindOf = (path) =>
  path.endsWith(".tsx") ? ScriptKind.TSX : path.endsWith(".ts") ? ScriptKind.TS : ScriptKind.JSX;

const newProject = () =>
  new Project({
    useInMemoryFileSystem: true,
    compilerOptions: { allowJs: true, jsx: 1, noLib: true, noResolve: true },
  });

/** Every module a file imports: specifier, whether only types, and its line. */
export function importsOf(sf) {
  const out = [];
  for (const d of sf.getImportDeclarations()) {
    const clause = d.getImportClause();
    const named = d.getNamedImports();
    const typeOnly =
      d.isTypeOnly() ||
      (clause !== undefined &&
        clause.getDefaultImport() === undefined &&
        clause.getNamespaceImport() === undefined &&
        named.length > 0 &&
        named.every((n) => n.isTypeOnly()));
    out.push({ spec: d.getModuleSpecifierValue(), typeOnly, line: d.getStartLineNumber() });
  }
  for (const d of sf.getExportDeclarations()) {
    const spec = d.getModuleSpecifierValue();
    if (spec !== undefined)
      out.push({ spec, typeOnly: d.isTypeOnly(), line: d.getStartLineNumber() });
  }
  sf.forEachDescendant((n) => {
    if (!Node.isCallExpression(n)) return;
    const callee = n.getExpression();
    const isRequire = Node.isIdentifier(callee) && callee.getText() === "require";
    const isImport = callee.getKind() === SyntaxKind.ImportKeyword;
    const [a] = n.getArguments();
    if ((isRequire || isImport) && a !== undefined && Node.isStringLiteral(a))
      out.push({ spec: a.getLiteralValue(), typeOnly: false, line: n.getStartLineNumber() });
  });
  return out;
}

/** The line numbers of the new file that the diff added. */
export function addedLines(patch) {
  const lines = new Set();
  for (const m of patch.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    for (let i = 0; i < count; i++) lines.add(start + i);
  }
  return lines;
}

const FUNCTIONS = [
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.FunctionExpression,
  SyntaxKind.ArrowFunction,
  SyntaxKind.MethodDeclaration,
];

/** Whether a declaration is inside `fn` (its own parameter or local). */
const inside = (decl, fn) => decl.getPos() >= fn.getPos() && decl.getEnd() <= fn.getEnd();

/**
 * Why a function is not self-contained, or null when it is: the first name it uses that is
 * declared in the project outside the function, or `this`.
 */
export function notSelfContained(fn, isThirdParty) {
  let why = null;
  fn.forEachDescendant((n, t) => {
    if (why !== null) return t.stop();
    if (n.getKind() === SyntaxKind.ThisKeyword) {
      why = `this (line ${n.getStartLineNumber()})`;
      return t.stop();
    }
    if (!Node.isIdentifier(n)) return;
    const parent = n.getParent();
    // A property name after a dot, or an object literal's key, names nothing in scope.
    if (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === n) return;
    if (Node.isPropertyAssignment(parent) && parent.getNameNode() === n) return;
    if (Node.isPropertySignature(parent) && parent.getNameNode() === n) return;
    if (Node.isQualifiedName(parent) && parent.getRight() === n) return;
    const decls = n.getSymbol()?.getDeclarations() ?? [];
    for (const d of decls) {
      if (inside(d, fn)) continue;
      // An arrow or function expression calling itself through the name it is bound to.
      if (Node.isVariableDeclaration(d) && d.getInitializer() === fn) continue;
      if (Node.isImportSpecifier(d) || Node.isImportClause(d) || Node.isNamespaceImport(d)) {
        const spec = d
          .getFirstAncestorByKind(SyntaxKind.ImportDeclaration)
          ?.getModuleSpecifierValue();
        if (spec !== undefined && isThirdParty(spec)) continue;
        why = `${n.getText()} from ${spec} (line ${n.getStartLineNumber()})`;
      } else {
        why = `${n.getText()}, declared on line ${d.getStartLineNumber()} (line ${n.getStartLineNumber()})`;
      }
      return t.stop();
    }
  });
  return why;
}

/** The functions a diff adds to one file that are at least 15 non-blank lines and self-contained. */
export function addedHelpers(sf, added, isThirdParty) {
  const found = [];
  const rejected = [];
  for (const kind of FUNCTIONS)
    for (const fn of sf.getDescendantsOfKind(kind)) {
      const start = fn.getStartLineNumber();
      const text = fn.getText().split("\n");
      const nonBlank = text.map((l, i) => [l, start + i]).filter(([l]) => l.trim() !== "");
      if (nonBlank.length < MIN_HELPER_LINES) continue;
      if (!nonBlank.every(([, n]) => added.has(n))) continue;
      const why = notSelfContained(fn, isThirdParty);
      const name =
        fn.getName?.() ??
        fn.getFirstAncestorByKind(SyntaxKind.VariableDeclaration)?.getName() ??
        "(anonymous)";
      const row = { name, line: start, lines: nonBlank.length };
      if (why === null) found.push(row);
      else rejected.push({ ...row, why });
    }
  return { found, rejected };
}

// --- reading a repository's two commits ------------------------------------------------------

function gitIn(dir, args, input) {
  return execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    maxBuffer: 1 << 30,
    input,
  });
}

function fetchCommits(repo, dir, shas) {
  if (!existsSync(join(dir, "HEAD"))) {
    mkdirSync(dir, { recursive: true });
    gitIn(dir, ["init", "--quiet", "--bare"]);
    gitIn(dir, ["remote", "add", "origin", `https://github.com/${repo}`]);
    gitIn(dir, ["config", "gc.auto", "0"]);
  }
  execFileSync("git", ["-C", dir, "fetch", "--quiet", "--depth", "1", "origin", ...shas], {
    env: { ...process.env, GIT_LFS_SKIP_SMUDGE: "1" },
    stdio: "ignore",
    timeout: 30 * 60 * 1000,
  });
}

/** Path → text for the files of `sha` that `keep` accepts, read in one batch. */
function readTree(dir, sha, keep) {
  const entries = gitIn(dir, ["ls-tree", "-r", sha])
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [meta, path] = l.split("\t");
      const [, type, id] = meta.split(" ");
      return { type, id, path };
    })
    .filter((e) => e.type === "blob" && keep(e.path));
  const out = new Map();
  if (entries.length === 0) return out;
  const raw = execFileSync("git", ["-C", dir, "cat-file", "--batch"], {
    input: `${entries.map((e) => e.id).join("\n")}\n`,
    maxBuffer: 1 << 30,
  });
  let at = 0;
  for (const e of entries) {
    const nl = raw.indexOf(10, at);
    const size = Number(raw.subarray(at, nl).toString().split(" ")[2]);
    out.set(e.path, raw.subarray(nl + 1, nl + 1 + size).toString("utf8"));
    at = nl + 1 + size + 1;
  }
  return out;
}

/** The project's own package names and scopes, from every package.json in the tree. */
function ownNames(dir, sha) {
  const names = new Set();
  const scopes = new Set();
  for (const [, text] of readTree(
    dir,
    sha,
    (p) => /(^|\/)package\.json$/.test(p) && !p.includes("node_modules/"),
  )) {
    try {
      const name = JSON.parse(text).name;
      if (typeof name === "string") {
        names.add(name);
        if (name.startsWith("@")) scopes.add(name.split("/")[0]);
      }
    } catch {}
  }
  return { names, scopes };
}

export function classifyTask(task, dir) {
  fetchCommits(task.repo, dir, [task.parent, task.mergeCommit]);
  const own = ownNames(dir, task.parent);
  for (const n of ownNames(dir, task.mergeCommit).names) own.names.add(n);
  const isThirdParty = (spec) => {
    const p = packageOf(spec);
    return (
      p !== null &&
      !BUILTIN.has(spec) &&
      !BUILTIN.has(p) &&
      !own.names.has(p) &&
      !(p.startsWith("@") && own.scopes.has(p.split("/")[0]))
    );
  };

  // Every package application source imported at the parent.
  const before = new Set();
  const project = newProject();
  for (const [path, text] of readTree(dir, task.parent, isSource)) {
    const sf = project.createSourceFile(path, text, { overwrite: true, scriptKind: kindOf(path) });
    for (const i of importsOf(sf)) {
      const p = packageOf(i.spec);
      if (p !== null) before.add(p);
    }
    project.removeSourceFile(sf);
  }

  const after = readTree(dir, task.mergeCommit, (p) => task.source.includes(p));
  const packages = [];
  const helpers = [];
  const rejected = [];
  for (const path of task.source) {
    const text = after.get(path);
    if (text === undefined) continue; // removed by the diff
    const patch = gitIn(dir, [
      "diff",
      "-U0",
      "--no-renames",
      task.parent,
      task.mergeCommit,
      "--",
      path,
    ]);
    const added = addedLines(patch);
    const lines = text.split("\n");
    const p2 = newProject();
    const sf = p2.createSourceFile(path, text, { scriptKind: kindOf(path) });
    for (const i of importsOf(sf)) {
      if (!added.has(i.line) || i.typeOnly) continue;
      const p = packageOf(i.spec);
      if (p === null || !isThirdParty(i.spec) || before.has(p)) continue;
      const row = { file: path, line: i.line, package: p, text: lines[i.line - 1].trim() };
      if (excluded(p)) rejected.push({ ...row, why: "on the exclusion list" });
      else packages.push(row);
    }
    const h = addedHelpers(sf, added, isThirdParty);
    for (const f of h.found) helpers.push({ file: path, ...f, text: lines[f.line - 1].trim() });
    for (const f of h.rejected) rejected.push({ file: path, ...f, text: lines[f.line - 1].trim() });
  }
  const cls = packages.length > 0 ? "package" : helpers.length > 0 ? "helper" : "none";
  const by = packages[0] ?? helpers[0] ?? null;
  return { cls, by, packages, helpers, rejected };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const step3 = join(bench, "step3");
  mkdirSync(step3, { recursive: true });
  const out = join(step3, "classes.jsonl");
  const done = new Set(
    existsSync(out)
      ? readFileSync(out, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((l) => {
            const r = JSON.parse(l);
            return `${r.repo}#${r.number}`;
          })
      : [],
  );
  const step2 = join(bench, "step2");
  const files = existsSync(step2)
    ? readFileSync(join(bench, "step1", "candidates.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l))
        .filter((r) => r.passed && (ONLY === null || r.repo === ONLY))
        .map((r) => join(step2, `${r.repo.replace("/", "__")}.jsonl`))
        .filter(existsSync)
    : [];
  for (const f of files) {
    const tasks = readFileSync(f, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .filter((r) => r.passed);
    if (tasks.length === 0) continue;
    const dir = join(WORK, tasks[0].repo.replace("/", "__"));
    try {
      for (const t of tasks) {
        if (done.has(`${t.repo}#${t.number}`)) continue;
        const c = classifyTask(t, dir);
        const row = {
          repo: t.repo,
          number: t.number,
          title: t.title,
          class: c.cls,
          by: c.by,
          packages: c.packages,
          helpers: c.helpers,
          rejected: c.rejected,
          classedAt: new Date().toISOString(),
        };
        appendFileSync(out, `${JSON.stringify(row)}\n`);
        console.log(
          `${t.repo}#${t.number}: ${c.cls}${c.by ? ` (${c.by.file}:${c.by.line} ${c.by.text})` : ""}`,
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
