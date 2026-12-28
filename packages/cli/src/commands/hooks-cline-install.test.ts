/**
 * hooks-cline-install.test.ts — tests for the Cline hook marker installer.
 *
 * Production sequence exercised:
 *   hooksClineInstall(argv, logger, overrideClineDir)
 *   → parseArgs → mkdirSync(clineDir) → isYakccInstalled → writeFileSync(marker) → log
 *
 * Mirrors the shape of hooks-cursor-install.test.ts. Tests use overrideClineDir
 * so no real ~/.config/cline is touched.
 *
 * @decision DEC-CLI-HOOKS-CLINE-INSTALL-001 — marker-file installer; no live
 *   hook wiring yet; idempotent install/uninstall.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import { CollectingLogger } from "../index.js";
import { hooksClineInstall } from "./hooks-cline-install.js";

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

let tmpDir: string;
let fakeClineDir: string;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), "yakcc-cline-install-test-"));
  fakeClineDir = join(tmpDir, ".config", "cline");
});

afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

const MARKER_FILE = "yakcc-cline-hook.json";

function readMarker(dir: string): Record<string, unknown> | null {
  const p = join(dir, MARKER_FILE);
  if (!existsSync(p)) return null;
  return JSON.parse(readFileSync(p, "utf-8")) as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Suite 1: Happy path install
// ---------------------------------------------------------------------------

describe("hooksClineInstall — install", () => {
  it("exits 0 on fresh install", async () => {
    const logger = new CollectingLogger();
    const code = await hooksClineInstall(["--target", tmpDir], logger, fakeClineDir);
    expect(code).toBe(0);
  });

  it("creates the cline config dir if absent", async () => {
    await hooksClineInstall(["--target", tmpDir], new CollectingLogger(), fakeClineDir);
    expect(existsSync(fakeClineDir)).toBe(true);
  });

  it("writes the marker file with the _yakcc sentinel", async () => {
    await hooksClineInstall(["--target", tmpDir], new CollectingLogger(), fakeClineDir);
    const marker = readMarker(fakeClineDir);
    expect(marker).not.toBeNull();
    expect(marker?._yakcc).toBe("yakcc-hook-v1-cline");
  });

  it("marker file contains the hook command", async () => {
    await hooksClineInstall(["--target", tmpDir], new CollectingLogger(), fakeClineDir);
    const marker = readMarker(fakeClineDir);
    expect(marker?.command).toBe(
      `node .yakcc/hook.mjs hook-intercept || npx -y --prefer-offline @yakcc/cli@${pkg.version} hook-intercept`,
    );
  });

  it("marker file contains installedAt timestamp", async () => {
    await hooksClineInstall(["--target", tmpDir], new CollectingLogger(), fakeClineDir);
    const marker = readMarker(fakeClineDir);
    expect(typeof marker?.installedAt).toBe("string");
    expect((marker?.installedAt as string).length).toBeGreaterThan(0);
  });

  it("marker file contains a note about API stability", async () => {
    await hooksClineInstall(["--target", tmpDir], new CollectingLogger(), fakeClineDir);
    const marker = readMarker(fakeClineDir);
    expect(typeof marker?.note).toBe("string");
    expect((marker?.note as string).toLowerCase()).toContain("cline");
  });

  it("logs success message", async () => {
    const logger = new CollectingLogger();
    await hooksClineInstall(["--target", tmpDir], logger, fakeClineDir);
    expect(logger.logLines.some((l) => l.includes("installed"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Suite 2: Idempotency
// ---------------------------------------------------------------------------

describe("hooksClineInstall — idempotency", () => {
  it("second install exits 0", async () => {
    await hooksClineInstall(["--target", tmpDir], new CollectingLogger(), fakeClineDir);
    const code = await hooksClineInstall(
      ["--target", tmpDir],
      new CollectingLogger(),
      fakeClineDir,
    );
    expect(code).toBe(0);
  });

  it("second install does not overwrite the marker timestamp", async () => {
    await hooksClineInstall(["--target", tmpDir], new CollectingLogger(), fakeClineDir);
    const ts1 = readMarker(fakeClineDir)?.installedAt as string;

    // Small delay to ensure timestamps differ if re-written
    await new Promise((r) => setTimeout(r, 5));

    await hooksClineInstall(["--target", tmpDir], new CollectingLogger(), fakeClineDir);
    const ts2 = readMarker(fakeClineDir)?.installedAt as string;

    expect(ts1).toBe(ts2); // unchanged — idempotent
  });

  it("second install logs 'already installed'", async () => {
    await hooksClineInstall(["--target", tmpDir], new CollectingLogger(), fakeClineDir);
    const logger = new CollectingLogger();
    await hooksClineInstall(["--target", tmpDir], logger, fakeClineDir);
    expect(logger.logLines.some((l) => l.includes("already installed"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Suite 3: Uninstall
// ---------------------------------------------------------------------------

describe("hooksClineInstall — uninstall", () => {
  it("uninstall after install removes the marker file", async () => {
    await hooksClineInstall(["--target", tmpDir], new CollectingLogger(), fakeClineDir);
    expect(existsSync(join(fakeClineDir, MARKER_FILE))).toBe(true);

    const code = await hooksClineInstall(
      ["--target", tmpDir, "--uninstall"],
      new CollectingLogger(),
      fakeClineDir,
    );
    expect(code).toBe(0);
    expect(existsSync(join(fakeClineDir, MARKER_FILE))).toBe(false);
  });

  it("uninstall with no prior install exits 0 with 'nothing to uninstall'", async () => {
    // Ensure dir exists but no marker
    const { mkdirSync } = await import("node:fs");
    mkdirSync(fakeClineDir, { recursive: true });

    const logger = new CollectingLogger();
    const code = await hooksClineInstall(["--target", tmpDir, "--uninstall"], logger, fakeClineDir);
    expect(code).toBe(0);
    expect(logger.logLines.some((l) => l.includes("nothing to uninstall"))).toBe(true);
  });

  it("uninstall is idempotent — second uninstall exits 0", async () => {
    await hooksClineInstall(["--target", tmpDir], new CollectingLogger(), fakeClineDir);
    await hooksClineInstall(
      ["--target", tmpDir, "--uninstall"],
      new CollectingLogger(),
      fakeClineDir,
    );
    const code = await hooksClineInstall(
      ["--target", tmpDir, "--uninstall"],
      new CollectingLogger(),
      fakeClineDir,
    );
    expect(code).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Suite 4: Invalid flags
// ---------------------------------------------------------------------------

describe("hooksClineInstall — invalid flags", () => {
  it("returns 1 for unknown flag", async () => {
    const logger = new CollectingLogger();
    const code = await hooksClineInstall(["--bogus-flag"], logger, fakeClineDir);
    expect(code).toBe(1);
    expect(logger.errLines.some((l) => l.includes("error:"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Suite 5: WI-759 — .yakccrc.json.installedHooks integration (overrideCwd seam)
// ---------------------------------------------------------------------------

import { readRc } from "../lib/yakccrc.js";

describe("hooksClineInstall — WI-759 rc integration (overrideCwd)", () => {
  it("AC3: creates .yakccrc.json at overrideCwd when absent", async () => {
    const code = await hooksClineInstall(
      ["--target", tmpDir],
      new CollectingLogger(),
      fakeClineDir,
      tmpDir,
    );
    expect(code).toBe(0);
    const rc = readRc(tmpDir);
    expect(rc).not.toBeNull();
    expect(rc?.version).toBe(1);
  });

  it("AC1: install appends cline to installedHooks at overrideCwd", async () => {
    await hooksClineInstall(["--target", tmpDir], new CollectingLogger(), fakeClineDir, tmpDir);
    const rc = readRc(tmpDir);
    expect(rc?.installedHooks).toContain("cline");
  });

  it("AC4: second install does not duplicate cline in installedHooks", async () => {
    await hooksClineInstall(["--target", tmpDir], new CollectingLogger(), fakeClineDir, tmpDir);
    await hooksClineInstall(["--target", tmpDir], new CollectingLogger(), fakeClineDir, tmpDir);
    const rc = readRc(tmpDir);
    const count = rc?.installedHooks?.filter((h) => h === "cline").length ?? 0;
    expect(count).toBe(1);
  });

  it("AC5: uninstall removes cline from installedHooks at overrideCwd", async () => {
    await hooksClineInstall(["--target", tmpDir], new CollectingLogger(), fakeClineDir, tmpDir);
    await hooksClineInstall(
      ["--target", tmpDir, "--uninstall"],
      new CollectingLogger(),
      fakeClineDir,
      tmpDir,
    );
    const rc = readRc(tmpDir);
    expect(rc?.installedHooks ?? []).not.toContain("cline");
  });

  it("compound: install+uninstall via overrideCwd leaves rc at overrideCwd not at process.cwd()", async () => {
    await hooksClineInstall(["--target", tmpDir], new CollectingLogger(), fakeClineDir, tmpDir);
    const rc = readRc(tmpDir);
    expect(rc?.installedHooks).toContain("cline");
    // Verify no rc was written to process.cwd() — only tmpDir got the rc
    const { existsSync: fsExists } = await import("node:fs");
    const { join: pathJoin } = await import("node:path");
    // process.cwd() is the repo root; we can only assert the tmpDir rc is consistent
    expect(fsExists(pathJoin(tmpDir, ".yakccrc.json"))).toBe(true);
  });
});

describe("hooksClineInstall -- --target is the project (#1667 12-28 21:50)", () => {
  it("writes .yakccrc.json and the launcher into --target, not the current directory", async () => {
    const cwdLauncher = join(process.cwd(), ".yakcc", "hook.mjs");
    const before = existsSync(cwdLauncher);
    const project = join(tmpDir, "project");
    mkdirSync(project);
    expect(
      await hooksClineInstall(["--target", project], new CollectingLogger(), fakeClineDir),
    ).toBe(0);
    expect(
      JSON.parse(readFileSync(join(project, ".yakccrc.json"), "utf-8")).installedHooks,
    ).toEqual(["cline"]);
    expect(existsSync(join(project, ".yakcc", "hook.mjs"))).toBe(true);
    expect(existsSync(cwdLauncher)).toBe(before);
    await hooksClineInstall(
      ["--target", project, "--uninstall"],
      new CollectingLogger(),
      fakeClineDir,
    );
    expect(
      JSON.parse(readFileSync(join(project, ".yakccrc.json"), "utf-8")).installedHooks ?? [],
    ).toEqual([]);
  });
});
