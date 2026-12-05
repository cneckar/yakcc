// SPDX-License-Identifier: Apache-2.0
//
// @decision DEC-SHAVE-PLATFORM-OF-001 (#1770)
// @title A shaved contract declares the effects its graph has, and its implementation the base set
//   its graph needs
// @status accepted (#1770, with format version 4)
// @rationale
//   A receiver checks an implementation against a base set (closure, check 5) and against its
//   contract's effects (capabilities, check 6), DEC-DUC-TRUST-MODEL-001. The shave stored neither:
//   every implementation's base set was null, sent as ECMAScript's, and every contract's effects
//   were empty. A Node module statement that reads `process` or calls `console` was refused on a
//   mirror (semver: 4 of 43 catalog roots emitted). The shave now derives both from the graph:
//   the smallest base set whose platform names the graph reads (`closingBaseSet`), and the effects
//   that base set's labels give those names (`effectsOf`). They describe what the code does, so a
//   receiver checks the code against them rather than trusting a declaration. The effects are part of
//   the contract, so a contract whose code uses a capability has a new hash. Every path that
//   derives a contract from source passes the source (`specFromIntent`'s third argument), so a link to
//   an atom names the contract the atom is stored under.

import { BASE_SETS, type BaseSet, closingBaseSet, effectsOf, liftAtom } from "@yakcc/duc";

/** A source's platform: the base set it closes on, and the effects its contract declares. */
export interface SourcePlatform {
  /** The smallest base set the graph closes on, or null when none has every name it reads. */
  readonly baseSet: { readonly target: string; readonly version: number } | null;
  readonly effects: readonly string[];
}

const NONE: SourcePlatform = { baseSet: null, effects: [] };
const memo = new Map<string, SourcePlatform>();

/**
 * The platform of an atom's source (DEC-SHAVE-PLATFORM-OF-001). A source the lifter refuses has
 * none: no base set and no effects, as before.
 *
 * When no base set has every name the graph reads, the effects are those of every base set: the
 * contract declares what the code may do on any of them.
 */
export function platformOf(source: string): SourcePlatform {
  const known = memo.get(source);
  if (known !== undefined) return known;
  let out = NONE;
  try {
    const graph = liftAtom(source);
    const base: BaseSet | undefined = closingBaseSet(graph);
    if (base !== undefined)
      out = {
        baseSet: { target: base.target, version: base.version },
        effects: effectsOf(graph, base),
      };
    else {
      out = {
        baseSet: null,
        effects: [...new Set(BASE_SETS.flatMap((b) => effectsOf(graph, b)))].sort(),
      };
    }
  } catch {
    out = NONE;
  }
  if (memo.size >= 512) memo.delete(memo.keys().next().value as string);
  memo.set(source, out);
  return out;
}
