/**
 * The prompt hook's module search (#1705): yakcc_find_modules over the project registry's root
 * catalog, from a module index cached on disk.
 *
 * @decision DEC-MCP-PROMPT-SEARCH-001
 * @title The prompt hook searches with the production find tool, over an index cached on disk
 * @status accepted (#1705)
 * @rationale
 *   The prompt hook (DEC-HOOK-PROMPT-CONTEXT-001) runs in a fresh process for every request.
 *   Building the module index embeds every exported root of the catalog, far too slow for that,
 *   so the built index is written next to the registry. The cache's key is a hash of the
 *   catalog's rows and the embedding model, so it is rebuilt whenever `yakcc shave` changes the
 *   catalog. A request that finds no usable cache gets no context: the hook starts the build
 *   in the background instead, so no request waits for it. The search itself is the find
 *   tool's (dense plus BM25 over the roots' rendered names), the same one the model calls.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { type ModuleIndex, parseModuleIndex } from "@yakcc/discovery-search";
import {
  type ModuleToolDeps,
  type ServedRoot,
  defaultModuleDeps,
  emitRootsToDisk,
  indexFromRoots,
  makeFindModulesTool,
  packageLicences,
} from "./modules.js";

/** The cache's key: the catalog's rows and the embedding model. */
export function catalogKey(roots: readonly ServedRoot[], model: string): string {
  // The index's shape is in the key: format 2 indexes inner roots too (#2024), so an index cached
  // before it is built again; format 3 carries each package's licence (#2130 ask 3).
  const h = createHash("sha256").update(model).update("module-index 3");
  for (const r of roots)
    h.update(
      JSON.stringify([
        r.pkg,
        r.id,
        r.exported,
        r.rendered,
        r.closure,
        r.closureChars,
        r.source,
        r.licence ?? null,
      ]),
    );
  return h.digest("hex");
}

/** The cached index at `file` if its key is `key`, else null. */
export function readCachedIndex(file: string, key: string): ModuleIndex | null {
  if (!existsSync(file)) return null;
  try {
    const o = JSON.parse(readFileSync(file, "utf8")) as { key?: unknown };
    return o.key === key ? parseModuleIndex(o) : null;
  } catch {
    return null;
  }
}

/** Write the index to `file` under `key` (atomically: a reader never sees half a file). */
export function writeCachedIndex(file: string, key: string, index: ModuleIndex): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(
    tmp,
    JSON.stringify({
      key,
      version: index.version,
      model: index.model,
      entries: index.entries,
      vectors: index.vectors.map((v) => Array.from(v)),
      sources: index.sources,
    }),
  );
  renameSync(tmp, file);
}

/** The project registry's catalog, as the find tool serves it. */
async function catalog(registryPath: string): Promise<ServedRoot[]> {
  const { openRegistry, rootCatalogEntry } = await import("@yakcc/registry");
  const registry = await openRegistry(registryPath);
  try {
    const licences = await packageLicences(registry);
    return (await registry.listRootNames()).map((r) => ({
      ...rootCatalogEntry(r),
      ...(licences.has(r.pkg) ? { licence: licences.get(r.pkg) as string } : {}),
    }));
  } finally {
    await registry.close();
  }
}

export interface PromptSearchOptions {
  readonly registryPath: string;
  /** Where the built index is cached. */
  readonly cacheFile: string;
  /** The embedding (default: the local provider, as the find tool uses). */
  readonly embed?: ModuleToolDeps["embed"];
  /** The embedding model's id, for the cache key (default: the embedding's own). */
  readonly model?: string;
  /** Told after each root is embedded, while the index is built (`yakcc init` shows it). */
  readonly onProgress?: (done: number, total: number) => void;
  /**
   * Keep the vectors of the index already in `cacheFile` for the roots whose text it has, with the
   * same model, embedding only the others (`yakcc shave`'s refresh, the steward #1667 12-27 03:45).
   */
  readonly reuse?: boolean;
  /** Told how many roots were embedded, as opposed to kept (with `reuse`). */
  readonly onEmbedded?: (embedded: number) => void;
}

/** The vectors of the index cached in `file`, by root text, with its model; null without one. */
function priorVectors(file: string): { model: string; byText: Map<string, Float32Array> } | null {
  if (!existsSync(file)) return null;
  try {
    const o = JSON.parse(readFileSync(file, "utf8")) as {
      model?: unknown;
      entries?: { text?: unknown }[];
      vectors?: number[][];
    };
    if (typeof o.model !== "string" || !Array.isArray(o.entries) || !Array.isArray(o.vectors))
      return null;
    const byText = new Map<string, Float32Array>();
    o.entries.forEach((e, i) => {
      const v = o.vectors?.[i];
      if (typeof e.text === "string" && Array.isArray(v)) byText.set(e.text, Float32Array.from(v));
    });
    return { model: o.model, byText };
  } catch {
    return null;
  }
}

/** A candidate as the prompt hook shows it. */
export interface PromptSearchHit {
  readonly id: string;
  readonly module: string;
}

/**
 * Search the cached index for the request. Returns null when there is no usable cache (the caller
 * builds it with buildPromptIndex, in the background), else the find tool's candidates.
 */
export async function searchForPrompt(
  need: string,
  k: number,
  opts: PromptSearchOptions,
): Promise<readonly PromptSearchHit[] | null> {
  const embed = opts.embed ?? defaultModuleDeps.embed;
  const roots = await catalog(opts.registryPath);
  if (roots.length === 0) return [];
  const model = opts.model ?? (await embed("model")).model;
  const index = readCachedIndex(opts.cacheFile, catalogKey(roots, model));
  if (index === null) return null;
  const tool = makeFindModulesTool({ loadIndex: async () => index, embed });
  const [content] = await tool.handler({ need, k }, undefined as never);
  const r = JSON.parse((content as { text: string }).text) as {
    candidates?: {
      id: string;
      module: string;
      otherBuilds?: { id: string; host: string | null }[];
      licence?: string;
    }[];
  };
  // The package's licence on the card (#2130 ask 3), when the registry recorded one.
  return (r.candidates ?? []).map((c) => ({
    id: c.id,
    module:
      withOtherBuilds(c.module, c.otherBuilds) +
      (c.licence && c.licence !== "unknown" ? `\nlicence: ${c.licence}` : ""),
  }));
}

/**
 * A card with the other builds of its module named (#1806): the same function as a Node build
 * that calls `crypto` and a browser build that does not are one candidate, and the model picks
 * the build its task allows.
 */
export function withOtherBuilds(
  card: string,
  builds: readonly { id: string; host: string | null }[] | undefined,
): string {
  if (!builds || builds.length === 0) return card;
  const shown = builds.slice(0, 3).map((b) => (b.host ? `${b.id} (${b.host})` : b.id));
  const more = builds.length > 3 ? `, and ${builds.length - 3} more` : "";
  return `${card}\nother builds of it: ${shown.join("; ")}${more}`;
}

/**
 * Build the index of the project registry's catalog and cache it. Returns its entry count. A
 * registry with no catalog is not indexed (0), and the embedding model is not loaded for it.
 */
export async function buildPromptIndex(opts: PromptSearchOptions): Promise<number> {
  const base = opts.embed ?? defaultModuleDeps.embed;
  const roots = await catalog(opts.registryPath);
  if (roots.length === 0) return 0;
  const model = opts.model ?? (await base("model")).model;
  const prior = opts.reuse === true ? priorVectors(opts.cacheFile) : null;
  const kept = prior !== null && prior.model === model ? prior.byText : new Map();
  let done = 0;
  let embedded = 0;
  const embed: typeof base = async (text) => {
    const v = kept.get(text);
    const e = v !== undefined ? { vector: v, model } : (embedded++, await base(text));
    opts.onProgress?.(++done, roots.length);
    return e;
  };
  const index = await indexFromRoots(roots, embed);
  opts.onEmbedded?.(embedded);
  writeCachedIndex(opts.cacheFile, catalogKey(roots, model), index);
  return index.entries.length;
}

/**
 * Emit every root of the project's catalog and keep them beside its registry (#2347), so a new MCP
 * server's lookup loads its candidates instead of emitting them. Returns how many emitted.
 */
export async function emitProjectRoots(
  registryPath: string,
  onProgress?: (done: number, total: number) => void,
): Promise<number> {
  const roots = await catalog(registryPath);
  return emitRootsToDisk(
    registryPath,
    roots.map((r) => ({ pkg: r.pkg, sourceFile: r.file, name: r.name })),
    onProgress,
  );
}
