// SPDX-License-Identifier: Apache-2.0
// @decision DEC-CLI-SHAVE-001: shave command wraps @yakcc/shave.shave() for CLI consumption.
// Opens the registry via @yakcc/registry.openRegistry(), delegates all pipeline logic
// to shaveImpl(), and prints a human-readable summary. Error paths follow the
// established pattern from seed.ts and compile.ts: catch, log to logger.error(), return 1.
// Status: updated (WI-V2-04 L5: foreign-policy gate output added; WI-877: polyglot sniff)
// Rationale: Keeps the CLI layer thin — argument parsing, registry open/close, and
// output formatting live here; pipeline logic stays in @yakcc/shave. Matches the
// `(argv, logger) → Promise<number>` contract shared by all yakcc commands.
//
// L5 additions:
//   - 'reject' policy: shaveImpl() throws ForeignPolicyRejectError; caught here,
//     formatted to stderr ("error: shave failed: foreign-policy reject: pkg#export,..."),
//     returns exit code 1. (L5-I3)
//   - 'tag' policy: shaveImpl() returns ShaveResultWithForeign.foreignDeps;
//     when non-empty, emit "foreign deps: pkg#export[, ...]" to stdout. (L5-I4)
//   - 'allow' policy: no change — shaveImpl() returns no foreignDeps. (L5-I5)
//
// WI-877 polyglot sniff:
//   A small dispatch block at the top of shave() detects --target python (or .py
//   extension) and delegates to runShavePython.  The entire existing TS pipeline
//   is preserved verbatim below the sniff.
//
// @decision DEC-WI877-001
// @title yakcc shave arg shape + extension-driven Python dispatch + TS-path preserved verbatim
// @status accepted (WI-877)
// @rationale
//   Option C: the polyglot dispatch is a sniff at the top of the existing entry
//   function.  The TS path falls through unchanged.  .py extension → python target;
//   --target overrides extension; --target rust/go exit 1 with issue pointers.
//   --foreign-policy is ignored for non-TS targets (warning emitted).
//   Cross-reference: PLAN.md §3.1 §4 / #877
//
// @decision DEC-WI877-008 §A
// @title Polyglot dispatch is added as a sniff at the top; existing TS code untouched below
// @status accepted (WI-877)
// @rationale
//   The diff for this WI shows the existing TS code untouched below the sniff line.
//   Cross-reference: PLAN.md §4 / #877

import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { carryFindings, fileL2Findings, verifyRootL2 } from "@yakcc/compile";
import { canonicalize, createLocalEmbeddingProvider } from "@yakcc/contracts";
import { raisePath, recordRoot } from "@yakcc/duc";
import { type CUnitRecord, staticsToJson } from "@yakcc/federation";
import { buildPackageBehavior } from "@yakcc/mcp-registry/behavior-build";
import { carryLinks } from "@yakcc/mcp-registry/carry-links";
import type { Registry, RegistryOptions, RootNameRow, ShavedSourceRow } from "@yakcc/registry";
import { acquireWriteLock, openRegistry } from "@yakcc/registry";
import {
  FOREIGN_POLICY_DEFAULT,
  type ForeignPolicy,
  ForeignPolicyRejectError,
  NAMES_VERSION,
  type RootName,
  noRootReason,
  persistRaisedUnit,
  renderName,
  shave as shaveImpl,
  words,
} from "@yakcc/shave";
import { cUnitFiles, isCSource } from "./c-unit-files.js";
import { findingSandbox } from "./finding.js";

import type { Logger } from "../index.js";
import { makeCommonsBinding } from "../lib/commons-submit.js";
import { readRc } from "../lib/yakccrc.js";
import { TARGETS_TRACKED, inferTarget } from "./lang-target.js";
import {
  type PackagePlan,
  type ShavedAtom,
  moduleFallbackLinksOf,
  moduleLinksOf,
  planPackageCatalog,
  storePackageCatalog,
} from "./package-catalog.js";
import {
  collectShaveSources,
  groupRefusals,
  packageNotice,
  reasonGroup,
  sourceIdentity,
} from "./shave-dir.js";
import {
  type PersistPyAtoms,
  type PyShaveReport,
  logPyReport,
  shavePythonFile,
} from "./shave-py-route.js";
import {
  type RaisedRoot,
  type RaisedUnit,
  isRaisedInput,
  shaveRaisedPath,
} from "./shave-raised-route.js";

/** Valid values for --foreign-policy. */
const VALID_FOREIGN_POLICIES: readonly ForeignPolicy[] = ["allow", "reject", "tag"];

/** Argument options descriptor for parseArgs — typed inline to avoid implicit any. */
const SHAVE_PARSE_OPTIONS = {
  registry: { type: "string" },
  offline: { type: "boolean", default: false },
  help: { type: "boolean", short: "h", default: false },
  "foreign-policy": { type: "string" },
  // WI-877 polyglot additions (parsed here so parseArgs does not throw on unknown flags)
  target: { type: "string" },
  out: { type: "string", short: "o" },
  function: { type: "string" },
  // The licence of what is shaved, as an SPDX expression, where its files declare none: a C
  // library has no package.json (#2130 ask 5).
  licence: { type: "string" },
  // Skip refreshing the search index at the end (the steward, #1667 12-27 03:45).
  "no-index": { type: "boolean", default: false },
} as const;

/**
 * The embedder a shave stores with (#1667, steward 12-23 12:45: "`shave --offline` fetching
 * anything is a bug"). Offline, the local model from its cache only: a model not cached fails the
 * shave with that reason instead of being downloaded. A hosted provider cannot embed offline, so
 * the two together are refused. Otherwise the registry's own choice. `given` (a test's) wins.
 */
export function shaveEmbeddings(
  offline: boolean,
  given: RegistryOptions["embeddings"] | undefined,
  env: NodeJS.ProcessEnv = process.env,
): { readonly embeddings?: RegistryOptions["embeddings"] } | { readonly refused: string } {
  if (given !== undefined || !offline) return given !== undefined ? { embeddings: given } : {};
  const hosted = env.YAKCC_EMBEDDING_PROVIDER;
  if (hosted !== undefined && hosted !== "")
    return {
      refused: `--offline fetches nothing, and YAKCC_EMBEDDING_PROVIDER=${hosted} embeds over the network: unset it, or shave without --offline`,
    };
  return { embeddings: createLocalEmbeddingProvider(undefined, undefined, { airgapped: true }) };
}

/**
 * Handler for `yakcc shave <path> [--registry <p>] [--offline] [--foreign-policy <policy>]`.
 *
 * Shaves a TypeScript source file: reads it, runs through the universalizer
 * (license gate → intent extraction → decompose → slice), and prints a summary
 * of the ShaveResult. The atoms array (each with placeholderId + sourceRange) is
 * printed; intent cards count and diagnostics are surfaced.
 *
 * @param argv    - Subcommand args after "shave" has been consumed (positional path + flags).
 * @param logger  - Output sink; defaults to CONSOLE_LOGGER via the caller.
 * @returns Promise<number> — 0 on success, 1 on error.
 */
export async function shave(
  argv: ReadonlyArray<string>,
  logger: Logger,
  opts?: { readonly embeddings?: RegistryOptions["embeddings"] },
): Promise<number> {
  const code = await shaveOnce(argv, logger, opts);
  if (code !== 0) return code;
  let values: { registry?: string; offline?: boolean; help?: boolean; "no-index"?: boolean };
  try {
    values = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: SHAVE_PARSE_OPTIONS,
    }).values;
  } catch {
    return code;
  }
  if (values.help === true || values["no-index"] === true) return code;
  await refreshSearchIndex(
    resolve(values.registry ?? ".yakcc/registry.sqlite"),
    values.offline === true,
    logger,
    opts?.embeddings,
  );
  return code;
}

/**
 * @decision DEC-CLI-SHAVE-SEARCH-INDEX-001
 * @title `yakcc shave` refreshes the search index at its end
 * @status accepted (the steward, #1667 12-27 03:45)
 * @rationale
 *   The first lookup after a shave embedded every root the shave added before it answered: 40 s
 *   for the 3,246 roots of B18's 18 packages, inside an agent's session. A shave already takes
 *   minutes, so it builds the index itself, as `init` does (DEC-CLI-INIT-SEARCH-INDEX-001), keeping
 *   the vectors of the roots the index already had and embedding only the new ones, and says how
 *   long it took. `--no-index` skips it. A failure is a note: the first lookup builds it as before.
 */
async function refreshSearchIndex(
  registryPath: string,
  offline: boolean,
  logger: Logger,
  given: RegistryOptions["embeddings"] | undefined,
): Promise<void> {
  if (!existsSync(registryPath)) return;
  const started = Date.now();
  try {
    const airgapped =
      offline ||
      process.env.YAKCC_AIRGAP === "1" ||
      process.env.YAKCC_AIRGAPPED === "1" ||
      readRc(process.cwd())?.mode === "airgapped";
    const embed = await (async () => {
      if (given !== undefined)
        return async (t: string) => ({ vector: await given.embed(t), model: given.modelId });
      const { createLocalEmbeddingProvider } = await import("@yakcc/contracts");
      const p = createLocalEmbeddingProvider(undefined, undefined, { airgapped });
      return async (t: string) => ({ vector: await p.embed(t), model: p.modelId });
    })();
    const { buildPromptIndex } = await import("@yakcc/mcp-registry/prompt-search");
    const { promptCacheFile } = await import("./hook-prompt.js");
    let embedded = 0;
    const n = await buildPromptIndex({
      registryPath,
      cacheFile: promptCacheFile(registryPath),
      embed,
      reuse: true,
      onEmbedded: (e) => {
        embedded = e;
      },
    });
    if (n > 0)
      logger.log(
        `search index: ${n} roots (${embedded} embedded, the rest kept) in ${((Date.now() - started) / 1000).toFixed(0)} s, so the first lookup does not build it; --no-index skips this`,
      );
  } catch (err) {
    const detail = (err instanceof Error ? err.message : String(err)).split("\n")[0];
    logger.error(
      `Note: the search index was not refreshed (${detail}); the first lookup builds it.`,
    );
  }
}

async function shaveOnce(
  argv: ReadonlyArray<string>,
  logger: Logger,
  opts?: { readonly embeddings?: RegistryOptions["embeddings"] },
): Promise<number> {
  // Parse arguments — parseArgs throws on unknown flags, so wrap in try/catch.
  const parsed = (() => {
    try {
      return parseArgs({
        args: [...argv],
        allowPositionals: true,
        options: SHAVE_PARSE_OPTIONS,
      });
    } catch (err) {
      logger.error(`error: ${(err as Error).message}`);
      return null;
    }
  })();
  if (parsed === null) return 1;

  if (parsed.values.help) {
    logger.log(
      `Usage: yakcc shave <path> [--registry <p>] [--offline] [--foreign-policy <allow|reject|tag>]\n       [--target <ts|python|rust|go>] [--function <name>] [--licence <spdx>] [--no-index]\n  Shave a source file into universalized result (atoms + intent + license).\n  .ts/.tsx files use the TS pipeline (default). A .py file's functions are raised to TypeScript\n  and shaved by the same pipeline into the registry; refusals are counted by reason.\n  --target: override extension inference (default: inferred from file extension).\n  A C or C++ file, a compile_commands.json, a .rs file or a Cargo crate is raised by its front end\n  and shaved into the registry, with the native original's vectors as evidence.\n  --function: process only one named function (Python).\n  --licence: the SPDX licence of what is shaved, where its files declare none (a C library).\n  --no-index: do not refresh the search index at the end (the first lookup then builds it).\n  --foreign-policy: how to handle foreign-block deps (TS target only, default: ${FOREIGN_POLICY_DEFAULT})`,
    );
    return 0;
  }

  // ---------------------------------------------------------------------------
  // WI-877: Polyglot sniff — must run before TS-specific validation.
  // Infer target from positional file extension or explicit --target flag.
  // The TS path falls through unchanged below this block (DEC-WI877-008 §A).
  // ---------------------------------------------------------------------------
  let pythonMode = false;
  {
    const positional = parsed.positionals[0];
    const explicitTarget = parsed.values.target as string | undefined;
    const target = inferTarget(positional, explicitTarget);

    // A Python file is raised per function and shaved by the TypeScript pipeline below, into the
    // registry (#1652, DEC-CLI-SHAVE-PY-ROUTE-001).
    if (target === "python") pythonMode = true;

    // A Rust file is raised from rustc's LLVM IR and shaved into the registry, as a Cargo crate
    // is (#1652, below): one file, a library crate of its own.
    if (target === "rust") {
      if (parsed.values.out !== undefined || parsed.values.function !== undefined) {
        logger.error(
          "error: --out and --function do not apply to Rust: a .rs file is shaved whole into the registry (#1652)",
        );
        return 1;
      }
      if (positional === undefined || !positional.endsWith(".rs")) {
        logger.error("error: --target rust takes a .rs file (a Cargo crate: its directory)");
        return 1;
      }
    }

    if (target === "go") {
      const issue = TARGETS_TRACKED[target];
      logger.error(`error: --target ${target} is not yet wired; tracked at #${issue}`);
      return 1;
    }

    if (target === "unknown") {
      // An explicit --target was given but it's not a known language.
      if (explicitTarget !== undefined) {
        logger.error(
          `error: unknown --target value: ${explicitTarget}. Must be one of: ts, python, rust, go`,
        );
        return 1;
      }
      // Extension is unrecognized and no --target override — fall through to TS path.
      // The TS pipeline will fail gracefully if the file is not TS.
    }
    // target === "ts" | "unknown-without-override" → fall through to existing TS path.
  }
  // END WI-877 polyglot sniff — existing TS code below this line is UNCHANGED.

  // Validate --foreign-policy value when provided.
  const rawForeignPolicy = parsed.values["foreign-policy"];
  let foreignPolicy: ForeignPolicy = FOREIGN_POLICY_DEFAULT;
  if (rawForeignPolicy !== undefined) {
    if (!(VALID_FOREIGN_POLICIES as readonly string[]).includes(rawForeignPolicy)) {
      logger.error(
        `error: --foreign-policy must be one of: ${VALID_FOREIGN_POLICIES.join(", ")}; got: ${rawForeignPolicy}`,
      );
      return 1;
    }
    foreignPolicy = rawForeignPolicy as ForeignPolicy;
  }

  const sourcePath = parsed.positionals[0];
  if (sourcePath === undefined) {
    logger.error("error: missing source path. Usage: yakcc shave <path>");
    return 1;
  }

  const registryPath = parsed.values.registry ?? ".yakcc/registry.sqlite";
  // The default registry's directory is made when it is missing: a shave where no one ran `init`
  // failed at once on its write lock (ENOENT .yakcc/.write.lock, 12-24). A --registry that names
  // a missing directory is still an error.
  if (parsed.values.registry === undefined)
    mkdirSync(dirname(resolve(registryPath)), { recursive: true });
  const offline = parsed.values.offline === true;
  const licence = parsed.values.licence as string | undefined;

  let releaseLock: (() => void) | null = null;
  try {
    releaseLock = await acquireWriteLock(resolve(registryPath));
  } catch (err) {
    logger.error(`error: failed to acquire registry write lock: ${(err as Error).message}`);
    return 1;
  }

  // New atoms go to the commons only in global mode (DEC-CLI-NETWORK-MODES-001):
  // makeCommonsBinding asks the project's mode and returns a no-op otherwise.
  const absRegistryPath = resolve(registryPath);
  const commonsBinding = makeCommonsBinding({ registryPath: absRegistryPath });

  const chosen = shaveEmbeddings(offline, opts?.embeddings);
  if ("refused" in chosen) {
    releaseLock();
    logger.error(`error: ${chosen.refused}`);
    return 1;
  }
  let registry: Registry;
  try {
    registry = await openRegistry(absRegistryPath, {
      ...(chosen.embeddings !== undefined ? { embeddings: chosen.embeddings } : {}),
      ...(commonsBinding.commonsSubmit !== undefined
        ? { commonsSubmit: commonsBinding.commonsSubmit }
        : {}),
    });
  } catch (err) {
    releaseLock();
    logger.error(`error: failed to open registry at ${registryPath}: ${(err as Error).message}`);
    return 1;
  }
  commonsBinding.bind(registry);
  // L2 verdicts kept from here on are this shave's: their disproven postconditions are filed as
  // findings at the end (#1693).
  const started = Date.now();

  // Adapt Registry → ShaveRegistryView (nullish mismatch on getBlock). The view can store (#1652):
  // each novel atom is stored as a block with its graph and links, and counted as new or already
  // present.
  const counts = { stored: 0, present: 0 };
  const storedRoots = new Set<string>();
  const shaveRegistry = {
    selectBlocks: (specHash: Parameters<typeof registry.selectBlocks>[0]) =>
      registry.selectBlocks(specHash),
    getBlock: async (merkleRoot: Parameters<typeof registry.getBlock>[0]) => {
      const row = await registry.getBlock(merkleRoot);
      return row ?? undefined;
    },
    findByCanonicalAstHash: registry.findByCanonicalAstHash?.bind(registry),
    storeBlock: async (row: Parameters<typeof registry.storeBlock>[0]) => {
      storedRoots.add(row.blockMerkleRoot);
      if ((await registry.getBlock(row.blockMerkleRoot)) !== null) counts.present++;
      else counts.stored++;
      await registry.storeBlock(row);
    },
    storeDucImplementation: registry.storeDucImplementation.bind(registry),
    // What ran against a stored atom, and what the L2 verifier decided of it (#1838, #1421).
    ...(registry.recordTestRun !== undefined
      ? { recordTestRun: registry.recordTestRun.bind(registry) }
      : {}),
    ...(registry.recordL2Verdict !== undefined
      ? { recordL2Verdict: registry.recordL2Verdict.bind(registry) }
      : {}),
  };

  // The registry as a raised unit's persist sees it, storeBlock counted as the TypeScript route
  // counts it (C, C++, Rust and Python, DEC-SHAVE-RAISED-ATOMS-001).
  const counting = new Proxy(registry, {
    get(target, prop) {
      if (prop === "storeBlock") return shaveRegistry.storeBlock;
      const v = Reflect.get(target, prop, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  const persistPython: PersistPyAtoms = (atoms, linked) =>
    persistRaisedUnit(atoms, counting, "python", [], linked);

  try {
    if (isRaisedInput(sourcePath)) {
      // C, C++, a compilation database, rustc's IR, a Cargo crate (#1652,
      // DEC-CLI-SHAVE-RAISED-ROUTE-001): the front end raises, the pipeline below shaves the unit.
      // The registry as persist sees it, storeBlock counted as the TypeScript route counts it.
      let modules: string | undefined;
      let replaced: Superseded = [];
      const report = await shaveRaisedPath(
        resolve(sourcePath),
        raisePath,
        (atoms, language, leaves) => persistRaisedUnit(atoms, counting, language, leaves),
        undefined,
        (unit) => storeRaisedUnit(registry, unit),
        async (roots) => {
          ({ modules, superseded: replaced } = await storeRaisedRoots(
            registry,
            resolve(sourcePath),
            roots,
            licence,
          ));
        },
      );
      logger.log(`Shaved ${sourcePath} (${report.language}):`);
      logger.log(
        `  functions: ${report.seen} seen, ${report.raised} raised, ${report.stored} stored, ${report.refused.length} refused; ${report.externals} external names${report.library ? `, ${report.library} of musl's functions stored with them` : ""}`,
      );
      logger.log(
        report.evidenceSkipped !== undefined
          ? `  evidence: none (${report.evidenceSkipped})`
          : `  evidence: ${report.conforming} reproduce the native original's vectors (conforming)`,
      );
      logger.log(`  stored: ${counts.stored} new, ${counts.present} already present`);
      if (modules !== undefined) logger.log(`  modules: ${modules}`);
      await carryAndSay(registry, replaced, logger);
      if (report.refused.length > 0) {
        logger.log("  refused:");
        for (const [reason, names] of groupRefusals(report.refused))
          logger.log(
            `    ${names.length} × ${reason}: ${names.slice(0, 5).join(", ")}${names.length > 5 ? ", …" : ""}`,
          );
      }
      return report.raised > 0 && counts.stored + counts.present === 0 ? 1 : 0;
    }
    if (isDirectory(sourcePath)) {
      // A package or project (#1652, DEC-CLI-SHAVE-DIR-001): every source file, refusals counted.
      const root = resolve(sourcePath);
      const { ts, py } = collectShaveSources(root);
      const refused: { name: string; reason: string }[] = [];
      const countMatched = (atoms: readonly { readonly merkleRoot?: string | undefined }[]) => {
        for (const a of atoms)
          if (a.merkleRoot !== undefined && !storedRoots.has(a.merkleRoot)) counts.present++;
      };
      // The root catalog (#1657, #1309): every top-level definition named, with the graph root of
      // the atom covering it; each module whole, with its record (package-catalog.ts).
      const plan = planPackageCatalog(root, ts);
      const { pkg, modules } = plan;
      const atomsOf = new Map<string, readonly ShavedAtom[]>();
      for (const file of ts) {
        try {
          const r = await shaveImpl(file, shaveRegistry, {
            offline,
            foreignPolicy,
            moduleLinks: moduleLinksOf(plan, file),
            moduleFallbackLinks: moduleFallbackLinksOf(plan, file),
          });
          countMatched(r.atoms);
          atomsOf.set(file, r.atoms);
          // Atoms a gate refused, the file's others stored (DEC-SHAVE-ATOM-REFUSAL-001).
          for (const a of r.diagnostics.refused ?? [])
            refused.push({
              name: `${relative(root, file)}@${a.sourceRange.start}`,
              reason: reasonGroup(new Error(a.reason)),
            });
        } catch (err) {
          refused.push({ name: relative(root, file), reason: reasonGroup(err) });
        }
      }
      const { rows, superseded } = await storePackageCatalog(
        registry,
        plan,
        (file) => atomsOf.get(file) ?? [],
      );
      // Source identity (#1570, DEC-REGISTRY-SOURCE-IDENTITY-001): version, commit, hash and time
      // of every file shaved, for the staleness check.
      await registry.replaceSources?.(
        pkg,
        withLicence(sourceIdentity(root, pkg, [...ts, ...py]), licence),
      );
      await recordNotice(registry, pkg, root);
      // Behavior fingerprints (#1658, DEC-MCP-BEHAVIOR-BUILD-001): each top-level function (exported
      // or not: a stored helper is reusable code too) run on the fixed probes in the sandbox, stored
      // with the package's code for yakcc_check_duplicates.
      let behavior: string;
      try {
        const built = buildPackageBehavior(
          root,
          pkg,
          rows.map((r) => ({ id: r.id, file: r.file, name: r.name, text: r.rendered })),
        );
        await registry.replaceBehavior?.(pkg, {
          pkg,
          version: 1,
          entries: JSON.stringify(built.entries),
          files: JSON.stringify(built.files),
        });
        behavior = `${built.entries.length} of ${rows.length} roots fingerprinted (the rest are not runnable functions)`;
      } catch (err) {
        behavior = `none (${String((err as Error)?.message ?? err).slice(0, 120)})`;
      }
      let pySeen = 0;
      let pyShaved = 0;
      const pyRoots: RaisedRoot[] = [];
      for (const file of py) {
        try {
          const report = await shavePythonFile(file, persistPython);
          pySeen += report.seen;
          pyShaved += report.shaved;
          pyRoots.push(...pythonRoots(relative(root, file), report));
          for (const r of [...report.refused, ...(report.helperRefusals ?? [])])
            refused.push({ name: `${relative(root, file)}:${r.name}`, reason: r.reason });
        } catch (err) {
          refused.push({ name: relative(root, file), reason: reasonGroup(err) });
        }
      }
      // The Python files' functions join the package's catalog (DEC-CLI-SHAVE-RAISED-ROOTS-001).
      if (pyRoots.length > 0)
        await registry.replaceRootNames(pkg, [
          ...rows,
          ...(await raisedRootRows(registry, pkg, pyRoots)),
        ]);
      logger.log(`Shaved ${sourcePath}:`);
      logger.log(`  files: ${ts.length} TypeScript/JavaScript, ${py.length} Python`);
      logger.log(
        `  roots: ${rows.length} named (${rows.filter((r) => r.exported).length} exported, ${rows.filter((r) => r.graphRoot !== null).length} with a graph) as ${pkg}; ${modules.filter((m) => !m.file.endsWith(".json")).length} of ${ts.length} modules stored whole${modules.some((m) => m.file.endsWith(".json")) ? `, and ${modules.filter((m) => m.file.endsWith(".json")).length} JSON files they require` : ""}`,
      );
      // An entry that exports no root says why (#2128): not a count of nothing.
      const entry = packageEntry(root);
      if (entry !== undefined && !rows.some((r) => r.file === entry.file && r.exported))
        logger.log(`  no exported root in ${entry.file}: ${noRootReason(entry.source)}`);
      logger.log(`  behavior: ${behavior}`);
      const rootL2 = await checkRootsL2(registry, rows);
      if (rootL2 !== undefined) logger.log(`  verify-l2: ${rootL2}`);
      if (superseded.length > 0)
        logger.log(
          `  superseded: ${superseded.length} roots replaced by a new graph since the last shave`,
        );
      await carryAndSay(registry, superseded, logger);
      if (py.length > 0)
        logger.log(
          `  Python functions: ${pySeen} seen, ${pyShaved} shaved, ${pyRoots.length} in the catalog`,
        );
      logger.log(`  stored: ${counts.stored} new, ${counts.present} already present`);
      logger.log(`  refused: ${refused.length}`);
      for (const [reason, names] of groupRefusals(refused))
        logger.log(
          `    ${names.length} × ${reason}: ${names.slice(0, 5).join(", ")}${names.length > 5 ? ", …" : ""}`,
        );
      return ts.length + py.length > 0 && counts.stored + counts.present === 0 && refused.length > 0
        ? 1
        : 0;
    }
    if (pythonMode) {
      const report = await shavePythonFile(
        resolve(sourcePath),
        persistPython,
        parsed.values.function as string | undefined,
      );
      const { superseded } = await storeRaisedRoots(
        registry,
        resolve(sourcePath),
        pythonRoots(basename(sourcePath), report),
        licence,
      );
      logPyReport(sourcePath, report, counts, logger);
      await carryAndSay(registry, superseded, logger);
      return report.seen > 0 && report.shaved === 0 ? 1 : 0;
    }
    // One file is catalogued as its directory's shave catalogues it (#2402): its module stored
    // whole with its record, its definitions named as roots of the directory's package, so a lookup
    // finds them. The package's other files keep their rows.
    const file = resolve(sourcePath);
    const plan = planPackageCatalog(dirname(file), [file]);
    const result = await shaveImpl(file, shaveRegistry, {
      offline,
      foreignPolicy,
      moduleLinks: moduleLinksOf(plan, file),
      moduleFallbackLinks: moduleFallbackLinksOf(plan, file),
    });
    logger.log(`Shaved ${result.sourcePath}:`);
    logger.log(`  atoms: ${result.atoms.length}`);
    logger.log(`  intentCards: ${result.intentCards.length}`);
    // An atom matched to a block the registry already holds is a pointer to it: present too.
    const matched = result.atoms.filter(
      (a) => a.merkleRoot !== undefined && !storedRoots.has(a.merkleRoot),
    ).length;
    logger.log(`  stored: ${counts.stored} new, ${counts.present + matched} already present`);
    const rows = await catalogOneFile(registry, plan, file, result.atoms, licence);
    logger.log(
      `  roots: ${rows.length} named (${rows.filter((r) => r.exported).length} exported, ${rows.filter((r) => r.graphRoot !== null).length} with a graph) as ${plan.pkg}; ${plan.modules.some((m) => m.file === relative(plan.root, file)) ? "its module stored whole" : "its module not stored whole"}`,
    );
    const rootL2 = await checkRootsL2(registry, rows);
    if (rootL2 !== undefined) logger.log(`  verify-l2: ${rootL2}`);
    if (result.atoms.length > 0) {
      logger.log("  atoms detail:");
      for (const atom of result.atoms) {
        logger.log(
          `    - ${atom.placeholderId} [${atom.sourceRange.start}..${atom.sourceRange.end}]`,
        );
      }
    }
    const refusedAtoms = result.diagnostics.refused ?? [];
    if (refusedAtoms.length > 0) {
      logger.log(`  refused: ${refusedAtoms.length} atom(s), the file's others stored`);
      for (const [reason, names] of groupRefusals(
        refusedAtoms.map((a) => ({
          name: `@${a.sourceRange.start}`,
          reason: reasonGroup(new Error(a.reason)),
        })),
      ))
        logger.log(`    ${names.length} × ${reason}: ${names.slice(0, 5).join(", ")}`);
    }
    if (result.diagnostics.stubbed.length > 0) {
      logger.log(`  stubbed: ${result.diagnostics.stubbed.join(", ")}`);
    }
    // L5-I4: emit "foreign deps:" summary line when policy is 'tag' and deps exist.
    // result.foreignDeps is set by the shave() policy gate when policy === 'tag'.
    // It is undefined for 'allow' (silent accept per L5-I5).
    // It is never reached for 'reject' (ForeignPolicyRejectError is thrown instead).
    if (result.foreignDeps !== undefined && result.foreignDeps.length > 0) {
      const depTokens = result.foreignDeps.map((d) => `${d.pkg}#${d.export}`).join(", ");
      logger.log(`foreign deps: ${depTokens}`);
    }
    return 0;
  } catch (err) {
    // L5-I3: ForeignPolicyRejectError carries a structured message that already
    // includes "foreign-policy reject: pkg#export[, ...]". Catching it here lets
    // the generic catch re-use the same logger.error path, so the stderr line
    // naturally contains both the package name and the export name.
    if (err instanceof ForeignPolicyRejectError) {
      logger.error(`error: shave failed: ${err.message}`);
      return 1;
    }
    const e = err as Error;
    logger.error(`error: shave failed: ${e.message}`);
    return 1;
  } finally {
    await fileFromL2(registry, started, logger);
    await registry.close();
    releaseLock?.();
  }
}

/**
 * One file's root catalog, source identity and behavior fingerprints, as its directory's shave
 * writes them (#2402); the rows of the package's other files are kept. Returns the file's roots.
 */
async function catalogOneFile(
  registry: Registry,
  plan: PackagePlan,
  file: string,
  atoms: readonly ShavedAtom[],
  licence: string | undefined,
): Promise<readonly RootNameRow[]> {
  const rel = relative(plan.root, file);
  const prior = await registry.listRootNames(plan.pkg);
  const { rows } = await storePackageCatalog(registry, plan, () => atoms, [rel]);
  const sources = ((await registry.listSources?.(plan.pkg)) ?? []).filter((r) => r.file !== rel);
  await registry.replaceSources?.(plan.pkg, [
    ...sources,
    ...withLicence(sourceIdentity(plan.root, plan.pkg, [file]), licence),
  ]);
  await recordNotice(registry, plan.pkg, plan.root);
  try {
    const built = buildPackageBehavior(
      plan.root,
      plan.pkg,
      rows.map((r) => ({ id: r.id, file: r.file, name: r.name, text: r.rendered })),
    );
    const replaced = new Set([
      ...prior.filter((r) => r.file === rel).map((r) => r.id),
      ...rows.map((r) => r.id),
    ]);
    const old = (await registry.listBehavior?.(plan.pkg))?.[0];
    const kept =
      old === undefined
        ? []
        : (JSON.parse(old.entries) as { readonly id: string }[]).filter((e) => !replaced.has(e.id));
    await registry.replaceBehavior?.(plan.pkg, {
      pkg: plan.pkg,
      version: 1,
      entries: JSON.stringify([...kept, ...built.entries]),
      files: JSON.stringify({
        ...(old === undefined ? {} : JSON.parse(old.files)),
        ...built.files,
      }),
    });
  } catch {
    // Fingerprints are for yakcc_check_duplicates; a file that does not run has none.
  }
  return rows;
}

/**
 * The postconditions verify-l2 disproved during this shave, filed as findings (#1693 phase 2):
 * each checked as `yakcc finding submit` checks it, stored if it reproduces. Local only.
 */
async function fileFromL2(registry: Registry, since: number, logger: Logger): Promise<void> {
  try {
    const r = await fileL2Findings(registry, { sandbox: findingSandbox, since });
    if (r.filed.length > 0 || r.refused.length > 0)
      logger.log(
        `  findings: ${r.filed.length} filed from verify-l2${r.kept > 0 ? `, ${r.kept} already stored` : ""}${r.refused.length > 0 ? `, ${r.refused.length} counterexample(s) not reproduced` : ""}`,
      );
    for (const f of r.filed) logger.log(`    ${f.id.slice(0, 12)} ${f.name}: ${f.checkedBy}`);
    for (const f of r.refused.slice(0, 5)) logger.log(`    not filed: ${f.name}: ${f.reason}`);
  } catch (e) {
    logger.error(`warning: findings from verify-l2 were not filed: ${(e as Error).message}`);
  }
}

/** Whether a path is a directory (false when it does not exist). */
function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * A raised unit's record (DEC-DUC-C-UNIT-RECORD-001): its functions by contract and graph
 * identity, its statics and initializers, stored as a module record of kind `c-unit`.
 */
/**
 * A raised unit's roots as catalog rows (#1819, DEC-CLI-SHAVE-RAISED-ROOTS-001), under the unit's
 * file as their package (a compilation database's or a crate's directory), replacing that
 * package's earlier rows. The rendering holds what the front end knows.
 */
async function storeRaisedRoots(
  registry: Registry,
  path: string,
  roots: readonly RaisedRoot[],
  licence?: string,
): Promise<{ modules: string | undefined; superseded: Superseded }> {
  const unitFile = /^(compile_commands\.json|Cargo\.toml)$/.test(basename(path));
  const pkg = unitFile ? basename(dirname(path)) : basename(path);
  const rows = await raisedRootRows(registry, pkg, roots);
  // Supersession (#1570, #2882), as the TypeScript route records it: a root whose graph changed
  // since the last shave of this unit keeps its old root, marked as replaced by the new one.
  const now = new Map(rows.map((r) => [r.id, r.graphRoot]));
  const superseded: Superseded = [];
  for (const old of rows.length > 0 ? await registry.listRootNames(pkg) : []) {
    const to = now.get(old.id);
    if (old.graphRoot && to && to !== old.graphRoot)
      superseded.push({ oldRoot: old.graphRoot, newRoot: to, pkg, id: old.id });
  }
  if (rows.length > 0) await registry.replaceRootNames(pkg, rows);
  await registry.recordSuperseded?.(superseded);
  // A C unit's roots as one module file, with its statics (#2130 ask 5): what a reader of the
  // commons runs and writes for a C root that reads memory.
  let modules: string | undefined;
  const cRoots = rows.filter((r) => r.graphRoot !== null && isCSource(r.file));
  if (cRoots.length > 0) {
    const built = await cUnitFiles(registry, pkg, cRoots);
    if (Object.keys(built.files).length > 0)
      await registry.replaceBehavior?.(pkg, {
        pkg,
        version: 1,
        entries: "[]",
        files: JSON.stringify(built.files),
      });
    modules = `${built.emitted} of ${cRoots.length} roots stored in their unit's module file, emitted to TypeScript${built.refused > 0 ? ` (${built.refused} do not emit to TypeScript)` : ""}${built.unstarted > 0 ? `; ${built.unstarted} not tried in the time` : ""}`;
  }
  // Source identity (#1570) and licence (#2130 ask 5) of the files its roots are defined in, as
  // the TypeScript route records them: a C library is offered with its licence too.
  const dir = unitFile || !isDirectory(path) ? dirname(path) : path;
  const files = [...new Set(roots.map((r) => r.sourcePath ?? join(dir, r.file)))].filter((f) =>
    existsSync(f),
  );
  // A compile database may name files outside its own directory: identity is then relative to
  // the directory that holds them all.
  const at = files.every((f) => f.startsWith(`${dir}${sep}`)) ? dir : commonDirectory(files);
  if (files.length > 0) {
    await registry.replaceSources?.(pkg, withLicence(sourceIdentity(at, pkg, files), licence));
    await recordNotice(registry, pkg, at);
  }
  return { modules, superseded };
}

/** Roots a shave replaced with new graphs: old root, new root, and the catalog entry. */
type Superseded = { oldRoot: string; newRoot: string; pkg: string; id: string }[];

/**
 * The findings and links on the roots this shave replaced, carried to their new roots (#2882): a
 * finding checked again as `yakcc finding submit` checks it and stored only where it reproduces; a
 * link run again and stored only where it is still equivalent or near. Local only.
 */
async function carryAndSay(
  registry: Registry,
  superseded: readonly Superseded[number][],
  logger: Logger,
): Promise<void> {
  if (superseded.length === 0) return;
  try {
    const carried = await carryFindings(registry, superseded, { sandbox: findingSandbox });
    if (carried.length > 0) {
      const kept = carried.filter((c) => "id" in c);
      logger.log(
        `  findings: ${kept.length} of ${carried.length} on replaced roots carried to the new roots (checked again)`,
      );
      for (const c of carried)
        logger.log(
          "id" in c
            ? `    ${c.from.slice(0, 12)} → ${c.id.slice(0, 12)} (${c.status}${c.kept ? ", already stored" : ""}): ${c.checkedBy}`
            : `    ${c.from.slice(0, 12)} not carried: ${c.refused}`,
        );
    }
  } catch (e) {
    logger.error(`warning: findings on replaced roots were not carried: ${(e as Error).message}`);
  }
  // Links (equivalent, near) on the replaced roots: run again between the new roots and the
  // other ends, stored only where check_duplicates' rules still hold (#2882).
  try {
    const links = await carryLinks(registry, superseded);
    if (links.length === 0) return;
    const kept = links.filter((l) => "to" in l);
    logger.log(
      `  links: ${kept.length} of ${links.length} on replaced roots carried to the new roots (run again)`,
    );
    const pair = (p: readonly [string, string]): string =>
      `${p[0].slice(0, 12)}–${p[1].slice(0, 12)}`;
    for (const l of links)
      logger.log(
        "to" in l
          ? `    ${pair(l.from)} → ${pair(l.to)} (${l.verdict}, ${l.agreed} of ${l.ran} agree)`
          : `    ${pair(l.from)} not carried: ${l.dropped}`,
      );
  } catch (e) {
    logger.error(`warning: links on replaced roots were not carried: ${(e as Error).message}`);
  }
}

/** The deepest directory that holds every one of the files. */
export function commonDirectory(files: readonly string[]): string {
  let common = dirname(files[0] as string);
  while (!files.every((f) => f.startsWith(`${common}${sep}`)) && dirname(common) !== common)
    common = dirname(common);
  return common;
}

/**
 * Source rows with the licence `--licence` gives, where their files declare none. A licence the
 * package declares that differs is refused, not overridden: which one holds is not the shave's to
 * guess.
 */
export function withLicence(
  rows: ShavedSourceRow[],
  licence: string | undefined,
): ShavedSourceRow[] {
  if (licence === undefined) return rows;
  const declared = rows.find((r) => r.licence != null && r.licence !== licence)?.licence;
  if (declared != null)
    throw new Error(`--licence ${licence}, but the package declares ${declared}`);
  return rows.map((r) => ({ ...r, licence }));
}

/**
 * The package's notice (#2960 row 6, schema 39), read once per shave from its root's LICENSE,
 * LICENCE, COPYING and NOTICE files: what `yakcc_get_module` writes into a fetched file's header
 * and the project's THIRD-PARTY-NOTICES.md. A package with none of them is recorded with none, so
 * a fetch says "not recorded" rather than guess.
 */
async function recordNotice(registry: Registry, pkg: string, root: string): Promise<void> {
  await registry.replaceNotice?.(pkg, packageNotice(root));
}

/** A raised Python file's stored functions as roots (DEC-CLI-SHAVE-RAISED-ROOTS-001). */
function pythonRoots(file: string, report: PyShaveReport): RaisedRoot[] {
  return (report.roots ?? []).map((r) => ({
    name: r.name,
    file,
    line: r.line,
    source: r.source,
    ...(r.merkleRoot !== undefined ? { merkleRoot: r.merkleRoot } : {}),
    callees: [...r.helpers].sort(),
    closure: [...r.helpers].sort(),
    closureChars: r.source.length,
    params: [],
    returns: null,
    paramNames: r.params,
  }));
}

/** Catalog rows for raised roots under `pkg`, rendered from what the front end knows. */
async function raisedRootRows(registry: Registry, pkg: string, roots: readonly RaisedRoot[]) {
  const rows = [];
  for (const r of roots) {
    const block =
      r.merkleRoot !== undefined
        ? await registry.getBlock(r.merkleRoot as Parameters<typeof registry.getBlock>[0])
        : null;
    const doc = /^\/\*\*\s*([\s\S]*?)\s*\*\//.exec(r.source)?.[1] ?? null;
    const name: RootName = {
      version: NAMES_VERSION,
      id: `${r.file}#${r.name}`,
      pkg,
      file: r.file,
      name: r.name,
      line: r.line,
      offset: 0,
      end: 0,
      exported: true,
      entryPath: [],
      params: r.paramNames !== undefined ? [...r.paramNames] : r.params.map((_, i) => `p${i + 1}`),
      types: r.paramNames !== undefined ? null : { params: [...r.params], returns: r.returns },
      doc,
      callees: r.callees,
      closureSize: r.closure.length,
      closureKeys: r.closure.map((c) => `${r.file}#${c}`),
      closureNodes: 0,
      closureChars: r.closureChars,
      fanIn: 0,
      effects: { host: [], throws: false, async: false },
      perf: {
        loopDepth: 0,
        closureLoopDepth: 0,
        recursive: false,
        regex: false,
        allocInLoop: false,
      },
      domain: [...new Set(words(r.name))],
      literals: [],
      cases: [],
    };
    rows.push({
      pkg,
      id: name.id,
      name: r.name,
      file: r.file,
      exported: true,
      graphRoot: block?.graphRoot ?? null,
      closureSize: name.closureSize,
      closureChars: name.closureChars,
      version: NAMES_VERSION,
      record: JSON.stringify(name),
      rendered: renderName(name, ["identity", "signature", "doc", "domain"]),
      source: r.source,
    });
  }
  return rows;
}

async function storeRaisedUnit(registry: Registry, unit: RaisedUnit): Promise<void> {
  const statements: CUnitRecord["statements"][number][] = [];
  for (const f of unit.functions) {
    if (f.merkleRoot === undefined) continue;
    const block = await registry.getBlock(f.merkleRoot as Parameters<typeof registry.getBlock>[0]);
    if (block?.graphRoot === undefined || block.graphRoot === null) continue;
    const impl = (await registry.findDucImplementationsByRoot(block.graphRoot))[0];
    if (impl === undefined) continue;
    statements.push({
      specHash: impl.specHash,
      identity: impl.graphIdentity,
      kind: "function",
      declares: [f.name],
    });
  }
  if (statements.length === 0) return;
  const record: CUnitRecord = {
    id: unit.id,
    kind: "c-unit",
    statements,
    statics: staticsToJson(unit.statics),
    initializers: [...unit.initializers],
  };
  const text = new TextDecoder().decode(
    canonicalize(record as unknown as Parameters<typeof canonicalize>[0]),
  );
  await registry.storeDucModule({ moduleRoot: recordRoot(text), record: text });
}

/**
 * verify-l2 on each named root that links a callee with conditions (DEC-FINDINGS-PHASE2-001 §1),
 * smallest closure first so a callee's verdict is kept before its callers read it, and each
 * verdict kept by root and contract. Says what it did, or nothing when no root was run.
 */
async function checkRootsL2(
  registry: Registry,
  rows: readonly { readonly graphRoot: string | null; readonly closureSize: number }[],
): Promise<string | undefined> {
  if (registry.recordL2RootVerdict === undefined) return undefined;
  const roots = [
    ...new Set(
      [...rows]
        .sort((a, b) => a.closureSize - b.closureSize)
        .map((r) => r.graphRoot)
        .filter((g): g is string => g !== null),
    ),
  ];
  let checked = 0;
  let breaks = 0;
  for (const graphRoot of roots) {
    let results: Awaited<ReturnType<typeof verifyRootL2>>;
    try {
      results = await verifyRootL2(registry, graphRoot);
    } catch (e) {
      console.warn(
        `L2: ${graphRoot.slice(0, 12)} not checked: ${e instanceof Error ? e.message : e}`,
      );
      continue;
    }
    for (const r of results) {
      await registry.recordL2RootVerdict(r.graphRoot, r.specHash, r.verdict);
      checked++;
      breaks += r.breaks.length;
    }
  }
  if (checked === 0) return undefined;
  return `${checked} root${checked === 1 ? "" : "s"} checked with ${checked === 1 ? "its" : "their"} callees; ${breaks} call${breaks === 1 ? "" : "s"} can break a callee's precondition`;
}

/**
 * A package directory's built entry, as Node resolves `require` of it: `exports["."]` (its
 * `require`, `node` or `default` condition), else `main`, else `index.js`. Undefined when the
 * directory is no package or the file is not there.
 */
function packageEntry(root: string): { file: string; source: string } | undefined {
  let manifest: { main?: string; exports?: unknown };
  try {
    manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  } catch {
    return undefined;
  }
  const condition = (e: unknown): string | undefined => {
    if (typeof e === "string") return e;
    if (e === null || typeof e !== "object" || Array.isArray(e)) return undefined;
    const o = e as Record<string, unknown>;
    if ("." in o) return condition(o["."]);
    for (const k of ["require", "node", "default"]) {
      const v = condition(o[k]);
      if (v !== undefined) return v;
    }
    return undefined;
  };
  const spec = condition(manifest.exports) ?? manifest.main ?? "index.js";
  for (const c of [spec, `${spec}.js`, `${spec}.cjs`, join(spec, "index.js")]) {
    const path = resolve(root, c);
    if (existsSync(path) && statSync(path).isFile())
      return {
        file: relative(root, path).split(sep).join("/"),
        source: readFileSync(path, "utf8"),
      };
  }
  return undefined;
}
