// SPDX-License-Identifier: Apache-2.0
/**
 * `yakcc compile --target <t>` for a target other than ts is `yakcc emit`'s (#1663,
 * DEC-CLI-COMPILE-TARGETS-001): the entry's contract, its closure from the stored graphs, and that
 * backend. Checked end to end: a spec file compiled to Python runs and computes the graph's result.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type EmbeddingProvider, type SpecYak, canonicalize, specHash } from "@yakcc/contracts";
import { liftAtom, linkReferences, packGraph } from "@yakcc/duc";
import { openRegistry } from "@yakcc/registry";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { compile } from "./compile.js";

const embeddings: EmbeddingProvider = {
  dimension: 384,
  modelId: "test/zero",
  embed: async () => new Float32Array(384),
};

const contract = (name: string): SpecYak =>
  ({
    name,
    inputs: [{ name: "x", type: "number" }],
    outputs: [{ name: "result", type: "number" }],
    preconditions: [],
    postconditions: [],
    invariants: [],
    effects: [],
    level: "L0",
    behavior: `the ${name} contract`,
    guarantees: [],
    errorConditions: [],
    nonFunctional: { purity: "pure", threadSafety: "safe" },
    propertyTests: [],
  }) as unknown as SpecYak;

const INC = contract("inc");
const TWICE = contract("twice");

const dir = mkdtempSync(join(tmpdir(), "yakcc-compile-targets-"));
const registryPath = join(dir, "registry.sqlite");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

beforeAll(async () => {
  const registry = await openRegistry(registryPath, { embeddings });
  const links: Record<string, string> = { inc: specHash(INC) };
  for (const [spec, source] of [
    [INC, "export function inc(x) { return x + 1; }"],
    [TWICE, "export function twice(x) { return inc(inc(x)); }"],
  ] as const) {
    const packed = packGraph(linkReferences(liftAtom(source), (l) => links[l.symbol]));
    await registry.storeDucImplementation({
      specHash: specHash(spec),
      specCanonicalBytes: canonicalize(spec as unknown as Parameters<typeof canonicalize>[0]),
      graphIdentity: packed.identity,
      graphRoot: packed.root,
      formatVersion: packed.formatVersion,
      lifterVersion: packed.lifterVersion,
      structure: packed.structure,
      links: packed.links,
      annotations: packed.annotations ?? null,
    });
  }
  await registry.close();
  writeFileSync(join(dir, "twice.yak"), JSON.stringify(TWICE));
}, 300_000);

describe("yakcc compile --target <t> is yakcc emit's (#1663)", () => {
  it("compiles a spec file to Python that runs", async () => {
    const out = join(dir, "py");
    const logger = new CollectingLogger();
    const code = await compile(
      [join(dir, "twice.yak"), "--target", "python", "--out", out, "--registry", registryPath],
      logger,
      { embeddings },
    );
    expect(logger.errLines).toEqual([]);
    expect(code).toBe(0);
    const [file] = readdirSync(out).filter((f) => f.endsWith(".py"));
    const module = readFileSync(join(out, file as string), "utf8");
    const run = spawnSync("python3", ["-c", `${module}\nprint(twice(40))`], { encoding: "utf8" });
    expect(run.stderr).toBe("");
    expect(run.stdout.trim()).toBe("42");
  }, 300_000);

  it("an unknown target is refused with the targets there are", async () => {
    const logger = new CollectingLogger();
    const code = await compile(
      [join(dir, "twice.yak"), "--target", "cobol", "--registry", registryPath],
      logger,
      { embeddings },
    );
    expect(code).toBe(1);
    expect(logger.errLines.join("\n")).toContain("python");
  });
});
