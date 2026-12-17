// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from "node:child_process";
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
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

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
  const kept = events.filter((e) => e.kind === "kept");
  const fetched = events.filter((e) => e.kind === "fetch" && e.ok === true).length;
  const keptCalled = kept.filter(
    (e) => (e.verdict === "unchanged" || e.verdict === "changed") && e.called === true,
  );
  return {
    fetched,
    settled: kept.length,
    kept: keptCalled.length,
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
