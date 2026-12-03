// SPDX-License-Identifier: MIT
/**
 * Persisting a raised unit (#1652): the functions a front end raised from C, C++ or Rust, each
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
import type { Registry } from "@yakcc/registry";
import { STATIC_MODEL_TAG, STATIC_PROMPT_VERSION } from "../intent/constants.js";
import { staticExtract } from "../intent/static-extract.js";
import type { IntentCard } from "../intent/types.js";
import { validateIntentCard } from "../intent/validate-intent-card.js";
import type { NovelGlueEntry } from "../universalize/types.js";
import { persistNovelGlueAtom } from "./atom-persist.js";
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
  raisedFrom: "c" | "c++" | "rust",
  runtimeLeaves: readonly string[] = [],
): Promise<RaisedPersistResult> {
  const prepared: { atom: RaisedAtomSource; entry: NovelGlueEntry }[] = [];
  const refused: { name: string; reason: string }[] = [];
  const declared = new Map<string, string>();
  for (const atom of atoms) {
    let card: IntentCard;
    try {
      card = intentOf(atom.source);
    } catch (err) {
      refused.push({ name: atom.name, reason: `intent: ${firstLine(err)}` });
      continue;
    }
    const hash = canonicalAstHash(atom.source);
    const spec = specHash(specFromIntent(card, hash));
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
  const stored: { name: string; merkleRoot: string }[] = [];
  for (const { atom, entry } of prepared) {
    try {
      const root = await persistNovelGlueAtom(entry, registry, {
        declared,
        internalSymbols,
        raisedFrom,
        ducEvidence: atom.evidence,
      });
      if (root !== undefined) stored.push({ name: atom.name, merkleRoot: root });
    } catch (err) {
      refused.push({ name: atom.name, reason: firstLine(err) });
    }
  }
  return { stored, refused };
}

function firstLine(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const line = msg.split("\n")[0] ?? msg;
  const cut = line.indexOf(" — ");
  return (cut > 0 ? line.slice(0, cut) : line).slice(0, 160);
}
