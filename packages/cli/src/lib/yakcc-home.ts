// SPDX-License-Identifier: Apache-2.0
/**
 * yakcc-home.ts: yakcc's own directories on this machine, outside any project (#2634 item 2, the
 * steward 12-25 15:40). Two places, both ours: `~/.yakcc` (telemetry, the project salt, the
 * embedding model, `runs.log`) and the cache directory (`$XDG_CACHE_HOME/yakcc`, else
 * `~/.cache/yakcc`: the starter pack's download and the served index). Both are shared by every
 * project on the machine, so `uninstall --purge` removes them only with the last project that uses
 * them: the projects `init` recorded in `~/.yakcc/projects`, and, for projects an earlier version
 * set up, those `runs.log` names; either counts while its `.yakccrc.json` is still there.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { findProjectRc } from "@yakcc/contracts";
import { readRuns } from "./runs.js";

/** `~/.yakcc`. */
export function yakccHome(home: string = homedir()): string {
  return join(home, ".yakcc");
}

/**
 * The cache directory: `$XDG_CACHE_HOME/yakcc`, else `~/.cache/yakcc` (the seed's, #1885). With a
 * home given (tests), that home's `.cache/yakcc`, whatever the environment says.
 */
export function yakccCacheDir(home?: string, env: NodeJS.ProcessEnv = process.env): string {
  if (home !== undefined) return join(home, ".cache", "yakcc");
  const base =
    env.XDG_CACHE_HOME !== undefined && env.XDG_CACHE_HOME !== ""
      ? env.XDG_CACHE_HOME
      : join(homedir(), ".cache");
  return join(base, "yakcc");
}

const projectsFile = (home?: string): string => join(yakccHome(home), "projects");

const madeCacheBaseFile = (home?: string): string => join(yakccHome(home), "made-cache-base");

/**
 * Before yakcc first writes its cache directory: when the directory that holds it (`~/.cache`, or
 * `$XDG_CACHE_HOME`) does not exist yet, records that yakcc is making it, so the last
 * `uninstall --purge` removes it too if it is then empty (lane:c's first-ten-minutes run, the
 * steward, #1667 12-29 07:45). A directory that was there before is never recorded. Never throws.
 */
export function noteCacheBase(home?: string, env: NodeJS.ProcessEnv = process.env): void {
  try {
    const base = dirname(yakccCacheDir(home, env));
    if (existsSync(base)) return;
    mkdirSync(yakccHome(home), { recursive: true });
    writeFileSync(madeCacheBaseFile(home), `${base}\n`);
  } catch {
    // Not recorded: the purge then leaves that directory, as it always did.
  }
}

/** The cache directory's parent when yakcc made it (`noteCacheBase`); read before `~/.yakcc` goes. */
export function madeCacheBase(home?: string): string | undefined {
  try {
    const base = readFileSync(madeCacheBaseFile(home), "utf8").trim();
    return base === "" ? undefined : base;
  } catch {
    return undefined;
  }
}

function recorded(home?: string): string[] {
  try {
    return readFileSync(projectsFile(home), "utf8")
      .split("\n")
      .filter((l) => l !== "");
  } catch {
    return [];
  }
}

/** Records a project `init` set up; never throws (bookkeeping must not fail `init`). */
export function recordProject(dir: string, home?: string): void {
  try {
    const at = resolve(dir);
    const list = recorded(home);
    if (list.includes(at)) return;
    mkdirSync(yakccHome(home), { recursive: true });
    writeFileSync(projectsFile(home), `${[...list, at].join("\n")}\n`);
  } catch {
    // Not recorded: `uninstall --purge` then falls back to runs.log for this project.
  }
}

/** Forgets a project; never throws. */
export function forgetProject(dir: string, home?: string): void {
  try {
    const at = resolve(dir);
    const list = recorded(home);
    if (!list.includes(at)) return;
    writeFileSync(
      projectsFile(home),
      list
        .filter((p) => p !== at)
        .map((p) => `${p}\n`)
        .join(""),
    );
  } catch {
    // Left as it is: a project whose .yakccrc.json is gone does not count.
  }
}

/**
 * The other projects on this machine that still use yakcc: recorded by `init` or named in
 * `runs.log`, other than `dir`, and still holding a `.yakccrc.json`.
 */
export function otherProjects(dir: string, home?: string): string[] {
  const at = resolve(dir);
  let fromRuns: string[] = [];
  try {
    // A home given (tests) reads its own runs.log, never this machine's.
    fromRuns = (
      home === undefined ? readRuns() : readRuns(join(yakccHome(home), "telemetry", "runs.log"))
    ).map((r) => r.project);
  } catch {
    fromRuns = [];
  }
  // A run names the directory a session started in, which may be inside a project: its project is
  // the nearest `.yakccrc.json` above it.
  const roots = new Set<string>();
  for (const p of [...recorded(home), ...fromRuns]) {
    const rc = findProjectRc(resolve(p));
    if (rc !== undefined && dirname(rc) !== at) roots.add(dirname(rc));
  }
  return [...roots].sort();
}
