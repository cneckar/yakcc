// SPDX-License-Identifier: Apache-2.0
// @decision DEC-CLI-COMPILE-001: compile command reads the entry as either a BlockMerkleRoot
// (64-hex string), a path to a JSON SpecYak file, or a directory path. When a directory
// is given, it resolves to <dir>/spec.yak and defaults --out to <dir>/dist. When a
// spec file path is given, specHash() derives the specHash, selectBlocks() fetches all
// satisfying BlockMerkleRoots, and the first is used as the entry. The assembled artifact
// is written to <out>/module.ts and <out>/manifest.json. assemble() receives
// knownMerkleRoots from seedRegistry so the pre-scan can build the full stem index before
// DFS traversal.
// Status: updated (WI-T06; #1663: other targets are yakcc emit's, and ts assembles from the
// stored graphs with withGraphSources, DEC-COMPILE-GRAPH-SOURCE-001)
// Rationale: WI-T06 migrated the demo from contract.json to spec.yak (triplet shape).
// The directory resolver now looks for spec.yak exclusively — contract.json is deleted
// (Sacred Practice #12: no parallel mechanisms, DEC-WI009-SUBSUMED-021).
// WI-T03/T04 migrated the compile/registry API from ContractId to BlockMerkleRoot.
// The entry resolution calls selectBlocks(specHash) to find the matching BlockMerkleRoot.
//
// @decision DEC-CLI-COMPILE-TARGETS-001 (#1663, supersedes DEC-WI877-002 and DEC-WI877-008 §A)
// @title --target defaults to ts; every other target is `yakcc emit`'s
// @status accepted
// @rationale
//   One way to lower to each target: a target other than ts (python, go, rust, llvm, native,
//   wasm-gc, jvm) resolves the entry to its contract (a block's, or a spec file's) and runs
//   `yakcc emit <contract> --target <t>`: the closure from the stored graphs and that backend,
//   which refuses what it cannot express. The text-based Python lowering (@yakcc/compile-python)
//   and the go/rust "not wired" exits are gone.

import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { type Artifact, assemble, withGraphSources } from "@yakcc/compile";
import {
  type BlockMerkleRoot,
  type Granularity,
  type SpecYak,
  parseGranularity,
  specHash,
} from "@yakcc/contracts";
import { EMIT_TARGETS } from "@yakcc/duc";
import { type Registry, type RegistryOptions, openRegistry } from "@yakcc/registry";
import { seedRegistry } from "@yakcc/seeds";
import type { Logger } from "../index.js";
import { emit } from "./emit.js";
import { DEFAULT_REGISTRY_PATH } from "./registry-init.js";

/** Internal options for compile — not exposed in CLI args. */
export interface CompileOptions {
  embeddings?: RegistryOptions["embeddings"];
}

/** A 64-hex string that may be a BlockMerkleRoot. */
function isHex64(s: string): boolean {
  return /^[0-9a-f]{64}$/i.test(s);
}

function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The contract (spec hash) an entry names, for `yakcc emit`: a block's (BlockMerkleRoot), or a
 * spec file's (a directory's spec.yak). The registry is seeded first, as the TS path's is.
 */
async function entryContract(
  entryArg: string,
  registryPath: string,
  logger: Logger,
  opts: CompileOptions | undefined,
): Promise<string | null> {
  if (!isHex64(entryArg)) {
    const file = isDirectory(entryArg) ? join(entryArg, "spec.yak") : entryArg;
    let spec: SpecYak;
    try {
      spec = JSON.parse(readFileSync(file, "utf-8")) as SpecYak;
    } catch (err) {
      logger.error(`error: cannot read spec file ${file}: ${String(err)}`);
      return null;
    }
    const registry = await openRegistry(registryPath, { embeddings: opts?.embeddings });
    try {
      await seedRegistry(registry);
    } finally {
      await registry.close();
    }
    return specHash(spec);
  }
  const registry = await openRegistry(registryPath, { embeddings: opts?.embeddings });
  try {
    await seedRegistry(registry);
    const row = await registry.getBlock(entryArg as BlockMerkleRoot);
    if (row === null) {
      logger.error(`error: no atom with root ${entryArg}`);
      return null;
    }
    return row.specHash;
  } finally {
    await registry.close();
  }
}

/**
 * Handler for `yakcc compile <entry> [--registry <p>] [--out <dir>]`.
 *
 * <entry> is a BlockMerkleRoot (64-hex string), a path to a JSON SpecYak file,
 * or a directory path containing spec.yak.
 * Writes <out>/module.ts and <out>/manifest.json.
 *
 * @param argv - Remaining argv after `compile` has been consumed (includes the positional).
 * @param logger - Output sink; defaults to console via the caller.
 * @returns Process exit code (0 = success, 1 = error).
 */
export async function compile(
  argv: readonly string[],
  logger: Logger,
  opts?: CompileOptions,
): Promise<number> {
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: {
      registry: { type: "string", short: "r" },
      out: { type: "string", short: "o" },
      granularity: { type: "string", short: "g" },
      target: { type: "string" },
    },
    allowPositionals: true,
    strict: true,
  });

  const entryArg = positionals[0];
  if (entryArg === undefined || entryArg === "") {
    logger.error(
      "error: compile requires an <entry> argument (BlockMerkleRoot, spec file, or directory)",
    );
    return 1;
  }

  // ---------------------------------------------------------------------------
  // --target defaults to "ts"; any other is yakcc emit's (DEC-CLI-COMPILE-TARGETS-001).
  // ---------------------------------------------------------------------------
  {
    const target = (values.target as string | undefined) ?? "ts";

    // Every other target is `yakcc emit`'s (#1663): the entry's contract, its closure, the backend.
    if (target !== "ts" && (EMIT_TARGETS as readonly string[]).includes(target)) {
      const registryPath = values.registry ?? DEFAULT_REGISTRY_PATH;
      const contract = await entryContract(entryArg, registryPath, logger, opts);
      if (contract === null) return 1;
      const outVal =
        (values.out as string | undefined) ??
        (isDirectory(entryArg) ? join(entryArg, "dist") : "./yakcc-out");
      return emit(
        [contract, "--target", target, "-o", outVal, "--registry", registryPath],
        logger,
        opts,
      );
    }

    if (target !== "ts") {
      logger.error(
        `error: unknown --target value: ${target}. Must be one of: ts, ${EMIT_TARGETS.filter((t) => t !== "ts").join(", ")}`,
      );
      return 1;
    }
    // target === "ts" → fall through to existing TS path unchanged.
  }
  // END WI-877 polyglot sniff — existing TS code below this line is UNCHANGED.

  const granularityRaw = values.granularity;
  let granularity: Granularity | undefined;
  if (granularityRaw !== undefined) {
    const parsed = parseGranularity(granularityRaw);
    if (parsed === null) {
      logger.error(
        `error: --granularity must be an integer between 1 and 5 (got ${JSON.stringify(granularityRaw)})`,
      );
      return 1;
    }
    granularity = parsed;
  }

  const registryPath = values.registry ?? DEFAULT_REGISTRY_PATH;

  // Resolve the spec file path and output directory.
  // If entryArg is a directory, look for spec.yak inside it and default
  // --out to <dir>/dist. Otherwise treat it as a spec file (or BlockMerkleRoot).
  let specFilePath: string | null = null;
  let outDir: string;

  if (!isHex64(entryArg)) {
    // Check whether the arg is a directory.
    let isDir = false;
    try {
      isDir = statSync(entryArg).isDirectory();
    } catch {
      // stat failed — not a directory (or doesn't exist); fall through to file path handling.
    }

    if (isDir) {
      specFilePath = join(entryArg, "spec.yak");
      outDir = values.out ?? join(entryArg, "dist");
    } else {
      specFilePath = entryArg;
      outDir = values.out ?? "./yakcc-out";
    }
  } else {
    outDir = values.out ?? "./yakcc-out";
  }

  // Open the registry.
  let registry: Registry;
  try {
    registry = await openRegistry(registryPath, { embeddings: opts?.embeddings });
  } catch (err) {
    logger.error(`error: failed to open registry at ${registryPath}: ${String(err)}`);
    return 1;
  }

  try {
    // Seed the registry and collect all merkle roots for the pre-scan stem index.
    // seedRegistry is idempotent (INSERT OR IGNORE), so running it on an already-
    // seeded registry is safe and produces consistent knownMerkleRoots.
    const seedResult = await seedRegistry(registry);

    // Resolve the entry BlockMerkleRoot.
    let entryRoot: BlockMerkleRoot;
    if (isHex64(entryArg)) {
      // Treat as a BlockMerkleRoot directly.
      entryRoot = entryArg as BlockMerkleRoot;
    } else {
      // Treat as a path to a JSON SpecYak file (or resolved from directory above).
      const resolvedPath = specFilePath ?? entryArg;
      let specJson: string;
      try {
        specJson = readFileSync(resolvedPath, "utf-8");
      } catch (err) {
        logger.error(`error: cannot read spec file ${resolvedPath}: ${String(err)}`);
        return 1;
      }
      let spec: SpecYak;
      try {
        spec = JSON.parse(specJson) as SpecYak;
      } catch (err) {
        logger.error(`error: invalid JSON in spec file ${resolvedPath}: ${String(err)}`);
        return 1;
      }
      const hash = specHash(spec);
      const roots = await registry.selectBlocks(hash);
      if (roots.length === 0) {
        logger.error(`error: no block found for spec in ${resolvedPath} (specHash=${hash})`);
        return 1;
      }
      entryRoot = roots[0] as BlockMerkleRoot;
    }

    // Assemble the artifact from the stored graphs (DEC-COMPILE-GRAPH-SOURCE-001): each block with
    // a graph is served as that graph's TypeScript; one without is served as stored.
    let artifact: Artifact;
    try {
      artifact = await assemble(entryRoot, withGraphSources(registry), undefined, {
        knownMerkleRoots: seedResult.merkleRoots,
        ...(granularity !== undefined && { granularity }),
      });
    } catch (err) {
      logger.error(`error: assembly failed: ${String(err)}`);
      return 1;
    }

    // Write output files.
    mkdirSync(outDir, { recursive: true });
    const modulePath = join(outDir, "module.ts");
    const manifestPath = join(outDir, "manifest.json");
    writeFileSync(modulePath, artifact.source, "utf-8");
    writeFileSync(manifestPath, JSON.stringify(artifact.manifest, null, 2), "utf-8");

    const blockCount = artifact.manifest.entries.length;
    logger.log(`compiled ${blockCount} blocks → ${modulePath}; manifest at ${manifestPath}`);
    return 0;
  } finally {
    await registry.close();
  }
}
