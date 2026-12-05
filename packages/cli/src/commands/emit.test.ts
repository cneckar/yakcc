// SPDX-License-Identifier: Apache-2.0
// `yakcc emit <root>… --target <t>` (#1651): a registry root and its closure written by a backend,
// the holes of an unclosed root reported (exit 2), and the arguments checked.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type EmbeddingProvider, type SpecYak, canonicalize, specHash } from "@yakcc/contracts";
import { liftAtom, linkReferences, packGraph } from "@yakcc/duc";
import { openRegistry } from "@yakcc/registry";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { emit } from "./emit.js";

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
const LOOSE = contract("loose");

const dir = mkdtempSync(join(tmpdir(), "yakcc-emit-cmd-"));
const registryPath = join(dir, "registry.sqlite");
const roots: Record<string, string> = {};
afterAll(() => rmSync(dir, { recursive: true, force: true }));

beforeAll(async () => {
  const registry = await openRegistry(registryPath, { embeddings });
  const links: Record<string, string> = { inc: specHash(INC) };
  for (const [name, spec, source] of [
    ["inc", INC, "export function inc(x) { return x + 1; }"],
    ["twice", TWICE, "export function twice(x) { return inc(inc(x)); }"],
    ["loose", LOOSE, "export function loose(x) { return dec(x); }"],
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
    roots[name] = packed.root;
  }
  await registry.close();
});

describe("yakcc emit (#1651)", () => {
  it("writes a root and its closure with the chosen backend", async () => {
    for (const target of ["ts", "python", "go", "rust"]) {
      const out = join(dir, `out-${target}`);
      const logger = new CollectingLogger();
      const code = await emit(
        [
          (roots.twice as string).slice(0, 16),
          "--target",
          target,
          "-o",
          out,
          "--registry",
          registryPath,
        ],
        logger,
        { embeddings },
      );
      expect(logger.errLines).toEqual([]);
      expect(code).toBe(0);
      expect(logger.logLines.join("\n")).toContain("emitted 2 atom(s) (exports: twice)");
      const ext = { ts: "ts", python: "py", go: "go", rust: "rs" }[target] as string;
      expect(existsSync(join(out, `closure.${ext}`))).toBe(true);
    }
    const ts = readFileSync(join(dir, "out-ts", "closure.ts"), "utf8");
    expect(ts).toMatch(/^function inc\(/m);
    expect(ts).toMatch(/^export function twice\(/m);
  });

  it("an unclosed root exits 2 and names its holes", async () => {
    const logger = new CollectingLogger();
    const code = await emit(
      [
        roots.loose as string,
        "--target",
        "ts",
        "-o",
        join(dir, "out-loose"),
        "--registry",
        registryPath,
      ],
      logger,
      { embeddings },
    );
    expect(code).toBe(2);
    expect(logger.errLines.join("\n")).toMatch(/hole: dec in .* \(unlinked\)/);
    expect(existsSync(join(dir, "out-loose"))).toBe(false);
  });

  it("checks its arguments: a target, a root", async () => {
    const logger = new CollectingLogger();
    expect(await emit([roots.twice as string, "--registry", registryPath], logger)).toBe(1);
    expect(await emit([roots.twice as string, "--target", "cobol"], logger)).toBe(1);
    expect(await emit(["--target", "ts", "--registry", registryPath], logger)).toBe(1);
    expect(logger.errLines.join("\n")).toMatch(/--target <ts\|llvm\|native/);
  });
});
