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
 *
 * @decision DEC-MCP-PROMPT-CARD-FLOOR-001
 * @title A card is shown only when it is near the request: cosine at least PROMPT_CARD_FLOOR
 * @status accepted (#2957 gap 5; the steward, 06:30 UTC 01-02)
 * @rationale
 *   The find tool ranks by reciprocal rank, so it always has a top three, however far the library
 *   is from the request. In a domain the pack does not cover ("build me a cli chess game") the
 *   cards were FNV hashes and a UUID checker; they armed the reuse gate, which held three writes
 *   and stopped two builders, for a library with nothing to offer. A card is now shown only when
 *   the request's embedding and the root's are at cosine PROMPT_CARD_FLOOR or nearer; with none
 *   left there are no cards, so no gate. The floor was chosen by replay of held-out sets 1 to 7
 *   (104 prompts) on the starter pack's index (bench/B37-card-floor):
 *   - every fit task shown its own module's card keeps it (the lowest own card is 0.650);
 *   - no fit task whose module is in the pack is left with no card at all (at 0.64 one would be);
 *   - 13 of 40 none tasks, and all three uncovered-domain prompts (top cards 0.517 to 0.555), see
 *     no cards.
 *   The cosine is the index's own model's (Xenova/bge-small-en-v1.5); an index built by another
 *   model has no measured floor, so its cards are shown as before.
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

/** The nearest a card may be and still not be shown, by cosine (DEC-MCP-PROMPT-CARD-FLOOR-001). */
export const PROMPT_CARD_FLOOR = 0.62;

/** The embedding model the floor was measured on. */
export const PROMPT_CARD_FLOOR_MODEL = "Xenova/bge-small-en-v1.5";

/** The cosine of two vectors. */
export function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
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
  // The request's own vector, as the find tool embeds it, for the floor (DEC-MCP-PROMPT-CARD-FLOOR-001).
  let query: Float32Array | undefined;
  const tool = makeFindModulesTool({
    loadIndex: async () => index,
    embed: async (text) => {
      const e = await embed(text);
      if (text === need) query = e.vector;
      return e;
    },
  });
  const [content] = await tool.handler({ need, k }, undefined as never);
  const r = JSON.parse((content as { text: string }).text) as {
    candidates?: {
      id: string;
      module: string;
      otherBuilds?: { id: string; host: string | null }[];
      licence?: string;
    }[];
  };
  const floored = index.model === PROMPT_CARD_FLOOR_MODEL && query !== undefined;
  const near = (id: string): boolean => {
    if (!floored || query === undefined) return true;
    const i = index.entries.findIndex((e) => e.id === id);
    const v = index.vectors[i];
    return v === undefined || cosine(query, v) >= PROMPT_CARD_FLOOR;
  };
  // The package's licence on the card (#2130 ask 3), when the registry recorded one.
  return (r.candidates ?? [])
    .filter((c) => near(c.id))
    .map((c) => ({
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
