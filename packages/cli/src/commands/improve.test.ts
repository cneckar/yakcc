// SPDX-License-Identifier: Apache-2.0
// `yakcc improve` (#1694): the improvements registered for a project's roots, or the roots given.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { improvementFromEquivalence, openRegistry } from "@yakcc/registry";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { improve } from "./improve.js";

const embeddings = {
  dimension: 384,
  modelId: "test/zero",
  embed: async () => new Float32Array(384),
};
const SLOW = "a".repeat(64);
const FAST = "b".repeat(64);
let dir: string;
let registryPath: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "yakcc-improve-"));
  registryPath = join(dir, "registry.sqlite");
  const registry = await openRegistry(registryPath, { embeddings });
  const r = improvementFromEquivalence({
    a: FAST,
    b: SLOW,
    verdict: "equivalent",
    agreed: 3,
    ran: 3,
    inputs: [[1], [2], [3]],
    counterexamples: [],
    observedBy: "test",
    timing: { inputs: 3, aMs: 1, bMs: 4 },
  });
  if (r === undefined) throw new Error("no improvement");
  await registry.storeImprovement?.(r);
  await registry.close();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("yakcc improve (#1694)", () => {
  it("lists the improvements of the roots given", async () => {
    const logger = new CollectingLogger();
    expect(await improve([SLOW, FAST, "--registry", registryPath], logger, { embeddings })).toBe(0);
    expect(logger.logLines[0]).toMatch(
      /^aaaaaaaaaaaa → bbbbbbbbbbbb {2}performance \(measured: 4 ms → 1 ms on 3 inputs\) \[claimed\]/,
    );
    expect(logger.logLines.at(-1)).toBe("1 improvement for 2 roots");
  });

  it("reads the roots a project references from .yakcc/manifest.json", async () => {
    const project = join(dir, "project");
    mkdirSync(join(project, ".yakcc"), { recursive: true });
    writeFileSync(
      join(project, ".yakcc", "manifest.json"),
      JSON.stringify({
        version: 1,
        references: [
          {
            root: SLOW,
            symbol: "rev",
            alias: "aaaaaaaa",
            importPath: ".yakcc/atoms/aaaaaaaa",
            registry: "local",
            version: null,
          },
        ],
      }),
    );
    const logger = new CollectingLogger();
    expect(
      await improve(["--registry", registryPath, "--json"], logger, { embeddings, cwd: project }),
    ).toBe(0);
    const out = JSON.parse(logger.logLines.join("\n"));
    expect(out.roots[0].root).toBe(SLOW);
    expect(out.roots[0].improvements[0]).toMatchObject({ by: FAST, kinds: ["performance"] });
  });

  it("without roots or a manifest it says so", async () => {
    const logger = new CollectingLogger();
    expect(await improve(["--registry", registryPath], logger, { embeddings, cwd: dir })).toBe(1);
    expect(logger.errLines.join("\n")).toMatch(/no \.yakcc\/manifest\.json/);
  });
});
