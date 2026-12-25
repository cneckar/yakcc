// SPDX-License-Identifier: Apache-2.0
//
// stale.ts — `yakcc stale [<dir>]`: shaved sources that changed since they were shaved (#1570).
//
// @decision DEC-CLI-STALE-001
// @title Staleness is a hash comparison against the source as recorded at shave time
// @status decided (lane:reuse, #1570)
// @rationale
//   Content addressing guarantees an atom's bytes, not that its source is still the source.
//   `yakcc shave <dir>` records, per file, the SHA-256 of its bytes, the package version, the git
//   commit and the time (DEC-REGISTRY-SOURCE-IDENTITY-001). `yakcc stale` re-reads each recorded
//   file from the directory it was shaved from (or from <dir>), and lists the files whose bytes
//   changed or that are gone, with the root catalog entries defined in them: exactly the rows
//   that may no longer describe the source. `--reshave` shaves those packages again; a root whose
//   graph changes is recorded as superseded (the old root stays addressable). Exit 0 when nothing
//   is stale (or everything stale was reshaved), 2 when something is stale, 1 on error.

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { type RegistryOptions, type ShavedSourceRow, openRegistry } from "@yakcc/registry";
import type { Logger } from "../index.js";
import { DEFAULT_REGISTRY_PATH } from "./registry-init.js";
import { fileSha256 } from "./shave-dir.js";

/** One stale package: its changed and removed files and the catalog entries defined in them. */
export interface StalePackage {
  readonly pkg: string;
  readonly rootPath: string;
  readonly changed: readonly string[];
  readonly removed: readonly string[];
  readonly roots: readonly { readonly id: string; readonly graphRoot: string | null }[];
}

/** Compare recorded sources with the files now at `dir` (default: where each was shaved from). */
export function staleFiles(
  sources: readonly ShavedSourceRow[],
  dir?: string,
): { changed: string[]; removed: string[] } {
  const changed: string[] = [];
  const removed: string[] = [];
  for (const s of sources) {
    const path = join(dir ?? s.rootPath, s.file);
    if (!existsSync(path)) removed.push(s.file);
    else if (fileSha256(path) !== s.sha256) changed.push(s.file);
  }
  return { changed, removed };
}

export async function stale(
  argv: readonly string[],
  logger: Logger,
  opts?: { readonly embeddings?: RegistryOptions["embeddings"] },
): Promise<number> {
  let values: { registry?: string; reshave?: boolean; offline?: boolean; help?: boolean };
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: [...argv],
      options: {
        registry: { type: "string", short: "r" },
        reshave: { type: "boolean", default: false },
        offline: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
      allowPositionals: true,
      strict: true,
    }));
  } catch (err) {
    logger.error(`error: ${(err as Error).message}`);
    return 1;
  }
  if (values.help === true) {
    logger.log(
      "Usage: yakcc stale [<dir>] [--registry <p>] [--reshave] [--offline]\n  List shaved source files whose bytes changed (or that are gone) since they were shaved,\n  and the root catalog entries defined in them. <dir>: check only the package shaved from it.\n  --reshave: shave the stale packages again; replaced roots are recorded as superseded.",
    );
    return 0;
  }
  const registryPath = values.registry ?? DEFAULT_REGISTRY_PATH;
  const dir = positionals[0] !== undefined ? resolve(positionals[0]) : undefined;
  let registry: Awaited<ReturnType<typeof openRegistry>>;
  try {
    registry = await openRegistry(
      registryPath,
      opts?.embeddings !== undefined ? { embeddings: opts.embeddings } : undefined,
    );
  } catch (err) {
    logger.error(`error: failed to open registry: ${String(err)}`);
    return 1;
  }
  const found: StalePackage[] = [];
  try {
    // A seed's rows were shaved elsewhere (`rootPath` "", #2634): only what this machine shaved.
    const sources = ((await registry.listSources?.()) ?? []).filter(
      (s) => s.rootPath !== "" && (dir === undefined || s.rootPath === dir),
    );
    if (sources.length === 0) {
      logger.log(
        dir === undefined
          ? "No shaved sources are recorded: shave a package with `yakcc shave <dir>` first."
          : `No package shaved from ${dir} is recorded.`,
      );
      return 0;
    }
    const byPkg = new Map<string, ShavedSourceRow[]>();
    for (const s of sources) byPkg.set(s.pkg, [...(byPkg.get(s.pkg) ?? []), s]);
    for (const [pkg, rows] of byPkg) {
      const { changed, removed } = staleFiles(rows);
      if (changed.length + removed.length === 0) continue;
      const files = new Set([...changed, ...removed]);
      const roots = (await registry.listRootNames(pkg))
        .filter((r) => files.has(r.file))
        .map((r) => ({ id: r.id, graphRoot: r.graphRoot }));
      found.push({ pkg, rootPath: (rows[0] as ShavedSourceRow).rootPath, changed, removed, roots });
    }
  } finally {
    await registry.close();
  }
  if (found.length === 0) {
    logger.log("Nothing is stale: every shaved source file is as it was shaved.");
    return 0;
  }
  for (const p of found) {
    logger.log(
      `${p.pkg} (${p.rootPath}): ${p.changed.length} changed, ${p.removed.length} removed, ${p.roots.length} roots affected`,
    );
    for (const f of p.changed) logger.log(`  changed  ${f}`);
    for (const f of p.removed) logger.log(`  removed  ${f}`);
    for (const r of p.roots)
      logger.log(
        `  root     ${r.graphRoot !== null ? r.graphRoot.slice(0, 12) : "—".padEnd(12)}  ${r.id}`,
      );
  }
  if (values.reshave !== true) return 2;
  const { shave } = await import("./shave.js");
  let failed = 0;
  for (const p of found) {
    if (!existsSync(p.rootPath)) {
      logger.error(`error: ${p.pkg}: ${p.rootPath} is gone; cannot reshave`);
      failed++;
      continue;
    }
    const code = await shave(
      [p.rootPath, "--registry", registryPath, ...(values.offline === true ? ["--offline"] : [])],
      logger,
      opts?.embeddings !== undefined ? { embeddings: opts.embeddings } : undefined,
    );
    if (code !== 0) failed++;
  }
  return failed > 0 ? 1 : 0;
}
