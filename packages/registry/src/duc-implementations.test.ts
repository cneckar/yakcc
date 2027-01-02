// SPDX-License-Identifier: Apache-2.0
// DUC implementations in the registry (#1291): an implementation by the pair (specHash, graph root),
// the structure once per identity, the links once per root, and what is attached to the pair
// (annotations, trust level, evidence, the TypeScript cache) beside it.
import type { EmbeddingProvider } from "@yakcc/contracts";
import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DucImplementationRow, Registry } from "./index.js";
import { SCHEMA_VERSION, applyMigrations } from "./schema.js";
import { openRegistry } from "./storage.js";

const embeddings: EmbeddingProvider = {
  dimension: 384,
  modelId: "test/zero",
  embed: async () => new Float32Array(384),
};

const row = (over: Partial<DucImplementationRow> = {}): DucImplementationRow => ({
  specHash: "spec-a",
  graphIdentity: "graph-1",
  graphRoot: "root-1",
  formatVersion: 3,
  lifterVersion: 42,
  structure: new Uint8Array([1, 2, 3, 4]),
  links: [{ reason: "free-identifier", symbol: "helper", spec: "spec-h" }],
  annotations: new Uint8Array([9, 9]),
  ...over,
});

let registry: Registry;
beforeEach(async () => {
  registry = await openRegistry(":memory:", { embeddings });
});
afterEach(async () => {
  await registry.close();
});

describe("DUC implementations (#1291)", () => {
  it("is at schema 23", () => {
    expect(SCHEMA_VERSION).toBe(39);
  });

  it("stores and loads an implementation by its contract and root", async () => {
    await registry.storeDucImplementation(
      row({
        tsCache: "export function f() {}",
        blockMerkleRoot: "block-1",
        blockRoot: "duc-block-1",
        trustLevel: "conforming",
        evidence: '[{"inputs":[1],"output":2}]',
        baseSet: '{"target":"ecmascript","version":1}',
      }),
    );
    const back = await registry.getDucImplementation("spec-a", "root-1");
    expect(back).toMatchObject({
      graphIdentity: "graph-1",
      graphRoot: "root-1",
      formatVersion: 3,
      lifterVersion: 42,
      structure: new Uint8Array([1, 2, 3, 4]),
      links: [{ reason: "free-identifier", symbol: "helper", spec: "spec-h" }],
      annotations: new Uint8Array([9, 9]),
      tsCache: "export function f() {}",
      blockMerkleRoot: "block-1",
      blockRoot: "duc-block-1",
      trustLevel: "conforming",
      evidence: '[{"inputs":[1],"output":2}]',
      baseSet: '{"target":"ecmascript","version":1}',
    });
    expect(await registry.getDucImplementation("spec-a", "root-2")).toBeNull();
  });

  it("keeps a sloppy-mode reason, the first one, never cleared by a later store (#2348)", async () => {
    await registry.storeDucImplementation(row({ sloppy: "it writes a member of a value" }));
    expect((await registry.getDucImplementation("spec-a", "root-1"))?.sloppy).toBe(
      "it writes a member of a value",
    );
    // The same graph stored again from strict source, or with another reason: the mark stays.
    await registry.storeDucImplementation(row({}));
    await registry.storeDucImplementation(row({ sloppy: "it reads this" }));
    expect((await registry.getDucImplementation("spec-a", "root-1"))?.sloppy).toBe(
      "it writes a member of a value",
    );
    // An implementation stored without one has none.
    await registry.storeDucImplementation(row({ graphRoot: "root-2" }));
    expect((await registry.getDucImplementation("spec-a", "root-2"))?.sloppy).toBeUndefined();
  });

  it("one structure, two roots: the same graph linked two ways is two implementations", async () => {
    await registry.storeDucImplementation(row({ createdAt: 1 }));
    await registry.storeDucImplementation(
      row({
        graphRoot: "root-2",
        links: [{ reason: "free-identifier", symbol: "helper", spec: "spec-other" }],
        createdAt: 2,
      }),
    );
    expect(await registry.listDucImplementations("spec-a")).toEqual(["root-1", "root-2"]);
    expect((await registry.getDucImplementation("spec-a", "root-2"))?.links).toEqual([
      { reason: "free-identifier", symbol: "helper", spec: "spec-other" },
    ]);
    expect((await registry.getDucImplementation("spec-a", "root-1"))?.links).toEqual([
      { reason: "free-identifier", symbol: "helper", spec: "spec-h" },
    ]);
  });

  it("several graphs implement one contract, and one root several contracts", async () => {
    await registry.storeDucImplementation(row({ createdAt: 1 }));
    await registry.storeDucImplementation(
      row({ graphIdentity: "graph-2", graphRoot: "root-2", createdAt: 2 }),
    );
    await registry.storeDucImplementation(row({ specHash: "spec-b" }));
    expect(await registry.listDucImplementations("spec-a")).toEqual(["root-1", "root-2"]);
    expect(await registry.listDucImplementations("spec-b")).toEqual(["root-1"]);
  });

  it("is idempotent on the pair; what is attached is kept unless given anew", async () => {
    await registry.storeDucImplementation(row({ tsCache: "a", trustLevel: "claimed" }));
    await registry.storeDucImplementation(row({ tsCache: null, trustLevel: "corroborated" }));
    const back = await registry.getDucImplementation("spec-a", "root-1");
    expect(back?.tsCache).toBe("a");
    expect(back?.trustLevel).toBe("corroborated");
    expect(await registry.listDucImplementations("spec-a")).toEqual(["root-1"]);
  });

  it("refuses a trust level that is not one", async () => {
    await expect(
      registry.storeDucImplementation(row({ trustLevel: "trusted" as never })),
    ).rejects.toThrow(/CHECK constraint/);
  });

  it("an implementation received without a block keeps its contract; the contracts are listed", async () => {
    const spec = new TextEncoder().encode('{"name":"f"}');
    await registry.storeDucImplementation(row({ specCanonicalBytes: spec }));
    await registry.storeDucImplementation(row({ specHash: "spec-b" }));
    expect(await registry.getDucContract("spec-a")).toEqual(spec);
    expect(await registry.getDucContract("spec-b")).toBeNull();
    expect(await registry.enumerateDucSpecs()).toEqual(["spec-a", "spec-b"]);
  });

  it("stores a module record once, by its root", async () => {
    await registry.storeDucModule({ moduleRoot: "m-1", record: '{"id":"index.js"}' });
    await registry.storeDucModule({ moduleRoot: "m-1", record: '{"id":"changed"}' });
    expect((await registry.getDucModule("m-1"))?.record).toBe('{"id":"index.js"}');
    expect(await registry.getDucModule("m-2")).toBeNull();
    expect((await registry.listDucModules()).map((m) => m.moduleRoot)).toEqual(["m-1"]);
    await registry.storeDucImplementation(row({ specHash: "spec-z", graphRoot: "root-z" }));
    expect((await registry.findDucImplementationsByRoot("root-z")).map((r) => r.specHash)).toEqual([
      "spec-z",
    ]);
    expect(await registry.findDucImplementationsByRoot("root-none")).toEqual([]);
  });
});

describe("migration 19 (#1291)", () => {
  it("a database with the provisional tables of 17 and 18 ends in the final form", () => {
    const db = new Database(":memory:");
    sqliteVec.load(db);
    db.exec("CREATE TABLE schema_version (version INTEGER NOT NULL)");
    applyMigrations(db);
    // Put back a provisional table, as a database migrated to 18 before this one had it.
    db.exec("DROP TABLE duc_implementations");
    db.exec(
      "CREATE TABLE duc_implementations (spec_hash TEXT, graph_identity TEXT, block_merkle_root TEXT, ts_cache TEXT, created_at INTEGER)",
    );
    db.exec("INSERT INTO duc_implementations VALUES ('s', 'g', NULL, NULL, 0)");
    db.prepare("UPDATE schema_version SET version = ?").run(18);
    applyMigrations(db);
    const columns = (
      db.prepare("PRAGMA table_info(duc_implementations)").all() as { name: string }[]
    ).map((c) => c.name);
    expect(columns).toContain("graph_root");
    expect(columns).toContain("trust_level");
    expect(db.prepare("SELECT count(*) AS n FROM duc_implementations").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT version FROM schema_version").get()).toEqual({ version: 39 });
    // Graphs and module records carry their commons state (DEC-COMMONS-FEED-GRAPHS-001).
    expect(columns).toContain("submitted_at");
    db.close();
  });
});

describe("graph search by retrieval signature (#1280)", () => {
  // A deterministic embedder: each character's count, folded into 384 dimensions.
  const counting: EmbeddingProvider = {
    dimension: 384,
    modelId: "test/counting",
    embed: async (text) => {
      const v = new Float32Array(384);
      for (const ch of text)
        v[(ch.codePointAt(0) ?? 0) % 384] = (v[(ch.codePointAt(0) ?? 0) % 384] ?? 0) + 1;
      return v;
    },
  };
  let reg: Registry;
  beforeEach(async () => {
    reg = await openRegistry(":memory:", { embeddings: counting });
  });
  afterEach(async () => {
    await reg.close();
  });

  it("finds the stored graphs nearest a signature, with each implementation by contract and root", async () => {
    await reg.storeDucImplementation(
      row({ graphIdentity: "g-add", graphRoot: "r-add", signature: "ops + + +", createdAt: 1 }),
    );
    await reg.storeDucImplementation(
      row({
        specHash: "spec-b",
        graphIdentity: "g-add",
        graphRoot: "r-add",
        signature: "ops + + +",
        createdAt: 2,
      }),
    );
    await reg.storeDucImplementation(
      row({ graphIdentity: "g-mul", graphRoot: "r-mul", signature: "ops * * *" }),
    );
    await reg.storeDucImplementation(row({ graphIdentity: "g-none", graphRoot: "r-none" }));
    const found = await reg.findDucGraphsBySignature("ops + +", 5);
    expect(found.map((m) => m.graphIdentity)).toEqual(["g-add", "g-mul"]);
    expect(found[0]?.specHashes).toEqual(["spec-a", "spec-b"]);
    expect(found[0]?.implementations).toEqual([
      { specHash: "spec-a", graphRoot: "r-add" },
      { specHash: "spec-b", graphRoot: "r-add" },
    ]);
    expect(found[0]?.distance).toBeLessThan(found[1]?.distance ?? 0);
  });

  it("an implementation reads back with its graph's signature, so a copy re-indexes it", async () => {
    await reg.storeDucImplementation(
      row({ graphIdentity: "g-add", graphRoot: "r-add", signature: "ops + +" }),
    );
    await reg.storeDucImplementation(row({ graphIdentity: "g-none", graphRoot: "r-none" }));
    expect((await reg.getDucImplementation("spec-a", "r-add"))?.signature).toBe("ops + +");
    expect((await reg.getDucImplementation("spec-a", "r-none"))?.signature).toBeNull();
  });

  it("a graph stored without a signature is not indexed", async () => {
    await reg.storeDucImplementation(row());
    expect(await reg.findDucGraphsBySignature("anything", 3)).toEqual([]);
  });
});

describe("root catalog (#1657, #1309)", () => {
  const rootRow = (id: string, over: Record<string, unknown> = {}) => ({
    pkg: "p",
    id,
    name: id.split("#")[1] as string,
    file: id.split("#")[0] as string,
    exported: true,
    graphRoot: null,
    closureSize: 1,
    closureChars: 10,
    version: 1,
    record: "{}",
    rendered: `p › ${id}`,
    source: `function ${id.split("#")[1]}() {}`,
    ...over,
  });

  it("replaces a package's rows and lists exported, then largest, first", async () => {
    await registry.replaceRootNames("p", [
      rootRow("a.ts#small", { closureChars: 5 }),
      rootRow("a.ts#big", { closureChars: 500, graphRoot: "g" }),
      rootRow("a.ts#internal", { exported: false, closureChars: 900 }),
    ]);
    await registry.replaceRootNames("q", [{ ...rootRow("b.ts#other"), pkg: "q" }]);
    expect((await registry.listRootNames("p")).map((r) => r.id)).toEqual([
      "a.ts#big",
      "a.ts#small",
      "a.ts#internal",
    ]);
    expect((await registry.listRootNames("p"))[0]?.graphRoot).toBe("g");
    await registry.replaceRootNames("p", [rootRow("a.ts#only")]);
    expect((await registry.listRootNames("p")).map((r) => r.id)).toEqual(["a.ts#only"]);
    expect((await registry.listRootNames()).map((r) => r.pkg).sort()).toEqual(["p", "q"]);
  });
});

describe("source identity, supersession and trust (#1570)", () => {
  it("adds the licence column to source rows stored before schema 34 (#2130 ask 3)", () => {
    const db = new Database(":memory:");
    sqliteVec.load(db);
    applyMigrations(db);
    db.exec("ALTER TABLE shaved_sources DROP COLUMN licence");
    db.exec("INSERT INTO shaved_sources VALUES ('p', 'a.js', '1.0.0', NULL, 'aa', 5, '/x/p')");
    db.prepare("UPDATE schema_version SET version = ?").run(33);
    applyMigrations(db);
    expect(db.prepare("SELECT pkg, licence FROM shaved_sources").all()).toEqual([
      { pkg: "p", licence: null },
    ]);
    expect(db.prepare("SELECT version FROM schema_version").get()).toEqual({ version: 39 });
    // Run again: a column already there is kept.
    db.prepare("UPDATE schema_version SET version = ?").run(33);
    expect(() => applyMigrations(db)).not.toThrow();
    db.close();
  });

  it("adds the package_notices table to a registry at schema 38, keeping its rows (#2960 row 6)", () => {
    const db = new Database(":memory:");
    sqliteVec.load(db);
    applyMigrations(db);
    db.exec("DROP TABLE package_notices");
    db.exec(
      "INSERT INTO shaved_sources VALUES ('p', 'a.js', '1.0.0', NULL, 'aa', 5, '/x/p', 'MIT')",
    );
    db.prepare("UPDATE schema_version SET version = ?").run(38);
    applyMigrations(db);
    const columns = (
      db.prepare("PRAGMA table_info(package_notices)").all() as { name: string }[]
    ).map((c) => c.name);
    expect(columns).toEqual(["pkg", "file", "text", "copyright", "author"]);
    expect(db.prepare("SELECT pkg, licence FROM shaved_sources").all()).toEqual([
      { pkg: "p", licence: "MIT" },
    ]);
    expect(db.prepare("SELECT count(*) AS n FROM package_notices").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT version FROM schema_version").get()).toEqual({ version: 39 });
    // Run again: the table already there is kept.
    db.prepare("UPDATE schema_version SET version = ?").run(38);
    expect(() => applyMigrations(db)).not.toThrow();
    db.close();
  });

  it("replaces, reads and lists a package's notice (#2960 row 6)", async () => {
    const mit = {
      file: "LICENSE",
      text: "MIT License\n\nCopyright (c) 2020 A. Author\n",
      copyright: ["Copyright (c) 2020 A. Author"],
      author: "A. Author",
    };
    expect(await registry.getNotice?.("p")).toBeNull();
    await registry.replaceNotice?.("p", mit);
    await registry.replaceNotice?.("q", { file: null, text: null, copyright: [], author: null });
    expect(await registry.getNotice?.("p")).toEqual(mit);
    await registry.replaceNotice?.("p", { ...mit, copyright: [] });
    expect((await registry.getNotice?.("p"))?.copyright).toEqual([]);
    expect([...((await registry.listNotices?.()) ?? new Map()).keys()]).toEqual(["p", "q"]);
  });

  it("replaces and lists a package's source rows", async () => {
    const src = (file: string, sha256: string) => ({
      pkg: "p",
      file,
      version: "1.0.0",
      commit: null,
      sha256,
      shavedAt: 5,
      rootPath: "/x/p",
      // The package's licence (#2130 ask 3, schema 34).
      licence: "MIT",
    });
    await registry.replaceSources?.("p", [src("a.ts", "aa"), src("b.ts", "bb")]);
    await registry.replaceSources?.("q", [{ ...src("c.ts", "cc"), pkg: "q" }]);
    await registry.replaceSources?.("p", [src("a.ts", "a2")]);
    expect(await registry.listSources?.("p")).toEqual([src("a.ts", "a2")]);
    expect((await registry.listSources?.())?.map((r) => `${r.pkg}/${r.file}`)).toEqual([
      "p/a.ts",
      "q/c.ts",
    ]);
  });

  it("follows supersession chains to the newest root, and forgets a root that comes back", async () => {
    await registry.recordSuperseded?.([{ oldRoot: "r1", newRoot: "r2", pkg: "p", id: "a#f" }]);
    await registry.recordSuperseded?.([{ oldRoot: "r2", newRoot: "r3", pkg: "p", id: "a#f" }]);
    expect(await registry.successorsOf?.(["r1", "r2", "r3", "zz"])).toEqual(
      new Map([
        ["r1", "r3"],
        ["r2", "r3"],
      ]),
    );
    // r3 is replaced by r1 again: r1 is current, and the chain does not loop.
    await registry.recordSuperseded?.([{ oldRoot: "r3", newRoot: "r1", pkg: "p", id: "a#f" }]);
    expect((await registry.successorsOf?.(["r1"]))?.get("r1")).toBeUndefined();
    expect((await registry.successorsOf?.(["r3"]))?.get("r3")).toBe("r1");
  });

  it("gives each root its best trust level", async () => {
    await registry.storeDucImplementation(row({ graphRoot: "g1", trustLevel: "claimed" }));
    await registry.storeDucImplementation(
      row({ specHash: "spec-b", graphRoot: "g1", trustLevel: "corroborated" }),
    );
    await registry.storeDucImplementation(row({ graphRoot: "g2", trustLevel: "conforming" }));
    await registry.storeDucImplementation(row({ graphRoot: "g3" }));
    expect(await registry.trustLevelsOf?.(["g1", "g2", "g3"])).toEqual(
      new Map([
        ["g1", "corroborated"],
        ["g2", "conforming"],
      ]),
    );
  });
});

describe("L2 verdicts of named roots (DEC-FINDINGS-PHASE2-001 §1)", () => {
  const v = (verdict: string, recordHash: string, at: number, outcome = "proven") => ({
    verdict,
    record: `{"obligations":[{"id":"call_h_0_pre_0","outcome":"${outcome}"}]}\n`,
    recordHash,
    at,
  });

  it("are kept by root and contract, oldest first; a disproven one is listed", async () => {
    await registry.storeDucImplementation(row());
    expect(await registry.getL2RootVerdicts?.("root-1", "spec-a")).toEqual([]);
    await registry.recordL2RootVerdict?.("root-1", "spec-a", v("proven", "a".repeat(64), 1));
    await registry.recordL2RootVerdict?.(
      "root-1",
      "spec-a",
      v("not-proven", "b".repeat(64), 5, "disproven"),
    );
    await registry.recordL2RootVerdict?.("root-1", "spec-a", v("proven", "a".repeat(64), 9));
    expect(await registry.getL2RootVerdicts?.("root-1", "spec-a")).toEqual([
      v("proven", "a".repeat(64), 1),
      v("not-proven", "b".repeat(64), 5, "disproven"),
    ]);
    expect(await registry.listL2RootDisproven?.()).toEqual([
      { graphRoot: "root-1", specHash: "spec-a" },
    ]);
    expect(await registry.listL2RootDisproven?.(6)).toEqual([]);
  });

  it("refuses a root and contract that are not stored together", async () => {
    await registry.storeDucImplementation(row());
    await expect(
      registry.recordL2RootVerdict?.("root-1", "spec-b", v("proven", "a".repeat(64), 0)),
    ).rejects.toThrow(/not stored/);
  });
});
