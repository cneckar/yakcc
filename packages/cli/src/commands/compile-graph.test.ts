// SPDX-License-Identifier: Apache-2.0
/**
 * `yakcc compile` (ts) assembles from the stored graphs (#1663, DEC-COMPILE-GRAPH-SOURCE-001): a
 * shaved block with a graph is served as that graph's TypeScript, and the module runs.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { graphSourceOf } from "@yakcc/compile";
import { type BlockMerkleRoot, createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { type BlockTripletRow, openRegistry } from "@yakcc/registry";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { compile } from "./compile.js";
import { shave } from "./shave.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-compile-graph-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("yakcc compile assembles from the stored graphs (#1663)", () => {
  it("serves a shaved block as its graph's code, and the module runs", async () => {
    const embeddings = createOfflineEmbeddingProvider();
    const proj = join(dir, "proj");
    mkdirSync(join(proj, "src"), { recursive: true });
    writeFileSync(
      join(proj, "src", "a.ts"),
      [
        "/** Add. */",
        "export function add(a: number, b: number): number {",
        "  return a + b;",
        "}",
        "/** Twice the sum. */",
        "export function twice(a: number, b: number): number {",
        "  return add(a, b) * 2;",
        "}",
        "",
      ].join("\n"),
    );
    const registryPath = join(dir, "registry.sqlite");
    expect(
      await shave([proj, "--offline", "--registry", registryPath], new CollectingLogger(), {
        embeddings,
      }),
    ).toBe(0);

    // The block whose code is `twice`, and its code from its graph.
    const registry = await openRegistry(registryPath, { embeddings });
    let row: BlockTripletRow | undefined;
    for (const spec of await registry.enumerateSpecs())
      for (const root of await registry.selectBlocks(spec)) {
        const b = await registry.getBlock(root as BlockMerkleRoot);
        if (b !== null && /export function twice\b/.test(b.implSource)) row = b;
      }
    expect(row).toBeDefined();
    const fromGraph = await graphSourceOf(registry, row as BlockTripletRow);
    await registry.close();
    expect(fromGraph).toBeDefined();

    const out = join(dir, "out");
    const logger = new CollectingLogger();
    const code = await compile(
      [(row as BlockTripletRow).blockMerkleRoot, "--registry", registryPath, "--out", out],
      logger,
      { embeddings },
    );
    expect(logger.errLines).toEqual([]);
    expect(code).toBe(0);
    const module = readFileSync(join(out, "module.ts"), "utf8");
    // The graph's body, not the stored text, is what was assembled.
    const body = (fromGraph as string).split("\n").filter((l) => !/^import\s/.test(l));
    expect(module).toContain(body.join("\n").trim());

    const js = join(out, "module.mjs");
    writeFileSync(
      js,
      ts.transpileModule(module, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      }).outputText,
    );
    const m = (await import(pathToFileURL(js).href)) as { twice: (a: number, b: number) => number };
    expect(m.twice(1, 2)).toBe(6);
  }, 300_000);
});
