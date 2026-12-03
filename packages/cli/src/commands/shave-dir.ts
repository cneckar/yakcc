// SPDX-License-Identifier: MIT
//
// shave-dir.ts — `yakcc shave <dir>`: every source file of a package or project (#1652).
//
// @decision DEC-CLI-SHAVE-DIR-001
// @title A directory is shaved file by file; a file that fails is counted under its reason
// @status accepted (#1652)
// @rationale
//   Coverage of a project is a number: the files seen, the atoms stored and already present, and
//   the files (or Python functions) refused, grouped by reason. One file's refusal (the mutation
//   gate, a construct the lifter does not reach, a function the Python raiser cannot write) does
//   not stop the others. Sources are TypeScript (.ts, .tsx, .mts, .cts; not .d.ts) and Python
//   (.py); tests, property files, declaration files, and dependency or build directories are not
//   sources of the project's atoms and are skipped.

import { readdirSync } from "node:fs";
import { join, relative } from "node:path";

/** Directories that hold dependencies, build output or tooling, never the project's own source. */
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "out",
  "coverage",
  "target",
  "__pycache__",
  "venv",
  ".venv",
]);

const TS_SOURCE = /\.(ts|tsx|mts|cts)$/;
const NOT_SOURCE = /(\.d\.[cm]?ts$|\.test\.|\.spec\.|\.props\.|(^|\/)test_[^/]*\.py$|_test\.py$)/;

/** The TypeScript and Python sources under a directory, sorted, as absolute paths. */
export function collectShaveSources(root: string): { ts: string[]; py: string[] } {
  const ts: string[] = [];
  const py: string[] = [];
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue;
      const path = join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(path);
        continue;
      }
      if (!e.isFile() || NOT_SOURCE.test(relative(root, path))) continue;
      if (TS_SOURCE.test(e.name)) ts.push(path);
      else if (e.name.endsWith(".py")) py.push(path);
    }
  };
  walk(root);
  return { ts: ts.sort(), py: py.sort() };
}

/**
 * A refusal's reason, as the group it is counted under: the error's first line, up to the first
 * " — " (where messages go on to name the particular atom or mutant), at most 120 characters.
 */
export function reasonGroup(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const line = msg.split("\n")[0] ?? msg;
  const cut = line.indexOf(" — ");
  return (cut > 0 ? line.slice(0, cut) : line).slice(0, 120);
}

/** Group refusals by reason, the largest group first. */
export function groupRefusals(
  refused: readonly { readonly name: string; readonly reason: string }[],
): [reason: string, names: string[]][] {
  const by = new Map<string, string[]>();
  for (const r of refused) by.set(r.reason, [...(by.get(r.reason) ?? []), r.name]);
  return [...by].sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1));
}
