// SPDX-License-Identifier: Apache-2.0
//
// @decision DEC-WI954-001
// @title MVP triplet ingest is TypeScript-only; format DOC enumerates ts/py/go vocabulary
// @status accepted
// @rationale The CLI initially accepts impl.ts + proof/tests.fast-check.ts. The
//   discovery doc explicitly lists impl.{ts,py,go} and proof/tests.fast-check.{ts,py}
//   as the canonical vocabulary the LLM may emit, with a note that Python and Go
//   ingest are deferred. This keeps the LLM-facing prompt aligned with the long-term
//   shape while bounding implementation scope.
//
// @decision DEC-WI954-002
// @title Directory triplet, not envelope
// @status accepted
// @rationale parseBlockTriplet (@yakcc/ir/block-parser.ts) already consumes directory
//   triplets matching the seed-corpus layout. Symmetry with seeds means a stored atom
//   from emit-atom is byte-indistinguishable from a seeded atom. Envelope adds parse
//   complexity for no benefit.
//
// @decision DEC-WI954-003
// @title Subcommand name: yakcc emit-atom <dir>
// @status accepted
// @rationale "Emit" matches the LLM-side semantics. Avoids overloading compile (which
//   lowers spec→source; conceptually inverse). Avoids "accept" (implies a moderation
//   decision the CLI isn't making — the gate is property-test green).
//
// @decision DEC-WI954-004
// @title Property-test execution via child process: node --import <loader> <test-file>
// @status accepted
// @rationale Fastest fail-shut boundary (~200ms vs ~3s for vitest). Tests are plain
//   top-level fc.assert calls — no test framework runner needed. Matches the seed-corpus
//   test file convention. Stderr/stdout captured; non-zero exit → property failed.
//   The loader is the CLI's own module hooks over the TypeScript compiler ts-morph carries
//   (typeScriptLoader); it replaced tsx, whose esbuild was yakcc's one Go dependency (#1517).
//
// @decision DEC-WI954-005
// @title Registry path + commons-binding: reuse propose.ts pattern
// @status accepted
// @rationale openRegistry(registryPath, { commonsSubmit }) via makeCommonsBinding is
//   identical to propose.ts:92-104. Default registryPath is DEFAULT_REGISTRY_PATH.
//   Commons-push fires at storeBlock seam per DEC-COMMONS-SUBMIT-AT-STOREBLOCK-001.
//
// @decision DEC-WI954-007
// @title Strict-subset validation is consumed via parseBlockTriplet, not re-implemented
// @status accepted
// @rationale parseBlockTriplet already invokes validateStrictSubset from @yakcc/ir.
//   The CLI surfaces result.validation.ok + ValidationError[] list verbatim.
//   Exit code 3 on strict-subset failure.
//
// @decision DEC-WI954-008
// @title Test-file cwd convention: spawn with cwd=<emitDir>, import ../impl.js
// @status accepted
// @rationale Test file lives in <emitDir>/proof/tests.fast-check.ts and imports
//   the impl as ../impl.js (the loader resolves .js→.ts). The CLI does NOT copy files.
//   This convention matches the existing seed-corpus layout.
//
// @decision DEC-WI954-009
// @title Foreign triplets out of scope for emit-atom MVP
// @status accepted
// @rationale emit-atom handles local triplets only. Foreign atoms (ForeignTripletFields
//   in @yakcc/contracts) have no impl.ts / proof/tests.fast-check.ts. Documented in
//   yakcc-emission.md (in yakcc-discovery.md before revision 4, #1705).
//
// @decision DEC-WI954-010
// @title Variance fallback discipline enforced by surface choice, not by code change
// @status accepted
// @rationale This WI does NOT modify @yakcc/variance. Discipline documented in
//   yakcc-emission.md (#1705): triplet emission → yakcc emit-atom (canonical); bare-code
//   emission → existing PreToolUse path → variance synthesis (fallback).
//
// @decision DEC-WI954-011
// @title Distinct exit codes per gate (0..6)
// @status accepted
// @rationale 0=ok, 1=usage/IO, 2=spec invalid, 3=strict-subset violation, 4=manifest
//   invalid, 5=property test failed, 6=storeBlock failed. Encoded as named constants.
//   Lets downstream automation distinguish which gate failed.
//
// @decision DEC-WI954-013
// @title --skip-tests flag for CI seeding bypass
// @status accepted
// @rationale Allows CI scripts to ingest pre-vetted triplets without re-running tests.
//   Documented as DANGEROUS — for human-LLM emission this should never be used.
//
// @decision DEC-WI954-014
// @title Test execution timeout: 30s per file
// @status accepted
// @rationale Spawned node --import <loader> runs property tests; reasonable upper bound.
//   Exceeding the timeout → kill child, exit 5 with "property tests exceeded 30s timeout".
//   Encoded as EMIT_ATOM_TEST_TIMEOUT_MS for future tuning.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  type CanonicalAstHash,
  type SpecHash,
  canonicalAstHash,
  canonicalize,
} from "@yakcc/contracts";
import { parseBlockTriplet } from "@yakcc/ir";
import { buildPackageBehavior } from "@yakcc/mcp-registry/behavior-build";
import {
  type BlockTripletRow,
  type Registry,
  type RegistryOptions,
  openRegistry,
} from "@yakcc/registry";
import type { Logger } from "../index.js";
import { makeCommonsBinding } from "../lib/commons-submit.js";
import { DEFAULT_REGISTRY_PATH } from "./registry-init.js";

// ---------------------------------------------------------------------------
// Exit codes — named constants per DEC-WI954-011
// ---------------------------------------------------------------------------

/** Exit 0 — triplet validated, tests green, stored. */
export const EMIT_ATOM_EXIT_OK = 0;
/** Exit 1 — usage error or IO failure (missing argument, unreadable dir). */
export const EMIT_ATOM_EXIT_USAGE = 1;
/** Exit 2 — spec.yak failed validateSpecYak. */
export const EMIT_ATOM_EXIT_SPEC_INVALID = 2;
/** Exit 3 — impl.ts violated the strict-subset rules. */
export const EMIT_ATOM_EXIT_STRICT_SUBSET = 3;
/** Exit 4 — proof/manifest.json failed validateProofManifestL0. */
export const EMIT_ATOM_EXIT_MANIFEST_INVALID = 4;
/** Exit 5 — proof/tests.fast-check.ts failed (property test counterexample). */
export const EMIT_ATOM_EXIT_TESTS_FAILED = 5;
/** Exit 6 — storeBlock threw (registry write error). */
export const EMIT_ATOM_EXIT_STOREBLOCK_FAILED = 6;

/** Property-test subprocess timeout in milliseconds (DEC-WI954-014). */
export const EMIT_ATOM_TEST_TIMEOUT_MS = 30_000;

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

/** Internal options for emitAtom — embeddings seam for test injection. */
export interface EmitAtomOptions {
  embeddings?: RegistryOptions["embeddings"];
}

// ---------------------------------------------------------------------------
// Property-test execution helper
// ---------------------------------------------------------------------------

interface TestRunResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/**
 * Spawn `node --import <loader> proof/tests.fast-check.ts` in `emitDir` (typeScriptLoader).
 *
 * Resolves with the exit code, captured stdout/stderr, and a `timedOut` flag.
 * The child process runs in a clean child process — failures never crash the CLI.
 *
 * DEC-WI954-004, DEC-WI954-008: spawn with cwd=emitDir so relative imports
 * from proof/tests.fast-check.ts resolve correctly (../impl.js → the loader → ../impl.ts).
 */
function runPropertyTests(emitDir: string, loader: string): Promise<TestRunResult> {
  return new Promise((resolve) => {
    const testFile = join("proof", "tests.fast-check.ts");

    const child = spawn(
      process.execPath, // node
      ["--import", loader, testFile],
      {
        cwd: emitDir,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env },
      },
    );

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    child.stdout?.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderrChunks.push(chunk));

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, EMIT_ATOM_TEST_TIMEOUT_MS);

    child.on("close", (exitCode) => {
      clearTimeout(timer);
      resolve({
        code: exitCode ?? 1,
        stdout: Buffer.concat(stdoutChunks).toString("utf-8"),
        stderr: Buffer.concat(stderrChunks).toString("utf-8"),
        timedOut,
      });
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({
        code: 1,
        stdout: "",
        stderr: `spawn error: ${err.message}`,
        timedOut: false,
      });
    });
  });
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Handler for `yakcc emit-atom <directory> [--registry <p>] [--skip-tests] [--json]`.
 *
 * Reads an LLM-emitted triplet directory, validates it via parseBlockTriplet,
 * runs the LLM-authored property tests against the impl, and persists via
 * storeBlock only if all gates are green.
 *
 * Gates and exit codes (DEC-WI954-011):
 *   0 — triplet validated, tests green, stored
 *   1 — usage error or IO failure
 *   2 — spec.yak invalid (validateSpecYak)
 *   3 — impl.ts strict-subset violation
 *   4 — proof/manifest.json invalid (validateProofManifestL0)
 *   5 — property tests failed (counterexample found or timeout)
 *   6 — storeBlock failed (registry write error)
 *
 * @param argv  - Remaining argv after `emit-atom` has been consumed.
 * @param logger - Output sink; defaults to CONSOLE_LOGGER via the caller.
 * @param opts   - Internal options (embeddings for test injection).
 * @returns Process exit code.
 */
export async function emitAtom(
  argv: readonly string[],
  logger: Logger,
  opts?: EmitAtomOptions,
): Promise<number> {
  // 1. Parse argv (DEC-V0-CLI-004 pattern).
  const parseArgsConfig = {
    args: [...argv],
    options: {
      registry: { type: "string" as const, short: "r" },
      "skip-tests": { type: "boolean" as const, default: false },
      json: { type: "boolean" as const, default: false },
    },
    allowPositionals: true as const,
    strict: true as const,
  };

  let parsed: ReturnType<typeof parseArgs<typeof parseArgsConfig>>;
  try {
    parsed = parseArgs(parseArgsConfig);
  } catch (err) {
    logger.error(`error: ${String(err)}`);
    return EMIT_ATOM_EXIT_USAGE;
  }

  const { values, positionals } = parsed;
  const dirArg = positionals[0];

  if (dirArg === undefined || dirArg === "") {
    logger.error("error: emit-atom requires a <directory> argument");
    logger.error("Usage: yakcc emit-atom <directory> [--registry <p>] [--skip-tests] [--json]");
    return EMIT_ATOM_EXIT_USAGE;
  }

  const emitDir = resolve(dirArg);
  const registryPath = values.registry ?? DEFAULT_REGISTRY_PATH;
  const skipTests = values["skip-tests"] === true;
  const jsonOutput = values.json === true;

  // 2. Verify the directory exists and contains required files.
  const requiredFiles = [
    "spec.yak",
    "impl.ts",
    join("proof", "manifest.json"),
    join("proof", "tests.fast-check.ts"),
  ];

  for (const rel of requiredFiles) {
    const abs = join(emitDir, rel);
    if (!existsSync(abs)) {
      logger.error(`error: required file not found: ${abs}`);
      logger.error(`  expected: ${rel} in ${emitDir}`);
      return EMIT_ATOM_EXIT_USAGE;
    }
  }

  // 3. Parse the triplet via parseBlockTriplet from @yakcc/ir.
  //    Classifies errors: spec invalid → exit 2, strict-subset → exit 3, manifest → exit 4.
  let parseResult: ReturnType<typeof parseBlockTriplet>;
  try {
    parseResult = parseBlockTriplet(emitDir);
  } catch (err) {
    const msg = String(err);
    // Check manifest first — its error message does NOT contain "validateSpecYak"
    // but parseBlockTriplet validates spec before manifest; both throw TypeError
    // with their function name in the message. Check the specific function name
    // strings to avoid false matches on substring "spec" in other error text.
    if (msg.includes("validateProofManifestL0") || msg.includes("validateProofManifestL2")) {
      logger.error(`gate:manifest-invalid — ${msg}`);
      return EMIT_ATOM_EXIT_MANIFEST_INVALID;
    }
    // validateSpecYak throws TypeError with "validateSpecYak:" prefix
    if (msg.includes("validateSpecYak")) {
      logger.error(`gate:spec-invalid — ${msg}`);
      return EMIT_ATOM_EXIT_SPEC_INVALID;
    }
    // Any other error (e.g. missing file during parse, JSON syntax error)
    logger.error(`gate:parse-error — ${msg}`);
    return EMIT_ATOM_EXIT_USAGE;
  }

  // Surface spec validation errors (exit 2).
  // validateSpecYak throws before returning, so if we get here the spec is valid.
  // The strict-subset result is available in parseResult.validation (never thrown).

  // 4. Check strict-subset validation result (exit 3).
  if (!parseResult.validation.ok) {
    const errors = parseResult.validation.errors
      .map((e) => `  [${e.rule}] ${e.message}`)
      .join("\n");
    logger.error("gate:strict-subset — impl.ts violates strict-subset rules:");
    logger.error(errors);
    return EMIT_ATOM_EXIT_STRICT_SUBSET;
  }

  // 5. Run property tests (unless --skip-tests).
  if (skipTests) {
    logger.error(
      "WARNING: --skip-tests bypasses property-test gate. " +
        "Only use this for bulk admin seeding of pre-vetted triplets.",
    );
  } else {
    // The TypeScript loader the tests run under (DEC-WI954-004).
    const loader = typeScriptLoader();
    if (loader === null) {
      logger.error(
        "gate:tests-failed — cannot locate the TypeScript compiler to run property tests. " +
          "Ensure ts-morph is installed (it is a dependency of @yakcc/cli).",
      );
      return EMIT_ATOM_EXIT_TESTS_FAILED;
    }

    const result = await runPropertyTests(emitDir, loader);

    if (result.timedOut) {
      logger.error(
        `gate:tests-failed — property tests exceeded ${EMIT_ATOM_TEST_TIMEOUT_MS}ms timeout`,
      );
      return EMIT_ATOM_EXIT_TESTS_FAILED;
    }

    if (result.code !== 0) {
      logger.error("gate:tests-failed — property tests exited non-zero");
      if (result.stderr.length > 0) {
        logger.error(result.stderr.trimEnd());
      }
      if (result.stdout.length > 0) {
        logger.error(result.stdout.trimEnd());
      }
      return EMIT_ATOM_EXIT_TESTS_FAILED;
    }

    // Log test stdout (e.g. "clamp property tests: ok") at info level.
    if (result.stdout.trim().length > 0) {
      logger.log(result.stdout.trimEnd());
    }
  }

  // 6. Build BlockTripletRow from BlockTripletParseResult.
  //    Pattern mirrors packages/seeds/src/seed.ts:83-117 (DEC-SEEDS-STOREBLOCK-T05-002).
  const specCanonicalBytes = canonicalize(
    parseResult.spec as unknown as Parameters<typeof canonicalize>[0],
  );

  const row: BlockTripletRow = {
    blockMerkleRoot: parseResult.merkleRoot,
    specHash: parseResult.specHashValue as SpecHash,
    specCanonicalBytes,
    implSource: parseResult.implSource,
    proofManifestJson: JSON.stringify(parseResult.manifest),
    level: parseResult.spec.level,
    // createdAt=0 signals the registry to use Date.now() (DEC-STORAGE-IDEMPOTENT-001)
    createdAt: 0,
    canonicalAstHash: canonicalAstHash(parseResult.implSource) as CanonicalAstHash,
    artifacts: parseResult.artifacts,
  };

  // 7. Open registry with commons-binding and call storeBlock.
  //    Pattern mirrors propose.ts:88-105 (DEC-WI954-005).
  const commonsBinding = makeCommonsBinding({ registryPath });

  let registry: Registry;
  try {
    const openOpts: RegistryOptions = {};
    if (opts?.embeddings !== undefined) openOpts.embeddings = opts.embeddings;
    if (commonsBinding.commonsSubmit !== undefined) {
      openOpts.commonsSubmit = commonsBinding.commonsSubmit;
    }
    registry = await openRegistry(registryPath, openOpts);
  } catch (err) {
    logger.error(`error: failed to open registry at ${registryPath}: ${String(err)}`);
    return EMIT_ATOM_EXIT_USAGE;
  }

  commonsBinding.bind(registry);

  let behavior: string;
  try {
    await registry.storeBlock(row);
    behavior = await fingerprintAtom(
      registry,
      emitDir,
      parseResult.merkleRoot,
      parseResult.implSource,
      parseResult.spec,
    );
  } catch (err) {
    logger.error(`gate:storeblock-failed — ${String(err)}`);
    return EMIT_ATOM_EXIT_STOREBLOCK_FAILED;
  } finally {
    await registry.close();
  }

  // 8. Print result.
  if (jsonOutput) {
    logger.log(
      JSON.stringify({
        merkleRoot: parseResult.merkleRoot,
        specHash: parseResult.specHashValue,
        stored: true,
        behavior,
      }),
    );
  } else {
    logger.log(`stored: ${parseResult.merkleRoot}`);
    logger.log(`behavior: ${behavior}`);
  }

  return EMIT_ATOM_EXIT_OK;
}

// ---------------------------------------------------------------------------
// The atom's behavior fingerprint (#1342)
// ---------------------------------------------------------------------------

/** The behavior fragment's package name for one atom: its own, so storing it replaces no other. */
export const atomBehaviorPkg = (merkleRoot: string): string => `yakcc-atom/${merkleRoot}`;

/**
 * Fingerprint a stored atom for yakcc_check_duplicates (#1342 ask 1, DEC-MCP-BEHAVIOR-BUILD-001):
 * its exported functions run on the fixed probes, in the same sandbox as a shaved package's, and
 * stored as a behavior fragment of its own with the atom's root. A later check finds the atom as a
 * neighbor and can record a link to it under that root, with no catalog row. Says what it did; a
 * failure here does not undo the store (the atom is stored; it is only not findable by behavior).
 */
async function fingerprintAtom(
  registry: Registry,
  emitDir: string,
  merkleRoot: string,
  implSource: string,
  spec: { readonly name?: string; readonly behavior?: string | undefined },
): Promise<string> {
  if (registry.replaceBehavior === undefined)
    return "not recorded (the registry has no behavior store)";
  try {
    const names = [
      ...implSource.matchAll(/^export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm),
    ].map((m) => m[1] as string);
    if (names.length === 0) return "not recorded (impl.ts exports no function)";
    const pkg = atomBehaviorPkg(merkleRoot);
    const text = [spec.name, spec.behavior]
      .filter((t) => typeof t === "string" && t !== "")
      .join(": ");
    const built = buildPackageBehavior(
      emitDir,
      pkg,
      names.map((name) => ({ file: "impl.ts", name, text, root: merkleRoot })),
    );
    if (built.entries.length === 0)
      return `not recorded (${built.skipped.map((x) => x.reason).join(", ") || "nothing runnable"})`;
    await registry.replaceBehavior(pkg, {
      pkg,
      version: 1,
      entries: JSON.stringify(built.entries),
      files: JSON.stringify(built.files),
    });
    return `${built.entries.length} function(s) fingerprinted for duplicate checks`;
  } catch (err) {
    return `not recorded (${String((err as Error)?.message ?? err).slice(0, 120)})`;
  }
}

// ---------------------------------------------------------------------------
// The TypeScript loader the property tests run under
// ---------------------------------------------------------------------------

/**
 * The `--import` module the property tests run under (DEC-WI954-004): Node module hooks that
 * resolve `../impl.js` to `../impl.ts` and transpile TypeScript with the TypeScript compiler
 * ts-morph carries, a dependency the CLI has anyway. tsx did this, through esbuild, a Go binary:
 * the one path from yakcc's closure to Go (#1517). Passed as `data:` modules, so the loader is the
 * same run from `src` or from `dist`. Null if the compiler cannot be found, which the caller treats
 * as a test-execution failure (exit 5).
 */
export function typeScriptLoader(): string | null {
  let tsMorph: string;
  try {
    tsMorph = pathToFileURL(createRequire(import.meta.url).resolve("ts-morph")).href;
  } catch {
    return null;
  }
  const hooks = `
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import tsMorph from ${JSON.stringify(tsMorph)};
const ts = tsMorph.ts;
const relative = (s) => s.startsWith("./") || s.startsWith("../") || s.startsWith("/") || s.startsWith("file:");
export async function resolve(specifier, context, next) {
  if (relative(specifier) && specifier.endsWith(".js") && context.parentURL !== undefined) {
    const js = new URL(specifier, context.parentURL);
    const ts = new URL(specifier.slice(0, -3) + ".ts", context.parentURL);
    if (!existsSync(fileURLToPath(js)) && existsSync(fileURLToPath(ts)))
      return { url: ts.href, shortCircuit: true };
  }
  return next(specifier, context);
}
export async function load(url, context, next) {
  if (url.startsWith("file:") && /\.[cm]?ts$/.test(url)) {
    const fileName = fileURLToPath(url);
    const source = ts.transpileModule(readFileSync(fileName, "utf8"), {
      fileName,
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    return { format: "module", source, shortCircuit: true };
  }
  return next(url, context);
}
`;
  const register = `import { register } from "node:module"; register(${JSON.stringify(`data:text/javascript,${encodeURIComponent(hooks)}`)});`;
  return `data:text/javascript,${encodeURIComponent(register)}`;
}
