#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// B22 stage 0, supply (#2008). No model. Every named root in B18's bench registry (the 18 corpus
// packages) is called directly with each task's held-out cases, in the B12 sandbox. A root passes a
// task when every case returns the expected value (or throws where a case says so) and the task's
// check, if any, holds. Per task: the passing roots, and the least of them by closure size (the
// root catalog's closure_size + 1: the functions its closure holds, itself included;
// closure_chars beside it). Node's standard globals (Buffer, URL, TextEncoder, …) are bound. For a
// pair: the floor is the narrow task's least passing root, the ceiling the broad task's.
//   node harness/stage0.mjs [--out results/stage0.json]
process.env.TZ = "UTC";

import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import {
  CALL_TIMEOUT_MS,
  callTagged,
  resolveCallable,
  taggedEqual,
} from "../../B12-need-to-code/harness/sandbox.mjs";
import { pairs, tasks } from "../tasks.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bench = resolve(here, "..");
const repo = resolve(bench, "..", "..");
const registry = join(repo, "bench", "B18-claude-code-session", ".cache", "registry.sqlite");
const require = createRequire(join(repo, "packages", "registry", "package.json"));
const Database = require("better-sqlite3");

/** The catalog's named roots: id `<pkg>/<file>#<name>`, with closure size and characters. */
export function catalogRoots(path = registry) {
  const db = new Database(path, { readonly: true });
  const rows = db
    .prepare("SELECT pkg, file, name, exported, closure_size, closure_chars FROM root_names")
    .all();
  db.close();
  return rows.map((r) => ({
    id: `${r.pkg}/${r.file}#${r.name}`,
    sourceFile: `${r.pkg.replace(/@(?=[^@]+$)/, "-")}/${r.file}`,
    name: r.name,
    exported: r.exported === 1,
    // The catalog's closure_size counts the functions the root reaches, not itself.
    closureSize: r.closure_size + 1,
    closureChars: r.closure_chars,
  }));
}

/** Whether a callable does a task: every case, then the check. */
export function passes(callable, task) {
  for (const c of task.cases) {
    const r = callTagged(callable, c.args);
    if (c.throws === true) {
      if (r.ok) return false;
    } else if (!r.ok || !taggedEqual(r.value, c.returns)) return false;
  }
  if (task.check) {
    try {
      callable.context.__checkFn = callable.fn;
      vm.runInContext(`(function(fn){${task.check}\n})(__checkFn)`, callable.context, {
        timeout: CALL_TIMEOUT_MS,
      });
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Host globals a Node or browser program has without importing anything. A library that needs
 * Buffer is still a library a Node project can use; the B12 sandbox binds none by default.
 */
export const HOST_GLOBALS = [
  "Buffer",
  "URL",
  "URLSearchParams",
  "TextEncoder",
  "TextDecoder",
  "atob",
  "btoa",
];

export const least = (xs) =>
  xs.reduce(
    (a, b) =>
      a === null ||
      b.closureSize < a.closureSize ||
      (b.closureSize === a.closureSize && b.closureChars < a.closureChars)
        ? b
        : a,
    null,
  );

async function main() {
  const argv = process.argv.slice(2);
  const out = argv.includes("--out") ? argv[argv.indexOf("--out") + 1] : null;
  const roots = catalogRoots();
  const callable = new Map();
  for (const r of roots) {
    const c = resolveCallable(r.sourceFile, r.name, {
      globals: HOST_GLOBALS,
      defaultExport: r.name === basename(r.sourceFile).replace(/\.[cm]?[jt]s$/, ""),
    });
    if (c.callable) callable.set(r.id, c);
  }
  console.log(`${roots.length} named roots, ${callable.size} callable`);
  const byTask = {};
  for (const t of tasks) {
    const passing = roots.filter((r) => callable.has(r.id) && passes(callable.get(r.id), t));
    byTask[t.id] = {
      passing: passing
        .sort((a, b) => a.closureSize - b.closureSize || a.closureChars - b.closureChars)
        .map((r) => ({ id: r.id, closureSize: r.closureSize, closureChars: r.closureChars })),
      least: least(passing),
    };
    console.log(
      `${t.side.padEnd(6)} ${t.id.padEnd(24)} ${passing.length} pass; least ${byTask[t.id].least ? `${byTask[t.id].least.id} (${byTask[t.id].least.closureSize})` : "none"}`,
    );
  }
  const rows = pairs.map((p) => {
    const floor = byTask[p.narrow.id].least;
    const ceiling = byTask[p.broad.id].least;
    // Does the broad task's module also do the narrow one (the subset holds in the library too)?
    const ceilingDoesNarrow = ceiling ? passes(callable.get(ceiling.id), p.narrow) : null;
    let supply;
    if (floor === null) supply = "no narrow root";
    else if (ceiling !== null && floor.closureSize * 2 >= ceiling.closureSize)
      supply = "nothing tighter";
    else supply = "tighter exists";
    return {
      family: p.family,
      broad: p.broad.id,
      narrow: p.narrow.id,
      floor,
      ceiling,
      ceilingDoesNarrow,
      ratio: floor && ceiling ? ceiling.closureSize / floor.closureSize : null,
      supply,
    };
  });
  for (const r of rows)
    console.log(
      `${r.family.padEnd(14)} floor ${r.floor ? `${r.floor.closureSize} ${r.floor.id}` : "none"} | ceiling ${r.ceiling ? `${r.ceiling.closureSize} ${r.ceiling.id}` : "none"} | ${r.supply}`,
    );
  if (out) writeFileSync(join(bench, out), `${JSON.stringify({ rows, tasks: byTask }, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) await main();
