// SPDX-License-Identifier: Apache-2.0
// B23 (cneckar/yakcc#2284): the list, committed before any lookup. Every function, arrow or class a
// session's patch adds whole, of more than ROUTE_LINES code lines, in the session's own source (not
// tests, not config). It records whether the unit is a component (it returns JSX), whether it is
// nested in another listed unit, and the session's self-installed-library record (steward 12-21 07:05).
//
//   node harness/list.mjs <results/plain/<model>.jsonl> <out.jsonl>
//
// Counting follows B3 v2's session-functions.mjs: `codeLines` and ROUTE_LINES from hooks-base.
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const BENCH = resolve(here, "..");
const repoRoot = resolve(BENCH, "..", "..");
// ts-morph as B3 v2 has it installed (bench/B3v2's own dependencies), so both lists parse alike.
const { Project, ScriptKind, SyntaxKind } = createRequire(
  join(BENCH, "..", "B3v2", "package.json"),
)("ts-morph");
const { codeLines, ROUTE_LINES } = await import(
  join(repoRoot, "packages", "hooks-base", "dist", "index.js")
);

const [rowsFile, outFile] = process.argv.slice(2);
if (!rowsFile || !outFile) throw new Error("usage: list.mjs <rows.jsonl> <out.jsonl>");
const UNITS = [
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.FunctionExpression,
  SyntaxKind.ArrowFunction,
  SyntaxKind.MethodDeclaration,
  SyntaxKind.ClassDeclaration,
];
const kindOf = (p) =>
  p.endsWith(".tsx") ? ScriptKind.TSX : p.endsWith(".ts") ? ScriptKind.TS : ScriptKind.JSX;
const isOwnSource = (p) =>
  /^src\/.*\.(m|c)?[jt]sx?$/.test(p) &&
  !/(\.test|\.spec)\.[jt]sx?$/.test(p) &&
  !p.startsWith("src/main.");

/** Line numbers (1-based, in the new file) that the patch adds, per file. */
function addedByFile(patch) {
  const out = new Map();
  let file = null;
  let n = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("+++ ")) {
      file = line.startsWith("+++ b/") ? line.slice(6) : null;
      if (file) out.set(file, new Set());
    } else if (line.startsWith("@@")) {
      n = Number(/\+(\d+)/.exec(line)?.[1] ?? 0);
    } else if (file && !line.startsWith("---")) {
      if (line.startsWith("+")) out.get(file).add(n++);
      else if (line.startsWith(" ")) n++;
    }
  }
  return out;
}

const rows = readFileSync(rowsFile, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l));
const out = [];
const perSession = [];
for (const row of rows) {
  const entry = {
    task: row.task,
    rep: row.rep,
    pass: row.pass,
    selfLibrary: row.selfLibrary ?? null,
    importedPackages: row.importedPackages ?? [],
    units: 0,
    components: 0,
    note: null,
  };
  perSession.push(entry);
  if (!row.patch) {
    entry.note = row.error ? `error: ${row.error.slice(0, 120)}` : "no change";
    continue;
  }
  const tmp = mkdtempSync(join(tmpdir(), "b23-list-"));
  try {
    cpSync(join(BENCH, "template"), tmp, { recursive: true });
    writeFileSync(
      join(tmp, ".session.patch"),
      row.patch.endsWith("\n") ? row.patch : `${row.patch}\n`,
    );
    execFileSync("git", ["init", "-q"], { cwd: tmp });
    try {
      execFileSync("git", ["apply", "--whitespace=nowarn", ".session.patch"], {
        cwd: tmp,
        stdio: "pipe",
      });
    } catch (e) {
      entry.note = `apply failed: ${String(e.stderr ?? e.message).slice(0, 200)}`;
      continue;
    }
    const added = addedByFile(row.patch);
    for (const [path, lines] of added) {
      if (!isOwnSource(path)) continue;
      const text = readFileSync(join(tmp, path), "utf8");
      const sf = new Project({
        useInMemoryFileSystem: true,
        compilerOptions: { allowJs: true, jsx: 1, noLib: true, noResolve: true },
      }).createSourceFile(path, text, { scriptKind: kindOf(path) });
      for (const kind of UNITS)
        for (const fn of sf.getDescendantsOfKind(kind)) {
          const start = fn.getStartLineNumber();
          const src = fn.getText();
          if (!src.split("\n").every((l, i) => l.trim() === "" || lines.has(start + i))) continue;
          const code = codeLines(src);
          if (code <= ROUTE_LINES) continue;
          const name =
            fn.getName?.() ??
            fn.getFirstAncestorByKind(SyntaxKind.VariableDeclaration)?.getName() ??
            "(anonymous)";
          const nested = UNITS.some((k) => fn.getFirstAncestorByKind(k) !== undefined);
          const jsx =
            fn.getDescendantsOfKind(SyntaxKind.JsxElement).length +
            fn.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement).length +
            fn.getDescendantsOfKind(SyntaxKind.JsxFragment).length;
          const component = jsx > 0 && /^[A-Z]/.test(name);
          out.push({
            task: row.task,
            rep: row.rep,
            file: path,
            name,
            line: start,
            codeLines: code,
            nested,
            component,
            hook: /^use[A-Z]/.test(name),
            selfLibrary: row.selfLibrary ?? null,
            importedPackages: row.importedPackages ?? [],
            sessionPass: row.pass,
            source: src,
          });
          entry.units++;
          if (component) entry.components++;
        }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
writeFileSync(outFile, out.map((r) => JSON.stringify(r)).join("\n") + (out.length ? "\n" : ""));
writeFileSync(
  outFile.replace(/\.jsonl$/, ".sessions.jsonl"),
  `${perSession.map((r) => JSON.stringify(r)).join("\n")}\n`,
);
const outer = out.filter((r) => !r.nested);
console.log(
  `${perSession.length} sessions, ${out.length} units of more than ${ROUTE_LINES} code lines (${outer.length} outermost, ${outer.filter((r) => r.component).length} outermost components); sessions with a self-installed library: ${perSession.filter((s) => s.selfLibrary).length}`,
);
