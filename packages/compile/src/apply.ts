// SPDX-License-Identifier: Apache-2.0
/**
 * Taking improvements (#1694 phase 2, docs/IMPROVEMENTS.md "Seeing and taking improvements"): what a
 * project's build would change to, under a policy, as substitutions for its manifest.
 *
 * @decision DEC-IMPROVEMENTS-001 (apply)
 * title: a project takes an improvement as a substitution of blocks in its manifest; nothing is
 *   rewritten and no graph is stored
 * status: decided (#1694, phase 2 first slice)
 * rationale:
 *   A project's references pin blocks, and each pins an import path its source uses. Taking a fix of
 *   a block the project references, or of one deep in what a reference composes, writes one
 *   `{ improves, by, improvement }` into `.yakcc/manifest.json`; `yakcc build` builds `by` wherever
 *   it would build `improves`. The reference keeps its root and alias (both still name what the
 *   project chose; the substitution says what it took since), so no source changes. The derived
 *   root of the project is lazy (IMPROVEMENTS.md open question 4): computed by the build, never
 *   stored. The policy is the design's default: `fix` and `attestation` at `checked` or better;
 *   `performance` and the others only when asked (`--only`). A refuted improvement is never taken.
 *   Among several for one block the best status wins, then the oldest. An improvement whose root
 *   has no block (a definition shaved only as a graph root) cannot be built by the block assembler,
 *   and is skipped with that reason.
 */
import type { BlockMerkleRoot } from "@yakcc/contracts";
import type {
  ImprovementKind,
  ImprovementRecord,
  ImprovementStatus,
  Registry,
} from "@yakcc/registry";
import { assemble } from "./assemble.js";
import type { GraphRootRef } from "./emit-root.js";
import { improvementsIn } from "./findings.js";
import { type ProjectManifest, type Substitution, substitutionMap } from "./project-manifest.js";

export interface ApplyPolicy {
  readonly kinds: readonly ImprovementKind[];
  readonly minStatus: ImprovementStatus;
}

/** The design's default policy: fixes and attestations, checked or better. */
export const DEFAULT_APPLY_POLICY: ApplyPolicy = {
  kinds: ["fix", "attestation"],
  minStatus: "checked",
};

const RANK: Record<ImprovementStatus, number> = { refuted: -1, claimed: 0, checked: 1, proved: 2 };

export interface ApplyPlan {
  /** The manifest's substitutions with what this plan takes added. */
  readonly substitutions: readonly Substitution[];
  /** What this plan adds. */
  readonly taken: readonly (Substitution & { readonly record: ImprovementRecord })[];
  /** Improvements of blocks the build reaches that the policy allows but cannot be taken. */
  readonly skipped: readonly { readonly improvement: string; readonly why: string }[];
}

/** The block an improvement's root can be built from: one stored with an implementation of it. */
async function blockOf(
  registry: Pick<Registry, "findDucImplementationsByRoot" | "getBlock">,
  graphRoot: string,
): Promise<BlockMerkleRoot | undefined> {
  for (const impl of await registry.findDucImplementationsByRoot(graphRoot)) {
    const block = impl.blockMerkleRoot as BlockMerkleRoot | null | undefined;
    if (block !== null && block !== undefined && (await registry.getBlock(block)) !== null)
      return block;
  }
  return undefined;
}

/**
 * The improvements a project would take under `policy`: for each block its build reaches (with the
 * substitutions it already took), the best improvement the policy allows, as a substitution. Run
 * until nothing more is taken, so a fix of a fix is followed (bounded by the blocks reached).
 */
export async function planApply(
  registry: Registry,
  manifest: ProjectManifest,
  policy: ApplyPolicy = DEFAULT_APPLY_POLICY,
  options: { readonly knownMerkleRoots?: Iterable<BlockMerkleRoot> } = {},
): Promise<ApplyPlan> {
  const substitutions: Substitution[] = [...(manifest.substitutions ?? [])];
  const taken: (Substitution & { record: ImprovementRecord })[] = [];
  const skipped = new Map<string, string>();
  const known = options.knownMerkleRoots !== undefined ? [...options.knownMerkleRoots] : undefined;
  for (let round = 0; round < 16; round++) {
    const map = substitutionMap({ ...manifest, substitutions });
    const reached = new Set<BlockMerkleRoot>();
    for (const ref of manifest.references) {
      const artifact = await assemble(ref.root, registry, undefined, {
        ...(known !== undefined ? { knownMerkleRoots: known } : {}),
        substitutions: map,
      });
      for (const e of artifact.manifest.entries) reached.add(e.blockMerkleRoot);
    }
    let added = false;
    for (const block of reached) {
      if (substitutions.some((s) => s.improves === block)) continue;
      const graphRoot = (await registry.getBlock(block))?.graphRoot;
      if (graphRoot === null || graphRoot === undefined) continue;
      const allowed = ((await registry.listImprovementsOf?.(graphRoot)) ?? [])
        .filter(
          (r) =>
            r.status !== "refuted" &&
            RANK[r.status] >= RANK[policy.minStatus] &&
            r.kinds.some((k) => policy.kinds.includes(k)),
        )
        .sort((a, b) => RANK[b.status] - RANK[a.status] || (a.createdAt ?? 0) - (b.createdAt ?? 0));
      for (const record of allowed) {
        const by = await blockOf(registry, record.by);
        if (by === undefined) {
          skipped.set(record.id, `its root ${record.by.slice(0, 12)} has no block to build from`);
          continue;
        }
        if (by === block) continue;
        const sub = { improves: block, by, improvement: record.id };
        substitutions.push(sub);
        taken.push({ ...sub, record });
        skipped.delete(record.id);
        added = true;
        break;
      }
    }
    if (!added) break;
  }
  return {
    substitutions,
    taken,
    skipped: [...skipped].map(([improvement, why]) => ({ improvement, why })),
  };
}

/**
 * The improvements a root's closure would take under `policy`, as graph substitutions for
 * `collectClosure` (`yakcc emit --improved`, `yakcc audit --improved`): for each atom of the closure
 * (the root's own included), the best the policy allows, with the record. One that leads to another
 * that is improved in turn is followed (a fix of a fix), as the manifest's are.
 */
export async function graphSubstitutions(
  registry: Registry,
  roots: readonly GraphRootRef[],
  policy: ApplyPolicy = DEFAULT_APPLY_POLICY,
): Promise<{ map: Map<string, string>; taken: ImprovementRecord[] }> {
  const map = new Map<string, string>();
  const taken: ImprovementRecord[] = [];
  const pick = (records: readonly ImprovementRecord[]): ImprovementRecord | undefined =>
    records
      .filter(
        (r) =>
          r.status !== "refuted" &&
          RANK[r.status] >= RANK[policy.minStatus] &&
          r.kinds.some((k) => policy.kinds.includes(k)),
      )
      .sort(
        (a, b) => RANK[b.status] - RANK[a.status] || (a.createdAt ?? 0) - (b.createdAt ?? 0),
      )[0];
  for (const root of roots)
    for (const hit of (await improvementsIn(registry, root)).hits) {
      if (map.has(hit.atom.graphRoot)) continue;
      const best = pick(hit.improvements);
      if (best === undefined) continue;
      map.set(hit.atom.graphRoot, best.by);
      taken.push(best);
    }
  // Followed to the end, bounded: a fix of a fix.
  for (const [from] of map) {
    let to = map.get(from) as string;
    const seen = new Set([from]);
    for (let i = 0; i < 16; i++) {
      if (seen.has(to)) break;
      seen.add(to);
      const next = pick((await registry.listImprovementsOf?.(to)) ?? []);
      if (next === undefined) break;
      taken.push(next);
      to = next.by;
    }
    map.set(from, to);
  }
  return { map, taken };
}
