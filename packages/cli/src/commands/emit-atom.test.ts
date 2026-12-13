// SPDX-License-Identifier: Apache-2.0
//
// emit-atom.test.ts — unit + integration tests for `yakcc emit-atom`
//
// @decision DEC-WI954-006
// @title Worked example in yakcc-discovery.md: clamp(value, min, max)
// @status accepted
// @rationale Small, complete atom with two clear property-test cases (bounded + idempotent).
//   The clamp fixture is reproduced here as the canonical test corpus for emit-atom.
//
// @decision DEC-WI954-012
// @title Fixture layout: packages/cli/src/commands/__fixtures__/emit-atom/
// @status accepted
// @rationale Contains: clamp-green (happy path), clamp-strict-violation (exit 3),
//   clamp-bad-spec (exit 2), clamp-failing-tests (exit 5), clamp-bad-manifest (exit 4).
//
// Coverage map (required by Evaluation Contract §5.1):
//   - Argv parsing: missing positional → exit 1
//   - Missing files in dir: each required file absent → exit 1 with named-file error
//   - Spec invalid: clamp-bad-spec → exit 2; storeBlock NOT called
//   - Strict-subset violation: clamp-strict-violation → exit 3; storeBlock NOT called
//   - Manifest invalid: clamp-bad-manifest → exit 4; storeBlock NOT called
//   - Property test failure: clamp-failing-tests → exit 5; storeBlock NOT called
//   - Happy path: clamp-green → exit 0; stored: <root> printed
//   - --json output: clamp-green → valid JSON with merkleRoot, specHash, stored:true
//   - Round-trip persistence: emit-atom on green, then selectBlocks confirms storage
//   - --skip-tests bypass: failing fixture still stores when --skip-tests set
//   - Custom --registry honored
//   - Exit code enumeration: all six codes (0..6) covered by at least one test

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mergeBehavior } from "@yakcc/mcp-registry/behavior-build";
import { makeCheckDuplicatesTool, recordLinksIn } from "@yakcc/mcp-registry/check-duplicates";
import { runAtomTestsOn } from "@yakcc/mcp-registry/property-tests";
import { openRegistry } from "@yakcc/registry";
import { describe, expect, it } from "vitest";
import { CollectingLogger, runCli } from "../index.js";
import {
  EMIT_ATOM_EXIT_MANIFEST_INVALID,
  EMIT_ATOM_EXIT_OK,
  EMIT_ATOM_EXIT_SPEC_INVALID,
  EMIT_ATOM_EXIT_STOREBLOCK_FAILED,
  EMIT_ATOM_EXIT_STRICT_SUBSET,
  EMIT_ATOM_EXIT_TESTS_FAILED,
  EMIT_ATOM_EXIT_USAGE,
  atomBehaviorPkg,
  emitAtom,
} from "./emit-atom.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Path to the emit-atom fixture directory. */
const FIXTURES_DIR = new URL("../commands/__fixtures__/emit-atom", import.meta.url).pathname;

function fixtureDir(name: string): string {
  return join(FIXTURES_DIR, name);
}

/** Create a temp registry path that is cleaned up after use. */
function tempRegistryPath(): string {
  const dir = mkdirSync(join(tmpdir(), `emit-atom-test-${Date.now()}`), {
    recursive: true,
  }) as string | undefined;
  const base = dir ?? join(tmpdir(), `emit-atom-test-${Date.now()}`);
  return join(base, "registry.sqlite");
}

// ---------------------------------------------------------------------------
// Argv parsing / usage errors
// ---------------------------------------------------------------------------

describe("emit-atom: argv parsing", () => {
  it("exits 1 when no positional directory is given", async () => {
    const logger = new CollectingLogger();
    const code = await emitAtom([], logger);
    expect(code).toBe(EMIT_ATOM_EXIT_USAGE);
    expect(logger.errLines.some((l) => l.includes("requires a <directory>"))).toBe(true);
  });

  it("exits 1 when an unknown flag is passed", async () => {
    const logger = new CollectingLogger();
    const code = await emitAtom(["--totally-unknown-flag", "/dev/null"], logger);
    expect(code).toBe(EMIT_ATOM_EXIT_USAGE);
  });

  it("exits 1 when the directory does not exist", async () => {
    const logger = new CollectingLogger();
    const code = await emitAtom(["/does/not/exist/at/all"], logger);
    expect(code).toBe(EMIT_ATOM_EXIT_USAGE);
    expect(logger.errLines.some((l) => l.includes("not found"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Missing required files
// ---------------------------------------------------------------------------

describe("emit-atom: missing required files", () => {
  const requiredFiles = [
    "spec.yak",
    "impl.ts",
    join("proof", "manifest.json"),
    join("proof", "tests.fast-check.ts"),
  ];

  for (const missing of requiredFiles) {
    it(`exits 1 with named-file error when ${missing} is absent`, async () => {
      // Build a complete fixture dir, then unlink the target file temporarily.
      // Instead, use a temp dir with only some files present.
      const tmpDir = join(tmpdir(), `emit-atom-missing-${Date.now()}-${Math.random()}`);
      mkdirSync(join(tmpDir, "proof"), { recursive: true });

      // Write all files EXCEPT the one we want missing.
      const allFiles = [
        {
          rel: "spec.yak",
          content:
            '{"name":"x","inputs":[],"outputs":[],"preconditions":[],"postconditions":[],"invariants":[],"effects":[],"level":"L0","behavior":"x","guarantees":[],"errorConditions":[],"nonFunctional":{"purity":"pure","threadSafety":"safe"},"propertyTests":[]}',
        },
        { rel: "impl.ts", content: "export const x = 1;" },
        {
          rel: join("proof", "manifest.json"),
          content: '{"artifacts":[{"kind":"property_tests","path":"tests.fast-check.ts"}]}',
        },
        { rel: join("proof", "tests.fast-check.ts"), content: "export {};" },
      ];

      for (const f of allFiles) {
        if (f.rel !== missing) {
          writeFileSync(join(tmpDir, f.rel), f.content, "utf-8");
        }
      }

      const logger = new CollectingLogger();
      const code = await emitAtom([tmpDir], logger);

      expect(code).toBe(EMIT_ATOM_EXIT_USAGE);
      // Error message names the missing file path component.
      const missingBasename = missing.split(/[\\/]/).at(-1) ?? missing;
      expect(logger.errLines.some((l) => l.includes(missingBasename))).toBe(true);

      rmSync(tmpDir, { recursive: true, force: true });
    });
  }
});

// ---------------------------------------------------------------------------
// Gate: spec invalid (exit 2)
// ---------------------------------------------------------------------------

describe("emit-atom: gate spec-invalid (exit 2)", () => {
  it("exits 2 for clamp-bad-spec fixture (missing 'level' field)", async () => {
    const logger = new CollectingLogger();
    const code = await emitAtom([fixtureDir("clamp-bad-spec"), "--registry", ":memory:"], logger);
    expect(code).toBe(EMIT_ATOM_EXIT_SPEC_INVALID);
    expect(logger.errLines.some((l) => l.includes("gate:spec-invalid"))).toBe(true);
    expect(logger.errLines.some((l) => l.includes("validateSpecYak"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Gate: strict-subset violation (exit 3)
// ---------------------------------------------------------------------------

describe("emit-atom: gate strict-subset (exit 3)", () => {
  it("exits 3 for clamp-strict-violation fixture (eval() in impl)", async () => {
    const logger = new CollectingLogger();
    const code = await emitAtom(
      [fixtureDir("clamp-strict-violation"), "--registry", ":memory:"],
      logger,
    );
    expect(code).toBe(EMIT_ATOM_EXIT_STRICT_SUBSET);
    expect(logger.errLines.some((l) => l.includes("gate:strict-subset"))).toBe(true);
    expect(logger.errLines.some((l) => l.includes("eval"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Gate: manifest invalid (exit 4)
// ---------------------------------------------------------------------------

describe("emit-atom: gate manifest-invalid (exit 4)", () => {
  it("exits 4 for clamp-bad-manifest fixture (smt_cert artifact kind, L2+-only)", async () => {
    const logger = new CollectingLogger();
    const code = await emitAtom(
      [fixtureDir("clamp-bad-manifest"), "--registry", ":memory:"],
      logger,
    );
    expect(code).toBe(EMIT_ATOM_EXIT_MANIFEST_INVALID);
    expect(logger.errLines.some((l) => l.includes("gate:manifest-invalid"))).toBe(true);
    expect(logger.errLines.some((l) => l.includes("validateProofManifestL0"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Gate: property tests failed (exit 5)
// ---------------------------------------------------------------------------

describe("emit-atom: gate tests-failed (exit 5)", () => {
  it("exits 5 for clamp-failing-tests fixture (broken impl, fast-check catches it)", async () => {
    const logger = new CollectingLogger();
    const code = await emitAtom(
      [fixtureDir("clamp-failing-tests"), "--registry", ":memory:"],
      logger,
    );
    expect(code).toBe(EMIT_ATOM_EXIT_TESTS_FAILED);
    expect(logger.errLines.some((l) => l.includes("gate:tests-failed"))).toBe(true);
    // fast-check should surface the counterexample in stderr
    expect(
      logger.errLines.some((l) => l.includes("Counterexample") || l.includes("Property failed")),
    ).toBe(true);
    // storeBlock must NOT have been called — log lines must not contain "stored:"
    expect(logger.logLines.some((l) => l.startsWith("stored:"))).toBe(false);
  }, 15000);
});

// ---------------------------------------------------------------------------
// Happy path: exit 0 + storeBlock called
// ---------------------------------------------------------------------------

describe("emit-atom: happy path (exit 0)", () => {
  it("stores the clamp-green triplet and prints stored: <root>", async () => {
    const registryPath = tempRegistryPath();
    const logger = new CollectingLogger();
    const code = await emitAtom([fixtureDir("clamp-green"), "--registry", registryPath], logger);
    expect(code).toBe(EMIT_ATOM_EXIT_OK);
    // One log line starting with "stored: "
    const storedLine = logger.logLines.find((l) => l.startsWith("stored: "));
    expect(storedLine).toBeDefined();
    const root = storedLine?.slice("stored: ".length);
    expect(root).toHaveLength(64); // BlockMerkleRoot is a 64-char hex string
  }, 15000);

  it("--json output returns valid JSON with merkleRoot, specHash, stored:true", async () => {
    const registryPath = tempRegistryPath();
    const logger = new CollectingLogger();
    const code = await emitAtom(
      [fixtureDir("clamp-green"), "--registry", registryPath, "--json"],
      logger,
    );
    expect(code).toBe(EMIT_ATOM_EXIT_OK);
    const jsonLine = logger.logLines.find((l) => l.startsWith("{"));
    expect(jsonLine).toBeDefined();
    if (jsonLine === undefined) throw new Error("no JSON output line");
    const parsed = JSON.parse(jsonLine) as Record<string, unknown>;
    expect(typeof parsed.merkleRoot).toBe("string");
    expect(parsed.merkleRoot as string).toHaveLength(64);
    expect(typeof parsed.specHash).toBe("string");
    expect(parsed.stored).toBe(true);
  }, 15000);
});

// ---------------------------------------------------------------------------
// Round-trip persistence (integration)
// ---------------------------------------------------------------------------

describe("emit-atom: round-trip persistence (integration)", () => {
  it("stored block is queryable via selectBlocks + getBlock after emit-atom", async () => {
    const registryPath = tempRegistryPath();
    const logger = new CollectingLogger();

    // Step 1: emit-atom stores the triplet.
    const code = await emitAtom([fixtureDir("clamp-green"), "--registry", registryPath], logger);
    expect(code).toBe(EMIT_ATOM_EXIT_OK);

    const storedLine = logger.logLines.find((l) => l.startsWith("stored: "));
    expect(storedLine).toBeDefined();
    const merkleRoot = storedLine?.slice("stored: ".length);

    // Step 2: re-open the registry and verify the block is retrievable.
    const registry = await openRegistry(registryPath);
    try {
      const block = await registry.getBlock(merkleRoot as Parameters<typeof registry.getBlock>[0]);
      expect(block).not.toBeNull();
      expect(block?.blockMerkleRoot).toBe(merkleRoot);
      // The impl source must match what was in the fixture.
      expect(block?.implSource).toContain("export function clamp");
      // The proof manifest must be persisted.
      expect(block?.proofManifestJson).toContain("property_tests");
      // The artifact bytes for tests.fast-check.ts must be present.
      const artifactBytes = block?.artifacts.get("tests.fast-check.ts");
      expect(artifactBytes).toBeDefined();
      expect(artifactBytes?.length).toBeGreaterThan(0);
    } finally {
      await registry.close();
    }
  }, 20000);
});

describe("emit-atom: behavior fingerprint for duplicate checks (#1342)", () => {
  it("stores the atom's fingerprint under its graph's root; a rewrite finds it and links to that root", async () => {
    const registryPath = tempRegistryPath();
    const logger = new CollectingLogger();
    expect(await emitAtom([fixtureDir("clamp-green"), "--registry", registryPath], logger)).toBe(
      EMIT_ATOM_EXIT_OK,
    );
    const block = logger.logLines.find((l) => l.startsWith("stored: "))?.slice(8) as string;
    // The atom lifts: its links are recorded under its graph's root, as a shaved atom's are (#1693).
    const root = logger.logLines.find((l) => l.startsWith("graph: "))?.slice(7) as string;
    expect(root).toMatch(/^[0-9a-f]{64}$/);
    expect(root).not.toBe(block);
    expect(logger.logLines).toContain("behavior: 1 function(s) fingerprinted for duplicate checks");
    const registry = await openRegistry(registryPath);
    try {
      const fragments = (await registry.listBehavior?.(atomBehaviorPkg(block))) ?? [];
      const index = mergeBehavior(fragments);
      expect(index.entries.map((e) => [e.name, e.root])).toEqual([["clamp", root]]);
      // A rewrite of clamp, checked with its own root: the atom is an equivalent neighbor,
      // linked under the atom's root with no catalog row.
      const mine = "f".repeat(64);
      const tool = makeCheckDuplicatesTool({
        loadIndex: async () => index,
        recordLinks: (r, links) => recordLinksIn(registry, r, links),
      });
      const out = JSON.parse(
        (
          await tool.handler(
            {
              code: "export function clip(x: number, lo: number, hi: number): number { return x < lo ? lo : x > hi ? hi : x; }",
              paramTypes: ["number", "number", "number"],
              root: mine,
            },
            undefined as never,
          )
        )[0]?.text ?? "null",
      );
      expect(out.neighbors[0]).toMatchObject({ name: "clamp", root });
      expect(out.links.recorded).toEqual([{ id: "impl.ts#clamp", root }]);
      expect((await registry.listEquivalents?.(root))?.[0]).toMatchObject({ a: root, b: mine });
    } finally {
      await registry.close();
    }
  }, 30000);
});

describe("emit-atom: two atoms for one spec.yak are two implementations of one contract (#1693)", () => {
  // Cap a percentage at 100: the contract says nothing below 0, so a version that also floors at 0
  // meets it as well as one that does not, and the two differ on a negative input it allows.
  const SPEC = {
    name: "capPercent",
    inputs: [{ name: "x", type: "number" }],
    outputs: [{ name: "result", type: "number" }],
    preconditions: [],
    postconditions: ["result <= 100"],
    invariants: [],
    effects: [],
    level: "L0",
    behavior: "Cap a percentage at 100.",
    guarantees: [{ id: "capped", description: "The result is at most 100." }],
    errorConditions: [],
    nonFunctional: { purity: "pure", threadSafety: "safe" },
    propertyTests: [{ id: "capped", description: "The result is at most 100." }],
  };
  const TESTS = [
    'import * as fc from "fast-check";',
    'import { capPercent } from "../impl.js";',
    "fc.assert(fc.property(fc.integer(), (x) => capPercent(x) <= 100));",
    "fc.assert(fc.property(fc.integer({ min: 0, max: 100 }), (x) => capPercent(x) === x));",
    "",
  ].join("\n");
  const PLAIN =
    "export function capPercent(x: number): number {\n  if (x > 100) return 100;\n  return x;\n}\n";
  const FLOORED =
    "export function capPercent(x: number): number {\n  if (x > 100) return 100;\n  if (x < 0) return 0;\n  return x;\n}\n";
  /** An atom directory for the contract with this implementation, inside the package so its tests resolve fast-check. */
  const atomDir = (name: string, impl: string): string => {
    const dir = join(FIXTURES_DIR, `.${name}-${process.pid}-${Date.now()}`);
    mkdirSync(join(dir, "proof"), { recursive: true });
    writeFileSync(join(dir, "spec.yak"), JSON.stringify(SPEC, null, 2));
    writeFileSync(join(dir, "impl.ts"), impl);
    writeFileSync(
      join(dir, "proof", "manifest.json"),
      JSON.stringify({ artifacts: [{ kind: "property_tests", path: "tests.fast-check.ts" }] }),
    );
    writeFileSync(join(dir, "proof", "tests.fast-check.ts"), TESTS);
    return dir;
  };

  it("stores each atom's graph under the shared spec; a check that finds them disagreeing files a finding against the contract", async () => {
    const registryPath = tempRegistryPath();
    const dirs = [atomDir("plain", PLAIN), atomDir("floored", FLOORED)];
    const emitted: { merkleRoot: string; specHash: string; graphRoot: string }[] = [];
    try {
      for (const dir of dirs) {
        const logger = new CollectingLogger();
        expect(
          await emitAtom([dir, "--registry", registryPath, "--json"], logger),
          logger.errLines.join("\n"),
        ).toBe(EMIT_ATOM_EXIT_OK);
        emitted.push(JSON.parse(logger.logLines.at(-1) as string));
      }
    } finally {
      for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    }
    const [plain, floored] = emitted as [(typeof emitted)[0], (typeof emitted)[0]];
    expect(floored.specHash).toBe(plain.specHash);
    expect(floored.graphRoot).not.toBe(plain.graphRoot);
    const registry = await openRegistry(registryPath);
    try {
      expect([...((await registry.listDucImplementations?.(plain.specHash)) ?? [])].sort()).toEqual(
        [plain.graphRoot, floored.graphRoot].sort(),
      );
      // The floored version checked against the plain one's fingerprint, under its own graph root.
      const index = mergeBehavior([
        ...((await registry.listBehavior?.(atomBehaviorPkg(plain.merkleRoot))) ?? []),
      ]);
      const tool = makeCheckDuplicatesTool({
        loadIndex: async () => index,
        recordLinks: (r, links) => recordLinksIn(registry, r, links),
      });
      const out = JSON.parse(
        (
          await tool.handler(
            { code: FLOORED, paramTypes: ["number"], root: floored.graphRoot },
            undefined as never,
          )
        )[0]?.text ?? "null",
      );
      const filed = (out.links?.findings ?? []) as { id: string; checkedBy: string }[];
      const hit = filed.find((f) => /both meet the contract's preconditions/.test(f.checkedBy));
      expect(hit, JSON.stringify(out).slice(0, 1500)).toBeDefined();
      const row = await registry.getFinding?.(hit?.id as string);
      expect(row?.status).toBe("reproduced");
      expect(JSON.parse(row?.record as string).subject).toEqual({ contract: plain.specHash });
    } finally {
      await registry.close();
    }
  }, 60000);
});

describe("emit-atom: a stored atom's property tests run on other code (#1342)", () => {
  it("a correct rewrite passes clamp's tests and a wrong one fails them", async () => {
    const registryPath = tempRegistryPath();
    const logger = new CollectingLogger();
    expect(await emitAtom([fixtureDir("clamp-green"), "--registry", registryPath], logger)).toBe(
      EMIT_ATOM_EXIT_OK,
    );
    const root = logger.logLines.find((l) => l.startsWith("stored: "))?.slice(8) as string;
    const registry = await openRegistry(registryPath);
    let block: Awaited<ReturnType<typeof registry.getBlock>>;
    try {
      block = await registry.getBlock(root as Parameters<typeof registry.getBlock>[0]);
    } finally {
      await registry.close();
    }
    // Inside this package, so the tests' fast-check import resolves (as in a project's .yakcc).
    const workDir = join(
      FIXTURES_DIR,
      "..",
      "..",
      "..",
      "..",
      "node_modules",
      ".cache",
      "dup-tests",
    );
    const run = (code: string, callerName: string) =>
      runAtomTestsOn({
        artifacts: block?.artifacts ?? new Map(),
        testPaths: ["tests.fast-check.ts"],
        atomName: "clamp",
        code,
        callerName,
        workDir,
      });
    expect(
      await run(
        "export function clip(x: number, lo: number, hi: number): number { return x < lo ? lo : x > hi ? hi : x; }",
        "clip",
      ),
    ).toEqual({ ran: true, passed: true });
    const wrong = await run(
      "function clamp(x: number, lo: number, hi: number): number { return x; }",
      "clamp",
    );
    expect(wrong).toMatchObject({ ran: true, passed: false });
    // A counterexample, not a test that could not load.
    expect(wrong.ran && wrong.detail).not.toMatch(/Cannot find|ERR_MODULE|ERR_UNKNOWN/);
    expect(wrong.ran && wrong.detail).toMatch(/Property failed|Counterexample/i);
  }, 60000);
});

// ---------------------------------------------------------------------------
// --skip-tests bypass
// ---------------------------------------------------------------------------

describe("emit-atom: --skip-tests bypass", () => {
  it("stores the failing-tests fixture when --skip-tests is set (bypass is real)", async () => {
    const registryPath = tempRegistryPath();
    const logger = new CollectingLogger();
    const code = await emitAtom(
      [fixtureDir("clamp-failing-tests"), "--registry", registryPath, "--skip-tests"],
      logger,
    );
    // Should store despite the broken impl.
    expect(code).toBe(EMIT_ATOM_EXIT_OK);
    expect(logger.logLines.some((l) => l.startsWith("stored:"))).toBe(true);
    // Must print DANGEROUS warning to stderr.
    expect(logger.errLines.some((l) => l.includes("WARNING") && l.includes("--skip-tests"))).toBe(
      true,
    );
  }, 15000);
});

// ---------------------------------------------------------------------------
// Custom --registry honored
// ---------------------------------------------------------------------------

describe("emit-atom: --registry flag", () => {
  it("opens the registry at the custom --registry path, not the default", async () => {
    const customPath = tempRegistryPath();
    const logger = new CollectingLogger();
    const code = await emitAtom([fixtureDir("clamp-green"), "--registry", customPath], logger);
    expect(code).toBe(EMIT_ATOM_EXIT_OK);
    // Verify the block is retrievable from the custom registry.
    const storedLine = logger.logLines.find((l) => l.startsWith("stored: "));
    const root = storedLine?.slice("stored: ".length);
    const registry = await openRegistry(customPath);
    try {
      const block = await registry.getBlock(root as Parameters<typeof registry.getBlock>[0]);
      expect(block).not.toBeNull();
    } finally {
      await registry.close();
    }
  }, 20000);
});

// ---------------------------------------------------------------------------
// Exit code enumeration (all six codes must be covered)
// ---------------------------------------------------------------------------

describe("emit-atom: exit code enumeration", () => {
  it("all named constants have distinct values 0..6", () => {
    const codes = [
      EMIT_ATOM_EXIT_OK,
      EMIT_ATOM_EXIT_USAGE,
      EMIT_ATOM_EXIT_SPEC_INVALID,
      EMIT_ATOM_EXIT_STRICT_SUBSET,
      EMIT_ATOM_EXIT_MANIFEST_INVALID,
      EMIT_ATOM_EXIT_TESTS_FAILED,
      EMIT_ATOM_EXIT_STOREBLOCK_FAILED,
    ];
    // All seven constants must be distinct.
    expect(new Set(codes).size).toBe(7);
    // They must span 0..6.
    expect(Math.min(...codes)).toBe(0);
    expect(Math.max(...codes)).toBe(6);
  });
});

// ---------------------------------------------------------------------------
// Subcommand registration in runCli (index.ts wiring)
// ---------------------------------------------------------------------------

describe("emit-atom: runCli dispatch wiring", () => {
  it("runCli(['emit-atom']) exits 1 with usage error (missing dir arg)", async () => {
    const logger = new CollectingLogger();
    const code = await runCli(["emit-atom"], logger);
    expect(code).toBe(1);
    expect(logger.errLines.some((l) => l.includes("requires a <directory>"))).toBe(true);
  });

  it("runCli(['--help']) lists emit-atom in usage text", async () => {
    const logger = new CollectingLogger();
    const code = await runCli(["--help"], logger);
    expect(code).toBe(0);
    const helpText = logger.logLines.join("\n");
    expect(helpText).toContain("emit-atom");
  });
});
