// SPDX-License-Identifier: Apache-2.0
//
// A seeded project has the root catalog of yakcc's own packages (#1871): the bootstrap writes each
// package's catalog and module records, and the seed copies them.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { openRegistry } from "@yakcc/registry";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CollectingLogger } from "../index.js";
import { catalogPackages } from "./bootstrap.js";
import { seedYakccCorpus } from "./seed-yakcc.js";

const embeddings = createOfflineEmbeddingProvider();

/** A workspace with one package, `packages/tally`, of one file. */
function workspace(): { repo: string; file: string } {
  const repo = mkdtempSync(join(tmpdir(), "yakcc-catalog-"));
  const pkg = join(repo, "packages", "tally");
  mkdirSync(join(pkg, "src"), { recursive: true });
  writeFileSync(
    join(pkg, "package.json"),
    JSON.stringify({ name: "@demo/tally", version: "1.2.3" }),
  );
  const file = join(pkg, "src", "count.ts");
  writeFileSync(
    file,
    [
      "export function countVowels(s: string): number {",
      "  let n = 0;",
      "  for (const c of s) if (isVowel(c)) n++;",
      "  return n;",
      "}",
      "function isVowel(c: string): boolean {",
      '  return "aeiou".includes(c.toLowerCase());',
      "}",
      "",
    ].join("\n"),
  );
  return { repo, file };
}

describe("root catalog in the bootstrap and the seed (#1871)", () => {
  it("the bootstrap catalogs each package it shaved, with its module records", async () => {
    const { repo, file } = workspace();
    const registry = await openRegistry(":memory:", { embeddings });
    try {
      const logger = new CollectingLogger();
      const out = await catalogPackages(registry, repo, [file], logger);
      expect(out).toMatchObject({ packages: 1, roots: 2, withGraph: 2, modules: 1, failed: [] });
      const rows = await registry.listRootNames("@demo/tally@1.2.3");
      expect(rows.map((r) => [r.name, r.exported]).sort()).toEqual([
        ["countVowels", true],
        ["isVowel", false],
      ]);
      expect(rows.every((r) => r.graphRoot !== null)).toBe(true);
      // Each record names the root's own contract (#2437), one its graph root is stored under.
      for (const r of rows) {
        const contract = JSON.parse(r.record).contract as string;
        expect(contract).toMatch(/^[0-9a-f]{64}$/);
        const impls = await registry.findDucImplementationsByRoot(r.graphRoot as string);
        expect(impls.map((i) => i.specHash)).toContain(contract);
      }
      expect(await registry.listDucModules()).toHaveLength(1);
    } finally {
      await registry.close();
    }
  });

  it("the seed copies the catalog, and keeps a project's own entries for a package", async () => {
    const { repo, file } = workspace();
    const corpusPath = join(repo, "corpus.sqlite");
    const corpus = await openRegistry(corpusPath, { embeddings });
    await catalogPackages(corpus, repo, [file], new CollectingLogger());
    await corpus.close();

    const target = await openRegistry(join(repo, "project.sqlite"), { embeddings });
    try {
      // The project already catalogs one root of the package, under a name of its own.
      const [own] = await (async () => {
        const c = await openRegistry(corpusPath, { embeddings });
        try {
          return (await c.listRootNames("@demo/tally@1.2.3")).filter((r) => r.name === "isVowel");
        } finally {
          await c.close();
        }
      })();
      await target.replaceRootNames("@demo/tally@1.2.3", [
        { ...(own as NonNullable<typeof own>), rendered: "mine" },
      ]);
      const logger = new CollectingLogger();
      const result = await seedYakccCorpus(target, { embeddings, corpusPath }, logger);
      expect(result.status).toBe("seeded");
      expect(logger.logLines.join("\n")).toContain("2 root catalog entries");
      const rows = await target.listRootNames("@demo/tally@1.2.3");
      expect(rows.map((r) => r.name).sort()).toEqual(["countVowels", "isVowel"]);
      expect(rows.find((r) => r.name === "isVowel")?.rendered).toBe("mine");
      expect(await target.listDucModules()).toHaveLength(1);
    } finally {
      await target.close();
    }
  });
});

describe("an exported value's catalog entry (#1832)", () => {
  it("has its module's atom as its graph, and no implementation of its own", async () => {
    const { repo, file } = workspace();
    writeFileSync(
      file,
      [
        "export function countVowels(s: string): number {",
        "  return [...s].filter((c) => VOWELS.has(c)).length;",
        "}",
        'export const VOWELS = new Set(["a", "e", "i", "o", "u"]);',
        "",
      ].join("\n"),
    );
    const registry = await openRegistry(":memory:", { embeddings });
    try {
      await catalogPackages(registry, repo, [file], new CollectingLogger());
      const rows = await registry.listRootNames("@demo/tally@1.2.3");
      const vowels = rows.find((r) => r.name === "VOWELS");
      const [mod] = await registry.listDucModules();
      const record = JSON.parse(mod?.record ?? "{}") as { statements: { specHash: string }[] };
      const [moduleRoot] = await registry.listDucImplementations(
        record.statements[0]?.specHash as string,
      );
      expect(moduleRoot).toBeDefined();
      expect(vowels?.graphRoot).toBe(moduleRoot);
      // countVowels reads VOWELS through its module, not as a root it calls.
      expect(
        JSON.parse(rows.find((r) => r.name === "countVowels")?.record ?? "{}").callees,
      ).toEqual([]);
    } finally {
      await registry.close();
    }
  });
});

describe("a package catalogued with its modules split into statements (#1958)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("stores each statement as its record lists it, and a value's graph is the statement declaring it", async () => {
    vi.stubEnv("YAKCC_SPLIT_MODULES", "1");
    const { repo, file } = workspace();
    writeFileSync(
      file,
      [
        "export function countVowels(s: string): number {",
        "  return [...s].filter((c) => VOWELS.has(c)).length;",
        "}",
        'export const VOWELS = new Set(["a", "e", "i", "o", "u"]);',
        "",
      ].join("\n"),
    );
    const registry = await openRegistry(":memory:", { embeddings });
    try {
      await catalogPackages(registry, repo, [file], new CollectingLogger());
      const [mod] = await registry.listDucModules();
      const record = JSON.parse(mod?.record ?? "{}") as {
        statements: { specHash: string; declares: string[]; effect: string }[];
      };
      // `new Set` of a literal array runs no code of the program's: a load-time purity rule of
      // #2250 that the held-out census kept (#2128, bench/load-purity-census).
      expect(record.statements.map((s) => [s.declares, s.effect])).toEqual([
        [["countVowels"], "none"],
        [["VOWELS"], "none"],
      ]);
      for (const st of record.statements)
        expect(await registry.listDucImplementations(st.specHash)).toHaveLength(1);
      const rows = await registry.listRootNames("@demo/tally@1.2.3");
      const [vowelsGraph] = await registry.listDucImplementations(
        record.statements[1]?.specHash as string,
      );
      expect(rows.find((r) => r.name === "VOWELS")?.graphRoot).toBe(vowelsGraph);
    } finally {
      await registry.close();
    }
  });
});

describe("a root's declarations record in the catalog (DEC-CONTRACT-DECLARATIONS-001)", () => {
  it("stores a generic root's record beside its contract and names it in the entry; a refused one by its reason", async () => {
    const { repo } = workspace();
    const pkg = join(repo, "packages", "tally");
    const js = join(pkg, "index.js");
    writeFileSync(
      js,
      [
        "export function first(list) { return list.items[0]; }",
        "export function mode(m) { return m === 1 ? 1 : 0; }",
        "export function len(s) { return s.length; }",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(pkg, "index.d.ts"),
      [
        "export interface List<T> { items: T[] }",
        "export declare enum Mode { A, B }",
        "export declare function first<T>(list: List<T>): T;",
        "export declare function mode(m: Mode): number;",
        "export declare function len(s: string): number;",
        "",
      ].join("\n"),
    );
    const registry = await openRegistry(":memory:", { embeddings });
    try {
      await catalogPackages(registry, repo, [js], new CollectingLogger());
      const rows = await registry.listRootNames("@demo/tally@1.2.3");
      const entry = (name: string) =>
        JSON.parse(rows.find((r) => r.name === name)?.record ?? "{}") as Record<string, string>;
      const first = entry("first");
      expect(await registry.getDucDeclarations(first.contract as string)).toEqual({
        signature: ["<T>(list: List<T>) => T"],
        declarations: "interface List<T> { items: T[] }",
        source: "index.d.ts",
      });
      expect(first.declarations).toMatch(/^[0-9a-f]{64}$/);
      expect(entry("mode").declarationsRefused).toMatch(/enum Mode/);
      // Only TypeScript's own types: no record, and none needed.
      expect(entry("len").declarations).toBeUndefined();
      expect(entry("len").declarationsRefused).toBeUndefined();
    } finally {
      await registry.close();
    }
  });

  it("the seed carries the records, so a seeded project's emit finds them", async () => {
    const { repo } = workspace();
    const pkg = join(repo, "packages", "tally");
    const js = join(pkg, "index.js");
    writeFileSync(js, "export function first(list) { return list.items[0]; }\n");
    writeFileSync(
      join(pkg, "index.d.ts"),
      "export interface List<T> { items: T[] }\nexport declare function first<T>(list: List<T>): T;\n",
    );
    const corpusPath = join(repo, "corpus.sqlite");
    const corpus = await openRegistry(corpusPath, { embeddings });
    await catalogPackages(corpus, repo, [js], new CollectingLogger());
    const held = await corpus.listDucDeclarations();
    await corpus.close();
    expect(held).toHaveLength(1);
    const target = await openRegistry(join(repo, "project.sqlite"), { embeddings });
    try {
      await seedYakccCorpus(target, { embeddings, corpusPath }, new CollectingLogger());
      expect(await target.listDucDeclarations()).toEqual(held);
    } finally {
      await target.close();
    }
  });
});
