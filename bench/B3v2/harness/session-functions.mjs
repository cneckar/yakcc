#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// #2232 order 2: the functions a session itself wrote. For each row of a run that kept the
// session's own patch (`row.patch`, run with --arms plain), every function, method or arrow the
// patch adds whole (each non-blank line of it added) with more than ROUTE_LINES (15) code lines
// (`codeLines`: neither blank nor only a comment), in application source, not tests. Whether it is
// self-contained is reported beside it, as step 3's classifier decides it, and does not filter.
//
//   node harness/session-functions.mjs <rows.jsonl> <out.jsonl> [--work /tmp/b3v2-sessfn]
//
// Each repository's parent commits are read from a blobless bare clone; the patch is applied to
// the parent's copies of the files it touches in a scratch directory.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Project, ScriptKind, SyntaxKind } from "ts-morph";
import { addedLines, notSelfContained, packageOf } from "./classify.mjs";
import { isSource, isTest } from "./pick-tasks.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..", "..", "..");
const { codeLines, ROUTE_LINES } = await import(
  join(repoRoot, "packages", "hooks-base", "dist", "index.js")
);

const argv = process.argv.slice(2);
const [rowsFile, outFile] = argv;
const wi = argv.indexOf("--work");
const WORK = wi >= 0 ? argv[wi + 1] : "/tmp/b3v2-sessfn";
const BUILTIN = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));
const FUNCTIONS = [
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.FunctionExpression,
  SyntaxKind.ArrowFunction,
  SyntaxKind.MethodDeclaration,
];
const kindOf = (p) =>
  p.endsWith(".tsx") ? ScriptKind.TSX : p.endsWith(".ts") ? ScriptKind.TS : ScriptKind.JSX;

function bare(repo, sha) {
  const dir = join(WORK, `${repo.replace("/", "__")}.git`);
  if (!existsSync(join(dir, "HEAD"))) {
    mkdirSync(dir, { recursive: true });
    execFileSync("git", ["-C", dir, "init", "--quiet", "--bare"]);
    execFileSync("git", ["-C", dir, "remote", "add", "origin", `https://github.com/${repo}`]);
    execFileSync("git", ["-C", dir, "config", "gc.auto", "0"]);
  }
  execFileSync(
    "git",
    ["-C", dir, "fetch", "--quiet", "--depth", "1", "--filter=blob:none", "origin", sha],
    { stdio: "ignore", timeout: 30 * 60 * 1000 },
  );
  return dir;
}

const show = (dir, spec) =>
  execFileSync("git", ["-C", dir, "show", spec], { encoding: "utf8", maxBuffer: 1 << 28 });

/** The patch's sections by file: path, whether new, the section text. */
function sections(patch) {
  const out = [];
  for (const part of patch.split(/^(?=diff --git )/m)) {
    const m = /^diff --git a\/(.+?) b\/(.+)$/m.exec(part);
    if (!m) continue;
    out.push({
      path: m[2],
      isNew: /^new file mode/m.test(part) || /^--- \/dev\/null/m.test(part),
      deleted: /^deleted file mode/m.test(part),
      text: part,
    });
  }
  return out;
}

function ownNames(dir, sha) {
  const names = new Set();
  const scopes = new Set();
  const files = execFileSync("git", ["-C", dir, "ls-tree", "-r", "--name-only", sha], {
    encoding: "utf8",
    maxBuffer: 1 << 28,
  })
    .split("\n")
    .filter((p) => /(^|\/)package\.json$/.test(p) && !p.includes("node_modules/"));
  for (const p of files) {
    try {
      const name = JSON.parse(show(dir, `${sha}:${p}`)).name;
      if (typeof name === "string") {
        names.add(name);
        if (name.startsWith("@")) scopes.add(name.split("/")[0]);
      }
    } catch {}
  }
  return { names, scopes };
}

const rows = readFileSync(rowsFile, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l));
// Each task's parent commit, from step 2's lists.
const step2 = new Map();
const s2dir = join(here, "..", "step2");
for (const name of execFileSync("ls", [s2dir], { encoding: "utf8" }).split("\n"))
  if (name.endsWith(".jsonl") && name !== "requests.jsonl")
    for (const l of readFileSync(join(s2dir, name), "utf8").split("\n").filter(Boolean)) {
      const t = JSON.parse(l);
      if (t.repo && t.number) step2.set(`${t.repo}#${t.number}`, t);
    }

mkdirSync(WORK, { recursive: true });
const out = [];
const perTask = [];
for (const row of rows) {
  if (row.arm !== "plain") continue;
  const task = step2.get(row.task);
  const entry = { task: row.task, pass: row.pass, functions: 0, note: null };
  perTask.push(entry);
  if (!row.patch) {
    entry.note = row.noChange ? "no change" : row.patchError ? "patch error" : "no patch";
    continue;
  }
  const dir = bare(row.repo, task.parent);
  const own = ownNames(dir, task.parent);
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
  const secs = sections(row.patch);
  const tmp = mkdtempSync(join(WORK, "apply-"));
  try {
    execFileSync("git", ["-C", tmp, "init", "--quiet"]);
    for (const s of secs)
      if (!s.isNew) {
        mkdirSync(dirname(join(tmp, s.path)), { recursive: true });
        try {
          writeFileSync(join(tmp, s.path), show(dir, `${task.parent}:${s.path}`));
        } catch {}
      }
    writeFileSync(
      join(tmp, ".session.patch"),
      row.patch.endsWith("\n") ? row.patch : `${row.patch}\n`,
    );
    try {
      execFileSync("git", ["-C", tmp, "apply", "--whitespace=nowarn", ".session.patch"], {
        stdio: "pipe",
      });
    } catch (e) {
      entry.note = `apply failed: ${String(e.stderr ?? e.message).slice(0, 200)}`;
      continue;
    }
    for (const s of secs) {
      if (s.deleted || !isSource(s.path) || isTest(s.path)) continue;
      if (!/\.(m|c)?[jt]sx?$/.test(s.path)) continue;
      const text = readFileSync(join(tmp, s.path), "utf8");
      // A name the parent file already had: the session rewrote that function, not a new one.
      let before = "";
      if (!s.isNew)
        try {
          before = show(dir, `${task.parent}:${s.path}`);
        } catch {}
      const nameRe = (n) =>
        new RegExp(`(^|[^A-Za-z0-9_$])${n.replace(/[$]/g, "\\$")}\\s*[(=:]`, "m");
      const added = addedLines(s.text);
      const sf = new Project({
        useInMemoryFileSystem: true,
        compilerOptions: { allowJs: true, jsx: 1, noLib: true, noResolve: true },
      }).createSourceFile(s.path, text, { scriptKind: kindOf(s.path) });
      for (const kind of FUNCTIONS)
        for (const fn of sf.getDescendantsOfKind(kind)) {
          const start = fn.getStartLineNumber();
          const src = fn.getText();
          const lines = src.split("\n");
          if (!lines.every((l, i) => l.trim() === "" || added.has(start + i))) continue;
          const code = codeLines(src);
          if (code <= ROUTE_LINES) continue;
          const name =
            fn.getName?.() ??
            fn.getFirstAncestorByKind(SyntaxKind.VariableDeclaration)?.getName() ??
            "(anonymous)";
          const outer = FUNCTIONS.some((k) => fn.getFirstAncestorByKind(k) !== undefined);
          const why = notSelfContained(fn, isThirdParty);
          out.push({
            task: row.task,
            repo: row.repo,
            parent: task.parent,
            file: s.path,
            name,
            line: start,
            endLine: fn.getEndLineNumber(),
            codeLines: code,
            nested: outer,
            rewroteParent: name !== "(anonymous)" && before !== "" && nameRe(name).test(before),
            selfContained: why === null,
            notSelfContainedWhy: why,
            source: src,
          });
          entry.functions++;
        }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
writeFileSync(outFile, out.map((r) => JSON.stringify(r)).join("\n") + (out.length ? "\n" : ""));
writeFileSync(
  outFile.replace(/\.jsonl$/, ".tasks.jsonl"),
  `${perTask.map((r) => JSON.stringify(r)).join("\n")}\n`,
);
console.log(
  `${perTask.length} plain sessions, ${out.length} functions (${out.filter((r) => !r.nested).length} outermost) over ${perTask.filter((t) => t.functions > 0).length} tasks`,
);
