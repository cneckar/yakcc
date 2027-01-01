// SPDX-License-Identifier: Apache-2.0
/**
 * Equivalence and near links carried over a re-shave (#2882; the steward's ruling of 12-31 10:25 on
 * #1667): when a shave replaces a root with a new graph, each link on the old root is run again, on
 * the inputs it records, between the new root and the link's other end (that end's successor, if it
 * was replaced too), and judged by the rules `yakcc_check_duplicates` records a link by
 * (compareRuns, verdict). It is stored on the new root only where it still holds, as `equivalent` or
 * `near`; nothing is copied unchecked, and the link on the old root stays where it is.
 */
import {
  type GraphRootRef,
  closureTypeScript,
  collectClosure,
  resolveGraphRoot,
} from "@yakcc/compile";
import type { EquivalenceLink, Registry } from "@yakcc/registry";
import { type Loaded, callMany, compareRuns, loadFunction, verdict } from "./behavior.js";
import { OBSERVED_BY } from "./tools/check-duplicates.js";

/** Who observed a carried link: check_duplicates' rules, run again by the shave. */
export const CARRIED_BY = `${OBSERVED_BY} (carried over a re-shave)`;

/** A link on a replaced root, carried to its successor, or why it was not. */
export type CarriedLink =
  | {
      readonly from: readonly [string, string];
      readonly to: readonly [string, string];
      readonly verdict: "equivalent" | "near";
      readonly agreed: number;
      readonly ran: number;
    }
  | { readonly from: readonly [string, string]; readonly dropped: string };

type LinkRegistry = Pick<
  Registry,
  "enumerateDucSpecs" | "listDucImplementations" | "getDucContract" | "getDucImplementation"
> &
  Partial<
    Pick<
      Registry,
      "listEquivalents" | "storeEquivalence" | "successorsOf" | "findDucImplementationsByRoot"
    >
  >;

/**
 * Carry the links on the roots `superseded` names (old root to new) to their new roots. Each is
 * run again and stored only where check_duplicates' rules still call it equivalent or near.
 */
export async function carryLinks(
  registry: LinkRegistry,
  superseded: readonly { readonly oldRoot: string; readonly newRoot: string }[],
): Promise<readonly CarriedLink[]> {
  if (!registry.listEquivalents || !registry.storeEquivalence) return [];
  const replaced = superseded.filter((s) => s.oldRoot !== s.newRoot);
  if (replaced.length === 0) return [];
  const out: CarriedLink[] = [];
  const loaded = new Map<string, Loaded | string>();
  const load = async (root: string): Promise<Loaded | string> => {
    const have = loaded.get(root);
    if (have !== undefined) return have;
    let made: Loaded | string;
    try {
      const { code, name } = closureTypeScript(
        await collectClosure(registry as never, [await refOf(registry, root)]),
      );
      made = loadFunction(code, name, { ownRequire: true });
    } catch (e) {
      made = String((e as Error)?.message ?? e).split("\n")[0] as string;
    }
    loaded.set(root, made);
    return made;
  };
  const done = new Set<string>();
  for (const { oldRoot } of replaced) {
    for (const link of await registry.listEquivalents(oldRoot)) {
      const from = [link.a, link.b] as const;
      const key = `${link.a}:${link.b}`;
      if (done.has(key)) continue;
      done.add(key);
      // Each end as it is now: its successor where a shave replaced it, else itself.
      const later = (await registry.successorsOf?.([link.a, link.b])) ?? new Map<string, string>();
      const a = later.get(link.a) ?? link.a;
      const b = later.get(link.b) ?? link.b;
      if (a === link.a && b === link.b) continue;
      if (a === b) {
        out.push({ from, dropped: "both ends are now the same root" });
        continue;
      }
      const inputs = link.inputs.filter((i): i is unknown[] => Array.isArray(i));
      if (inputs.length === 0) {
        out.push({ from, dropped: "it records no inputs to run again" });
        continue;
      }
      const [fa, fb] = [await load(a), await load(b)];
      if (typeof fa === "string" || typeof fb === "string") {
        out.push({
          from,
          dropped: `${typeof fa === "string" ? a.slice(0, 12) : b.slice(0, 12)} does not load: ${typeof fa === "string" ? fa : fb}`,
        });
        continue;
      }
      const c = compareRuns(inputs, callMany(fa, inputs), callMany(fb, inputs));
      const v = c.comparable === 0 ? "inconclusive" : verdict(c);
      if (v !== "equivalent" && v !== "near") {
        out.push({
          from,
          dropped: `run again on its ${inputs.length} inputs it is ${v} (${c.agree} of ${c.comparable} agree)`,
        });
        continue;
      }
      const carried: EquivalenceLink = {
        a,
        b,
        verdict: v,
        agreed: c.agree,
        ran: c.comparable,
        inputs,
        counterexamples: c.counterexamples.map((x) => ({ input: x.args, a: x.new, b: x.stored })),
        observedBy: CARRIED_BY,
      };
      await registry.storeEquivalence(carried);
      out.push({ from, to: [a, b], verdict: v, agreed: c.agree, ran: c.comparable });
    }
  }
  return out;
}

/**
 * The implementation a graph root names: its one contract where the registry's index by root has
 * one, else as `yakcc emit <root>` resolves it (the contract stating the most conditions).
 */
async function refOf(registry: LinkRegistry, root: string): Promise<GraphRootRef> {
  const specs = new Set(
    ((await registry.findDucImplementationsByRoot?.(root)) ?? []).map((r) => r.specHash),
  );
  if (specs.size === 1) return { specHash: [...specs][0] as string, graphRoot: root };
  return resolveGraphRoot(registry as never, root);
}
