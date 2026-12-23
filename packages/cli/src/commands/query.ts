// SPDX-License-Identifier: Apache-2.0
// @decision DEC-CLI-QUERY-001
// title: yakcc query command — vector-search CLI surface
// status: accepted
// rationale: WI-025 adds a semantic vector-search path to the registry. The
//   `query` command exposes findCandidatesByIntent() from @yakcc/registry at
//   the CLI surface, parallel to the existing `search` command (which does
//   linear-scan structural matching). `query` is the right name because it
//   operates on an intent query (semantic/embedding-based), while `search`
//   operates on structural matching. Both commands remain; they complement
//   rather than replace each other. Free-text queries are converted to a
//   minimal IntentQuery (behavior-only, no inputs/outputs) so callers can
//   type `yakcc query "parse integer from string"` without authoring a spec.
//   Card-file input allows programmatic callers (e.g. WI-026 hook) to pass
//   a serialized IntentCard directly.
//   `--roots` (#1657) searches the root catalog instead (`yakcc shave <dir>`'s named
//   definitions, DEC-SHAVE-ROOT-NAMES-001): each exported root's rendered name is embedded with
//   the same provider and ranked by cosine similarity to the query, as yakcc_find_modules does.
//   Since 12-23 (#2346, steward 07:40) a free-text query searches the root catalog by default when
//   the registry has one: a root is what a person calls, an atom a piece inside it. With no root
//   catalog it says so on one line and ranks atoms. `--atoms` ranks atoms as before; `--card-file`,
//   `--rerank` and `--language` are atom searches and imply it. `--roots` is still accepted.

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { createLocalEmbeddingProvider } from "@yakcc/contracts";
import { type RegistryOptions, type RootNameRow, openRegistry } from "@yakcc/registry";
import type { IntentQuery } from "@yakcc/registry";
import type { Logger } from "../index.js";
import {
  type AnnotatedCandidateMatch,
  type TargetLanguage,
  applyLowerabilityFilter,
  parseTargetLanguage,
} from "./lowerability-filter.js";
import { DEFAULT_REGISTRY_PATH } from "./registry-init.js";

/** Internal options for query — not exposed in CLI args. */
export interface QueryOptions {
  embeddings?: RegistryOptions["embeddings"];
}

/**
 * Truncate a string to at most `max` characters, appending "..." if truncated.
 */
function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 3)}...`;
}

function cosine(a: Float32Array, b: Float32Array): number {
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

/**
 * The k exported roots of the catalog whose rendered names are nearest the query, nearest first
 * (#1657): what `yakcc query --roots` prints.
 */
export async function rankRoots(
  rows: readonly RootNameRow[],
  queryText: string,
  embed: (text: string) => Promise<Float32Array>,
  k: number,
): Promise<{ row: RootNameRow; similarity: number }[]> {
  const q = await embed(queryText);
  const scored: { row: RootNameRow; similarity: number }[] = [];
  for (const row of rows) {
    if (!row.exported) continue;
    scored.push({ row, similarity: cosine(q, await embed(row.rendered)) });
  }
  scored.sort((a, b) => b.similarity - a.similarity || (a.row.id < b.row.id ? -1 : 1));
  return scored.slice(0, k);
}

/**
 * Handler for `yakcc query <query> [--top k] [--rerank] [--registry <p>] [--card-file <f>]`.
 *
 * <query> is a free-text behavior string (ignored when --card-file is given).
 * Prints ranked results as one line per match:
 *   <rank>. cosine=<dist> score=<0..1> [structural=<score>] block=<merkleRoot[:12]> [root=<graphRoot[:12]>] behavior="<truncated>"
 *
 * @param argv   - Remaining argv after `query` has been consumed (includes the positional).
 * @param logger - Output sink; defaults to CONSOLE_LOGGER via the caller.
 * @returns Process exit code (0 = success, 1 = error).
 */
export async function query(
  argv: readonly string[],
  logger: Logger,
  opts?: QueryOptions,
): Promise<number> {
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: {
      registry: { type: "string", short: "r" },
      top: { type: "string", short: "k" },
      rerank: { type: "boolean" },
      "card-file": { type: "string" },
      language: { type: "string" },
      roots: { type: "boolean" },
      atoms: { type: "boolean" },
    },
    allowPositionals: true,
    strict: true,
  });

  const registryPath = values.registry ?? DEFAULT_REGISTRY_PATH;
  const topRaw = values.top ?? "10";
  const top = Number.parseInt(topRaw, 10);
  if (Number.isNaN(top) || top < 1) {
    logger.error(`error: --top must be a positive integer, got: ${topRaw}`);
    return 1;
  }
  const rerank = values.rerank === true ? "structural" : "none";

  // Validate --language flag if provided
  let language: TargetLanguage | undefined;
  if (values.language !== undefined) {
    language = parseTargetLanguage(values.language);
    if (language === undefined) {
      logger.error(`error: --language must be one of ts, py, go, rs -- got: ${values.language}`);
      return 1;
    }
  }

  // Resolve the intent query.
  let intentQuery: IntentQuery;

  const cardFilePath = values["card-file"];
  if (cardFilePath !== undefined) {
    // --card-file: parse a JSON IntentCard (or IntentQuery) from disk.
    let cardJson: string;
    try {
      cardJson = readFileSync(cardFilePath, "utf-8");
    } catch (err) {
      logger.error(`error: cannot read card file ${cardFilePath}: ${String(err)}`);
      return 1;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(cardJson);
    } catch (err) {
      logger.error(`error: invalid JSON in card file ${cardFilePath}: ${String(err)}`);
      return 1;
    }
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      !("behavior" in parsed) ||
      typeof (parsed as Record<string, unknown>).behavior !== "string"
    ) {
      logger.error(
        `error: card file ${cardFilePath} must have a "behavior" string field (IntentCard or IntentQuery shape)`,
      );
      return 1;
    }
    const card = parsed as Record<string, unknown>;
    intentQuery = {
      behavior: card.behavior as string,
      inputs: Array.isArray(card.inputs) ? (card.inputs as IntentQuery["inputs"]) : [],
      outputs: Array.isArray(card.outputs) ? (card.outputs as IntentQuery["outputs"]) : [],
    };
  } else {
    // Free text: positional is the behavior string.
    const queryText = positionals[0];
    if (queryText === undefined || queryText === "") {
      logger.error("error: query requires a <query> argument (free text) or --card-file <path>");
      return 1;
    }
    // Synthesize a minimal IntentQuery with behavior only (no inputs/outputs).
    intentQuery = { behavior: queryText, inputs: [], outputs: [] };
  }

  // Open the registry and run the vector search.
  const registry = await openRegistry(registryPath, { embeddings: opts?.embeddings }).catch(
    (err: unknown) => {
      logger.error(`error: failed to open registry at ${registryPath}: ${String(err)}`);
      return null;
    },
  );
  if (registry === null) return 1;

  if (values.atoms === true && values.roots === true) {
    await registry.close();
    logger.error("error: --atoms and --roots are exclusive");
    return 1;
  }
  // Roots unless the query asks for atoms: --atoms, or an option only the atom search has.
  const atomsAsked =
    values.atoms === true ||
    cardFilePath !== undefined ||
    values.rerank === true ||
    values.language !== undefined;
  const rootRows = atomsAsked && values.roots !== true ? [] : await registry.listRootNames();
  if (!atomsAsked && rootRows.length === 0 && values.roots !== true)
    logger.log(
      "no root catalog in this registry: ranking atoms (`yakcc shave <dir>` catalogs a package's roots)",
    );
  if (values.roots === true || rootRows.length > 0) {
    try {
      const provider = opts?.embeddings ?? createLocalEmbeddingProvider();
      const ranked = await rankRoots(rootRows, intentQuery.behavior, (t) => provider.embed(t), top);
      if (ranked.length === 0) {
        logger.log("no roots: shave a package with `yakcc shave <dir>` to catalog its roots");
        return 0;
      }
      ranked.forEach(({ row, similarity }, i) => {
        const graph = row.graphRoot !== null ? row.graphRoot.slice(0, 12) : "-".repeat(12);
        const first = truncate(row.rendered.split("\n")[0] ?? row.name, 72);
        logger.log(
          `${i + 1}. similarity=${similarity.toFixed(6)} graph=${graph} root=${row.pkg}/${row.id} closure=${row.closureSize} "${first}"`,
        );
      });
      return 0;
    } finally {
      await registry.close();
    }
  }

  try {
    const rawResults = await registry.findCandidatesByIntent(intentQuery, {
      k: top,
      rerank,
    });

    // Apply lowerability filter (pass-through when language is undefined/"ts").
    const filterResult = applyLowerabilityFilter(rawResults, language);
    const results = filterResult.candidates;

    if (results.length === 0) {
      logger.log("no results found");
      return 0;
    }

    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      if (r === undefined) continue;

      // Extract behavior string from the spec canonical bytes for display.
      let behaviorStr = "";
      try {
        const spec = JSON.parse(Buffer.from(r.block.specCanonicalBytes).toString("utf-8")) as {
          behavior?: string;
          name?: string;
        };
        // A shaved atom's contract has a name and no behavior text; show that before falling back
        // to a hash nobody can read.
        behaviorStr = spec.behavior ?? spec.name ?? r.block.specHash;
      } catch {
        behaviorStr = r.block.specHash;
      }

      const rank = i + 1;
      const cosStr = r.cosineDistance.toFixed(6);
      // The score the bands are stated in (docs/REGISTRY.md): 1 - d^2 / 4. `cosine=` is a distance,
      // lower is nearer; `score=` is higher is better.
      const scoreStr = (1 - (r.cosineDistance * r.cosineDistance) / 4).toFixed(2);
      const blockShort = r.block.blockMerkleRoot.slice(0, 12);
      const behaviorTrunc = truncate(behaviorStr, 72);
      // The block's graph root, where it was stored with one (#1819): what `yakcc emit` and
      // `yakcc roots` name. `emit` takes the block id as well.
      let rootPart = "";
      for (const g of await registry.listDucImplementations(r.block.specHash)) {
        const impl = await registry.getDucImplementation(r.block.specHash, g);
        if (impl?.blockMerkleRoot === r.block.blockMerkleRoot) {
          rootPart = ` root=${g.slice(0, 12)}`;
          break;
        }
      }

      // What the L2 verifier decided of the contract's conditions when it was shaved (#1421): the
      // latest verdict kept for the block. Absent when it states none or was never verified.
      const l2 = (await registry.getL2Verdicts?.(r.block.blockMerkleRoot))?.at(-1);
      rootPart += l2 !== undefined ? ` l2=${l2.verdict}` : "";

      // Build lowerability annotation (present only when filter was applied).
      const lowerabilityPart = filterResult.filtered
        ? ` [lowerability=${(r as AnnotatedCandidateMatch).lowerability}]`
        : "";

      if (r.structuralScore !== undefined) {
        const structStr = r.structuralScore.toFixed(4);
        logger.log(
          `${rank}. cosine=${cosStr} score=${scoreStr} structural=${structStr}${lowerabilityPart} block=${blockShort}${rootPart} behavior="${behaviorTrunc}"`,
        );
      } else {
        logger.log(
          `${rank}. cosine=${cosStr} score=${scoreStr}${lowerabilityPart} block=${blockShort}${rootPart} behavior="${behaviorTrunc}"`,
        );
      }
    }

    return 0;
  } finally {
    await registry.close();
  }
}
