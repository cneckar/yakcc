// SPDX-License-Identifier: Apache-2.0
/**
 * `yakcc improve [<root>...]` (#1694, docs/IMPROVEMENTS.md "Seeing and taking improvements"): what a
 * project could take. For each root a project uses (the atoms `.yakcc/manifest.json` references),
 * or each root given, the improvements registered for it: the replacing root, the kind, the claim,
 * and how much to believe it. Listing only; applying (`--apply`) is phase 2.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { parseProjectManifest, resolveGraphRoot } from "@yakcc/compile";
import {
  type BlockMerkleRoot,
  type ImprovementRecord,
  type RegistryOptions,
  openRegistry,
} from "@yakcc/registry";
import type { Logger } from "../index.js";
import { DEFAULT_REGISTRY_PATH } from "./registry-init.js";

const USAGE = `yakcc improve [<root>...] [--registry <p>] [--json]

What the project could take: for each root .yakcc/manifest.json references (or each root given,
a block or graph root, a prefix of one, or file#name), the improvements registered for it: a
faster equivalent, or a fix of a finding (\`yakcc finding fix\`). Listing only.`;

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
  let values: { registry?: string; json?: boolean; help?: boolean };
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: [...argv],
      options: {
        registry: { type: "string", short: "r" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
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
  let roots = positionals;
  if (roots.length === 0) {
    const manifest = join(cwd, ".yakcc", "manifest.json");
    if (!existsSync(manifest)) {
      logger.error(
        "error: no roots given and no .yakcc/manifest.json here: name the roots, or run in a project",
      );
      return 1;
    }
    roots = parseProjectManifest(readFileSync(manifest, "utf8")).references.map((r) => r.root);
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
    const found: { root: string; improvements: readonly ImprovementRecord[] }[] = [];
    for (const root of roots) {
      // A block root is read as the graph root it is keyed on (#1656): improvements name graphs. A
      // root given by a prefix or as file#name is resolved as `yakcc audit` resolves it.
      const graphRoot =
        (await registry.getBlock(root as BlockMerkleRoot))?.graphRoot ??
        (await resolveGraphRoot(registry, root).then(
          (r) => r.graphRoot,
          () => root,
        ));
      const improvements = (await registry.listImprovementsOf?.(graphRoot)) ?? [];
      found.push({ root, improvements });
    }
    if (values.json === true) {
      logger.log(JSON.stringify({ roots: found }, null, 2));
      return 0;
    }
    const total = found.reduce((n, f) => n + f.improvements.length, 0);
    for (const f of found)
      for (const r of f.improvements)
        logger.log(
          `${f.root.slice(0, 12)} → ${r.by.slice(0, 12)}  ${describeImprovement(r)}  id=${r.id.slice(0, 12)}`,
        );
    logger.log(
      `${total} improvement${total === 1 ? "" : "s"} for ${found.length} root${found.length === 1 ? "" : "s"}`,
    );
    return 0;
  } finally {
    await registry.close();
  }
}
