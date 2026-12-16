#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// B3 v2 step 2 (DEC-BENCH-B3-V2-001 §2): from each repository step 1 picked, the most recent pull
// requests merged before the cutoff that pass every check, read newest first. Every pull request
// read is written to step2/<owner>__<repo>.jsonl with the first check it failed (or `passed`), so
// the pick can be audited. Re-running resumes: pull requests already written are not read again.
//
//   node harness/pick-tasks.mjs [--repo owner/name] [--want 10] [--work /tmp/b3v2-tasks]
//
// The checks, in the record's order, stopping at the first that fails:
//   1. merged to the default branch by a person, not a bot account;
//   2. changes application source (SOURCE below, outside tests, docs, config, generated and
//      vendored files);
//   3. at most 400 changed lines of that source;
//   4. a description of at least 80 characters once a template's headings, checkboxes and
//      comments are removed;
//   5. its parent commit installs and its test command runs (step 1's check, at that commit).

import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CUTOFF, LOCKS, gh, git, installAndTest, readJson } from "./pick-repos.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bench = resolve(here, "..");
const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const WANT = Number(arg("want", "10"));
const ONLY = arg("repo", null);
const WORK = arg("work", join(tmpdir(), "b3v2-tasks"));

export const MAX_SOURCE_LINES = 400;
export const MIN_DESCRIPTION = 80;

const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
const TEST = /(^|\/)(__tests__|test|tests)\/|\.(test|spec)\.[^/]+$/;
const DOCS = /(^|\/)(docs?|documentation)\//;
const CONFIG =
  /(^|\/)[^/]*\.config\.[^/]+$|(^|\/)\.[^/]*rc(\.[^/]+)?$|(^|\/)\.(github|husky|vscode|changeset)\//;
const GENERATED =
  /\.d\.ts$|\.min\.js$|\.generated\.|(^|\/)(dist|build|out|generated|__generated__)\//;
const VENDORED = /(^|\/)(vendor|vendored|third[_-]party|node_modules)\//;

/** A changed file the record counts as application source. */
export const isSource = (f) =>
  SOURCE.test(f) &&
  !TEST.test(f) &&
  !DOCS.test(f) &&
  !CONFIG.test(f) &&
  !GENERATED.test(f) &&
  !VENDORED.test(f);

/** A changed file the task's check lays over the session's tree. */
export const isTest = (f) => TEST.test(f) && !VENDORED.test(f);

const BOT = /\[bot\]$|^(dependabot|renovate|github-actions|release-please|changeset-bot)/i;

/** The description as written, less a template's headings, checkboxes and comments. */
export function descriptionText(body) {
  return (body ?? "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .split("\n")
    .filter((l) => !/^\s{0,3}#{1,6}\s/.test(l) && !/^\s*[-*+]\s+\[[ xX]?\]/.test(l))
    .join("\n")
    .replace(/\s+/g, " ")
    .trim();
}

/** The repository's default branch, from the remote's HEAD. */
export function defaultBranch(repo) {
  const out = execFileSync("git", ["ls-remote", "--symref", `https://github.com/${repo}`, "HEAD"], {
    encoding: "utf8",
    timeout: 120000,
  });
  return /^ref: refs\/heads\/(\S+)\s+HEAD/m.exec(out)[1];
}

/**
 * Merged pull requests into `base`, merged before the cutoff, newest merge first. Read by issue
 * search (it reaches any public repository), a month of merges at a time, back to `since`.
 */
function mergedBefore(repo, base, need, since = "2025-06-01", until = CUTOFF) {
  const got = [];
  let end = new Date(`${until}T00:00:00Z`);
  while (got.length < need && end.toISOString().slice(0, 10) > since) {
    const start = new Date(end);
    start.setUTCMonth(start.getUTCMonth() - 1);
    const range = `${start.toISOString().slice(0, 10)}..${new Date(end - 86400000).toISOString().slice(0, 10)}`;
    for (let page = 1; page <= 10; page++) {
      const r = gh([
        "-X",
        "GET",
        "search/issues",
        "-f",
        `q=repo:${repo} is:pr is:merged base:${base} merged:${range}`,
        "-f",
        "per_page=100",
        "-f",
        `page=${page}`,
      ]);
      got.push(...r.items);
      if (r.items.length < 100) break;
    }
    end = start;
  }
  return got
    .filter((p) => p.pull_request?.merged_at && p.pull_request.merged_at < until)
    .sort((a, b) => (a.pull_request.merged_at < b.pull_request.merged_at ? 1 : -1));
}

/** The base branch's history since `since`, blobless, and each pull request's commit on it. */
function history(repo, base, dir, since = "2025-06-01") {
  rmSync(dir, { recursive: true, force: true });
  execFileSync(
    "git",
    [
      "clone",
      "--quiet",
      "--bare",
      "--filter=blob:none",
      "--single-branch",
      "--branch",
      base,
      `--shallow-since=${since}`,
      `https://github.com/${repo}`,
      dir,
    ],
    { env: { ...process.env, GIT_LFS_SKIP_SMUDGE: "1" }, stdio: "ignore", timeout: 30 * 60 * 1000 },
  );
  git(dir, ["config", "gc.auto", "0"]);
  const byPr = new Map();
  const log = git(dir, ["log", "--first-parent", "--format=%H%x09%P%x09%s", base]);
  for (const line of log.split("\n")) {
    const [sha, parents, subject] = line.split("\t");
    const m =
      /\(#(\d+)\)\s*$/.exec(subject ?? "") ?? /^Merge pull request #(\d+)/.exec(subject ?? "");
    if (m && parents && !byPr.has(Number(m[1])))
      byPr.set(Number(m[1]), { sha, parent: parents.split(" ")[0] });
  }
  return byPr;
}

/** The files a commit changed against its first parent: name, changed lines, removed or not. */
function changed(dir, parent, sha) {
  const num = git(dir, ["diff", "--numstat", "--no-renames", parent, sha]);
  const removed = new Set(
    git(dir, ["diff", "--name-only", "--no-renames", "--diff-filter=D", parent, sha]).split("\n"),
  );
  return num
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [add, del, filename] = l.split("\t");
      const lines = add === "-" ? 0 : Number(add) + Number(del);
      return { filename, lines, removed: removed.has(filename) };
    });
}

/** A full checkout of `sha` in `dir`, by a shallow fetch of that commit. */
export function checkout(repo, dir, sha) {
  if (!existsSync(join(dir, ".git"))) {
    mkdirSync(dir, { recursive: true });
    git(dir, ["init", "--quiet"]);
    git(dir, ["remote", "add", "origin", `https://github.com/${repo}`]);
    git(dir, ["config", "gc.auto", "0"]);
  }
  execFileSync("git", ["-C", dir, "fetch", "--quiet", "--depth", "1", "origin", sha], {
    env: { ...process.env, GIT_LFS_SKIP_SMUDGE: "1" },
    stdio: "ignore",
    timeout: 15 * 60 * 1000,
  });
  git(dir, ["checkout", "--quiet", "--force", sha]);
  git(dir, ["clean", "-qfdx"]);
}

function check(repo, p, dir, hist, byPr) {
  const row = {
    repo,
    number: p.number,
    title: p.title,
    mergedAt: p.pull_request.merged_at,
    author: p.user.login,
    readAt: new Date().toISOString(),
  };
  if (p.user.type === "Bot" || BOT.test(p.user.login))
    return { ...row, failed: `by a bot account (${p.user.login})` };
  const on = byPr.get(p.number);
  if (on === undefined)
    return {
      ...row,
      failed: "no commit on the default branch names it (rebased or merged without its number)",
    };
  row.mergeCommit = on.sha;
  row.parent = on.parent;
  const fs = changed(hist, on.parent, on.sha);
  const source = fs.filter((f) => isSource(f.filename));
  row.source = source.map((f) => f.filename);
  row.tests = fs.filter((f) => isTest(f.filename) && !f.removed).map((f) => f.filename);
  if (source.length === 0) return { ...row, failed: "changes no application source" };
  row.sourceLines = source.reduce((n, f) => n + f.lines, 0);
  if (row.sourceLines > MAX_SOURCE_LINES)
    return {
      ...row,
      failed: `${row.sourceLines} changed lines of source (over ${MAX_SOURCE_LINES})`,
    };
  row.description = descriptionText(p.body).length;
  if (row.description < MIN_DESCRIPTION)
    return {
      ...row,
      failed: `a description of ${row.description} characters (under ${MIN_DESCRIPTION})`,
    };
  try {
    checkout(repo, dir, row.parent);
  } catch (e) {
    return {
      ...row,
      failed: "its parent commit could not be fetched",
      detail: String(e.message).slice(0, 300),
    };
  }
  const root = readJson(dir, "package.json");
  if (root === null) return { ...row, failed: "parent: no root package.json" };
  const lock = LOCKS.find(([f]) => existsSync(join(dir, f)));
  if (lock === undefined)
    return { ...row, failed: "parent: install: no pnpm, npm or yarn lockfile" };
  if (typeof root.scripts?.test !== "string")
    return { ...row, failed: "parent: test: package.json has no test command" };
  // One store for the repository's tasks: their parents share most dependencies.
  const r = installAndTest(dir, root, lock, `${dir}.cache`);
  rmSync(`${dir}.tools`, { recursive: true, force: true });
  if (r.failed) return { ...row, ...r, failed: `parent: ${r.failed}` };
  return { ...row, ...r, passed: true };
}

if (process.argv[1] === fileURLToPath(import.meta.url) && argv.includes("--dry-run-task")) {
  // Step 4's dry run needs one task outside the 60 that passes the same checks: the first pull
  // request of the repository merged on or after the cutoff, oldest first. No such task can ever
  // be picked, by the list or by the extension rule.
  const repo = ONLY;
  const base = defaultBranch(repo);
  const today = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const prs = mergedBefore(repo, base, 1, CUTOFF, today)
    .filter((p) => p.pull_request.merged_at >= CUTOFF)
    .reverse();
  const dir = join(WORK, `${repo.replace("/", "__")}.dry`);
  const hist = `${dir}.history.git`;
  try {
    const byPr = history(repo, base, hist, "2026-11-01");
    for (const p of prs) {
      const row = check(repo, p, dir, hist, byPr);
      console.log(`${repo}#${p.number}: ${row.passed ? "PASSED" : row.failed}`);
      if (!row.passed) continue;
      mkdirSync(join(bench, "step4"), { recursive: true });
      writeFileSync(join(bench, "step4", "dry-run-task.json"), `${JSON.stringify(row, null, 2)}\n`);
      break;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(hist, { recursive: true, force: true });
    rmSync(`${dir}.cache`, { recursive: true, force: true });
  }
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const step2 = join(bench, "step2");
  mkdirSync(step2, { recursive: true });
  const picked = readFileSync(join(bench, "step1", "candidates.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l))
    .filter((r) => r.passed && (ONLY === null || r.repo === ONLY));
  for (const { repo } of picked) {
    const out = join(step2, `${repo.replace("/", "__")}.jsonl`);
    const seen = existsSync(out)
      ? readFileSync(out, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
    let passed = seen.filter((r) => r.passed).length;
    if (passed >= WANT) continue;
    const base = defaultBranch(repo);
    const prs = mergedBefore(repo, base, Math.max(150, WANT * 6));
    const dir = join(WORK, repo.replace("/", "__"));
    const hist = `${dir}.history.git`;
    try {
      const byPr = history(repo, base, hist);
      for (const p of prs) {
        if (passed >= WANT) break;
        if (seen.some((r) => r.number === p.number)) continue;
        const row = check(repo, p, dir, hist, byPr);
        appendFileSync(out, `${JSON.stringify(row)}\n`);
        if (row.passed) passed++;
        console.log(
          `${repo}#${p.number} ${p.pull_request.merged_at.slice(0, 10)}: ${row.passed ? "PASSED" : row.failed}`,
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(hist, { recursive: true, force: true });
      rmSync(`${dir}.cache`, { recursive: true, force: true });
    }
    console.log(`${repo}: ${passed} of ${WANT}`);
  }
}
