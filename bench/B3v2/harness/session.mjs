// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from "node:child_process";
import { mulberry32 } from "../../../scripts/rng.cjs";
// B3 v2 session core (DEC-BENCH-B3-V2-001 §5-6): the request both arms get, the Claude Code command
// line, the arm order, and what a session's funnel events say was kept. Nothing here starts a model
// or changes a checkout (treeState only reads one); run.mjs does.

/** What follows the pull request's text in both arms (§5). */
export const REQUEST_TAIL = "Make this change in this repository.";

/** The request: the pull request's title and description, as written, then the tail. */
export function requestText({ title, body }) {
  const text = (body ?? "").trim();
  return `${title.trim()}\n\n${text === "" ? "" : `${text}\n\n`}${REQUEST_TAIL}`;
}

/**
 * The tools both arms may use without asking (§5: "the same tools, including running commands and
 * tests"). B18's list, with Bash: real work installs, builds and runs tests. The yakcc arm's MCP
 * tools are listed for both; the plain arm has no server, so they name nothing there.
 */
export const ALLOWED_TOOLS = ["Read", "Write", "Edit", "Glob", "Grep", "Bash", "mcp__yakcc"];

/** The same budget for both arms (§5), fixed in the run plan before the first session. */
export const BUDGET = { maxTurns: 80, minutes: 40 };

/** Claude Code's arguments for one session: B18's, with this bench's tools and budget. */
export function claudeArgs({ prompt, model, mcpConfig, maxTurns = BUDGET.maxTurns }) {
  return [
    "-p",
    prompt,
    "--model",
    model,
    "--output-format",
    "stream-json",
    "--verbose",
    "--setting-sources",
    "project",
    "--strict-mcp-config",
    "--mcp-config",
    mcpConfig,
    "--allowedTools",
    ...ALLOWED_TOOLS,
    "--max-turns",
    String(maxTurns),
  ];
}

/** A small seeded generator (mulberry32), so the arm order is a committed, repeatable draw. */
export const rng = mulberry32;

/** Per task, which arm runs first: one draw each, in the plan's task order (§5). */
export function armOrder(keys, seed) {
  const r = rng(seed);
  return Object.fromEntries(
    keys.map((k) => [k, r() < 0.5 ? ["plain", "yakcc"] : ["yakcc", "plain"]]),
  );
}

/**
 * What the session's funnel events say became of what it fetched (§6, DEC-FIELD-FEEDBACK-001):
 * `kept` is a module or atom still in the tree, unchanged or changed, and called (`called: true`).
 */
export function keptOf(envelopes) {
  const events = envelopes.flatMap((e) => e.events ?? []);
  // The project's own roots (`own: true`) are a self-fetch, not reuse: counted as `ownFetched` and
  // `ownKept`, never in `fetched`, `settled` or `kept` (the steward's ruling 3, #1667 12-23 14:40).
  const own = (e) => e.own === true;
  const allKept = events.filter((e) => e.kind === "kept");
  const kept = allKept.filter((e) => !own(e));
  const allFetched = events.filter((e) => e.kind === "fetch" && e.ok === true);
  const fetched = allFetched.filter((e) => !own(e)).length;
  const isKept = (e) => (e.verdict === "unchanged" || e.verdict === "changed") && e.called === true;
  const keptCalled = kept.filter(isKept);
  return {
    fetched,
    settled: kept.length,
    kept: keptCalled.length,
    ownFetched: allFetched.length - fetched,
    ownKept: allKept.filter((e) => own(e) && isKept(e)).length,
    verdicts: kept.map((e) => `${e.verdict}${e.called ? "+called" : ""}`),
    searches: events.filter((e) => e.kind === "search").length,
    noneReasons: events.filter((e) => e.kind === "none").map((e) => e.reason ?? "unknown"),
  };
}

/**
 * The type-check command a project names, for a task whose pull request changed no test file
 * (§2: "the test command and the type check pass on the session's tree"). A script named for it,
 * else `tsc --noEmit` when there is a root tsconfig.json, else none.
 */
export function typeCheckCommand(root, hasTsconfig) {
  const scripts = root.scripts ?? {};
  for (const name of ["typecheck", "type-check", "check-types", "types", "tsc", "lint:types"])
    if (typeof scripts[name] === "string") return { script: name };
  if (hasTsconfig) return { bin: ["tsc", "--noEmit"] };
  return null;
}

/**
 * Which of a pull request's test files the test command's output names: by path relative to its
 * package, or by file name when only one test file in the pull request has that name.
 */
export function testsRun(files, output) {
  const ESC = String.fromCharCode(27);
  const plain = output
    .split(ESC)
    .map((p, i) => (i === 0 ? p : p.replace(/^\[[0-9;]*m/, "")))
    .join("");
  return files.filter((f) => {
    const parts = f.split("/");
    for (let i = 0; i < parts.length - 1; i++)
      if (plain.includes(parts.slice(i).join("/"))) return true;
    const name = parts[parts.length - 1];
    return (
      files.filter((g) => g.endsWith(`/${name}`) || g === name).length === 1 && plain.includes(name)
    );
  });
}

/**
 * The tree's state as git sees it, tracked and untracked files alike: path → content hash, for
 * every path `git status` lists. Taken once the arm is set up (after install, and after `yakcc
 * init` and the shave in the yakcc arm) and again after the session, so what setup wrote is not
 * counted as the session's change (#2089, the scoring fix).
 */
export function treeState(dir) {
  const r = spawnSync(
    "git",
    ["-C", dir, "status", "--porcelain=v1", "-z", "--untracked-files=all"],
    {
      encoding: "utf8",
      maxBuffer: 1 << 28,
    },
  );
  const state = new Map();
  const parts = (r.stdout ?? "").split("\0").filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    const status = entry.slice(0, 2);
    const path = entry.slice(3);
    // A rename names its source next; the destination is what is in the tree.
    if (status.startsWith("R") || status.startsWith("C")) i++;
    const h = spawnSync("git", ["-C", dir, "hash-object", "--", path], { encoding: "utf8" });
    state.set(path, h.status === 0 ? h.stdout.trim() : `deleted:${status}`);
  }
  return state;
}

/** The paths whose state differs between two `treeState` snapshots. */
export function changedPaths(before, after) {
  const out = [];
  for (const [p, h] of after) if (before.get(p) !== h) out.push(p);
  for (const p of before.keys()) if (!after.has(p)) out.push(p);
  return out.sort();
}

/**
 * Paths a session's tools write that are not the session's change: yakcc's own registry and
 * state under `.yakcc/` (the MCP server writes it during a yakcc session; the plain arm has none).
 */
export const NOT_A_CHANGE = [/^\.yakcc\//];

/** The changed paths that are the session's own change (run 3: an empty one fails at check time). */
export function sessionChanges(paths) {
  return paths.filter((p) => !NOT_A_CHANGE.some((re) => re.test(p)));
}

const CONFIG_EXT = ["ts", "mts", "cts", "js", "mjs", "cjs"];

/**
 * The test runner that owns a test file, and the directory to run it from (run 3: a task's
 * target test files run by path). Walks up from the file's directory to the repository root:
 * a vitest config (or workspace file) names vitest, a jest config or a package.json `jest` key
 * names jest; a package.json whose test script calls one of them names it. A playwright spec, or
 * a file no runner claims, gets null and is checked the old way. `exists(rel)` and
 * `readJson(rel)` read the tree, paths relative to its root.
 */
export function findRunner(file, exists, readJson) {
  if (/\.spec\.[cm]?[jt]sx?$/.test(file) && /(^|\/)e2e\//.test(file)) return null;
  const parts = file.split("/").slice(0, -1);
  for (let i = parts.length; i >= 0; i--) {
    const dir = parts.slice(0, i).join("/");
    const at = (name) => (dir === "" ? name : `${dir}/${name}`);
    for (const base of ["vitest.config", "vitest.workspace", "vitest.projects"])
      if (CONFIG_EXT.some((e) => exists(at(`${base}.${e}`)))) return { runner: "vitest", dir };
    if (CONFIG_EXT.concat("json").some((e) => exists(at(`jest.config.${e}`))))
      return { runner: "jest", dir };
    if (exists(at("package.json"))) {
      const pkg = readJson(at("package.json")) ?? {};
      if (pkg.jest !== undefined) return { runner: "jest", dir };
      const script = pkg.scripts?.test ?? "";
      if (/\bplaywright\b/.test(script) && !/\b(vitest|jest)\b/.test(script)) return null;
      if (/\bvitest\b/.test(script)) return { runner: "vitest", dir };
      if (/\bjest\b/.test(script)) return { runner: "jest", dir };
    }
  }
  return null;
}

/** A runner's arguments for some test files given relative to the directory it runs in. */
export function byPathArgs(runner, files) {
  return runner === "vitest" ? ["run", ...files] : ["--runTestsByPath", ...files];
}

/** A pull request's test files grouped by the runner and directory that own them (run 3). */
export function testGroups(files, exists, readJson) {
  const groups = new Map();
  const unrunnable = [];
  for (const f of files) {
    const r = findRunner(f, exists, readJson);
    if (r === null) {
      unrunnable.push(f);
      continue;
    }
    const k = `${r.runner}|${r.dir}`;
    if (!groups.has(k)) groups.set(k, { ...r, files: [] });
    groups.get(k).files.push(r.dir === "" ? f : f.slice(r.dir.length + 1));
  }
  return { groups: [...groups.values()], unrunnable };
}
