// SPDX-License-Identifier: Apache-2.0
/**
 * Persisting a raised unit (#1652): the functions a front end raised from C, C++, Rust or Python, each
 * stored as one atom, whole, with its calls to the unit's other functions linked to their contracts.
 *
 * @decision DEC-SHAVE-RAISED-ATOMS-001
 * @title A raised function is one atom: stored whole, linked to the unit, with the front end's evidence
 * @status accepted (#1652)
 * @rationale
 *   A front end (`raise`, @yakcc/duc) already gives each function of a C, C++ or Rust unit as the
 *   TypeScript of one atom (DEC-POLYGLOT-DECOMPOSE-AT-SUBSTRATE-001: the front end raises at the
 *   function, the substrate's unit). Decomposing that text again would split a C function into
 *   statement fragments (`let sum2 = 0n;`), so each function is persisted as it is, through the
 *   same persist path as a TypeScript atom: intent from its doc comment and signature, its
 *   contract, the DUC conservation gate, storeBlock keyed on its graph, storeDucImplementation.
 *   The unit is one plan: a call to another function of the unit links to that function's contract
 *   (#1279). The C memory model's leaves (`__ykLoad32`, …) and the unit's own names are internal
 *   symbols for the conservation gate.
 *
 *   Evidence: the raise is checked against the natively compiled original by the front end
 *   (lane:c's differential vectors, #1652 item 4), not by a property-test corpus a person wrote.
 *   The generic mutation gate runs a mutant alone in a VM and cannot run an atom that calls the
 *   runtime, so for a raised atom it is skipped and its derivation says so
 *   (`{"derivation":"tool","raisedFrom":…,"mutationGate":"skipped"}`). The front end's differential
 *   vectors, when it has them (a scalar signature), are stored on the implementation as its
 *   conformance evidence (trust level `conforming`); a function that does not reproduce them is not
 *   stored; one the front end gives no vectors (pointers, records) has no trust level recorded.
 */
import { canonicalAstHash, specHash } from "@yakcc/contracts";
import { liftAtom, linkReferences } from "@yakcc/duc";
import type { Registry } from "@yakcc/registry";
import { STATIC_MODEL_TAG, STATIC_PROMPT_VERSION } from "../intent/constants.js";
import { staticExtract } from "../intent/static-extract.js";
import type { IntentCard } from "../intent/types.js";
import { validateIntentCard } from "../intent/validate-intent-card.js";
import type { NovelGlueEntry } from "../universalize/types.js";
import { type PreparedAtom, prepareNovelGlueAtom } from "./atom-persist.js";
import { atomDefinedNames } from "./duc-gate.js";
import { specFromIntent } from "./spec-from-intent.js";

/** One raised function: its name and the TypeScript of its atom, named after it. */
export interface RaisedAtomSource {
  readonly name: string;
  /** `export function <name>(…) {…}`, with its doc comment. */
  readonly source: string;
  /** The front end's evidence for it: the vectors it reproduces, and the trust they earn. */
  readonly evidence?: { readonly evidence: string; readonly trustLevel: "claimed" | "conforming" };
}

/** What persisting a raised unit stored and refused. */
export interface RaisedPersistResult {
  readonly stored: readonly { readonly name: string; readonly merkleRoot: string }[];
  readonly refused: readonly { readonly name: string; readonly reason: string }[];
}

function intentOf(source: string): IntentCard {
  return validateIntentCard(
    staticExtract(source, {
      sourceHash: canonicalAstHash(source),
      modelVersion: STATIC_MODEL_TAG,
      promptVersion: STATIC_PROMPT_VERSION,
      extractedAt: "1970-01-01T00:00:00.000Z",
    }),
  );
}

/**
 * Persist each function of a raised unit as one atom (DEC-SHAVE-RAISED-ATOMS-001). A function whose
 * intent, gate or store fails is refused with the reason; the rest go on.
 */
export async function persistRaisedUnit(
  atoms: readonly RaisedAtomSource[],
  registry: Registry,
  raisedFrom: "c" | "c++" | "rust" | "python",
  runtimeLeaves: readonly string[] = [],
  /** Atoms already stored that these call: their calls are linked, and they are not stored again. */
  linked: readonly RaisedAtomSource[] = [],
): Promise<RaisedPersistResult> {
  const prepared: { atom: RaisedAtomSource; entry: NovelGlueEntry }[] = [];
  const refused: { name: string; reason: string }[] = [];
  const declared = new Map<string, string>();
  for (const atom of linked) {
    const spec = specHash(
      specFromIntent(intentOf(atom.source), canonicalAstHash(atom.source), atom.source),
    );
    for (const n of atomDefinedNames(atom.source)) if (!declared.has(n)) declared.set(n, spec);
  }
  for (const atom of atoms) {
    let card: IntentCard;
    try {
      card = intentOf(atom.source);
    } catch (err) {
      refused.push({ name: atom.name, reason: `intent: ${firstLine(err)}` });
      continue;
    }
    const hash = canonicalAstHash(atom.source);
    const spec = specHash(specFromIntent(card, hash, atom.source));
    for (const n of atomDefinedNames(atom.source)) if (!declared.has(n)) declared.set(n, spec);
    prepared.push({
      atom,
      entry: {
        kind: "novel-glue",
        sourceRange: { start: 0, end: atom.source.length },
        source: atom.source,
        canonicalAstHash: hash,
        intentCard: card,
      } as NovelGlueEntry,
    });
  }
  const internalSymbols = new Set([...declared.keys(), ...runtimeLeaves]);
  // A function whose callee is refused cannot link that call: it is refused too, with the reason,
  // rather than stored with a link to an atom no registry holds. Callees go first.
  const own = new Set(prepared.map((p) => p.atom.name));
  const calls = new Map(prepared.map((p) => [p.atom.name, callsOf(p.atom, own)]));
  const unstored = new Set<string>();
  const stored: { name: string; merkleRoot: string }[] = [];
  // Each atom is prepared a few ahead of the one being stored (#1652): its lifting and canonicalizing
  // run while the graphs before it compress on the thread pool. The stores stay in this order, so the
  // rows are the same; an atom whose callee was refused is refused here, whatever its preparing gave.
  const order = calleesFirst(prepared, calls);
  const options = { declared, internalSymbols, raisedFrom };
  const preparing = new Map<number, Promise<PreparedAtom | undefined>>();
  const prepare = (i: number): void => {
    const item = order[i];
    if (item === undefined || preparing.has(i)) return;
    // Known now to be refused: no work to do for it.
    if ([...(calls.get(item.atom.name) ?? [])].some((c) => unstored.has(c))) return;
    const p = prepareNovelGlueAtom(item.entry, registry, {
      ...options,
      ducEvidence: item.atom.evidence,
    });
    p.catch(() => {}); // awaited below in its turn; not left unhandled meanwhile
    preparing.set(i, p);
  };
  // The largest first, whatever its place (#1652): a unit's dispatcher calls the rest, so it comes
  // last, and its graph compresses for longer than the rest take together (llhttp's: 58 MB, 114 s).
  // Its preparing needs no callee stored, only their contracts, which are known now.
  let largest = 0;
  for (const [i, p] of order.entries())
    if (p.atom.source.length > (order[largest]?.atom.source.length ?? 0)) largest = i;
  prepare(largest);
  for (const [i, { atom, entry }] of order.entries()) {
    for (let j = i; j <= i + PREPARE_AHEAD; j++) prepare(j);
    const ready = preparing.get(i);
    preparing.delete(i);
    const missing = [...(calls.get(atom.name) ?? [])].find((c) => unstored.has(c));
    if (missing !== undefined) {
      unstored.add(atom.name);
      refused.push({ name: atom.name, reason: `calls ${missing}, which is not stored` });
      continue;
    }
    try {
      const atomReady =
        ready ?? prepareNovelGlueAtom(entry, registry, { ...options, ducEvidence: atom.evidence });
      const root = await (await atomReady)?.commit();
      if (root !== undefined) stored.push({ name: atom.name, merkleRoot: root });
      else unstored.add(atom.name);
    } catch (err) {
      // A model that cannot be loaded refuses no atom: it stops the shave, said as what it is
      // (#1667, 12-23: an outage at huggingface.co read as "958 refused").
      if (modelUnavailable(err)) throw err;
      unstored.add(atom.name);
      refused.push({ name: atom.name, reason: firstLine(err) });
    }
  }
  return { stored, refused };
}

/** Whether `err`, or an error it was caused by, is @yakcc/contracts' EmbeddingModelUnavailableError. */
function modelUnavailable(err: unknown): boolean {
  for (let e: unknown = err; e instanceof Error; e = e.cause)
    if (e.name === "EmbeddingModelUnavailableError") return true;
  return false;
}

/** How many atoms are prepared beyond the one being stored: the thread pool's four compress their graphs. */
const PREPARE_AHEAD = 4;

/** The unit's functions an atom calls (its free names that are theirs), but itself. */
function callsOf(atom: RaisedAtomSource, own: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  try {
    linkReferences(liftAtom(atom.source), (label) => {
      if (label.reason === "free-identifier" && own.has(label.symbol) && label.symbol !== atom.name)
        out.add(label.symbol);
      return undefined;
    });
  } catch {
    // An atom the lifter refuses is refused by the persist path, with its reason.
  }
  return out;
}

/** The atoms, each after the ones it calls (a cycle in the order given). */
function calleesFirst<T extends { atom: RaisedAtomSource }>(
  prepared: readonly T[],
  calls: ReadonlyMap<string, ReadonlySet<string>>,
): T[] {
  const byName = new Map(prepared.map((p) => [p.atom.name, p]));
  const out: T[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (p: T): void => {
    if (state.has(p.atom.name)) return;
    state.set(p.atom.name, "visiting");
    for (const c of calls.get(p.atom.name) ?? []) {
      const q = byName.get(c);
      if (q !== undefined) visit(q);
    }
    state.set(p.atom.name, "done");
    out.push(p);
  };
  for (const p of prepared) visit(p);
  return out;
}

function firstLine(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const line = msg.split("\n")[0] ?? msg;
  const cut = line.indexOf(" — ");
  return (cut > 0 ? line.slice(0, cut) : line).slice(0, 160);
}
