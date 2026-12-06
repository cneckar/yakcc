#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * The tests that prove a PR (#1361): a PR runs its own tests, not the whole suite.
 *
 * Selected, per package:
 * - every test file the PR changes;
 * - for each source file it changes, `X.ts`, the test files named for it: `X.test.ts`,
 *   `X.props.test.ts`, `X-*.test.ts`, in its directory or the package's `test/`;
 * - every test file the PR's description names on a line starting `Tests:`
 *   (paths from the repository root, separated by spaces or commas).
 *
 * The heavy suites (shaving C/C++, whole native programs) run only when the PR changes them or names
 * them, never because a shared file they import changed: they take minutes each, and the nightly
 * runs them all. Changes outside `packages/*` (docs, bench, scripts, workflows) select nothing.
 *
 *   node scripts/pr-tests.mjs              # changes since origin/main, uncommitted ones too
 *   node scripts/pr-tests.mjs --list       # print the selection only
 * Environment: PR_BASE (default origin/main), PR_BODY (the PR's description, in CI).
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const base = process.env.PR_BASE ?? "origin/main";
const listOnly = process.argv.includes("--list");

/** Test files that take minutes: run only when changed or named. */
const HEAVY = [
  /\/raise-c-[^/]*\.test\.ts$/,
  /\/raise-cpp-[^/]*\.test\.ts$/,
  // V8's built-ins run on Node's heap, and Rust's std (8,000 functions) raised from source: each
  // runs past a CI runner's 30 minutes with the rest of raise.ts's tests (#1849).
  /\/raise-turbofan-node\.test\.ts$/,
  /\/raise-llvm-std\.test\.ts$/,
  /\/emit-llvm-shaved\.test\.ts$/,
  /\/emit-llvm-program\.test\.ts$/,
  /\/emit-llvm-node\.test\.ts$/,
  /\/typescript-native\.test\.ts$/,
  /\/atoms-v8\.test\.ts$/,
];
const isHeavy = (f) => HEAVY.some((r) => r.test(f));
const isTest = (f) => /\.test\.(ts|mts|mjs|js)$/.test(f);

const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8" }).trim();
const mergeBase = git("merge-base", "HEAD", base);
const changed = new Set(
  [
    ...git("diff", "--name-only", mergeBase, "HEAD").split("\n"),
    ...git("diff", "--name-only", "HEAD").split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter((f) => f !== "" && existsSync(join(root, f))),
);

/** The test files of a package, from the repository root. */
const testsCache = new Map();
function testsOf(pkg) {
  let out = testsCache.get(pkg);
  if (out !== undefined) return out;
  out = [];
  const walk = (dir) => {
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === "dist" || e.name.startsWith(".")) continue;
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else if (isTest(p)) out.push(p);
    }
  };
  for (const d of ["src", "test", "tests"]) if (existsSync(join(root, pkg, d))) walk(`${pkg}/${d}`);
  testsCache.set(pkg, out);
  return out;
}

const pkgOf = (f) => f.match(/^packages\/[^/]+/)?.[0];
const selected = new Map(); // package -> Set of test files (from the root)
const why = new Map();
const add = (pkg, file, reason) => {
  if (!selected.has(pkg)) selected.set(pkg, new Set());
  if (!selected.get(pkg).has(file)) why.set(file, reason);
  selected.get(pkg).add(file);
};

for (const f of changed) {
  const pkg = pkgOf(f);
  if (pkg === undefined) continue;
  if (isTest(f)) {
    add(pkg, f, "changed");
    continue;
  }
  if (!/\.(ts|mts|mjs|js|c|h|cc|cpp)$/.test(f) || f.endsWith(".d.ts")) continue;
  const stem = basename(f).replace(/\.(ts|mts|mjs|js|c|h|cc|cpp)$/, "");
  for (const t of testsOf(pkg)) {
    const name = basename(t).replace(/\.(props\.)?test\.(ts|mts|mjs|js)$/, "");
    const near = dirname(t) === dirname(f) || /\/tests?\//.test(t);
    if (!near) continue;
    if (name !== stem && !name.startsWith(`${stem}-`) && !name.startsWith(`${stem}.`)) continue;
    if (isHeavy(t)) continue;
    add(pkg, t, `tests ${relative(pkg, f)}`);
  }
}

// Named in the PR's description: `Tests: packages/duc/src/raise-cpp-ada.test.ts, ...`.
for (const line of (process.env.PR_BODY ?? "").split("\n")) {
  const m = line.match(/^\s*Tests:\s*(.+)$/i);
  if (m === null) continue;
  for (const t of m[1].split(/[\s,`]+/).filter(Boolean)) {
    const pkg = pkgOf(t);
    if (pkg !== undefined && isTest(t) && existsSync(join(root, t))) add(pkg, t, "named in the PR");
  }
}

if (selected.size === 0) {
  console.log(`No tests selected: the changes since ${base} touch no package source or test.`);
  process.exit(0);
}
for (const [pkg, files] of selected) {
  console.log(`${pkg}:`);
  for (const f of [...files].sort()) console.log(`  ${relative(pkg, f)}  (${why.get(f)})`);
}
if (listOnly) process.exit(0);

let failed = false;
for (const [pkg, files] of selected) {
  const args = ["vitest", "run", ...[...files].sort().map((f) => relative(pkg, f))];
  console.log(`\n$ (cd ${pkg} && npx ${args.join(" ")})`);
  const r = spawnSync("npx", args, { cwd: join(root, pkg), stdio: "inherit" });
  if (r.status !== 0) failed = true;
}
process.exit(failed ? 1 : 0);
