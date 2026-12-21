#!/usr/bin/env node
// Reproduce one lookup run: node lookup/run-wrapper.mjs <task-id> <wrapper-path> --work <installed-template-dir> [--json out.json]
//
// <work> is a copy of template/ on which `npm install --no-audit --no-fund` has been run.
// The wrapper's header lines start with "//#" and are metadata; they are not counted as wrapper lines.
//   //# source: <pkg>@<version>        one or more; installed with `npm i --no-save` if not already at that version
//   //# file: <path-relative-to-wrapper> => <path-under-work>   extra verbatim files (shadcn registry copies)
//   //# extra-lines: N                  lines changed in copied files, added to the count
//   //# result: <passed>/<total> ...    written after the run, for the reader
// The wrapper is copied to <work>/src/<task.file>, the task's check to <work>/checks/<id>.test.tsx, and
// `npx vitest run checks/<id>.test.tsx --no-file-parallelism` is run, as README "How a check is run" says.
import fs from "node:fs";
import path from "node:path";
import { execSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const bench = path.resolve(here, "..");
const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const work = opt("--work");
const jsonOut = opt("--json");
const [taskId, wrapperArg] = args;
if (!taskId || !wrapperArg || !work) {
  console.error("usage: run-wrapper.mjs <task-id> <wrapper-path> --work <dir> [--json out.json]");
  process.exit(2);
}
const wrapper = path.resolve(wrapperArg);
const task = JSON.parse(fs.readFileSync(path.join(bench, "tasks.json"), "utf8")).find((t) => t.id === taskId);
if (!task) throw new Error(`unknown task ${taskId}`);

const text = fs.readFileSync(wrapper, "utf8");
const lines = text.split("\n");
const header = lines.filter((l) => l.startsWith("//#"));
// "//# extra-lines: N" adds lines changed in copied registry files (shadcn), which count toward the 15.
const extraLines = header.reduce((n, l) => n + Number(l.match(/^\/\/# extra-lines:\s*(\d+)/)?.[1] ?? 0), 0);
const wrapperLines = lines.filter((l) => l.trim() !== "" && !l.startsWith("//#")).length + extraLines;
const sources = header.map((l) => l.match(/^\/\/# source:\s*(\S+)/)?.[1]).filter(Boolean);
const files = header.map((l) => l.match(/^\/\/# file:\s*(\S+)\s*=>\s*(\S+)/)).filter(Boolean);

// Install the source packages at their pinned versions if needed.
const installedVersion = (pkg) => {
  try { return JSON.parse(fs.readFileSync(path.join(work, "node_modules", pkg, "package.json"), "utf8")).version; }
  catch { return null; }
};
const missing = sources.filter((s) => { const at = s.lastIndexOf("@"); return installedVersion(s.slice(0, at)) !== s.slice(at + 1); });
if (missing.length) {
  console.error(`installing ${sources.join(" ")}`);
  execSync(`npm i --no-save --no-audit --no-fund ${sources.join(" ")}`, { cwd: work, stdio: "inherit" });
}

// Clean previous candidate and check, then place this one.
fs.rmSync(path.join(work, "src", "components"), { recursive: true, force: true });
fs.rmSync(path.join(work, "checks"), { recursive: true, force: true });
fs.mkdirSync(path.join(work, "checks"), { recursive: true });
const dest = path.join(work, "src", task.file);
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.copyFileSync(wrapper, dest);
for (const [, rel, to] of files) {
  const d = path.join(work, to);
  fs.mkdirSync(path.dirname(d), { recursive: true });
  fs.copyFileSync(path.resolve(path.dirname(wrapper), rel), d);
}
fs.copyFileSync(path.join(bench, "checks", `${taskId}.test.tsx`), path.join(work, "checks", `${taskId}.test.tsx`));

const out = path.join(work, ".vitest-result.json");
fs.rmSync(out, { force: true });
const r = spawnSync("npx", ["vitest", "run", `checks/${taskId}.test.tsx`, "--no-file-parallelism",
  "--reporter=default", "--reporter=json", `--outputFile=${out}`], { cwd: work, encoding: "utf8", timeout: 240000 });
process.stderr.write((r.stdout || "") + (r.stderr || ""));
let passed = 0, total = 0, failing = [];
try {
  const res = JSON.parse(fs.readFileSync(out, "utf8"));
  passed = res.numPassedTests; total = res.numTotalTests;
  for (const f of res.testResults) for (const a of f.assertionResults) if (a.status !== "passed")
    failing.push({ name: a.title, message: (a.failureMessages || []).join("\n").split("\n").slice(0, 3).join(" | ") });
  if (total === 0 && res.testResults[0]?.message) failing.push({ name: "(file)", message: res.testResults[0].message.split("\n").slice(0, 3).join(" | ") });
} catch (e) { failing.push({ name: "(no result)", message: String(e) }); }
const result = { task: taskId, wrapper: path.relative(bench, wrapper), sources, wrapperLines, passed, total, failing };
console.log(JSON.stringify(result));
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(result) + "\n");
