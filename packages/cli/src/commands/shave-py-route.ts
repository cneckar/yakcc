// SPDX-License-Identifier: MIT
//
// shave-py-route.ts — `yakcc shave <file.py>` into the registry (#1652).
//
// @decision DEC-CLI-SHAVE-PY-ROUTE-001
// @title A Python file is raised per function, then shaved by the TypeScript pipeline
// @status accepted (#1652)
// @rationale
//   Per DEC-POLYGLOT-DECOMPOSE-AT-SUBSTRATE-001, a front end raises and shave decomposes. Each
//   top-level function of the module is raised by `raisePythonFunction` (@yakcc/duc, #1298) to the
//   TypeScript the lifter reads, with its docstring as the doc comment the intent extractor reads,
//   and shaved through the same pipeline and registry view as a TypeScript file: decompose,
//   slice, gates, storeBlock, storeDucImplementation. A function the raiser refuses, or one the
//   pipeline rejects, is counted under its reason; the rest are stored. This replaces
//   @yakcc/shave-python's route, which printed the raised text and stored nothing.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { type PyNode, pythonAst, raisePythonFunction } from "@yakcc/duc";
import type { Logger } from "../index.js";

/** What one shaved file returned: the roots of its atoms (stored or matched). */
export interface ShavedFile {
  readonly atoms: readonly { readonly merkleRoot?: string | undefined }[];
}

/** One function the route did not store, and why. */
export interface Refusal {
  readonly name: string;
  readonly reason: string;
}

/** The counts a Python shave reports. */
export interface PyShaveReport {
  readonly seen: number;
  readonly shaved: number;
  readonly refused: readonly Refusal[];
}

/** The top-level functions of a module, by name, with their docstrings. */
export function topLevelFunctions(module: PyNode): { name: string; doc: string | null }[] {
  const body = Array.isArray(module.body) ? (module.body as PyNode[]) : [];
  return body
    .filter((s) => s._t === "FunctionDef" || s._t === "AsyncFunctionDef")
    .map((s) => ({ name: String(s.name), doc: docstringOf(s) }));
}

function docstringOf(fn: PyNode): string | null {
  const first = (Array.isArray(fn.body) ? (fn.body as PyNode[]) : [])[0];
  if (first?._t !== "Expr") return null;
  const value = first.value as PyNode | undefined;
  return value?._t === "Constant" && typeof value.value === "string" ? value.value : null;
}

/** A refusal's reason, short: its first line, without the raiser's class prefix. */
function reasonOf(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return (msg.split("\n")[0] ?? msg).slice(0, 160);
}

/**
 * Raise each top-level function of a Python file (or only `only`) and shave it with `shaveTs`.
 * Throws when Python cannot parse the file, or when `only` names no function of it.
 */
export async function shavePythonFile(
  path: string,
  shaveTs: (tsPath: string) => Promise<ShavedFile>,
  only?: string,
  python = "python3",
): Promise<PyShaveReport> {
  const module = pythonAst(readFileSync(path, "utf8"), python);
  let fns = topLevelFunctions(module);
  if (only !== undefined) {
    fns = fns.filter((f) => f.name === only);
    if (fns.length === 0) throw new Error(`no function ${only} in ${path}`);
  }
  const dir = mkdtempSync(join(tmpdir(), "yakcc-shave-py-"));
  const refused: Refusal[] = [];
  let shaved = 0;
  try {
    for (const fn of fns) {
      let ts: string;
      try {
        ts = raisePythonFunction(module, fn.name, { named: true });
      } catch (err) {
        refused.push({ name: fn.name, reason: `raise: ${reasonOf(err)}` });
        continue;
      }
      const doc = (fn.doc ?? `${fn.name}, a Python function of ${basename(path)}.`)
        .replace(/\*\//g, "* /")
        .trim();
      const file = join(dir, `${fn.name}.ts`);
      writeFileSync(file, `/** ${doc} */\n${ts}`);
      try {
        await shaveTs(file);
        shaved++;
      } catch (err) {
        refused.push({ name: fn.name, reason: `shave: ${reasonOf(err)}` });
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return { seen: fns.length, shaved, refused };
}

/** Print a Python shave's report: functions seen, shaved, stored, present, refused by reason. */
export function logPyReport(
  path: string,
  report: PyShaveReport,
  counts: { readonly stored: number; readonly present: number },
  logger: Logger,
): void {
  logger.log(`Shaved ${path} (Python):`);
  logger.log(
    `  functions: ${report.seen} seen, ${report.shaved} shaved, ${report.refused.length} refused`,
  );
  logger.log(`  stored: ${counts.stored} new, ${counts.present} already present`);
  if (report.refused.length === 0) return;
  const byReason = new Map<string, string[]>();
  for (const r of report.refused)
    byReason.set(r.reason, [...(byReason.get(r.reason) ?? []), r.name]);
  logger.log("  refused:");
  for (const [reason, names] of [...byReason].sort((a, b) => b[1].length - a[1].length))
    logger.log(`    ${names.length} × ${reason}: ${names.join(", ")}`);
}
