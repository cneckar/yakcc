// SPDX-License-Identifier: Apache-2.0
/**
 * `yakcc compile` (ts) assembles from the stored graphs (#1663, DEC-COMPILE-GRAPH-SOURCE-001): a
 * shaved block with a graph is served as that graph's TypeScript, and the module runs.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { assemble, graphSourceOf, withGraphSources } from "@yakcc/compile";
import { type BlockMerkleRoot, createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { type BlockTripletRow, openRegistry } from "@yakcc/registry";
import { seedRegistry } from "@yakcc/seeds";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { compile } from "./compile.js";
import { LOCK_FILE } from "./emit-provenance.js";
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

describe("yakcc compile --target ts locks its module's package notices (#2960 row 6)", () => {
  it("writes yakcc.lock.json beside module.ts with the notice; module.ts and manifest.json are unchanged", async () => {
    const embeddings = createOfflineEmbeddingProvider();
    const proj = join(dir, "lic2");
    mkdirSync(join(proj, "src"), { recursive: true });
    writeFileSync(
      join(proj, "package.json"),
      JSON.stringify({ name: "lic2", version: "1.0.0", license: "MIT", author: "Ada Example" }),
    );
    writeFileSync(
      join(proj, "LICENSE"),
      "MIT License\n\nCopyright (c) 2021 Grace Example\n\nPermission is hereby granted.\n",
    );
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
    const registryPath = join(dir, "lic2.sqlite");
    expect(
      await shave([proj, "--offline", "--registry", registryPath], new CollectingLogger(), {
        embeddings,
      }),
    ).toBe(0);

    const out = join(dir, "lic2-out");
    let root: BlockMerkleRoot | undefined;
    let expected: { source: string; manifest: string };
    const registry = await openRegistry(registryPath, { embeddings });
    try {
      for (const spec of await registry.enumerateSpecs())
        for (const r of await registry.selectBlocks(spec)) {
          const b = await registry.getBlock(r as BlockMerkleRoot);
          if (b !== null && /export function twice\b/.test(b.implSource))
            root = r as BlockMerkleRoot;
        }
      expect(root).toBeDefined();
      // What compile wrote before it wrote a lock: the assembled module and its manifest.
      const seeded = await seedRegistry(registry);
      const artifact = await assemble(
        root as BlockMerkleRoot,
        withGraphSources(registry),
        undefined,
        {
          knownMerkleRoots: seeded.merkleRoots,
        },
      );
      expected = {
        source: artifact.source,
        manifest: JSON.stringify(artifact.manifest, null, 2),
      };
    } finally {
      await registry.close();
    }
    const logger = new CollectingLogger();
    expect(
      await compile([root as string, "--registry", registryPath, "--out", out], logger, {
        embeddings,
      }),
    ).toBe(0);
    expect(logger.errLines).toEqual([]);
    const module = readFileSync(join(out, "module.ts"), "utf8");
    expect(module).toBe(expected.source);
    expect(readFileSync(join(out, "manifest.json"), "utf8")).toBe(expected.manifest);
    expect(module).not.toContain("Grace Example");

    const lockBytes = readFileSync(join(out, LOCK_FILE), "utf8");
    const lock = JSON.parse(lockBytes);
    expect(Object.keys(lock.files)).toEqual(["module.ts"]);
    const entry = lock.files["module.ts"];
    expect(entry.sha256).toBe(createHash("sha256").update(module).digest("hex"));
    expect(entry.roots).toHaveLength(1);
    expect(entry.roots[0].root).toBe(root);
    expect(entry.roots[0].graphRoot).toMatch(/^[0-9a-f]{64}$/);
    // The block's contract in one line (this block is the file, which exports no one function,
    // so under its spec's name).
    expect(entry.roots[0].contract).toMatch(/\(a: number, b: number\): number; effects none/);
    expect(entry.roots[0].notice).toEqual([
      {
        package: "lic2@1.0.0",
        licence: "MIT",
        copyright: ["Copyright (c) 2021 Grace Example"],
        licenceFile: "LICENSE",
      },
    ]);
    // The licence text is named, not copied, and no notices file is written in build output.
    expect(lockBytes).not.toContain("Permission is hereby granted");
    expect(lockBytes).not.toContain("Ada Example");
    expect(existsSync(join(out, "THIRD-PARTY-NOTICES.md"))).toBe(false);

    // A second compile gives the same lock bytes.
    expect(
      await compile([root as string, "--registry", registryPath, "--out", out], logger, {
        embeddings,
      }),
    ).toBe(0);
    expect(readFileSync(join(out, LOCK_FILE), "utf8")).toBe(lockBytes);
  }, 300_000);
});
