// SPDX-License-Identifier: MIT
/**
 * A root's own graph (#1657): a named definition lifted whole, under a contract of its own, with its
 * calls to the package's other named definitions linked to their contracts.
 *
 * @decision DEC-SHAVE-ROOT-GRAPHS-001
 * @title A root is stored as one implementation: its whole definition's graph, linked to its closure
 * @status accepted (#1657)
 * @rationale
 *   Shave decomposes a large definition (csv-parse's `parse`, `Parser`, `transform`) into many
 *   atoms, so no stored graph is the definition itself, and the catalog has nothing to hand a
 *   reader who picked it. A root therefore gets one more implementation: the definition lifted
 *   whole. Its contract is derived as an atom's is, offline: the static intent extraction over the
 *   definition's text (its JSDoc and signature) and `specFromIntent`. A free name the definition
 *   calls that is another named definition of the package (its `callees`) is linked to that
 *   definition's contract (#1279), so the root's graph and the roots it calls form its closure by
 *   links, and emitting it is following them. A definition the lifter refuses keeps the graph root
 *   of the atom covering it, if any. The atoms stay as they are: a root is an addition, not a
 *   replacement, and changes no atom's or block's identity.
 */
import { canonicalAstHash, canonicalize, specHash } from "@yakcc/contracts";
import type { DucImplementationRow } from "@yakcc/registry";
import { STATIC_MODEL_TAG, STATIC_PROMPT_VERSION } from "../intent/constants.js";
import { staticExtract } from "../intent/static-extract.js";
import { validateIntentCard } from "../intent/validate-intent-card.js";
import { ducImplementationOf } from "../persist/atom-persist.js";
import { specFromIntent } from "../persist/spec-from-intent.js";
import type { RootName } from "./root-names.js";

/** A named definition, and its source text. */
export interface NamedSource {
  readonly name: RootName;
  readonly source: string;
}

/** A root's implementation, by the definition it is for (`file#name`). */
export interface RootImplementation {
  readonly id: string;
  readonly row: DucImplementationRow;
}

function contractOf(source: string) {
  const card = validateIntentCard(
    staticExtract(source, {
      sourceHash: canonicalAstHash(source),
      modelVersion: STATIC_MODEL_TAG,
      promptVersion: STATIC_PROMPT_VERSION,
      extractedAt: "1970-01-01T00:00:00.000Z",
    }),
  );
  return specFromIntent(card, canonicalAstHash(source));
}

/**
 * Each named definition's whole graph, under its own contract, linked to the contracts of the
 * named definitions it calls. Definitions the lifter, or the intent extraction, refuses are left out.
 */
export function rootImplementations(defs: readonly NamedSource[]): RootImplementation[] {
  const contracts = new Map<string, ReturnType<typeof contractOf>>();
  for (const d of defs) {
    try {
      contracts.set(d.name.id, contractOf(d.source));
    } catch {
      // No contract: neither a root of its own nor a link target.
    }
  }
  // A callee is linked by name: the definition of that name in the same file, else the only one.
  const byName = new Map<string, string[]>();
  for (const d of defs) byName.set(d.name.name, [...(byName.get(d.name.name) ?? []), d.name.id]);
  const out: RootImplementation[] = [];
  for (const d of defs) {
    const spec = contracts.get(d.name.id);
    if (spec === undefined) continue;
    const declared = new Map<string, string>();
    for (const callee of d.name.callees) {
      const ids = byName.get(callee) ?? [];
      const id =
        ids.find((i) => i.startsWith(`${d.name.file}#`)) ?? (ids.length === 1 ? ids[0] : undefined);
      const target = id !== undefined ? contracts.get(id) : undefined;
      if (target !== undefined) declared.set(callee, specHash(target));
    }
    const hash = specHash(spec);
    const row = ducImplementationOf(d.source, hash, null, spec, undefined, [], declared);
    if (row === undefined) continue;
    out.push({
      id: d.name.id,
      row: {
        ...row,
        specCanonicalBytes: canonicalize(spec as unknown as Parameters<typeof canonicalize>[0]),
      },
    });
  }
  return out;
}
