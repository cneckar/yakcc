/**
 * shave.test.ts — unit tests for `yakcc shave` command argument parsing, error paths,
 * and L5 foreign-policy gate e2e behavior.
 *
 * Production sequence exercised:
 *   shave(argv, logger) → parseArgs → openRegistry → shaveImpl → ShaveResult output
 *
 * Suites 1–6: argument parsing and error paths (no live pipeline needed).
 * Suite 7 (L5 e2e): foreign-policy gate behavior against real on-disk fixture files.
 *   - The shave pipeline runs with default strategy="static" (no ANTHROPIC_API_KEY needed).
 *   - Fixture files live in packages/shave/src/__fixtures__/ per L5-I1.
 *   - Real on-disk fixture files are required (NOT inline strings) per L5 real-path check.
 *
 * Tests:
 *   1. --help flag: returns 0 and logs usage text
 *   2. -h short flag: returns 0 and logs usage text
 *   3. Missing path: returns 1 and errors mention "missing source path"
 *   4. Unknown flag: returns 1 and emits an error
 *   5. Nonexistent source path: returns 1 with an error message
 *   6. Invalid registry path: returns 1 and error mentions "registry"
 *   7. --foreign-policy bogus: returns 1 with clear error (L4)
 *   8. --foreign-policy tag: value parsed to ShaveOptions.foreignPolicy (L4)
 *   9. Default (flag omitted): resolves to FOREIGN_POLICY_DEFAULT constant 'tag' (L4)
 *  L5.1. reject vs fixture A: exit 1 + stderr contains 'node:fs' and 'readFileSync'
 *  L5.2. tag vs fixture A: exit 0 + stdout 'node:fs#readFileSync' line
 *  L5.3. allow vs fixture A: exit 0 + no foreign-deps summary line
 *  L5.4. Default (omitted) = tag vs fixture A
 *  L5.5. tag vs fixture B: stdout lists 'sqlite-vec#load'
 *  L5.6. tag vs fixture C: stdout lists 'ts-morph#Project'
 *  L5.7. Negative fixture: no foreign-deps summary under any policy
 *  L5.8. Combined fixture (two deps): both in source-declaration order
 *
 * CLI smoke test note (Required real-path check): all tests invoke the actual
 * shaveCommand entry point (shave()) with real argv arrays. No argv parser is mocked.
 *
 * @decision DEC-CLI-SHAVE-TEST-001: Tests focus on argument parsing and registry-open
 * error paths. No real shave pipeline execution is required here — that would need
 * ANTHROPIC_API_KEY and a real TS file. Sacred Practice #5: mocks only for external
 * boundaries; the registry open failure is a natural error boundary exercised by
 * pointing at a nonexistent directory.
 * Status: updated (WI-V2-04 L5: foreign-policy gate e2e tests added)
 *
 * @decision DEC-CLI-SHAVE-TEST-L5-001
 * title: L5 e2e tests run full shave pipeline with strategy="static" (no API key)
 * status: decided (WI-V2-04 L5)
 * rationale:
 *   The shave pipeline's default intentStrategy is "static" (DEC-INTENT-STRATEGY-001),
 *   which uses the TypeScript Compiler API and JSDoc parser — no ANTHROPIC_API_KEY
 *   required. This lets L5 tests exercise the complete production sequence
 *   (parse → license gate → extractIntent → decompose → slice → policy gate)
 *   against real fixture files without external dependencies.
 *
 *   The fixture files are the canonical on-disk sources per L5-I1. Tests pass
 *   the absolute fixture path directly to the CLI so the test validates the
 *   real production sequence, not a mock or inline string.
 *
 *   Registry: a fresh SQLite registry is created in a temp dir for the L5 suite.
 *   This matches the production path (openRegistry → shaveImpl → result).
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FOREIGN_POLICY_DEFAULT } from "@yakcc/shave";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { shave, shaveEmbeddings, withLicence } from "./shave.js";

// ---------------------------------------------------------------------------
// Fixture directory — real on-disk .ts files (L5-I1)
// ---------------------------------------------------------------------------

// Navigate from packages/cli/src/commands/ to packages/shave/src/__fixtures__/
// HERE = packages/cli/src/commands/
// Four levels up lands at the repo root (worktree root).
// Then descend into packages/shave/src/__fixtures__/.
const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = join(HERE, "..", "..", "..", "..", "packages", "shave", "src", "__fixtures__");

// ---------------------------------------------------------------------------
// Suite lifecycle — temp directory for test fixtures
// ---------------------------------------------------------------------------

let suiteDir: string;

beforeAll(() => {
  suiteDir = mkdtempSync(join(tmpdir(), "yakcc-shave-cmd-test-"));
});

afterAll(() => {
  try {
    rmSync(suiteDir, { recursive: true, force: true });
  } catch {
    // Non-fatal — temp cleanup failure does not fail the suite.
  }
});

// ---------------------------------------------------------------------------
// Suite 1: --help / -h flag
// ---------------------------------------------------------------------------

describe("shave --help", () => {
  it("returns 0 and logs usage text for --help", async () => {
    const logger = new CollectingLogger();
    const code = await shave(["--help"], logger);
    expect(code).toBe(0);
    expect(logger.logLines.some((l) => l.includes("Usage"))).toBe(true);
    expect(logger.logLines.some((l) => l.includes("shave"))).toBe(true);
    expect(logger.errLines).toHaveLength(0);
  });

  it("returns 0 and logs usage text for -h shorthand", async () => {
    const logger = new CollectingLogger();
    const code = await shave(["-h"], logger);
    expect(code).toBe(0);
    expect(logger.logLines.some((l) => l.includes("Usage"))).toBe(true);
    expect(logger.errLines).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Suite 2: missing source path
// ---------------------------------------------------------------------------

describe("shave missing path", () => {
  it("returns 1 and error mentions 'missing source path' when no path given", async () => {
    const logger = new CollectingLogger();
    const code = await shave([], logger);
    expect(code).toBe(1);
    expect(logger.errLines.some((l) => l.includes("missing source path"))).toBe(true);
    expect(logger.logLines).toHaveLength(0);
  });

  it("returns 1 and error mentions 'missing source path' with only flags", async () => {
    const logger = new CollectingLogger();
    const code = await shave(["--offline"], logger);
    expect(code).toBe(1);
    expect(logger.errLines.some((l) => l.includes("missing source path"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Suite 3: unknown flag
// ---------------------------------------------------------------------------

describe("shave unknown flag", () => {
  it("returns 1 and emits an error for an unrecognised flag", async () => {
    const logger = new CollectingLogger();
    const code = await shave(["--not-a-real-flag"], logger);
    expect(code).toBe(1);
    expect(logger.errLines.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Suite 4: nonexistent source path → registry open fails first
// ---------------------------------------------------------------------------

describe("shave invalid registry path", () => {
  it("returns 1 and error mentions 'registry' when registry dir does not exist", async () => {
    // Write a real (empty) TS file so we get past the path check.
    const tsFile = join(suiteDir, "dummy.ts");
    writeFileSync(tsFile, "export const x = 1;\n", "utf-8");

    const logger = new CollectingLogger();
    const code = await shave([tsFile, "--registry", "/no/such/dir/registry.sqlite"], logger);
    expect(code).toBe(1);
    expect(logger.errLines.some((l) => l.includes("registry"))).toBe(true);
  });
});

describe("shave with the default registry where no one ran init", () => {
  it("makes .yakcc/ and stores there, instead of failing on the write lock", async () => {
    const dir = mkdtempSync(join(tmpdir(), "shave-no-init-"));
    const tsFile = join(dir, "inc.ts");
    writeFileSync(
      tsFile,
      "export function inc(x: number): number {\n  return x + 1;\n}\n",
      "utf-8",
    );
    const before = process.cwd();
    process.chdir(dir);
    try {
      const logger = new CollectingLogger();
      const code = await shave([tsFile, "--offline"], logger);
      expect(logger.errLines.filter((l) => l.includes("write lock"))).toEqual([]);
      expect(code).toBe(0);
      expect(existsSync(join(dir, ".yakcc", "registry.sqlite"))).toBe(true);
    } finally {
      process.chdir(before);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Suite 5: nonexistent source path with a valid registry path
// ---------------------------------------------------------------------------

describe("shave nonexistent source path", () => {
  it("returns 1 and emits an error when source file does not exist", async () => {
    // Use a valid temp-dir for the registry path so openRegistry might succeed,
    // but the source file path is guaranteed nonexistent.
    const registryPath = join(suiteDir, "test-registry.sqlite");
    const logger = new CollectingLogger();
    const code = await shave(["/nonexistent/file.ts", "--registry", registryPath], logger);
    expect(code).toBe(1);
    expect(logger.errLines.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Suite 6: --foreign-policy flag (WI-V2-04 L4)
//
// These three tests exercise the CLI --foreign-policy argument-parsing layer.
// They do NOT require a running shave pipeline (no ANTHROPIC_API_KEY needed).
// All tests invoke the actual shave() entry point with real argv arrays — no
// argv parser is mocked per the CLI smoke-test requirement.
//
// Observable boundaries used (matching existing suite pattern):
//   - Validation errors are emitted to logger.error → visible in errLines.
//   - Control-flow proof: if --foreign-policy <value> passes validation,
//     execution proceeds to the source-path check and produces "missing source
//     path" rather than a foreign-policy validation error.
//   - Default-wiring proof: the help text embeds FOREIGN_POLICY_DEFAULT via the
//     same template literal used to initialise foreignPolicy in shave.ts; if
//     both references agree the constant is the single source of truth.
// ---------------------------------------------------------------------------

describe("--foreign-policy validation (WI-V2-04 L4)", () => {
  it("rejects --foreign-policy bogus with exit 1 and a clear error naming the flag and valid values", async () => {
    // "bogus" is not in VALID_FOREIGN_POLICIES; the CLI must return 1 and
    // emit an error that names --foreign-policy and at least one valid value
    // so the user knows how to fix it.
    const logger = new CollectingLogger();
    const code = await shave(["--foreign-policy", "bogus"], logger);
    expect(code).toBe(1);
    expect(logger.errLines.some((l) => l.includes("foreign-policy"))).toBe(true);
    // Error must mention valid choices so the user can correct their invocation.
    expect(
      logger.errLines.some((l) => l.includes("allow") || l.includes("reject") || l.includes("tag")),
    ).toBe(true);
    // No usage/help output should have been emitted — this is an error path.
    expect(logger.logLines).toHaveLength(0);
  });

  it("accepts --foreign-policy tag and proceeds past validation to the source-path check", async () => {
    // Proof that 'tag' passes the validation guard: control reaches the
    // source-path check and the error is "missing source path", NOT a
    // foreign-policy error.  This is the same observable-boundary technique
    // used by suites 2–5: use a downstream failure to confirm the upstream
    // check passed.
    const logger = new CollectingLogger();
    const code = await shave(["--foreign-policy", "tag"], logger);
    expect(code).toBe(1);
    // Must reach the source-path check — NOT a foreign-policy rejection.
    expect(logger.errLines.some((l) => l.includes("missing source path"))).toBe(true);
    expect(logger.errLines.every((l) => !l.includes("foreign-policy"))).toBe(true);
  });

  it("uses FOREIGN_POLICY_DEFAULT when --foreign-policy is omitted (single-source-of-truth)", async () => {
    // Two-part proof that FOREIGN_POLICY_DEFAULT is the single source of truth:
    //
    // Part A — help-text wiring: shave.ts embeds FOREIGN_POLICY_DEFAULT in the
    // help string via a template literal.  If the help output contains the
    // constant's runtime value we know both references (help text and the
    // `let foreignPolicy = FOREIGN_POLICY_DEFAULT` initialiser) point at the
    // same exported constant.
    const helpLogger = new CollectingLogger();
    const helpCode = await shave(["--help"], helpLogger);
    expect(helpCode).toBe(0);
    const helpText = helpLogger.logLines.join("\n");
    // The help text must embed FOREIGN_POLICY_DEFAULT's value.
    expect(helpText).toContain(`default: ${FOREIGN_POLICY_DEFAULT}`);

    // Part B — omitted-flag control flow: when --foreign-policy is not
    // supplied the default value is FOREIGN_POLICY_DEFAULT ('tag'), which is a
    // valid policy, so the CLI proceeds past validation to the source-path
    // check rather than emitting a foreign-policy error.
    const logger = new CollectingLogger();
    const code = await shave([], logger);
    expect(code).toBe(1);
    expect(logger.errLines.some((l) => l.includes("missing source path"))).toBe(true);
    // No foreign-policy error when the flag is omitted — the default is valid.
    expect(logger.errLines.every((l) => !l.includes("foreign-policy"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Suite 7 (L5 e2e): foreign-policy gate behavior against real on-disk fixtures
//
// @decision DEC-CLI-SHAVE-TEST-L5-001 (see module header above)
// Each test below runs the full shave pipeline (strategy="static") against a
// real on-disk fixture .ts file.  A per-test SQLite registry is created in
// suiteDir so test isolation is guaranteed.
//
// FIXTURE_DIR is computed at module load from __filename → packages/shave/src/__fixtures__/
// (L5-I1).  Absolute paths are passed directly to the CLI; no relative paths.
//
// Required real-path checks (per workflow_contract):
//   - Tests invoke the actual shave() CLI entry point (not inline strings).
//   - Fixture C uses real ts-morph (Project is resolved via the installed package).
//   - Registry is a fresh SQLite file per test.
// ---------------------------------------------------------------------------

describe("L5 foreign-policy gate e2e", () => {
  /**
   * L5.1 — reject vs fixture A (node:fs#readFileSync)
   * Contract: exit code 1, stderr line contains both 'node:fs' and 'readFileSync'.
   * (L5-I3: reject throws ForeignPolicyRejectError; CLI formats to stderr and exits 1)
   */
  it("L5.1: --foreign-policy reject against fixture A exits 1 and stderr names node:fs and readFileSync", async () => {
    const registryPath = join(suiteDir, "l5-1-registry.sqlite");
    const fixturePath = join(FIXTURE_DIR, "foreign-node-fs.ts");
    const logger = new CollectingLogger();

    const code = await shave(
      [fixturePath, "--registry", registryPath, "--foreign-policy", "reject"],
      logger,
    );

    expect(code).toBe(1);
    // Stderr must contain both the package and the export name (L5-I3).
    const stderrAll = logger.errLines.join("\n");
    expect(stderrAll).toContain("node:fs");
    expect(stderrAll).toContain("readFileSync");
  });

  /**
   * L5.2 — tag vs fixture A (node:fs#readFileSync)
   * Contract: exit code 0, stdout contains a line with 'node:fs#readFileSync'.
   * (L5-I4: tag policy emits "foreign deps: pkg#export[, ...]" to stdout)
   */
  it("L5.2: --foreign-policy tag against fixture A exits 0 and stdout lists node:fs#readFileSync", async () => {
    const registryPath = join(suiteDir, "l5-2-registry.sqlite");
    const fixturePath = join(FIXTURE_DIR, "foreign-node-fs.ts");
    const logger = new CollectingLogger();

    const code = await shave(
      [fixturePath, "--registry", registryPath, "--foreign-policy", "tag"],
      logger,
    );

    expect(code).toBe(0);
    // stdout must include the foreign deps summary token (L5-I4).
    const stdoutAll = logger.logLines.join("\n");
    expect(stdoutAll).toContain("node:fs#readFileSync");
  });

  /**
   * L5.3 — allow vs fixture A (node:fs#readFileSync)
   * Contract: exit code 0, NO "foreign deps:" summary line in any output.
   * (L5-I5: allow policy silently accepts; no summary emitted)
   */
  it("L5.3: --foreign-policy allow against fixture A exits 0 with no foreign-deps summary", async () => {
    const registryPath = join(suiteDir, "l5-3-registry.sqlite");
    const fixturePath = join(FIXTURE_DIR, "foreign-node-fs.ts");
    const logger = new CollectingLogger();

    const code = await shave(
      [fixturePath, "--registry", registryPath, "--foreign-policy", "allow"],
      logger,
    );

    expect(code).toBe(0);
    // Neither stdout nor stderr should contain a foreign-deps summary (L5-I5).
    const allOutput = [...logger.logLines, ...logger.errLines].join("\n");
    expect(allOutput).not.toContain("foreign deps:");
  });

  /**
   * L5.4 — Default (flag omitted) against fixture A behaves identically to tag.
   * Contract: exit code 0, stdout lists 'node:fs#readFileSync'.
   * (I-X3: FOREIGN_POLICY_DEFAULT is 'tag'; omitting the flag must use that default)
   */
  it("L5.4: default (no --foreign-policy) against fixture A behaves like tag", async () => {
    const registryPath = join(suiteDir, "l5-4-registry.sqlite");
    const fixturePath = join(FIXTURE_DIR, "foreign-node-fs.ts");
    const logger = new CollectingLogger();

    // No --foreign-policy flag; FOREIGN_POLICY_DEFAULT ('tag') must be used.
    const code = await shave([fixturePath, "--registry", registryPath], logger);

    expect(code).toBe(0);
    const stdoutAll = logger.logLines.join("\n");
    expect(stdoutAll).toContain("node:fs#readFileSync");
  });

  /**
   * L5.5 — tag vs fixture B (sqlite-vec#load aliased as loadVec)
   * Contract: exit code 0, stdout lists 'sqlite-vec#load'.
   * (L5-I4: the aliased export is classified by the original name, not the local alias)
   */
  it("L5.5: --foreign-policy tag against fixture B exits 0 and lists sqlite-vec#load", async () => {
    const registryPath = join(suiteDir, "l5-5-registry.sqlite");
    const fixturePath = join(FIXTURE_DIR, "foreign-sqlite-vec.ts");
    const logger = new CollectingLogger();

    const code = await shave(
      [fixturePath, "--registry", registryPath, "--foreign-policy", "tag"],
      logger,
    );

    expect(code).toBe(0);
    const stdoutAll = logger.logLines.join("\n");
    expect(stdoutAll).toContain("sqlite-vec#load");
  });

  /**
   * L5.6 — tag vs fixture C (ts-morph#Project)
   * Contract: exit code 0, stdout lists 'ts-morph#Project'.
   * Real-path check: ts-morph is the actual installed package; no mocking.
   */
  it("L5.6: --foreign-policy tag against fixture C exits 0 and lists ts-morph#Project", async () => {
    const registryPath = join(suiteDir, "l5-6-registry.sqlite");
    const fixturePath = join(FIXTURE_DIR, "foreign-ts-morph.ts");
    const logger = new CollectingLogger();

    const code = await shave(
      [fixturePath, "--registry", registryPath, "--foreign-policy", "tag"],
      logger,
    );

    expect(code).toBe(0);
    const stdoutAll = logger.logLines.join("\n");
    expect(stdoutAll).toContain("ts-morph#Project");
  });

  /**
   * L5.7 — Negative fixture under all three policies: no foreign-deps summary.
   * The negative fixture has only `import type` (erased), relative imports, and
   * workspace imports — none are foreign (L5-I1 / negative case).
   * Contract: under allow, reject, and tag — no foreign-deps summary and no
   * ForeignPolicyRejectError (exit 0 for all three policies).
   */
  it.each([
    ["allow", "l5-7a-registry.sqlite"],
    ["reject", "l5-7b-registry.sqlite"],
    ["tag", "l5-7c-registry.sqlite"],
  ] as const)(
    "L5.7: --foreign-policy %s against negative fixture produces no foreign-deps entries",
    async (policy, registryFile) => {
      const registryPath = join(suiteDir, registryFile);
      const fixturePath = join(FIXTURE_DIR, "foreign-negative.ts");
      const logger = new CollectingLogger();

      const code = await shave(
        [fixturePath, "--registry", registryPath, "--foreign-policy", policy],
        logger,
      );

      // No foreign deps → no rejection error and no summary line.
      expect(code).toBe(0);
      const allOutput = [...logger.logLines, ...logger.errLines].join("\n");
      expect(allOutput).not.toContain("foreign deps:");
    },
  );

  /**
   * L5.8 — tag vs combined fixture (node:fs#readFileSync + ts-morph#Project)
   * Contract: exit code 0, stdout lists both tokens in source-declaration order.
   * (L5-I4: "foreign deps: node:fs#readFileSync, ts-morph#Project")
   */
  it("L5.8: --foreign-policy tag against combined fixture lists both deps in source order", async () => {
    const registryPath = join(suiteDir, "l5-8-registry.sqlite");
    const fixturePath = join(FIXTURE_DIR, "foreign-combined.ts");
    const logger = new CollectingLogger();

    const code = await shave(
      [fixturePath, "--registry", registryPath, "--foreign-policy", "tag"],
      logger,
    );

    expect(code).toBe(0);
    const stdoutAll = logger.logLines.join("\n");
    // Both tokens must be present (L5-I4).
    expect(stdoutAll).toContain("node:fs#readFileSync");
    expect(stdoutAll).toContain("ts-morph#Project");
    // Source-declaration order: node:fs appears before ts-morph (L5-I4).
    expect(stdoutAll.indexOf("node:fs#readFileSync")).toBeLessThan(
      stdoutAll.indexOf("ts-morph#Project"),
    );
  });
});

// ---------------------------------------------------------------------------
// #1652: `yakcc shave` stores what it shaves, keyed on its graph
// ---------------------------------------------------------------------------

describe("shave stores its atoms with their graphs (#1652)", () => {
  it("stores each novel atom as a block keyed on its graph root, and counts a re-shave as present", async () => {
    const { createOfflineEmbeddingProvider } = await import("@yakcc/contracts");
    const { openRegistry } = await import("@yakcc/registry");
    const embeddings = createOfflineEmbeddingProvider();
    const dir = mkdtempSync(join(suiteDir, "store-"));
    const src = join(dir, "add.ts");
    writeFileSync(
      src,
      "/** Add two numbers. */\nexport function add(a: number, b: number): number {\n  return a + b;\n}\n",
    );
    const registryPath = join(dir, "registry.sqlite");

    const first = new CollectingLogger();
    expect(await shave([src, "--offline", "--registry", registryPath], first, { embeddings })).toBe(
      0,
    );
    expect(first.logLines).toContain("  stored: 1 new, 0 already present");

    const second = new CollectingLogger();
    expect(
      await shave([src, "--offline", "--registry", registryPath], second, { embeddings }),
    ).toBe(0);
    expect(second.logLines).toContain("  stored: 0 new, 1 already present");

    const reg = await openRegistry(registryPath, { embeddings });
    try {
      const [entry] = await reg.exportManifest();
      const block = await reg.getBlock(entry?.blockMerkleRoot as never);
      expect(block?.graphRoot).toMatch(/^[0-9a-f]{64}$/);
      const impl = await reg.getDucImplementation(
        block?.specHash as string,
        block?.graphRoot as string,
      );
      expect(impl?.blockMerkleRoot).toBe(block?.blockMerkleRoot);
    } finally {
      await reg.close();
    }
  }, 120_000);
});

// ---------------------------------------------------------------------------
// #1652: a Python file is raised per function and shaved into the registry
// ---------------------------------------------------------------------------

describe("shave <file.py> (#1652, DEC-CLI-SHAVE-PY-ROUTE-001)", () => {
  it("stores each function the raiser writes, and counts the refused ones by reason", async () => {
    const { createOfflineEmbeddingProvider } = await import("@yakcc/contracts");
    const { openRegistry } = await import("@yakcc/registry");
    const embeddings = createOfflineEmbeddingProvider();
    const dir = mkdtempSync(join(suiteDir, "py-"));
    const src = join(dir, "mathy.py");
    writeFileSync(
      src,
      [
        "def add(a, b):",
        '    """Add two numbers."""',
        "    return a + b",
        "",
        "async def later(x):",
        "    return x",
        "",
      ].join("\n"),
    );
    const registryPath = join(dir, "registry.sqlite");
    const logger = new CollectingLogger();
    expect(
      await shave([src, "--offline", "--registry", registryPath], logger, { embeddings }),
    ).toBe(0);
    expect(logger.logLines).toContain("  functions: 2 seen, 1 shaved, 1 refused");
    expect(logger.logLines).toContain("  stored: 1 new, 0 already present");
    expect(logger.logLines.some((l) => l.includes("raise: an async function: later"))).toBe(true);

    const reg = await openRegistry(registryPath, { embeddings });
    try {
      const entries = await reg.exportManifest();
      expect(entries).toHaveLength(1);
      const block = await reg.getBlock(entries[0]?.blockMerkleRoot as never);
      expect(block?.graphRoot).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      await reg.close();
    }
  }, 120_000);

  it("a function keeps its Python name, and floor division's helper is a function of its own", async () => {
    const { createOfflineEmbeddingProvider } = await import("@yakcc/contracts");
    const { openRegistry } = await import("@yakcc/registry");
    const embeddings = createOfflineEmbeddingProvider();
    const dir = mkdtempSync(join(suiteDir, "py-named-"));
    const src = join(dir, "halves.py");
    writeFileSync(src, "def half_down(n):\n    return n // 2\n");
    const registryPath = join(dir, "registry.sqlite");
    const logger = new CollectingLogger();
    expect(
      await shave([src, "--offline", "--registry", registryPath], logger, { embeddings }),
    ).toBe(0);
    expect(logger.logLines).toContain("  functions: 1 seen, 1 shaved, 0 refused");
    const reg = await openRegistry(registryPath, { embeddings });
    try {
      const blocks = await Promise.all(
        (await reg.exportManifest()).map((e) => reg.getBlock(e.blockMerkleRoot)),
      );
      const sources = blocks.map((b) => b?.implSource ?? "").join("\n");
      expect(sources).toContain("export function half_down(");
      expect(sources).not.toContain("export function f(");
    } finally {
      await reg.close();
    }
  }, 120_000);

  it("each function and each helper it calls is one atom, whole, and a receiver stores every graph", async () => {
    const { createOfflineEmbeddingProvider } = await import("@yakcc/contracts");
    const { openRegistry } = await import("@yakcc/registry");
    const { serveRegistry } = await import("@yakcc/federation");
    const { runFederation } = await import("./federation.js");
    const embeddings = createOfflineEmbeddingProvider();
    const dir = mkdtempSync(join(suiteDir, "py-whole-"));
    const src = join(dir, "digits.py");
    writeFileSync(
      src,
      [
        "def digit_sum(n):",
        '    """Sum of the decimal digits of a non-negative integer."""',
        "    total = 0",
        "    while n > 0:",
        "        total += n % 10",
        "        n //= 10",
        "    return total",
        "",
        "def is_palindrome(s):",
        '    """Whether a string reads the same backwards."""',
        "    return s == s[::-1]",
        "",
      ].join("\n"),
    );
    const registryPath = join(dir, "registry.sqlite");
    const logger = new CollectingLogger();
    expect(
      await shave([src, "--offline", "--registry", registryPath], logger, { embeddings }),
    ).toBe(0);
    expect(logger.logLines).toContain("  functions: 2 seen, 2 shaved, 0 refused");
    // The two functions and the two helpers they call (`__divmod`, `__slice`): not fragments.
    expect(logger.logLines).toContain("  stored: 4 new, 0 already present");
    const reg = await openRegistry(registryPath, { embeddings });
    const served = await serveRegistry(reg, { port: 0 });
    try {
      const blocks = await Promise.all(
        (await reg.exportManifest()).map((e) => reg.getBlock(e.blockMerkleRoot)),
      );
      const names = blocks
        .map((b) => /export function (\w+)\(/.exec(b?.implSource ?? "")?.[1])
        .sort();
      expect(names).toEqual(["__divmod", "__slice", "digit_sum", "is_palindrome"]);
      // A receiver (#1652: before, 6 of 11 graphs were refused as not closed).
      const mirrored = new CollectingLogger();
      expect(
        await runFederation(
          ["mirror", "--remote", served.url, "--registry", join(dir, "mirror.sqlite")],
          mirrored,
          { embeddings },
        ),
      ).toBe(0);
      const report = JSON.parse(mirrored.logLines.join("\n")) as {
        duc: { stored: number; refused: unknown[] };
      };
      expect(report.duc.refused).toEqual([]);
      expect(report.duc.stored).toBe(4);
    } finally {
      await served.close();
      await reg.close();
    }
  }, 240_000);

  it("--function picks one function; a name the module does not define is an error", async () => {
    const dir = mkdtempSync(join(suiteDir, "py-one-"));
    const src = join(dir, "m.py");
    writeFileSync(src, "def one(x):\n    return x + 1\n\ndef two(x):\n    return x * 2\n");
    const { createOfflineEmbeddingProvider } = await import("@yakcc/contracts");
    const embeddings = createOfflineEmbeddingProvider();
    const registryPath = join(dir, "registry.sqlite");
    const ok = new CollectingLogger();
    expect(
      await shave([src, "--offline", "--function", "two", "--registry", registryPath], ok, {
        embeddings,
      }),
    ).toBe(0);
    expect(ok.logLines).toContain("  functions: 1 seen, 1 shaved, 0 refused");
    const missing = new CollectingLogger();
    expect(
      await shave([src, "--offline", "--function", "three", "--registry", registryPath], missing, {
        embeddings,
      }),
    ).toBe(1);
    expect(missing.errLines.join("\n")).toContain("no function three");
  }, 120_000);
});

// ---------------------------------------------------------------------------
// #1652: a directory — every source file, refusals counted by reason
// ---------------------------------------------------------------------------

describe("shave <file>: catalogued as its directory's shave catalogues it (#2402)", () => {
  it("names the file's definitions as roots of the directory's package, and keeps its siblings'", async () => {
    const { mkdirSync } = await import("node:fs");
    const { createOfflineEmbeddingProvider } = await import("@yakcc/contracts");
    const embeddings = createOfflineEmbeddingProvider();
    const root = mkdtempSync(join(suiteDir, "file-"));
    const dir = join(root, "src-ld");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "days.ts"),
      "/** The number of days in a month (1-12) of a Gregorian year. */\nexport function daysInMonth(year: number, month: number): number {\n  if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;\n  return [4, 6, 9, 11].includes(month) ? 30 : 31;\n}\n",
    );
    writeFileSync(
      join(dir, "twice.ts"),
      "/** Twice a number. */\nexport function twice(x: number): number {\n  return 2 * x;\n}\n",
    );
    const registryPath = join(root, "registry.sqlite");
    for (const file of ["twice.ts", "days.ts"]) {
      const logger = new CollectingLogger();
      expect(
        await shave([join(dir, file), "--offline", "--registry", registryPath], logger, {
          embeddings,
        }),
      ).toBe(0);
      expect(logger.logLines).toContain(
        "  roots: 1 named (1 exported, 1 with a graph) as src-ld; its module stored whole",
      );
    }
    const db = new Database(registryPath, { readonly: true });
    try {
      const ids = (
        db.prepare("SELECT id FROM root_names WHERE pkg = ? ORDER BY id").all("src-ld") as {
          id: string;
        }[]
      ).map((r) => r.id);
      expect(ids).toEqual(["days.ts#daysInMonth", "twice.ts#twice"]);
      const modules = db.prepare("SELECT COUNT(*) AS n FROM duc_modules").get() as { n: number };
      expect(modules.n).toBe(2);
    } finally {
      db.close();
    }
  });
});

describe("shave <dir> (#1652, DEC-CLI-SHAVE-DIR-001)", () => {
  it("shaves every TypeScript and Python source, skips tests and dependencies, counts refusals", async () => {
    const { mkdirSync } = await import("node:fs");
    const { createOfflineEmbeddingProvider } = await import("@yakcc/contracts");
    const embeddings = createOfflineEmbeddingProvider();
    const root = mkdtempSync(join(suiteDir, "dir-"));
    const proj = join(root, "proj");
    mkdirSync(join(proj, "src"), { recursive: true });
    mkdirSync(join(proj, "node_modules", "dep"), { recursive: true });
    writeFileSync(
      join(proj, "src", "a.ts"),
      "/** Add. */\nexport function add(a: number, b: number): number {\n  return a + b;\n}\n",
    );
    writeFileSync(join(proj, "src", "a.test.ts"), "export const t = 1;\n");
    writeFileSync(join(proj, "node_modules", "dep", "x.ts"), "export const x = 1;\n");
    writeFileSync(join(proj, "src", "broken.ts"), "export function broken( {\n");
    writeFileSync(
      join(proj, "src", "m.py"),
      'def sq(x):\n    """Square."""\n    return x * x\n\nasync def nope(x):\n    return x\n',
    );
    const registryPath = join(root, "registry.sqlite");
    const logger = new CollectingLogger();
    expect(
      await shave([proj, "--offline", "--registry", registryPath], logger, { embeddings }),
    ).toBe(0);
    expect(logger.logLines).toContain("  files: 2 TypeScript/JavaScript, 1 Python");
    expect(logger.logLines).toContain("  Python functions: 2 seen, 1 shaved, 1 in the catalog");
    expect(logger.logLines).toContain("  stored: 2 new, 0 already present");
    expect(logger.logLines).toContain("  refused: 2");
    expect(logger.logLines.some((l) => l.includes(": src/broken.ts"))).toBe(true);
    expect(logger.logLines.some((l) => l.includes("raise: an async function: src/m.py:nope"))).toBe(
      true,
    );

    // The root catalog (#1657, #1309): the package's definitions, named, with their graph roots.
    expect(
      logger.logLines.some((l) => l.startsWith("  roots: 2 named (2 exported, 1 with a graph)")),
    ).toBe(true);
    const { roots } = await import("./roots.js");
    const listed = new CollectingLogger();
    expect(await roots(["--registry", registryPath, "--full"], listed, { embeddings })).toBe(0);
    // Largest first: the Python function's atom is larger than `add`, so `add` need not be first.
    expect(
      listed.logLines.some((l) =>
        /^[0-9a-f]{12} {2}proj › add\(a: number, b: number\) → number \[entry\]/.test(l),
      ),
    ).toBe(true);
    expect(listed.logLines.join("\n")).toContain("Add.");
    // The Python file's stored function joins the package's catalog (#1819).
    expect(listed.logLines.some((l) => /^[0-9a-f]{12} {2}proj › sq\(x\) \[entry\]/.test(l))).toBe(
      true,
    );

    // `yakcc query --roots` searches the catalog by rendered name (#1657).
    const { query } = await import("./query.js");
    const found = new CollectingLogger();
    expect(
      await query(["add two numbers", "--roots", "--registry", registryPath], found, {
        embeddings,
      }),
    ).toBe(0);
    // The catalog's three roots, ranked: two TypeScript definitions and the Python function (#1819).
    expect(found.logLines).toHaveLength(3);
    expect(found.logLines.join("\n")).toMatch(
      /^1\. similarity=-?[0-9.]+ graph=[0-9a-f-]{12} root=proj\/src\/\S+ closure=\d+ "proj › /m,
    );
    expect(found.logLines.join("\n")).toContain("root=proj/src/a.ts#add");

    // A root is emitted from its own graph (DEC-SHAVE-ROOT-GRAPHS-001).
    const emitted = new CollectingLogger();
    expect(
      await roots(["proj", "--emit", "src/a.ts#add", "--registry", registryPath], emitted, {
        embeddings,
      }),
    ).toBe(0);
    expect(emitted.logLines[0]).toMatch(/^\/\/ add: graph [0-9a-f]{64}, contract [0-9a-f]{64}/);
    expect(emitted.logLines.join("\n")).toMatch(/export function/);

    // Behavior fingerprints (#1658): stored at shave time, read by yakcc_check_duplicates from the
    // project registry with no index file.
    expect(
      logger.logLines.some((l) => /^ {2}behavior: [1-9]\d* of \d+ roots fingerprinted/.test(l)),
    ).toBe(true);
    const { makeCheckDuplicatesTool } = await import("@yakcc/mcp-registry/check-duplicates");
    const prevPath = process.env.YAKCC_REGISTRY_PATH;
    const prevIndex = process.env.YAKCC_BEHAVIOR_INDEX;
    process.env.YAKCC_REGISTRY_PATH = registryPath;
    Reflect.deleteProperty(process.env, "YAKCC_BEHAVIOR_INDEX");
    try {
      const out = await makeCheckDuplicatesTool().handler(
        {
          code: "function plus(x: number, y: number): number { return y + x; }",
          paramTypes: ["number", "number"],
          examples: [{ args: [2, 3], returns: 5 }],
        },
        undefined as never,
      );
      const r = JSON.parse((out[0] as { text: string }).text) as {
        neighbors: { id: string; verdict: string }[];
      };
      expect(r.neighbors[0]).toMatchObject({ id: "src/a.ts#add", verdict: "equivalent" });
    } finally {
      if (prevPath === undefined) Reflect.deleteProperty(process.env, "YAKCC_REGISTRY_PATH");
      else process.env.YAKCC_REGISTRY_PATH = prevPath;
      if (prevIndex !== undefined) process.env.YAKCC_BEHAVIOR_INDEX = prevIndex;
    }
  }, 180_000);
});

// ---------------------------------------------------------------------------
// #1652: C, C++ and Rust — the front end raises, each function one atom
// ---------------------------------------------------------------------------

describe("shave <file.c> (#1652, DEC-CLI-SHAVE-RAISED-ROUTE-001)", () => {
  it("stores each raised function as an atom keyed on its graph, calls linked", async () => {
    const { createOfflineEmbeddingProvider } = await import("@yakcc/contracts");
    const { openRegistry } = await import("@yakcc/registry");
    const embeddings = createOfflineEmbeddingProvider();
    const adler = join(HERE, "..", "..", "..", "duc", "vendor", "zlib", "adler32.c");
    const registryPath = join(mkdtempSync(join(suiteDir, "c-")), "registry.sqlite");
    const logger = new CollectingLogger();
    expect(
      await shave([adler, "--offline", "--registry", registryPath], logger, { embeddings }),
    ).toBe(0);
    // `adler32_combine_` returns `sum1 | (sum2 << 16n)` on BigInts. Until format version 4 the
    // types check inferred it as integer (#1760), so it and the two functions that call it were
    // refused; now all five are stored.
    expect(logger.logLines).toContain(
      "  functions: 5 seen, 5 raised, 5 stored, 0 refused; 0 external names",
    );
    // The front end's evidence (#1652 item 4): adler32's two scalar functions, with lane:c's
    // pointer vectors (#1683) the two that take a buffer, and the static `adler32_combine_` all
    // reproduce the native original's vectors.
    expect(logger.logLines).toContain(
      "  evidence: 5 reproduce the native original's vectors (conforming)",
    );
    const reg = await openRegistry(registryPath, { embeddings });
    try {
      const blocks = await Promise.all(
        (await reg.exportManifest()).map((e) => reg.getBlock(e.blockMerkleRoot)),
      );
      expect(blocks).toHaveLength(5);
      for (const b of blocks) expect(b?.graphRoot).toMatch(/^[0-9a-f]{64}$/);
      const adler = blocks.find((b) => b?.implSource.includes("export function adler32("));
      const impl = await reg.getDucImplementation(
        adler?.specHash as string,
        adler?.graphRoot as string,
      );
      expect(impl?.links.map((l) => l.symbol)).toEqual(["adler32_z"]);
      expect(impl?.trustLevel).toBe("conforming");
      const vectors = JSON.parse(impl?.evidence ?? "[]") as { inputs: string[]; output: string }[];
      expect(vectors.length).toBeGreaterThan(10);
      expect(vectors[0]?.inputs).toHaveLength(3);
    } finally {
      await reg.close();
    }
  }, 300_000);
});

describe("a raised unit's roots in the catalog (#1819, DEC-CLI-SHAVE-RAISED-ROOTS-001)", () => {
  it("lists each C function nothing else in the shave calls, with its graph root, and emit takes it", async () => {
    const { createOfflineEmbeddingProvider } = await import("@yakcc/contracts");
    const embeddings = createOfflineEmbeddingProvider();
    const dir = mkdtempSync(join(suiteDir, "c-roots-"));
    const file = join(dir, "sum.c");
    writeFileSync(
      file,
      // Values only; TypeScript defines C's memory and statics too since #2130, refusing only a
      // closure that needs the C library's startup.
      "/* The sum 0 + 1 + ... + n. */\nunsigned sum_to(unsigned n) { return n == 0 ? 0u : n + sum_to(n - 1); }\nunsigned use_sum(unsigned n) { return sum_to(n) + 1u; }\n",
    );
    const registryPath = join(dir, "registry.sqlite");
    expect(
      await shave([file, "--offline", "--registry", registryPath], new CollectingLogger(), {
        embeddings,
      }),
    ).toBe(0);
    const { roots } = await import("./roots.js");
    const listed = new CollectingLogger();
    expect(await roots(["--registry", registryPath], listed, { embeddings })).toBe(0);
    // `sum_to` is called by `use_sum` (and by itself): only `use_sum` is a root.
    expect(listed.logLines).toHaveLength(1);
    expect(listed.logLines[0]).toMatch(
      /^[0-9a-f]{12} {2}sum\.c › use_sum\(p1: u32\) → u32 \[entry\] {2}\(closure 1, /,
    );
    const root = listed.logLines[0]?.slice(0, 12) as string;
    const { emit } = await import("./emit.js");
    const out = join(dir, "out");
    expect(
      await emit(
        [root, "--target", "ts", "-o", out, "--registry", registryPath],
        new CollectingLogger(),
        {
          embeddings,
        },
      ),
    ).toBe(0);
  }, 300_000);
});

describe("a shaved package's notice (#2960 row 6)", () => {
  it("records the licence text and copyright lines of a package directory, and none for one without", async () => {
    const { createOfflineEmbeddingProvider } = await import("@yakcc/contracts");
    const embeddings = createOfflineEmbeddingProvider();
    const dir = mkdtempSync(join(suiteDir, "notice-"));
    const pkg = join(dir, "noticelib");
    mkdirSync(pkg);
    writeFileSync(
      join(pkg, "package.json"),
      JSON.stringify({ name: "noticelib", version: "1.2.3", license: "MIT", author: "Ada" }),
    );
    const licence =
      "MIT License\n\nCopyright (c) 2021 Ada Lovelace\n\nPermission is hereby granted, free of charge.\n";
    writeFileSync(join(pkg, "LICENSE"), licence);
    writeFileSync(
      join(pkg, "index.js"),
      "export function clampTo(x, lo, hi) { return x < lo ? lo : x > hi ? hi : x; }\n",
    );
    const bare = join(dir, "barelib");
    mkdirSync(bare);
    writeFileSync(
      join(bare, "package.json"),
      JSON.stringify({ name: "barelib", version: "0.1.0" }),
    );
    writeFileSync(join(bare, "index.js"), "export function twice(x) { return x + x; }\n");
    const registryPath = join(dir, "registry.sqlite");
    for (const p of [pkg, bare])
      expect(
        await shave([p, "--offline", "--registry", registryPath], new CollectingLogger(), {
          embeddings,
        }),
      ).toBe(0);
    const { openRegistry } = await import("@yakcc/registry");
    const registry = await openRegistry(registryPath, { embeddings });
    try {
      expect(await registry.getNotice?.("noticelib@1.2.3")).toEqual({
        file: "LICENSE",
        text: licence,
        copyright: ["Copyright (c) 2021 Ada Lovelace"],
        author: "Ada",
      });
      // No licence file: recorded with none, never made up from the author.
      expect(await registry.getNotice?.("barelib@0.1.0")).toEqual({
        file: null,
        text: null,
        copyright: [],
        author: null,
      });
    } finally {
      await registry.close();
    }
  }, 300_000);
});

describe("a raised unit's source identity and licence (#2130 ask 5)", () => {
  it("records the C files its roots are in, with the licence --licence gives", async () => {
    const { createOfflineEmbeddingProvider } = await import("@yakcc/contracts");
    const embeddings = createOfflineEmbeddingProvider();
    const dir = mkdtempSync(join(suiteDir, "c-licence-"));
    const file = join(dir, "pages.c");
    writeFileSync(
      file,
      "#include <stdint.h>\nuint64_t pages_for_bytes(uint64_t bytes) { return (bytes + 4095) >> 12; }\n",
    );
    const registryPath = join(dir, "registry.sqlite");
    expect(
      await shave(
        [file, "--offline", "--registry", registryPath, "--licence", "Zlib"],
        new CollectingLogger(),
        { embeddings },
      ),
    ).toBe(0);
    const { openRegistry } = await import("@yakcc/registry");
    const registry = await openRegistry(registryPath, { embeddings });
    try {
      const rows = (await registry.listSources?.("pages.c")) ?? [];
      expect(rows.map((r) => [r.file, r.licence, r.rootPath])).toEqual([["pages.c", "Zlib", dir]]);
      expect(rows[0]?.sha256).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      await registry.close();
    }
  }, 300_000);

  it("records files a compile database names outside its own directory, where they are", async () => {
    // commons/c-libraries.json's llhttp: its compile database is written elsewhere, named after it.
    const { createOfflineEmbeddingProvider } = await import("@yakcc/contracts");
    const embeddings = createOfflineEmbeddingProvider();
    const dir = mkdtempSync(join(suiteDir, "c-cdb-"));
    mkdirSync(join(dir, "lib", "src"), { recursive: true });
    mkdirSync(join(dir, "lib", "include"), { recursive: true });
    writeFileSync(join(dir, "lib", "include", "twice.h"), "unsigned twice(unsigned x);\n");
    writeFileSync(
      join(dir, "lib", "src", "twice.c"),
      '#include "twice.h"\nunsigned twice(unsigned x) { return x + x; }\n',
    );
    mkdirSync(join(dir, "work", "twicelib"), { recursive: true });
    const db = join(dir, "work", "twicelib", "compile_commands.json");
    writeFileSync(
      db,
      JSON.stringify([
        {
          directory: join(dir, "lib", "src"),
          file: join(dir, "lib", "src", "twice.c"),
          arguments: ["clang", "-c", `-I${join(dir, "lib", "include")}`, "twice.c"],
        },
      ]),
    );
    const registryPath = join(dir, "registry.sqlite");
    expect(
      await shave(
        [db, "--offline", "--registry", registryPath, "--licence", "MIT"],
        new CollectingLogger(),
        { embeddings },
      ),
    ).toBe(0);
    const { openRegistry } = await import("@yakcc/registry");
    const registry = await openRegistry(registryPath, { embeddings });
    try {
      const rows = (await registry.listSources?.("twicelib")) ?? [];
      expect(rows.map((r) => [r.file, r.licence, r.rootPath])).toEqual([
        ["twice.c", "MIT", join(dir, "lib", "src")],
      ]);
    } finally {
      await registry.close();
    }
  }, 300_000);

  it("refuses a --licence that differs from the one the package declares", () => {
    const row = {
      pkg: "p",
      file: "a.js",
      version: "1.0.0",
      commit: null,
      sha256: "aa",
      shavedAt: 1,
      rootPath: "/p",
      licence: "MIT",
    };
    expect(() => withLicence([row], "Apache-2.0")).toThrow(
      /--licence Apache-2.0, but the package declares MIT/,
    );
    expect(withLicence([row], "MIT")).toEqual([row]);
    expect(withLicence([{ ...row, licence: null }], "ISC")[0]?.licence).toBe("ISC");
    expect(withLicence([row], undefined)).toEqual([row]);
  });
});

describe("shave <file.rs> (#1652, DEC-CLI-SHAVE-RAISED-ROUTE-001)", () => {
  const hasRustc = (() => {
    try {
      execFileSync("rustc", ["--version"], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  })();
  it.skipIf(!hasRustc)(
    "raises one Rust file from rustc's IR and stores its function with evidence",
    async () => {
      const { createOfflineEmbeddingProvider } = await import("@yakcc/contracts");
      const { openRegistry } = await import("@yakcc/registry");
      const embeddings = createOfflineEmbeddingProvider();
      const dir = mkdtempSync(join(suiteDir, "rs-"));
      const src = join(dir, "fletch.rs");
      writeFileSync(
        src,
        [
          "/// Fletcher-16 checksum of a byte buffer.",
          "#[no_mangle]",
          'pub extern "C" fn fletcher16(data: *const u8, len: usize) -> u16 {',
          "    let bytes = unsafe { std::slice::from_raw_parts(data, len) };",
          "    let (mut a, mut b) = (0u16, 0u16);",
          "    for &x in bytes {",
          "        a = (a + x as u16) % 255;",
          "        b = (b + a) % 255;",
          "    }",
          "    (b << 8) | a",
          "}",
          "",
        ].join("\n"),
      );
      const registryPath = join(dir, "registry.sqlite");
      const logger = new CollectingLogger();
      expect(
        await shave([src, "--offline", "--registry", registryPath], logger, { embeddings }),
      ).toBe(0);
      expect(logger.logLines).toContain(`Shaved ${src} (rust):`);
      expect(logger.logLines).toContain(
        "  evidence: 1 reproduce the native original's vectors (conforming)",
      );
      const reg = await openRegistry(registryPath, { embeddings });
      try {
        const blocks = await Promise.all(
          (await reg.exportManifest()).map((e) => reg.getBlock(e.blockMerkleRoot)),
        );
        expect(blocks.some((b) => b?.implSource.includes("export function fletcher16("))).toBe(
          true,
        );
      } finally {
        await reg.close();
      }
    },
    300_000,
  );
});

// ---------------------------------------------------------------------------
// DEC-SHAVE-ATOM-REFUSAL-001: a gate refuses an atom, not its file
// ---------------------------------------------------------------------------

describe("a gate's refusal of one atom keeps the file's others (DEC-SHAVE-ATOM-REFUSAL-001)", () => {
  it("stores the atoms the gates admit and lists the refused one with its reason", async () => {
    const { createOfflineEmbeddingProvider } = await import("@yakcc/contracts");
    const embeddings = createOfflineEmbeddingProvider();
    const dir = mkdtempSync(join(suiteDir, "refuse-"));
    const src = join(dir, "mixed.ts");
    writeFileSync(
      src,
      [
        "/** Add one. */",
        "export function inc(a: number): number {",
        "  return a + 1;",
        "}",
        "/** Calls something nobody declares. */",
        "export function bad(): number {",
        "  return mysteryNobodyDeclares();",
        "}",
        "",
      ].join("\n"),
    );
    const logger = new CollectingLogger();
    const code = await shave(
      [src, "--offline", "--registry", join(dir, "registry.sqlite")],
      logger,
      { embeddings },
    );
    // Before DEC-SHAVE-ATOM-REFUSAL-001 the gate's throw failed the whole file (exit 1, "shave
    // failed"); now the refusal is recorded with its reason and the shave goes on.
    expect(code).toBe(0);
    expect(logger.errLines.join("\n")).not.toContain("shave failed");
    expect(logger.logLines).toContain("  refused: 1 atom(s), the file's others stored");
    expect(logger.logLines.some((l) => l.includes("mysteryNobodyDeclares"))).toBe(true);
  }, 120_000);
});

// ---------------------------------------------------------------------------
// #1421, #1838: the registry the CLI hands shave keeps what the verifier decided
// ---------------------------------------------------------------------------

describe("shave keeps the L2 verdict (#1421)", () => {
  it("a function with @requires and @ensures is verified and its verdict stored", async () => {
    const dir = join(suiteDir, "l2");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "bound.ts"),
      [
        "/**",
        " * Bound a reading between a floor and a ceiling.",
        " * @requires floor <= ceiling",
        " * @requires reading === reading",
        " * @ensures result >= floor",
        " * @ensures result <= ceiling",
        " */",
        "export function boundReading(reading: number, floor: number, ceiling: number): number {",
        "  return reading < floor ? floor : reading > ceiling ? ceiling : reading;",
        "}",
        "",
      ].join("\n"),
    );
    const registryPath = join(suiteDir, "l2-registry.sqlite");
    const code = await shave(
      [dir, "--offline", "--registry", registryPath],
      new CollectingLogger(),
    );
    expect(code).toBe(0);
    // The verdict as the registry keeps it, read beside the block it is for.
    const db = new Database(registryPath, { readonly: true });
    try {
      const rows = db
        .prepare(
          "SELECT v.verdict FROM l2_verdicts v JOIN blocks b ON b.block_merkle_root = v.block_merkle_root",
        )
        .all() as { verdict: string }[];
      expect(rows.map((r) => r.verdict)).toEqual(["proven"]);
    } finally {
      db.close();
    }
  }, 300_000);
});

describe("shaveEmbeddings: --offline fetches nothing (#1667)", () => {
  it("offline, the local model from its cache only: a model not cached is the error, not a download", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-model-cache-"));
    const { env } = await import("@xenova/transformers");
    const before = { cacheDir: env.cacheDir, allowRemoteModels: env.allowRemoteModels };
    const saved = process.env.YAKCC_MODEL_CACHE;
    process.env.YAKCC_MODEL_CACHE = dir;
    try {
      const chosen = shaveEmbeddings(true, undefined, {});
      if (!("embeddings" in chosen) || chosen.embeddings === undefined)
        throw new Error("expected an embedder");
      await expect(chosen.embeddings.embed("x")).rejects.toThrow("bge model not cached");
    } finally {
      if (saved === undefined) Reflect.deleteProperty(process.env, "YAKCC_MODEL_CACHE");
      else process.env.YAKCC_MODEL_CACHE = saved;
      env.cacheDir = before.cacheDir;
      env.allowRemoteModels = before.allowRemoteModels;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a hosted provider offline, and leaves the registry's choice online", () => {
    const refused = shaveEmbeddings(true, undefined, { YAKCC_EMBEDDING_PROVIDER: "openai" });
    expect(refused).toEqual({
      refused:
        "--offline fetches nothing, and YAKCC_EMBEDDING_PROVIDER=openai embeds over the network: unset it, or shave without --offline",
    });
    expect(shaveEmbeddings(false, undefined, { YAKCC_EMBEDDING_PROVIDER: "openai" })).toEqual({});
  });
});
