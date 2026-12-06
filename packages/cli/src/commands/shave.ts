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

import { readFileSync, statSync } from "node:fs";
import { basename, dirname, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { canonicalize } from "@yakcc/contracts";
import { raisePath, recordRoot } from "@yakcc/duc";
import { type CUnitRecord, staticsToJson } from "@yakcc/federation";
import { buildPackageBehavior } from "@yakcc/mcp-registry/behavior-build";
import type { Registry, RegistryOptions } from "@yakcc/registry";
import { acquireWriteLock, openRegistry } from "@yakcc/registry";
import {
  FOREIGN_POLICY_DEFAULT,
  type ForeignPolicy,
  ForeignPolicyRejectError,
  NAMES_VERSION,
  type RootName,
  moduleImplementations,
  namePackage,
  persistRaisedUnit,
  renderName,
  rootImplementations,
  shave as shaveImpl,
  words,
} from "@yakcc/shave";

/** An atom of a shave result: its range in the file and its block, when stored or matched. */
interface ShavedAtom {
  readonly sourceRange: { readonly start: number; readonly end: number };
  readonly merkleRoot?: string | undefined;
}
import type { Logger } from "../index.js";
import { makeCommonsBinding } from "../lib/commons-submit.js";
import { readRc } from "../lib/yakccrc.js";
import { TARGETS_TRACKED, inferTarget } from "./lang-target.js";
import {
  collectShaveSources,
  coveringAtom,
  groupRefusals,
  packageName,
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
} as const;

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
      `Usage: yakcc shave <path> [--registry <p>] [--offline] [--foreign-policy <allow|reject|tag>]\n       [--target <ts|python|rust|go>] [--function <name>]\n  Shave a source file into universalized result (atoms + intent + license).\n  .ts/.tsx files use the TS pipeline (default). A .py file's functions are raised to TypeScript\n  and shaved by the same pipeline into the registry; refusals are counted by reason.\n  --target: override extension inference (default: inferred from file extension).\n  A C or C++ file, a compile_commands.json, a .rs file or a Cargo crate is raised by its front end\n  and shaved into the registry, with the native original's vectors as evidence.\n  --function: process only one named function (Python).\n  --foreign-policy: how to handle foreign-block deps (TS target only, default: ${FOREIGN_POLICY_DEFAULT})`,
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
  const offline = parsed.values.offline === true;

  let releaseLock: (() => void) | null = null;
  try {
    releaseLock = await acquireWriteLock(resolve(registryPath));
  } catch (err) {
    logger.error(`error: failed to acquire registry write lock: ${(err as Error).message}`);
    return 1;
  }

  // Compose the commons-push binding (WI-794 slice 4 /
  // DEC-COMMONS-SUBMIT-AT-STOREBLOCK-001). makeCommonsBinding gates on
  // :memory:, airgapped mode in .yakccrc, and YAKCC_AIRGAP=1 — returning a
  // no-op submitter when any gate trips. Otherwise every novel storeBlock
  // POSTs to the commons fire-and-forget.
  const absRegistryPath = resolve(registryPath);
  const rcDir = ".";
  const rc = readRc(rcDir);
  const airgapped = rc?.mode === "airgapped";
  const commonsBinding = makeCommonsBinding({
    registryPath: absRegistryPath,
    airgapped,
  });

  let registry: Registry;
  try {
    registry = await openRegistry(absRegistryPath, {
      ...(opts?.embeddings !== undefined ? { embeddings: opts.embeddings } : {}),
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
      const report = await shaveRaisedPath(
        resolve(sourcePath),
        raisePath,
        (atoms, language, leaves) => persistRaisedUnit(atoms, counting, language, leaves),
        undefined,
        (unit) => storeRaisedUnit(registry, unit),
        (roots) => storeRaisedRoots(registry, resolve(sourcePath), roots),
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
      // the atom covering it.
      const pkg = packageName(root);
      const names = namePackage(root, ts, pkg);
      // Each module whole, an atom of its statements with its module record; a root's module-level
      // names link to its module's atom (DEC-SHAVE-MODULE-ATOMS-001), and so do the file's atoms',
      // except the names of the file's definitions, which link to their own atoms as a root's do.
      const modules = moduleImplementations(
        pkg,
        ts.map((path) => ({
          file: relative(root, path),
          path,
          source: readFileSync(path, "utf8"),
        })),
        root,
      );
      const moduleLinksOf = (file: string): Map<string, string> | undefined => {
        const rel = relative(root, file);
        const mod = modules.find((m) => m.file === rel);
        if (mod === undefined) return undefined;
        const defined = new Set(names.filter((n) => n.file === rel).map((n) => n.name));
        return new Map(
          mod.declares.filter((d) => !defined.has(d)).map((d) => [d, mod.row.specHash]),
        );
      };
      const atomsOf = new Map<string, readonly ShavedAtom[]>();
      for (const file of ts) {
        try {
          const r = await shaveImpl(file, shaveRegistry, {
            offline,
            foreignPolicy,
            moduleLinks: moduleLinksOf(file),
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
      const sourceOf = (n: (typeof names)[number]) =>
        readFileSync(resolve(root, n.file), "utf8").slice(n.offset, n.end);
      // Each root's own graph (DEC-SHAVE-ROOT-GRAPHS-001): the definition lifted whole, linked to
      // the roots it calls. A definition that does not lift whole keeps its covering atom's graph.
      for (const m of modules) {
        await registry.storeDucImplementation(m.row);
        await registry.storeDucModule(m.record);
      }
      const rootGraphs = new Map<string, string>();
      for (const impl of rootImplementations(
        names.map((n) => ({ name: n, source: sourceOf(n) })),
        modules,
      )) {
        await registry.storeDucImplementation(impl.row);
        rootGraphs.set(impl.id, impl.row.graphRoot);
      }
      const rows = [];
      for (const n of names) {
        const atom = coveringAtom(atomsOf.get(resolve(root, n.file)) ?? [], n.offset);
        const block =
          !rootGraphs.has(n.id) && atom?.merkleRoot !== undefined
            ? await registry.getBlock(atom.merkleRoot as Parameters<typeof registry.getBlock>[0])
            : null;
        rows.push({
          pkg,
          id: n.id,
          name: n.name,
          file: n.file,
          exported: n.exported,
          graphRoot: rootGraphs.get(n.id) ?? block?.graphRoot ?? null,
          closureSize: n.closureSize,
          closureChars: n.closureChars,
          version: n.version,
          record: JSON.stringify(n),
          rendered: renderName(n),
          source: sourceOf(n),
        });
      }
      // Supersession (#1570): a root catalog entry whose graph root changed since the last shave of
      // this package from this directory (any version of it) keeps its old root addressable,
      // marked as replaced by the new one.
      const priorPkgs = new Set([
        pkg,
        ...((await registry.listSources?.()) ?? [])
          .filter((s) => s.rootPath === root)
          .map((s) => s.pkg),
      ]);
      const newRoots = new Map(rows.map((r) => [r.id, r.graphRoot]));
      const superseded = [];
      for (const p of priorPkgs)
        for (const old of await registry.listRootNames(p)) {
          const now = newRoots.get(old.id);
          if (old.graphRoot && now && now !== old.graphRoot)
            superseded.push({ oldRoot: old.graphRoot, newRoot: now, pkg, id: old.id });
        }
      await registry.replaceRootNames(pkg, rows);
      await registry.recordSuperseded?.(superseded);
      // Source identity (#1570, DEC-REGISTRY-SOURCE-IDENTITY-001): version, commit, hash and time
      // of every file shaved, for the staleness check.
      await registry.replaceSources?.(pkg, sourceIdentity(root, pkg, [...ts, ...py]));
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
      logger.log(`  behavior: ${behavior}`);
      if (superseded.length > 0)
        logger.log(
          `  superseded: ${superseded.length} roots replaced by a new graph since the last shave`,
        );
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
      await storeRaisedRoots(
        registry,
        resolve(sourcePath),
        pythonRoots(basename(sourcePath), report),
      );
      logPyReport(sourcePath, report, counts, logger);
      return report.seen > 0 && report.shaved === 0 ? 1 : 0;
    }
    const result = await shaveImpl(resolve(sourcePath), shaveRegistry, { offline, foreignPolicy });
    logger.log(`Shaved ${result.sourcePath}:`);
    logger.log(`  atoms: ${result.atoms.length}`);
    logger.log(`  intentCards: ${result.intentCards.length}`);
    // An atom matched to a block the registry already holds is a pointer to it: present too.
    const matched = result.atoms.filter(
      (a) => a.merkleRoot !== undefined && !storedRoots.has(a.merkleRoot),
    ).length;
    logger.log(`  stored: ${counts.stored} new, ${counts.present + matched} already present`);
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
    await registry.close();
    releaseLock?.();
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
): Promise<void> {
  const pkg = /^(compile_commands\.json|Cargo\.toml)$/.test(basename(path))
    ? basename(dirname(path))
    : basename(path);
  const rows = await raisedRootRows(registry, pkg, roots);
  if (rows.length > 0) await registry.replaceRootNames(pkg, rows);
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
