// Held-out helper list (yakcc#2232 step 3). Scans one repository's first-parent history older
// than the oldest of its 25 step-2 tasks, PR by PR, and records each PR's outcome and helpers.
//   node scan.mjs <owner/repo> <branch> <maxCandidates>
// Resumes from <work>/<owner__repo>.examined.jsonl. Does not touch any yakcc registry/corpus.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";
import {
  addedHelpers,
  addedLines,
  packageOf,
} from "../../harness/classify.mjs";
import {
  MAX_SOURCE_LINES,
  isSource,
  isTest,
} from "../../harness/pick-tasks.mjs";
import {
  Project,
  ScriptKind,
  SyntaxKind,
} from "ts-morph";

const [repo, branch, maxArg] = process.argv.slice(2);
const MAX = Number(maxArg);
const WORK = process.env.SUPPLY_WORK ?? "/tmp/b3v2-supply";
const BENCH = new URL("../..", import.meta.url).pathname;
const slug = repo.replace("/", "__");
const dir = join(WORK, `${slug}.git`);
const out = join(WORK, `${slug}.examined.jsonl`);

const git = (args, input) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", maxBuffer: 1 << 30, input });

if (!existsSync(join(dir, "HEAD"))) {
  execFileSync(
    "git",
    [
      "clone",
      "--quiet",
      "--bare",
      "--filter=blob:none",
      "--single-branch",
      "--branch",
      branch,
      "--shallow-since=2025-06-01",
      `https://github.com/${repo}.git`,
      dir,
    ],
    { env: { ...process.env, GIT_LFS_SKIP_SMUDGE: "1" }, stdio: "ignore", timeout: 30 * 60 * 1000 },
  );
  git(["config", "gc.auto", "0"]);
}

// --- same as classify.mjs (copied: these are not exported) -----------------------------------
const BUILTIN = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));
const kindOf = (path) =>
  path.endsWith(".tsx") ? ScriptKind.TSX : path.endsWith(".ts") ? ScriptKind.TS : ScriptKind.JSX;
const newProject = () =>
  new Project({
    useInMemoryFileSystem: true,
    compilerOptions: { allowJs: true, jsx: 1, noLib: true, noResolve: true },
  });
const FUNCTIONS = [
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.FunctionExpression,
  SyntaxKind.ArrowFunction,
  SyntaxKind.MethodDeclaration,
];

// --- reading blobs from the blobless clone ----------------------------------------------------
function lsTree(sha, keep) {
  return git(["ls-tree", "-r", sha])
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [meta, path] = l.split("\t");
      const [, type, id] = meta.split(" ");
      return { type, id, path };
    })
    .filter((e) => e.type === "blob" && keep(e.path));
}
function prefetch(ids, sha) {
  const missing = new Set(
    git(["rev-list", "--objects", "--missing=print", "--no-walk", sha])
      .split("\n")
      .filter((l) => l.startsWith("?"))
      .map((l) => l.slice(1).trim()),
  );
  const need = [...new Set(ids)].filter((i) => missing.has(i));
  for (let k = 0; k < need.length; k += 2000) {
    const chunk = need.slice(k, k + 2000);
    execFileSync(
      "git",
      [
        "-C",
        dir,
        "-c",
        "fetch.negotiationAlgorithm=noop",
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-write-fetch-head",
        "--recurse-submodules=no",
        "--filter=blob:none",
        "--stdin",
        "origin",
      ],
      {
        input: `${chunk.join("\n")}\n`,
        stdio: ["pipe", "ignore", "inherit"],
        timeout: 30 * 60 * 1000,
      },
    );
  }
}
function readTree(sha, keep) {
  const entries = lsTree(sha, keep);
  const out = new Map();
  if (entries.length === 0) return out;
  prefetch(
    entries.map((e) => e.id),
    sha,
  );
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
function ownNames(sha) {
  const names = new Set();
  const scopes = new Set();
  for (const [, text] of readTree(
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

// --- same as pick-tasks.mjs changed() ----------------------------------------------------------
function changed(parent, sha) {
  // Same result as pick-tasks' changed() for source files; the file list comes from --raw (no
  // blob reads) so that large non-source blobs are not fetched into the blobless clone. Line
  // counts are read only for application source, the only files the checks count.
  const raw = git(["diff", "--raw", "-z", "--no-renames", parent, sha]).split("\0");
  const files = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const status = raw[i].trim().split(" ").pop();
    files.push({ filename: raw[i + 1], removed: status === "D" });
  }
  const src = files.filter((f) => isSource(f.filename)).map((f) => f.filename);
  const lines = new Map();
  if (src.length > 0)
    for (const l of git([
      "diff",
      "--numstat",
      "--no-renames",
      parent,
      sha,
      "--",
      ...src.map((p) => `:(literal)${p}`),
    ])
      .split("\n")
      .filter(Boolean)) {
      const [add, del, filename] = l.split("\t");
      lines.set(filename, add === "-" ? 0 : Number(add) + Number(del));
    }
  return files.map((f) => ({ ...f, lines: lines.get(f.filename) ?? null }));
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** classifyTask's helper half, with the full text of each helper, its tests and call sites. */
function helpersOf(parent, merge, source, tests) {
  const own = ownNames(parent);
  for (const n of ownNames(merge).names) own.names.add(n);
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
  const after = readTree(merge, (p) => source.includes(p));
  const helpers = [];
  const rejected = [];
  for (const path of source) {
    const text = after.get(path);
    if (text === undefined) continue; // removed by the diff
    const patch = git(["diff", "-U0", "--no-renames", parent, merge, "--", path]);
    const added = addedLines(patch);
    const p2 = newProject();
    const sf = p2.createSourceFile(path, text, { scriptKind: kindOf(path) });
    const h = addedHelpers(sf, added, isThirdParty);
    for (const f of h.rejected)
      rejected.push({ file: path, name: f.name, line: f.line, lines: f.lines, why: f.why });
    for (const f of h.found) {
      // The node addedHelpers found: same kind order, start line and non-blank count.
      let node = null;
      for (const kind of FUNCTIONS) {
        for (const fn of sf.getDescendantsOfKind(kind)) {
          if (fn.getStartLineNumber() !== f.line) continue;
          const nb = fn
            .getText()
            .split("\n")
            .filter((l) => l.trim() !== "").length;
          const name =
            fn.getName?.() ??
            fn.getFirstAncestorByKind(SyntaxKind.VariableDeclaration)?.getName() ??
            "(anonymous)";
          if (nb === f.lines && name === f.name) {
            node = fn;
            break;
          }
        }
        if (node) break;
      }
      const decl = node.getFirstAncestorByKind(SyntaxKind.VariableStatement);
      const declStart = Math.min(
        f.line,
        decl && decl.getEnd() >= node.getEnd() ? decl.getStartLineNumber() : f.line,
      );
      helpers.push({
        file: path,
        name: f.name,
        line: f.line,
        endLine: node.getEndLineNumber(),
        declStart,
        lines: f.lines,
        source: node.getText(),
      });
    }
  }
  if (helpers.length > 0) {
    const testTexts = readTree(merge, (p) => tests.includes(p));
    const srcTree = readTree(merge, (p) => isSource(p));
    for (const h of helpers) {
      h.tests = [];
      h.callSites = [];
      if (h.name === "(anonymous)") continue;
      const re = new RegExp(`(^|[^A-Za-z0-9_$])${esc(h.name)}($|[^A-Za-z0-9_$])`);
      for (const [p, t] of testTexts) if (re.test(t)) h.tests.push({ path: p, text: t });
      for (const [p, t] of srcTree) {
        if (h.callSites.length >= 5) break;
        const ls = t.split("\n");
        for (let i = 0; i < ls.length && h.callSites.length < 5; i++) {
          const n = i + 1;
          if (p === h.file && n >= h.declStart && n <= h.endLine) continue;
          if (!re.test(ls[i])) continue;
          if (/^\s*(import|export)\b.*\bfrom\b/.test(ls[i]) || /^\s*import\s*[{*]/.test(ls[i]))
            continue;
          if (/^\s*export\s*\{/.test(ls[i])) continue;
          h.callSites.push({ at: `${p}:${n}`, text: ls[i] });
        }
      }
    }
  }
  return { helpers, rejected };
}

// --- the scan ---------------------------------------------------------------------------------
const step2 = readFileSync(join(BENCH, "step2", `${slug}.jsonl`), "utf8")
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l))
  .filter((r) => r.passed);
const used = new Set(step2.map((r) => r.number));
const oldest = step2.slice().sort((a, b) => (a.mergedAt < b.mergedAt ? -1 : 1))[0];

if (process.env.CHECK) {
  const t = step2.find((r) => r.number === Number(process.env.CHECK));
  const r = helpersOf(t.parent, t.mergeCommit, t.source, t.tests);
  console.log(
    JSON.stringify(
      {
        helpers: r.helpers.map(({ file, name, line, lines, tests, callSites }) => ({
          file,
          name,
          line,
          lines,
          tests: tests.map((x) => x.path),
          callSites,
        })),
        rejected: r.rejected.length,
      },
      null,
      1,
    ),
  );
  process.exit(0);
}
const log = git(["log", "--first-parent", "--format=%H%x09%P%x09%an%x09%ae%x09%cI%x09%s", branch])
  .split("\n")
  .filter(Boolean)
  .map((l) => {
    const [sha, parents, an, ae, date, ...s] = l.split("\t");
    return { sha, parent: parents.split(" ")[0], an, ae, date, subject: s.join("\t") };
  });
const at = log.findIndex((c) => c.sha === oldest.mergeCommit);
if (at < 0)
  throw new Error(`oldest step-2 merge commit ${oldest.mergeCommit} not on first-parent history`);
const prOf = (s) => {
  const m = /\(#(\d+)\)\s*$/.exec(s) ?? /^Merge pull request #(\d+)/.exec(s);
  return m ? Number(m[1]) : null;
};
// Numbers named by a newer first-parent commit (pick-tasks keeps the newest commit per number).
const seenNum = new Set();
for (let i = 0; i <= at; i++) {
  const n = prOf(log[i].subject);
  if (n !== null) seenNum.add(n);
}

const done = existsSync(out)
  ? readFileSync(out, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l))
  : [];
const doneSha = new Set(done.map((r) => r.mergeSha));
let candidates = done.filter((r) => r.candidate).length;

for (let i = at + 1; i < log.length && candidates < MAX; i++) {
  const c = log[i];
  if (!c.parent) break; // shallow boundary
  const number = prOf(c.subject);
  if (number === null) continue; // not a PR commit
  const dup = seenNum.has(number);
  seenNum.add(number);
  if (doneSha.has(c.sha)) continue;
  const row = {
    repo,
    number,
    mergeSha: c.sha,
    parentSha: c.parent,
    date: c.date,
    author: `${c.an} <${c.ae}>`,
    subject: c.subject,
    order: i - at,
  };
  const who = `${c.an} ${c.ae}`.toLowerCase();
  if (dup) row.failed = "number already named by a newer first-parent commit";
  else if (who.includes("[bot]") || who.includes("bot@")) row.failed = "bot author";
  else if (used.has(number)) row.failed = "in step2's 25";
  else {
    const fs = changed(c.parent, c.sha);
    const source = fs.filter((f) => isSource(f.filename));
    row.source = source.map((f) => f.filename);
    row.tests = fs.filter((f) => isTest(f.filename) && !f.removed).map((f) => f.filename);
    row.sourceLines = source.reduce((n, f) => n + f.lines, 0);
    if (source.length === 0) row.failed = "changes no application source";
    else if (row.sourceLines > MAX_SOURCE_LINES)
      row.failed = `${row.sourceLines} changed source lines (over ${MAX_SOURCE_LINES})`;
    else {
      row.candidate = true;
      candidates++;
      const r = helpersOf(c.parent, c.sha, row.source, row.tests);
      row.helpers = r.helpers;
      row.rejected = r.rejected;
    }
  }
  appendFileSync(out, `${JSON.stringify(row)}\n`);
  console.log(
    `${repo}#${number} ${c.date.slice(0, 10)}: ${row.failed ?? `candidate, ${row.helpers.length} helper(s)`}`,
  );
}
console.log(
  `${repo}: ${candidates} candidates; log ends at index ${log.length - 1} (oldest used at ${at})`,
);
