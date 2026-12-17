// SPDX-License-Identifier: Apache-2.0
/**
 * `yakcc improve [<root>...]` (#1694, docs/IMPROVEMENTS.md "Seeing and taking improvements"): what a
 * project could take. For each root a project uses (the atoms `.yakcc/manifest.json` references),
 * or each root given, the improvements registered for it: the replacing root, the kind, the claim,
 * and how much to believe it. Listing only; applying (`--apply`) is phase 2.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  DEFAULT_APPLY_POLICY,
  type ProjectManifest,
  improvementsIn,
  parseProjectManifest,
  planApply,
  resolveGraphRoot,
  serializeProjectManifest,
} from "@yakcc/compile";
import {
  type BlockMerkleRoot,
  type ImprovementKind,
  type ImprovementRecord,
  type ImprovementStatus,
  type RegistryOptions,
  openRegistry,
} from "@yakcc/registry";
import { seedRegistry } from "@yakcc/seeds";
import type { Logger } from "../index.js";
import { DEFAULT_REGISTRY_PATH } from "./registry-init.js";

const PROJECT_MANIFEST_NAME = ".yakcc/manifest.json";

const USAGE = `yakcc improve [<root>...] [--registry <p>] [--json]
yakcc improve --apply [--only <kind,...>] [--min-status <status>] [--registry <p>] [--json]

What the project could take: for each root .yakcc/manifest.json references (or each root given,
a block or graph root, a prefix of one, or file#name), the improvements registered for it and for
every atom in its closure, each with the chain of links down to the atom it replaces ("in <root>:
a › b"): a faster equivalent, or a fix of a finding (\`yakcc finding fix\`). One the project took is marked
[taken].

--apply takes them, in a project: for each block its build reaches, at a reference or deep in
what one composes, the best improvement the policy allows is written to .yakcc/manifest.json as a
substitution, and \`yakcc build\` builds it in that block's place. No source file changes. The
default policy takes fixes and attestations at checked or better (--only fix,attestation
--min-status checked); --only performance takes faster equivalents too.`;

const KINDS: readonly ImprovementKind[] = [
  "performance",
  "tightening",
  "attestation",
  "fix",
  "size",
];
const STATUSES: readonly ImprovementStatus[] = ["claimed", "checked", "proved"];

/** One improvement's claim, in a line. */
export function describeImprovement(r: ImprovementRecord): string {
  const perf = r.claims.performance as
    | { form?: string; inputs?: number; slowerMs?: number; fasterMs?: number }
    | undefined;
  const fix = r.claims.fix as { finding?: string } | undefined;
  const parts = r.kinds.map((k) =>
    k === "performance" && perf !== undefined
      ? `performance (${perf.form ?? "?"}: ${perf.slowerMs} ms → ${perf.fasterMs} ms on ${perf.inputs} inputs)`
      : k === "fix" && fix?.finding !== undefined
        ? `fix (finding ${fix.finding.slice(0, 12)})`
        : k,
  );
  return `${parts.join(", ")} [${r.status}]`;
}

export async function improve(
  argv: readonly string[],
  logger: Logger,
  opts?: { readonly embeddings?: RegistryOptions["embeddings"]; readonly cwd?: string },
): Promise<number> {
  let values: {
    registry?: string;
    json?: boolean;
    help?: boolean;
    apply?: boolean;
    only?: string;
    "min-status"?: string;
  };
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: [...argv],
      options: {
        registry: { type: "string", short: "r" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
        apply: { type: "boolean" },
        only: { type: "string" },
        "min-status": { type: "string" },
      },
      allowPositionals: true,
      strict: true,
    }));
  } catch (e) {
    logger.error(`error: ${e instanceof Error ? e.message : e}\n${USAGE}`);
    return 1;
  }
  if (values.help === true) {
    logger.log(USAGE);
    return 0;
  }
  const cwd = opts?.cwd ?? process.cwd();
  const manifestPath = join(cwd, ".yakcc", "manifest.json");
  let project: ProjectManifest | undefined;
  if (existsSync(manifestPath) && (positionals.length === 0 || values.apply === true)) {
    try {
      project = parseProjectManifest(readFileSync(manifestPath, "utf8"));
    } catch (e) {
      logger.error(
        `error: invalid manifest at ${manifestPath}: ${e instanceof Error ? e.message : e}`,
      );
      return 1;
    }
  }
  const kinds = (values.only ?? DEFAULT_APPLY_POLICY.kinds.join(",")).split(",");
  const minStatus = values["min-status"] ?? DEFAULT_APPLY_POLICY.minStatus;
  if (values.apply === true) {
    if (positionals.length > 0) {
      logger.error(`error: --apply takes the project's roots, not roots given\n${USAGE}`);
      return 1;
    }
    if (project === undefined) {
      logger.error("error: --apply needs a project: no .yakcc/manifest.json here");
      return 1;
    }
    const bad = kinds.find((k) => !KINDS.includes(k as ImprovementKind));
    if (bad !== undefined || !STATUSES.includes(minStatus as ImprovementStatus)) {
      logger.error(
        `error: ${bad !== undefined ? `unknown kind ${bad} (${KINDS.join(", ")})` : `unknown status ${minStatus} (${STATUSES.join(", ")})`}`,
      );
      return 1;
    }
  }
  let roots = positionals;
  if (roots.length === 0) {
    if (project === undefined) {
      logger.error(
        "error: no roots given and no .yakcc/manifest.json here: name the roots, or run in a project",
      );
      return 1;
    }
    roots = project.references.map((r) => r.root);
  }
  const registryPath = values.registry ?? DEFAULT_REGISTRY_PATH;
  if (!existsSync(registryPath)) {
    logger.error(`error: no registry at ${registryPath}`);
    return 1;
  }
  const registry = await openRegistry(
    registryPath,
    opts?.embeddings ? { embeddings: opts.embeddings } : {},
  );
  try {
    if (values.apply === true && project !== undefined) {
      const { merkleRoots } = await seedRegistry(registry);
      const plan = await planApply(
        registry,
        project,
        { kinds: kinds as ImprovementKind[], minStatus: minStatus as ImprovementStatus },
        { knownMerkleRoots: merkleRoots },
      );
      if (plan.taken.length > 0)
        writeFileSync(
          manifestPath,
          serializeProjectManifest({ ...project, substitutions: [...plan.substitutions] }),
        );
      if (values.json === true) {
        logger.log(
          JSON.stringify(
            {
              taken: plan.taken.map(({ record, ...s }) => ({
                ...s,
                kinds: record.kinds,
                status: record.status,
              })),
              skipped: plan.skipped,
              substitutions: plan.substitutions,
            },
            null,
            2,
          ),
        );
        return 0;
      }
      for (const t of plan.taken)
        logger.log(
          `took ${t.improves.slice(0, 12)} → ${t.by.slice(0, 12)}  ${describeImprovement(t.record)}  id=${t.improvement.slice(0, 12)}`,
        );
      for (const k of plan.skipped) logger.log(`skipped ${k.improvement.slice(0, 12)}: ${k.why}`);
      logger.log(
        `${plan.taken.length} improvement${plan.taken.length === 1 ? "" : "s"} taken${plan.taken.length > 0 ? `; ${PROJECT_MANIFEST_NAME} has ${plan.substitutions.length} substitution${plan.substitutions.length === 1 ? "" : "s"}: run \`yakcc build\`` : ""}`,
      );
      return 0;
    }
    const takenIds = new Set((project?.substitutions ?? []).map((s) => s.improvement));
    type Within = {
      atom: { name: string; graphRoot: string };
      chain: readonly { name: string; graphRoot: string }[];
      improvements: readonly ImprovementRecord[];
    };
    const found: {
      root: string;
      improvements: readonly ImprovementRecord[];
      within: Within[];
    }[] = [];
    for (const root of roots) {
      // A block root is read as the graph root it is keyed on (#1656): improvements name graphs. A
      // root given by a prefix or as file#name is resolved as `yakcc audit` resolves it.
      const block = await registry.getBlock(root as BlockMerkleRoot);
      const ref =
        block?.graphRoot !== undefined && block?.graphRoot !== null
          ? await resolveGraphRoot(registry, block.graphRoot).catch(() => undefined)
          : await resolveGraphRoot(registry, root).catch(() => undefined);
      const graphRoot = ref?.graphRoot ?? block?.graphRoot ?? root;
      const improvements = (await registry.listImprovementsOf?.(graphRoot)) ?? [];
      // What its closure could take: each atom's improvements, with the chain down to it (#1694,
      // IMPROVEMENTS.md "Seeing and taking improvements"). A root with no stored graph has none.
      const within: Within[] = [];
      if (ref !== undefined) {
        const deep = await improvementsIn(registry, ref).catch(() => undefined);
        for (const h of deep?.hits ?? [])
          if (h.atom.graphRoot !== graphRoot) within.push({ ...h, chain: [...h.chain] });
      }
      found.push({ root, improvements, within });
    }
    if (values.json === true) {
      logger.log(JSON.stringify({ roots: found }, null, 2));
      return 0;
    }
    const line = (from: string, r: ImprovementRecord) =>
      `${from.slice(0, 12)} → ${r.by.slice(0, 12)}  ${describeImprovement(r)}${takenIds.has(r.id) ? " [taken]" : ""}  id=${r.id.slice(0, 12)}`;
    let total = 0;
    for (const f of found) {
      for (const r of f.improvements) {
        logger.log(line(f.root, r));
        total++;
      }
      for (const w of f.within)
        for (const r of w.improvements) {
          logger.log(
            `${line(w.atom.graphRoot, r)}  in ${f.root.slice(0, 12)}: ${w.chain.map((c) => c.name).join(" › ")}`,
          );
          total++;
        }
    }
    logger.log(
      `${total} improvement${total === 1 ? "" : "s"} for ${found.length} root${found.length === 1 ? "" : "s"}`,
    );
    return 0;
  } finally {
    await registry.close();
  }
}
