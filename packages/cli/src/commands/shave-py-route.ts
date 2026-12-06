// SPDX-License-Identifier: Apache-2.0
//
// shave-py-route.ts — `yakcc shave <file.py>` into the registry (#1652).
//
// @decision DEC-CLI-SHAVE-PY-ROUTE-001
// @title A Python file is raised per function, and each function and helper is one atom
// @status accepted (#1652); revised: persisted whole, as a raised unit, not decomposed again
// @rationale
//   Per DEC-POLYGLOT-DECOMPOSE-AT-SUBSTRATE-001, a front end raises at the function. Each
//   top-level function of the module is raised by `raisePythonAtoms` (@yakcc/duc, #1298) to the
//   TypeScript of its atom, with its docstring as the doc comment the intent extractor reads; each
//   helper the lowering adds (`__divmod`, `__idx`, `__slice`) is an atom of its own, which the
//   function calls by name. They are persisted as a raised unit (DEC-SHAVE-RAISED-ATOMS-001):
//   whole, the calls linked to the helpers' contracts, the receiver's types check, the mutation
//   gate. The TypeScript walk decomposed the raised text into statement fragments that read the
//   function's own parameters, which the local gate admitted and a receiver refused as not closed
//   (6 of 11 graphs of a two-function module on `federation mirror`, #1652). A function the raiser
//   refuses, one whose helper is not stored, or one the persist path refuses is counted under its
//   reason; the rest are stored. This replaces @yakcc/shave-python's route, which printed the
//   raised text and stored nothing.

import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { type PyNode, pythonAst, raisePythonAtoms } from "@yakcc/duc";
import type { Logger } from "../index.js";

/** One atom to persist: its name and its TypeScript, with its doc comment. */
export interface PyAtomSource {
  readonly name: string;
  readonly source: string;
}

/**
 * Persist `atoms` as one raised unit, their calls to `linked` (already stored) linked
 * (`persistRaisedUnit(atoms, registry, "python", [], linked)`).
 */
export type PersistPyAtoms = (
  atoms: readonly PyAtomSource[],
  linked: readonly PyAtomSource[],
) => Promise<{
  readonly stored: readonly { readonly name: string; readonly merkleRoot?: string }[];
  readonly refused: readonly { readonly name: string; readonly reason: string }[];
}>;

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
  /** Helpers of the lowering the persist path refused; each refuses the functions calling it. */
  readonly helperRefusals?: readonly Refusal[];
  /**
   * The file's functions stored, each a root of the catalog (DEC-CLI-SHAVE-RAISED-ROOTS-001): a
   * raised Python function links only its lowering's helpers, never another of the file's
   * functions, so none is called by another.
   */
  readonly roots?: readonly {
    readonly name: string;
    readonly line: number;
    readonly params: readonly string[];
    readonly source: string;
    readonly merkleRoot?: string;
    readonly helpers: readonly string[];
  }[];
}

/** The top-level functions of a module, by name, with their docstrings. */
export function topLevelFunctions(
  module: PyNode,
): { name: string; doc: string | null; params: string[] }[] {
  const body = Array.isArray(module.body) ? (module.body as PyNode[]) : [];
  return body
    .filter((s) => s._t === "FunctionDef" || s._t === "AsyncFunctionDef")
    .map((s) => ({
      name: String(s.name),
      doc: docstringOf(s),
      params:
        ((s.args as PyNode | undefined)?.args as PyNode[] | undefined)?.map((a) => String(a.arg)) ??
        [],
    }));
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

/** An atom: its doc comment (a comment closer in it broken apart) above its TypeScript. */
const commented = (doc: string, ts: string): string =>
  `/** ${doc.replace(/\*\//g, "* /").trim()} */\n${ts}`;

/**
 * Raise each top-level function of a Python file (or only `only`) and persist it, with the helpers
 * it calls, with `persist`. Throws when Python cannot parse the file, or when `only` names no
 * function of it.
 */
export async function shavePythonFile(
  path: string,
  persist: PersistPyAtoms,
  only?: string,
  python = "python3",
): Promise<PyShaveReport> {
  const text = readFileSync(path, "utf8");
  const module = pythonAst(text, python);
  const lineOf = (name: string): number => {
    const at = new RegExp(`^[ \\t]*(?:async[ \\t]+)?def[ \\t]+${name}[ \\t]*\\(`, "m").exec(text);
    return at === null ? 0 : text.slice(0, at.index).split("\n").length;
  };
  let fns = topLevelFunctions(module);
  if (only !== undefined) {
    fns = fns.filter((f) => f.name === only);
    if (fns.length === 0) throw new Error(`no function ${only} in ${path}`);
  }
  const refused: Refusal[] = [];
  const raised: { atom: PyAtomSource; calls: string[] }[] = [];
  const helpers = new Map<string, PyAtomSource>();
  for (const fn of fns) {
    let atoms: ReturnType<typeof raisePythonAtoms>;
    try {
      atoms = raisePythonAtoms(module, fn.name);
    } catch (err) {
      refused.push({ name: fn.name, reason: `raise: ${reasonOf(err)}` });
      continue;
    }
    const [own, ...used] = atoms;
    if (own === undefined) continue;
    for (const h of used)
      if (!helpers.has(h.name))
        helpers.set(h.name, {
          name: h.name,
          source: commented(`${h.helper ?? h.name}.`, h.typescript),
        });
    const doc = fn.doc ?? `${fn.name}, a Python function of ${basename(path)}.`;
    raised.push({
      atom: { name: own.name, source: commented(doc, own.typescript) },
      calls: used.map((h) => h.name),
    });
  }
  // The helpers first, so each function links to the ones stored and is refused if one is not.
  const kept = new Map<string, PyAtomSource>();
  const helperRefusals: Refusal[] = [];
  if (helpers.size > 0) {
    const r = await persist([...helpers.values()], []);
    for (const s of r.stored) {
      const h = helpers.get(s.name);
      if (h !== undefined) kept.set(s.name, h);
    }
    helperRefusals.push(...r.refused.map((x) => ({ ...x, name: `${x.name} (a helper)` })));
  }
  const ready: PyAtomSource[] = [];
  for (const { atom, calls } of raised) {
    const missing = calls.find((c) => !kept.has(c));
    if (missing === undefined) ready.push(atom);
    else refused.push({ name: atom.name, reason: `calls ${missing}, which is not stored` });
  }
  let shaved = 0;
  const roots: NonNullable<PyShaveReport["roots"]>[number][] = [];
  if (ready.length > 0) {
    const r = await persist(ready, [...kept.values()]);
    shaved = r.stored.length;
    refused.push(...r.refused);
    for (const st of r.stored) {
      const fn = fns.find((f) => f.name === st.name);
      const atom = ready.find((a) => a.name === st.name);
      if (fn === undefined || atom === undefined) continue;
      roots.push({
        name: st.name,
        line: lineOf(st.name),
        params: fn.params,
        source: atom.source,
        ...(st.merkleRoot !== undefined ? { merkleRoot: st.merkleRoot } : {}),
        helpers: raised.find((x) => x.atom.name === st.name)?.calls ?? [],
      });
    }
  }
  return { seen: fns.length, shaved, refused, helperRefusals, roots };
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
  const all = [...report.refused, ...(report.helperRefusals ?? [])];
  if (all.length === 0) return;
  const byReason = new Map<string, string[]>();
  for (const r of all) byReason.set(r.reason, [...(byReason.get(r.reason) ?? []), r.name]);
  logger.log("  refused:");
  for (const [reason, names] of [...byReason].sort((a, b) => b[1].length - a[1].length))
    logger.log(`    ${names.length} × ${reason}: ${names.join(", ")}`);
}
