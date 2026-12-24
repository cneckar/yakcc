// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openRegistry } from "@yakcc/registry";
import { describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { registryCheck } from "./registry-check.js";

describe("yakcc registry check (#2346)", () => {
  it("opens a registry and says how many roots it holds", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "yakcc-rcheck-")), "registry.sqlite");
    await (await openRegistry(path)).close();
    const logger = new CollectingLogger();
    expect(await registryCheck(["--path", path], logger)).toBe(0);
    expect(logger.logLines.join("\n")).toBe(`registry opened: 0 roots at ${path}`);
  });

  it("says why one could not be opened, and exits 1", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "yakcc-rcheck-")), "registry.sqlite");
    writeFileSync(path, "this is not a SQLite database, and it is long enough to be read as one");
    const logger = new CollectingLogger();
    expect(await registryCheck(["--path", path], logger)).toBe(1);
    expect(logger.errLines.join("\n")).toMatch(
      new RegExp(
        `^the registry at ${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} could not be opened \\(.+\\)$`,
      ),
    );
  });

  it("says when there is none", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "yakcc-rcheck-")), "registry.sqlite");
    const logger = new CollectingLogger();
    expect(await registryCheck(["--path", path], logger)).toBe(1);
    expect(logger.errLines.join("\n")).toBe(`no registry at ${path}`);
  });
});
