#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// B3 v2 step 1 (DEC-BENCH-B3-V2-001 §1): the six repositories, by the record's rule, in the
// search's order, the first six that pass every check. Every candidate read is written to
// step1/candidates.jsonl with the check it failed (or `passed`), so the pick can be audited.
//
//   node harness/pick-repos.mjs [--want 6] [--work <dir>]
//
// The search is read once and kept (step1/search.json, with its date); a rerun resumes from the
// candidates already written. Checks run in the record's order and stop at the first that fails.
import { execFileSync, spawnSync } from "node:child_process";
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

const here = dirname(fileURLToPath(import.meta.url));
const bench = resolve(here, "..");
const step1 = join(bench, "step1");
const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const WANT = Number(arg("want", "6"));
const WORK = arg("work", join(tmpdir(), "b3v2-pick"));
/**
 * --static: run only the checks that read (search, package.json, workspaces, pull requests,
 * lockfile and test command) and stop before anything of the candidate's is installed or run.
 * Its rows say `static: "passed"`; the install-and-test check is run apart, with the owner's leave.
 */
const STATIC = argv.includes("--static");

/** The record's search, its cutoff, and the window for merged pull requests. */
export const QUERY =
  "language:TypeScript stars:>=500 pushed:>=2026-09-13 archived:false license:mit license:apache-2.0";
export const CUTOFF = "2026-12-13";
export const PR_WINDOW = "2025-12-13..2026-12-12";
export const MIN_MERGED_PRS = 50;
/** Install and test each get this long; a test command that does not end in it fails. */
export const INSTALL_MS = 30 * 60 * 1000;
export const TEST_MS = 20 * 60 * 1000;
/** Workspace directories, at any depth and as any dash-separated word of a directory's name, that hold examples, docs, benchmarks or test apps, not the deployable application. */
export const NOT_APP_DIRS =
  /(^|\/)[^/]*\b(examples?|playgrounds?|demos?|samples?|fixtures?|tests?|e2e|docs?|website|www|sandbox(es)?|templates?|bench(marks?)?|showcases?|scripts|tools)\b[^/]*\//i;

export const gh = (args) =>
  JSON.parse(execFileSync("gh", ["api", ...args], { encoding: "utf8", maxBuffer: 1 << 28 }));
export const git = (dir, args) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", maxBuffer: 1 << 28 }).trim();

/** The search, read once and kept with the day it was read. */
function search() {
  const file = join(step1, "search.json");
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  const items = [];
  for (let page = 1; page <= 3; page++) {
    const r = gh([
      "-X",
      "GET",
      "search/repositories",
      "-f",
      `q=${QUERY}`,
      "-f",
      "sort=stars",
      "-f",
      "order=desc",
      "-f",
      "per_page=100",
      "-f",
      `page=${page}`,
    ]);
    for (const it of r.items)
      items.push({
        repo: it.full_name,
        stars: it.stargazers_count,
        fork: it.fork,
        template: it.is_template === true,
        defaultBranch: it.default_branch,
        pushedAt: it.pushed_at,
      });
    if (r.items.length < 100) break;
  }
  const out = { query: QUERY, sort: "stars desc", readAt: new Date().toISOString(), items };
  writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
  return out;
}

/** The npm package of this name, when its repository is this one. */
function publishedHere(name, repo) {
  if (typeof name !== "string" || name === "") return false;
  const r = spawnSync("npm", ["view", name, "repository.url", "--json"], {
    encoding: "utf8",
    timeout: 60000,
  });
  if (r.status !== 0) return false;
  return r.stdout.toLowerCase().includes(repo.toLowerCase());
}

export const readJson = (dir, path) => {
  try {
    const local = join(dir, path);
    if (existsSync(local)) return JSON.parse(readFileSync(local, "utf8"));
    return JSON.parse(git(dir, ["show", `HEAD:${path}`]));
  } catch {
    return null;
  }
};

const isLibrary = (p) =>
  p !== null && p.private !== true && ["main", "module", "exports", "bin"].some((k) => k in p);

/** The workspace package.json files, from package.json workspaces or pnpm-workspace.yaml. */
function workspacePackages(dir, root) {
  let globs = Array.isArray(root.workspaces) ? root.workspaces : (root.workspaces?.packages ?? []);
  try {
    // Only the `packages:` list: other lists (overrides, allowBuilds, ...) are not globs.
    const y = git(dir, ["show", "HEAD:pnpm-workspace.yaml"]);
    const block = y.match(/^packages:[ \t]*\n((?:[ \t]*(?:-.*|#.*)?\n?)*)/m)?.[1] ?? "";
    globs = globs.concat(
      [...block.matchAll(/^[ \t]*-[ \t]*['"]?([^'"\n#]+)['"]?/gm)].map((m) => m[1].trim()),
    );
  } catch {}
  globs = globs.filter((g) => !g.startsWith("!"));
  if (globs.length === 0) return [];
  const files = git(dir, ["ls-tree", "-r", "--name-only", "HEAD"]).split("\n");
  const rx = globs.map(
    (g) =>
      new RegExp(
        `^${g
          .replace(/\/$/, "")
          .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
          .replace(/\*\*/g, "\uE000")
          .replace(/\*/g, "[^/]+")
          .replace(/\uE000/g, ".+")}/package\\.json$`,
      ),
  );
  const found = files.filter((f) => rx.some((r) => r.test(f)) && !f.includes("node_modules/"));
  // One batched fetch of the missing blobs, not one round trip per file.
  for (let i = 0; i < found.length; i += 200)
    git(dir, ["checkout", "--quiet", "HEAD", "--", ...found.slice(i, i + 200)]);
  return found;
}

/**
 * The toolchain a repository names, from the npm registry into its own prefix: Node by
 * `engines.node` when this Node does not satisfy it, and the package manager by `packageManager`,
 * else the newest release `engines` allows. Scripts that call `pnpm` or `node` get the same ones.
 */
function toolchain(root, pm, prefix) {
  const newest = (pkg, range) => {
    const out = execFileSync("npm", ["view", `${pkg}@${range}`, "version", "--json"], {
      encoding: "utf8",
      timeout: 60000,
    });
    const v = JSON.parse(out);
    return Array.isArray(v) ? v[v.length - 1] : v;
  };
  const want = [];
  const nodeRange = root.engines?.node;
  if (typeof nodeRange === "string") {
    const ok = spawnSync("npx", ["--yes", "semver@7", "-r", nodeRange, process.versions.node], {
      encoding: "utf8",
      timeout: 120000,
    });
    if (ok.status !== 0) want.push(`node@${newest("node", nodeRange)}`);
  }
  if (pm !== "npm") {
    const named = /^(pnpm|yarn)@(\d[^+]*)/.exec(root.packageManager ?? "");
    if (named !== null && named[1] === pm) want.push(`${pm}@${named[2]}`);
    else if (typeof root.engines?.[pm] === "string")
      want.push(`${pm}@${newest(pm, root.engines[pm])}`);
    else want.push(`${pm}@${newest(pm, pm === "pnpm" ? "*" : "1")}`);
  }
  // Yarn 2 and later is published as @yarnpkg/cli-dist; its bin is still `yarn`.
  for (let i = 0; i < want.length; i++)
    if (/^yarn@([2-9]|\d\d)/.test(want[i]))
      want[i] = want[i].replace(/^yarn@/, "@yarnpkg/cli-dist@");
  if (want.length > 0)
    execFileSync("npm", ["install", "--global", "--prefix", prefix, ...want], {
      stdio: "ignore",
      timeout: 10 * 60 * 1000,
    });
  return want;
}

/**
 * Remove a checkout and what ran in it. A test command's time limit stops only the package
 * manager it started; a runner it spawned (turbo, vitest workers) keeps running and writing into
 * the tree, so every process started from it is killed first.
 */
export function removeTree(path) {
  spawnSync("pkill", ["-9", "-f", path]);
  rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 });
}

export const LOCKS = [
  ["pnpm-lock.yaml", "pnpm", ["install", "--frozen-lockfile"]],
  ["package-lock.json", "npm", ["ci"]],
  ["yarn.lock", "yarn", ["install", "--frozen-lockfile"]],
];

export function tail(s, n = 12000) {
  return s.length <= n ? s : s.slice(-n);
}

/**
 * The environment a project's own commands run in: no secrets, none of this session's git
 * configuration, the toolchain the repository names first on PATH, and package stores of its own
 * under `cache`. Returns `failed` when the toolchain could not be installed.
 */
export function projectEnv(dir, root, lock, cache = `${dir}.tools/cache`, base = process.env) {
  const env = { ...base, CI: "1", GIT_LFS_SKIP_SMUDGE: "1" };
  // No secrets, and none of this session's git configuration: dropping one GIT_CONFIG_KEY_n
  // without its GIT_CONFIG_COUNT leaves git unable to start in the project's own scripts.
  for (const k of Object.keys(env))
    if (/TOKEN|SECRET|KEY|PASSWORD|GH_|GITHUB_|^GIT_CONFIG_/i.test(k)) delete env[k];
  const pm = lock[1];
  const prefix = `${dir}.tools`;
  let want;
  try {
    want = toolchain(root, pm, prefix);
  } catch (e) {
    return {
      pm,
      failed: "install: the toolchain it names",
      detail: String(e.message).slice(0, 300),
    };
  }
  env.PATH = `${join(prefix, "bin")}:${env.PATH}`;
  env.COREPACK_ENABLE_STRICT = "0";
  // Package stores and caches of its own, removed with it: the shared ones would keep every
  // candidate's dependencies on the bench's disk.
  env.npm_config_store_dir = join(cache, "pnpm-store");
  // pnpm 11 reads its own prefix, not npm's: without this its store is the machine's global one.
  env.pnpm_config_store_dir = join(cache, "pnpm-store");
  env.pnpm_config_cache_dir = join(cache, "pnpm-cache");
  env.npm_config_cache = join(cache, "npm");
  env.YARN_CACHE_FOLDER = join(cache, "yarn");
  return { pm, env, toolchain: want };
}

/**
 * Install by lockfile with the toolchain the repository names, then run its test command, in
 * `dir` (a full checkout). Returns what it ran, and `failed` (with the output's tail) when a step
 * did not succeed. Used by step 1 at the newest commit and by step 2 at each task's parent.
 */
export function installAndTest(dir, root, lock, cache = `${dir}.tools/cache`) {
  const r = {};
  const pe = projectEnv(dir, root, lock, cache);
  if (pe.failed) return { failed: pe.failed, detail: pe.detail };
  r.toolchain = pe.toolchain;
  const { pm, env } = pe;
  const run = (args, ms) =>
    spawnSync(pm, args, { cwd: dir, env, encoding: "utf8", timeout: ms, maxBuffer: 1 << 28 });
  const inst = run(lock[2], INSTALL_MS);
  r.install = `${pm} ${lock[2].join(" ")}`;
  if (inst.status !== 0 || inst.error !== undefined)
    return {
      ...r,
      failed: `install: ${r.install} ${inst.error ? "timed out" : `exited ${inst.status}`}`,
      log: tail(`${inst.stdout}\n${inst.stderr}`),
    };
  const t0 = Date.now();
  const test = run(["test"], TEST_MS);
  // Whatever the test command left running (a runner past the time limit, a dev server) goes
  // now, before the next check shares the machine with it.
  spawnSync("pkill", ["-9", "-f", dir]);
  r.test = { command: root.scripts.test, seconds: Math.round((Date.now() - t0) / 1000) };
  // A run stopped at the time limit fails whatever its exit code: pnpm can exit 0 on the signal.
  if (test.status !== 0 || test.error !== undefined)
    return {
      ...r,
      failed: `test: \`${pm} test\` ${test.error ? "did not end in 20 minutes" : `exited ${test.status}`}`,
      log: tail(`${test.stdout}\n${test.stderr}`),
    };
  return r;
}

async function check(c) {
  const row = { repo: c.repo, stars: c.stars };
  if (c.repo.toLowerCase() === "cneckar/yakcc") return { ...row, failed: "this repository" };
  if (c.fork) return { ...row, failed: "a fork" };
  if (c.template) return { ...row, failed: "a template" };
  const dir = join(WORK, c.repo.replace("/", "__"));
  removeTree(dir);
  mkdirSync(WORK, { recursive: true });
  try {
    execFileSync(
      "git",
      [
        "clone",
        "--quiet",
        "--depth",
        "1",
        "--filter=blob:none",
        "--no-checkout",
        `https://github.com/${c.repo}`,
        dir,
      ],
      {
        env: { ...process.env, GIT_LFS_SKIP_SMUDGE: "1" },
        stdio: "ignore",
        timeout: 15 * 60 * 1000,
      },
    );
  } catch (e) {
    return { ...row, failed: "could not be cloned", detail: String(e.message).slice(0, 200) };
  }
  try {
    git(dir, ["config", "gc.auto", "0"]);
    git(dir, ["config", "maintenance.auto", "false"]);
    row.sha = git(dir, ["rev-parse", "HEAD"]);
    const root = readJson(dir, "package.json");
    if (root === null) return { ...row, failed: "application: no root package.json" };
    if (isLibrary(root))
      return {
        ...row,
        failed: `application: root package.json is a library (${["main", "module", "exports", "bin"].filter((k) => k in root).join(", ")})`,
      };
    if (publishedHere(root.name, c.repo))
      return { ...row, failed: `application: publishes ${root.name} to npm` };
    const ws = workspacePackages(dir, root);
    if (ws.length > 0) {
      const apps = [];
      const libs = [];
      for (const f of ws) {
        if (NOT_APP_DIRS.test(f)) continue;
        const p = readJson(dir, f);
        if (p === null) continue;
        if (isLibrary(p)) libs.push(f);
        else if (p.private === true && (p.scripts?.dev || p.scripts?.start || /^apps?\//.test(f)))
          apps.push(f);
      }
      row.workspaces = { packages: ws.length, apps: apps.slice(0, 10), libraries: libs.length };
      if (apps.length === 0)
        return {
          ...row,
          failed: `a monorepo of libraries or examples: ${ws.length} workspace packages, none a deployable application outside examples, docs and tests`,
        };
    }
    const prs = gh([
      "-X",
      "GET",
      "search/issues",
      "-f",
      `q=repo:${c.repo} is:pr is:merged merged:${PR_WINDOW}`,
      "-f",
      "per_page=1",
    ]).total_count;
    row.mergedPrs = prs;
    if (prs < MIN_MERGED_PRS)
      return { ...row, failed: `${prs} pull requests merged in the 365 days before ${CUTOFF}` };
    const files = new Set(git(dir, ["ls-tree", "--name-only", "HEAD"]).split("\n"));
    const lock = LOCKS.find(([f]) => files.has(f));
    if (lock === undefined) return { ...row, failed: "install: no pnpm, npm or yarn lockfile" };
    if (typeof root.scripts?.test !== "string")
      return { ...row, failed: "test: package.json has no test command" };
    if (STATIC) return { ...row, static: "passed", lock: lock[0], testCommand: root.scripts.test };
    // The full tree: one shallow clone with every blob in one pack. A checkout of the
    // blobless clone fetches missing blobs in small batches, an hour on a large tree.
    const sha = git(dir, ["rev-parse", "HEAD"]).trim();
    removeTree(dir);
    execFileSync("git", ["clone", "--quiet", "--depth", "1", `https://github.com/${c.repo}`, dir], {
      env: { ...process.env, GIT_LFS_SKIP_SMUDGE: "1" },
      stdio: "ignore",
      timeout: 15 * 60 * 1000,
    });
    if (git(dir, ["rev-parse", "HEAD"]).trim() !== sha)
      return { ...row, failed: "the default branch moved during the check", detail: sha };
    const result = installAndTest(dir, root, lock);
    return result.failed ? { ...row, ...result } : { ...row, ...result, passed: true };
  } finally {
    removeTree(dir);
    removeTree(`${dir}.tools`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(step1, { recursive: true });
  const s = search();
  const out = join(step1, "candidates.jsonl");
  const seen = existsSync(out)
    ? readFileSync(out, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
  const outFile = STATIC ? join(step1, "candidates-static.jsonl") : out;
  const seenHere = existsSync(outFile)
    ? readFileSync(outFile, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
  let passed = (
    STATIC ? seenHere.filter((r) => r.static === "passed") : seen.filter((r) => r.passed)
  ).length;
  const want = STATIC ? Number(arg("want", "15")) : WANT;
  for (const c of s.items) {
    if (passed >= want) break;
    if ((STATIC ? seenHere : seen).some((r) => r.repo === c.repo)) continue;
    const r = { ...(await check(c)), checkedAt: new Date().toISOString() };
    appendFileSync(outFile, `${JSON.stringify(r)}\n`);
    console.log(`${r.repo} (${r.stars}): ${r.passed ? "PASSED" : (r.static ?? r.failed)}`);
    if (r.passed || r.static === "passed") passed++;
  }
  console.log(`${passed} of ${want} ${STATIC ? "passed the reading checks" : "picked"}`);
}
