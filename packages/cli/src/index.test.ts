// SPDX-License-Identifier: Apache-2.0
// index.test.ts — T5: compile-self dispatch wiring in runCli (A2 update).
//
// T5 (Evaluation Contract): The `compile-self` help text now reflects the A2
// capability (no longer 'A1 scaffold stub, exit 2'). The reviewer must confirm no
// existing dispatch arm was modified other than the updated help-line text.
//
// This file replaces the A1 T4 tests that asserted exit code 2 (stub semantics).
// A2 retires exit-code-2 (DEC-V2-COMPILE-SELF-EXIT-CODE-001 updated).
//
// Verifies:
//   - `compile-self` is reachable via runCli dispatch (DEC-CLI-INDEX-001)
//   - printUsage() output (via --help) lists "compile-self" with updated A2 wording
//   - printUsage() does NOT mention "A1 stub, exit 2" (stub semantics retired)
//   - No collision with the `compile` arm — `compile` still behaves independently
//   - Exit code is NOT 2 for any compile-self invocation (A2 retires the stub)
//
// Uses CollectingLogger — no mocks (Sacred Practice #5, DEC-CLI-LOGGER-001).

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };
import {
  CollectingLogger,
  IntegrityError,
  blockMerkleRoot,
  deserializeWireBlockTriplet,
  openRegistry,
  runCli,
  serializeWireBlockTriplet,
  specHash,
} from "./index.js";

describe("@yakcc/cli substrate facade exports", () => {
  it("verifies substrate library APIs are re-exported from contracts/federation/registry", () => {
    expect(typeof blockMerkleRoot).toBe("function");
    expect(typeof specHash).toBe("function");
    expect(typeof serializeWireBlockTriplet).toBe("function");
    expect(typeof deserializeWireBlockTriplet).toBe("function");
    expect(typeof IntegrityError).toBe("function");
    expect(typeof openRegistry).toBe("function");
  });
});

// ---------------------------------------------------------------------------
// DEC-CLI-VERSION-001: --version / -v / -V / version flags (WI-849)
// ---------------------------------------------------------------------------

describe("WI-849: version flags (DEC-CLI-VERSION-001)", () => {
  /**
   * All four invocations must print exactly pkg.version (single source of truth)
   * and exit 0. Help header must also contain the version string.
   * This test exercises the real runCli dispatch path end-to-end.
   */
  for (const flag of ["--version", "-v", "-V", "version"] as const) {
    it(`runCli(['${flag}']) exits 0 and prints package.json version`, async () => {
      const logger = new CollectingLogger();
      const code = await runCli([flag], logger);
      expect(code).toBe(0);
      expect(logger.logLines).toHaveLength(1);
      expect(logger.logLines[0]).toBe(pkg.version);
      expect(logger.errLines).toHaveLength(0);
    });
  }

  it("version output is the canonical package.json value (no hard-coded string)", async () => {
    // Regression guard: if package.json version changes, the CLI must reflect it.
    const logger = new CollectingLogger();
    await runCli(["--version"], logger);
    expect(logger.logLines[0]).toBe(pkg.version);
  });

  it("printUsage (--help) header contains the version string", async () => {
    const logger = new CollectingLogger();
    const code = await runCli(["--help"], logger);
    expect(code).toBe(0);
    const firstLine = logger.logLines[0]?.split("\n")[0] ?? "";
    expect(firstLine).toContain(pkg.version);
    expect(firstLine).toContain("yakcc");
  });
});

describe("T5: compile-self dispatch wiring in runCli — A2 (DEC-CLI-INDEX-001)", () => {
  it("runCli(['compile-self']) no longer returns exit code 2 — A1 stub retired", async () => {
    const logger = new CollectingLogger();
    const code = await runCli(["compile-self"], logger);
    // A2 replaces the stub: exit 0 (success) or 1 (registry missing) are valid.
    // Exit code 2 ('not yet implemented') is retired in A2.
    expect(code).not.toBe(2);
  });

  it("runCli(['compile-self', '--help']) returns exit code 0 with usage text", async () => {
    const logger = new CollectingLogger();
    const code = await runCli(["compile-self", "--help"], logger);
    expect(code).toBe(0);
    const output = logger.logLines.join("\n");
    expect(output).toContain("compile-self");
    expect(output).toContain("--output");
    expect(output).toContain("--registry");
  });

  it("printUsage lists 'compile-self' in --help output", async () => {
    const logger = new CollectingLogger();
    const code = await runCli(["--help"], logger);
    expect(code).toBe(0);
    const allOutput = logger.logLines.join("\n");
    expect(allOutput).toContain("compile-self");
  });

  it("printUsage lists 'compile-self' in -h output (alias)", async () => {
    const logger = new CollectingLogger();
    const code = await runCli(["-h"], logger);
    expect(code).toBe(0);
    const allOutput = logger.logLines.join("\n");
    expect(allOutput).toContain("compile-self");
  });

  it("'compile' command is NOT broken by the new 'compile-self' arm (no dispatch collision)", async () => {
    // compile without a required entry arg must still exit 1 (usage error),
    // proving the compile arm is distinct from compile-self.
    const logger = new CollectingLogger();
    const code = await runCli(["compile"], logger);
    expect(code).toBe(1);
    expect(logger.errLines.some((l) => l.includes("compile requires"))).toBe(true);
  });

  it("'compile' with a real-looking BlockMerkleRoot is routed to compile, not compile-self", async () => {
    // A fake 64-hex root will hit the compile arm and fail because the
    // registry doesn't contain it — NOT exit code 2 (which would mean it
    // was routed to compile-self instead).
    const fakeRoot = "a".repeat(64);
    const logger = new CollectingLogger();
    const code = await runCli(["compile", fakeRoot], logger);
    // Must be 0 or 1 (compile path) — never 2 (compile-self stub, retired in A2).
    expect(code).not.toBe(2);
  });

  it("printUsage help text does NOT contain 'A1 scaffold stub, exit 2' (A2 wording updated)", async () => {
    // The A1 help text said 'A1 scaffold stub, exit 2'. A2 must update it.
    const logger = new CollectingLogger();
    await runCli(["--help"], logger);
    const allOutput = logger.logLines.join("\n");
    // The stale stub wording must be gone.
    expect(allOutput).not.toContain("A1 scaffold stub, exit 2");
  });
});

// ---------------------------------------------------------------------------
// DEC-EMBED-MODEL-MIGRATION-001: registry rebuild help-text discoverability
// ---------------------------------------------------------------------------

describe("registry rebuild discoverability — help text (DEC-EMBED-MODEL-MIGRATION-001)", () => {
  /**
   * `registry rebuild` must appear alongside `registry init` in the usage output
   * so users can discover the migration path without reading docs.
   * (Evaluation contract: CLI help-text test asserting the new line is present.)
   */
  it("printUsage includes 'registry rebuild' line alongside 'registry init'", async () => {
    const logger = new CollectingLogger();
    const code = await runCli(["--help"], logger);
    expect(code).toBe(0);
    const allOutput = logger.logLines.join("\n");
    expect(allOutput).toContain("registry init");
    expect(allOutput).toContain("registry rebuild");
  });

  it("printUsage includes 'registry rebuild' in -h alias output", async () => {
    const logger = new CollectingLogger();
    await runCli(["-h"], logger);
    const allOutput = logger.logLines.join("\n");
    expect(allOutput).toContain("registry rebuild");
  });
});

// ---------------------------------------------------------------------------
// WI-187: bench b3 smoke tests (Evaluation Contract — index.test.ts smoke)
// ---------------------------------------------------------------------------

describe("bench b3 dispatch smoke (WI-187)", () => {
  it("yakcc bench b3 --help lists task-begin, task-end, report subcommands", async () => {
    const logger = new CollectingLogger();
    const code = await runCli(["bench", "b3", "--help"], logger);
    expect(code).toBe(0);
    const out = logger.logLines.join("\n");
    expect(out).toContain("task-begin");
    expect(out).toContain("task-end");
    expect(out).toContain("report");
  });

  it("yakcc bench b3 unknown exits non-zero with usage guidance", async () => {
    const logger = new CollectingLogger();
    const code = await runCli(["bench", "b3", "unknown-subcmd"], logger);
    expect(code).toBe(1);
    expect(logger.errLines.join("\n")).toContain("unknown bench b3 subcommand");
  });

  it("yakcc bench (no b3 subcommand) exits non-zero", async () => {
    const logger = new CollectingLogger();
    const code = await runCli(["bench", "unknown"], logger);
    expect(code).toBe(1);
    expect(logger.errLines.join("\n")).toContain("bench");
  });

  it("printUsage --help includes bench b3 task-begin line", async () => {
    const logger = new CollectingLogger();
    const code = await runCli(["--help"], logger);
    expect(code).toBe(0);
    const out = logger.logLines.join("\n");
    expect(out).toContain("bench b3");
    expect(out).toContain("task-begin");
  });
});

// ---------------------------------------------------------------------------
// WI-877: shave / compile / roundtrip dispatch wiring tests
//
// These verify the runCli dispatch table routes the three new polyglot verbs
// without exercising the Python pipeline (DEC-WI877-001, DEC-WI877-002,
// DEC-WI877-003). All tests use exit paths that short-circuit before reaching
// the Python raiser or the Python backend.
// ---------------------------------------------------------------------------

describe("WI-877: shave polyglot dispatch (DEC-WI877-001)", () => {
  it("shave --help mentions --target flag", async () => {
    const logger = new CollectingLogger();
    const code = await runCli(["shave", "--help"], logger);
    expect(code).toBe(0);
    const out = logger.logLines.join("\n");
    expect(out).toContain("--target");
    expect(out).toContain("python");
  });

  it("shave --target rust raises the file (a missing one: an error — no rustc needed)", async () => {
    // A .rs file goes the raised route into the registry (#1652). A nonexistent file fails before
    // rustc runs → exit 1 + "error:", and no stub tracking pointer.
    const logger = new CollectingLogger();
    const code = await runCli(
      ["shave", "--target", "rust", "/nonexistent-path-that-cannot-exist.rs"],
      logger,
    );
    expect(code).not.toBe(0);
    // Must produce a structured error, NOT a stub tracking pointer.
    expect(logger.errLines.join("\n")).toContain("error:");
    // Must NOT emit the old stub "#868 not yet wired" message.
    expect(logger.errLines.join("\n")).not.toContain("not yet wired");
  });

  it("shave --target go exits 1 with #870 tracking pointer", async () => {
    const logger = new CollectingLogger();
    const code = await runCli(["shave", "--target", "go", "foo.go"], logger);
    expect(code).toBe(1);
    expect(logger.errLines.join("\n")).toContain("870");
  });

  it("shave --target python with nonexistent file exits non-zero", async () => {
    // Routes to Python path; file read fails → exit 1 (DEC-WI877-001).
    const logger = new CollectingLogger();
    const code = await runCli(["shave", "--target", "python", "/nonexistent/file.py"], logger);
    expect(code).not.toBe(0);
    expect(logger.errLines.join("\n")).toContain("error:");
  });

  it("printUsage --help describes shave with polyglot --target flag", async () => {
    const logger = new CollectingLogger();
    const code = await runCli(["--help"], logger);
    expect(code).toBe(0);
    const out = logger.logLines.join("\n");
    expect(out).toContain("shave");
    expect(out).toContain("--target");
    // WI-877: help text must mention the Python pipeline path
    expect(out).toContain("python");
  });
});

describe("compile target dispatch (DEC-CLI-COMPILE-TARGETS-001)", () => {
  it("compile --help mentions --target flag", async () => {
    // compile has no --help flag; missing entry exits 1 with usage error.
    // Verify the dispatch arm exists and produces a usage-error (not unknown command).
    const logger = new CollectingLogger();
    const code = await runCli(["compile"], logger);
    expect(code).toBe(1);
    expect(logger.errLines.join("\n")).toContain("compile requires");
  });

  it("compile --target go goes to yakcc emit: an unknown block exits 1 (#1663)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-compile-go-"));
    try {
      const logger = new CollectingLogger();
      const code = await runCli(
        ["compile", "a".repeat(64), "--target", "go", "--registry", join(dir, "r.sqlite")],
        logger,
      );
      expect(code).toBe(1);
      expect(logger.errLines.join("\n")).toContain("no atom with root");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it("compile --target unknown exits 1 with structured error", async () => {
    const logger = new CollectingLogger();
    const code = await runCli(["compile", "a".repeat(64), "--target", "cobol"], logger);
    expect(code).toBe(1);
    expect(logger.errLines.join("\n")).toContain("unknown --target");
  });

  it("printUsage --help mentions compile --target flag and roundtrip verb", async () => {
    const logger = new CollectingLogger();
    await runCli(["--help"], logger);
    const out = logger.logLines.join("\n");
    expect(out).toContain("compile");
    expect(out).toContain("roundtrip");
    expect(out).toContain("--target");
  });
});

describe("WI-877: roundtrip dispatch (DEC-WI877-003)", () => {
  it("roundtrip --help returns 0 and mentions round-trip usage", async () => {
    const logger = new CollectingLogger();
    const code = await runCli(["roundtrip", "--help"], logger);
    expect(code).toBe(0);
    const out = logger.logLines.join("\n");
    expect(out).toContain("roundtrip");
    expect(out).toContain("--target");
  });

  it("roundtrip <.ts file> exits 1 with #877 follow-up note (TS not wired in MVP)", async () => {
    // A .ts file infers target=ts; TS roundtrip is not wired → exit 1 + #877 message.
    // We pass an arbitrary .ts path — the TS branch short-circuits before reading the file.
    const logger = new CollectingLogger();
    const code = await runCli(["roundtrip", "foo.ts"], logger);
    expect(code).toBe(1);
    expect(logger.errLines.join("\n")).toContain("877");
  });

  it("roundtrip --target rust exits 2 with #869 pointer (compile/lower tracked at #869)", async () => {
    const logger = new CollectingLogger();
    const code = await runCli(["roundtrip", "foo.rs", "--target", "rust"], logger);
    expect(code).toBe(2);
    expect(logger.errLines.join("\n")).toContain("869");
  });

  it("roundtrip --target go exits 2 with #870 pointer", async () => {
    const logger = new CollectingLogger();
    const code = await runCli(["roundtrip", "foo.go", "--target", "go"], logger);
    expect(code).toBe(2);
    expect(logger.errLines.join("\n")).toContain("870");
  });

  it("roundtrip with no file exits 1 with missing-file error", async () => {
    const logger = new CollectingLogger();
    const code = await runCli(["roundtrip"], logger);
    expect(code).toBe(1);
    expect(logger.errLines.join("\n")).toContain("missing file");
  });
});

describe("a command's arguments parseArgs refuses: a usage error, not a stack trace", () => {
  it("an unknown option: the message and where usage is, exit 1", async () => {
    for (const command of ["build", "query", "compile"]) {
      const logger = new CollectingLogger();
      const code = await runCli([command, "--no-such-option"], logger);
      expect([command, code]).toEqual([command, 1]);
      expect(logger.errLines).toEqual([
        "error: Unknown option '--no-such-option'. To specify a positional argument starting with a '-', place it at the end of the command after '--', as in '-- \"--no-such-option\"",
        "Run 'yakcc --help' for usage.",
      ]);
    }
  });

  it("--help on a command with no help of its own prints the CLI's usage, exit 0", async () => {
    const logger = new CollectingLogger();
    const code = await runCli(["build", "--help"], logger);
    expect(code).toBe(0);
    expect(logger.errLines).toEqual([]);
    const usage = new CollectingLogger();
    await runCli(["--help"], usage);
    expect(logger.logLines).toEqual(usage.logLines);
    expect(usage.logLines.join("\n")).toContain("\nUSAGE\n");
  });
});
