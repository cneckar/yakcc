/**
 * manifest.test.ts — Unit tests for buildManifest, focusing on:
 *   1. recursionParent is surfaced when the registry row has a non-null parentBlockRoot.
 *   2. recursionParent is absent (field not present) for root blocks.
 *   3. verificationStatus is derived correctly from provenance test history.
 *   4. referencedForeign:[] for a non-foreign block with no foreign deps. (L4)
 *   5. referencedForeign lists correct "pkg#export" entries for blocks with foreign
 *      deps, in registry declaration_index ASC order. (L4)
 *   6. Foreign blocks themselves carry referencedForeign:[] in their manifest entry. (L4)
 *
 * Production sequence exercised:
 *   buildManifest(resolution, registry) → ProvenanceManifest
 *
 * The registry is mocked at the interface boundary because this test focuses on
 * manifest logic, not SQLite round-trips (those are covered by storage.test.ts).
 * Mocking is acceptable here: Registry is an external boundary to the compile package.
 */

import type { BlockMerkleRoot, SpecHash } from "@yakcc/contracts";
import type { BlockTripletRow, ForeignRefRow, Provenance, Registry } from "@yakcc/registry";
import { describe, expect, it } from "vitest";
import { buildManifest } from "./manifest.js";
import type { ResolutionResult, ResolvedBlock } from "./resolve.js";

// ---------------------------------------------------------------------------
// Test fixture helpers
// ---------------------------------------------------------------------------

/** Make a fake BlockMerkleRoot (64 hex chars from a repeated char). */
function fakeRoot(char: string): BlockMerkleRoot {
  return char.repeat(64) as BlockMerkleRoot;
}

/** Make a fake SpecHash (64 hex chars from a repeated char). */
function fakeSpec(char: string): SpecHash {
  return char.repeat(64) as SpecHash;
}

/**
 * Build a minimal ResolutionResult from a list of (root, specHash, subBlocks) tuples.
 * The first entry in the list is treated as the entry root.
 * Order is the order of the list (caller controls topological order).
 */
function makeResolution(
  blocks: Array<{ root: BlockMerkleRoot; specHash: SpecHash; subBlocks: BlockMerkleRoot[] }>,
): ResolutionResult {
  const entry = blocks[0]?.root ?? fakeRoot("0");
  const blockMap = new Map<BlockMerkleRoot, ResolvedBlock>();
  for (const b of blocks) {
    blockMap.set(b.root, {
      merkleRoot: b.root,
      specHash: b.specHash,
      source: `// impl for ${b.root.slice(0, 4)}`,
      subBlocks: b.subBlocks,
    });
  }
  return {
    entry,
    blocks: blockMap,
    order: blocks.map((b) => b.root),
  };
}

/**
 * Extended row metadata used by the registry mock.
 *
 * `parentBlockRoot` and `hasPassing` are the original fields.
 * `kind`           — "local" (default) or "foreign" for the block row.
 * `foreignPkg`     — non-null only when kind="foreign".
 * `foreignExport`  — non-null only when kind="foreign".
 * `foreignRefs`    — list of ForeignRefRow entries to return from getForeignRefs().
 */
interface MockRowMeta {
  parentBlockRoot: BlockMerkleRoot | null;
  hasPassing: boolean;
  kind?: "local" | "foreign";
  foreignPkg?: string | null;
  foreignExport?: string | null;
  foreignRefs?: ForeignRefRow[];
}

/**
 * Build a minimal Registry mock. Accepts a map of root → MockRowMeta.
 *
 * - getProvenance: returns testHistory with passed=hasPassing when provided.
 * - getBlock: returns a minimal BlockTripletRow respecting kind/foreignPkg/foreignExport.
 * - getForeignRefs: returns the foreignRefs list for the requested parent root,
 *   or [] when not present. (Required by Registry interface as of L2/L4.)
 */
function makeRegistryMock(rows: Map<BlockMerkleRoot, MockRowMeta>): Registry {
  return {
    async storeBlock(_row: BlockTripletRow): Promise<void> {
      throw new Error("not implemented in mock");
    },
    async selectBlocks(_specHash: SpecHash): Promise<BlockMerkleRoot[]> {
      return [];
    },
    async getBlock(merkleRoot: BlockMerkleRoot): Promise<BlockTripletRow | null> {
      const rowMeta = rows.get(merkleRoot);
      if (rowMeta === undefined) return null;
      return {
        blockMerkleRoot: merkleRoot,
        specHash: fakeSpec("a"),
        specCanonicalBytes: new Uint8Array(0),
        implSource: "// mock",
        proofManifestJson: "{}",
        level: "L0",
        createdAt: 0,
        canonicalAstHash: "0".repeat(64) as import("@yakcc/contracts").CanonicalAstHash,
        parentBlockRoot: rowMeta.parentBlockRoot,
        kind: rowMeta.kind ?? "local",
        foreignPkg: rowMeta.foreignPkg ?? null,
        foreignExport: rowMeta.foreignExport ?? null,
        artifacts: new Map(),
      };
    },
    async findByCanonicalAstHash(
      _hash: import("@yakcc/contracts").CanonicalAstHash,
    ): Promise<readonly BlockMerkleRoot[]> {
      return [];
    },
    async findCandidatesByQuery(
      _query: import("@yakcc/contracts").QueryIntentCard,
    ): Promise<import("@yakcc/registry").FindCandidatesByQueryResult> {
      return { candidates: [], nearMisses: [] };
    },
    async findCandidatesByIntent(): Promise<readonly import("@yakcc/registry").CandidateMatch[]> {
      return [];
    },
    async enumerateSpecs(): Promise<readonly import("@yakcc/contracts").SpecHash[]> {
      return [];
    },
    async exportManifest(): Promise<readonly import("@yakcc/registry").BootstrapManifestEntry[]> {
      return [];
    },
    // P2: workspace_plumbing stubs (DEC-V2-WORKSPACE-PLUMBING-AUTHORITY-001).
    // This mock never uses these methods; stubs satisfy the Registry interface.
    async storeWorkspacePlumbing(
      _entry: import("@yakcc/registry").WorkspacePlumbingEntry,
    ): Promise<void> {
      throw new Error("not implemented in mock");
    },
    async listWorkspacePlumbing(): Promise<
      readonly import("@yakcc/registry").WorkspacePlumbingEntry[]
    > {
      return [];
    },
    // #333: source_file_glue stubs (DEC-V2-GLUE-CAPTURE-AUTHORITY-001).
    // This mock never uses these methods; stubs satisfy the Registry interface.
    async storeSourceFileGlue(
      _entry: import("@yakcc/registry").SourceFileGlueEntry,
    ): Promise<void> {
      throw new Error("not implemented in mock");
    },
    async getSourceFileGlue(
      _sourcePkg: string,
      _sourceFile: string,
    ): Promise<import("@yakcc/registry").SourceFileGlueEntry | null> {
      return null;
    },
    async listSourceFileGlue(): Promise<readonly import("@yakcc/registry").SourceFileGlueEntry[]> {
      return [];
    },
    async getAtomRangesBySourceFile(
      _sourceFile: string,
    ): Promise<readonly { readonly sourceOffset: number; readonly implSourceLength: number }[]> {
      return [];
    },
    // #355: block_occurrences stubs (DEC-V2-STORAGE-IDEMPOTENT-RECOMPILE-001).
    // This mock never uses these methods; stubs satisfy the Registry interface.
    async listOccurrencesBySourceFile(
      _sourceFile: string,
    ): Promise<readonly import("@yakcc/registry").BlockOccurrenceEntry[]> {
      return [];
    },
    async listOccurrencesByMerkleRoot(
      _blockMerkleRoot: string,
    ): Promise<readonly import("@yakcc/registry").BlockOccurrenceEntry[]> {
      return [];
    },
    async replaceSourceFileOccurrences(
      _sourcePkg: string,
      _sourceFile: string,
      _occurrences: readonly {
        readonly sourcePkg: string;
        readonly sourceFile: string;
        readonly sourceOffset: number;
        readonly length: number;
        readonly blockMerkleRoot: string;
      }[],
    ): Promise<void> {
      throw new Error("not implemented in mock");
    },
    // #363: shave-cache stubs (DEC-V2-SHAVE-CACHE-STORAGE-001).
    async storeSourceFileContentHash(
      _sourcePkg: string,
      _sourceFile: string,
      _contentHash: string,
    ): Promise<void> {
      throw new Error("not implemented in mock");
    },
    async getSourceFileContentHash(
      _sourcePkg: string,
      _sourceFile: string,
    ): Promise<string | null> {
      return null;
    },
    // #792: catalog-page stubs (DEC-792-CATALOG-PAGE-001).
    // This mock never uses listCatalogPage; stub satisfies Registry interface.
    async listCatalogPage(
      _after: BlockMerkleRoot | null,
      _limit: number,
    ): Promise<{
      readonly blocks: readonly BlockMerkleRoot[];
      readonly nextCursor: BlockMerkleRoot | null;
    }> {
      return { blocks: [], nextCursor: null };
    },
    async getProvenance(merkleRoot: BlockMerkleRoot): Promise<Provenance> {
      const rowMeta = rows.get(merkleRoot);
      const testHistory = rowMeta?.hasPassing
        ? [{ runAt: "2024-01-01T00:00:00.000Z", passed: true, caseCount: 1 }]
        : [];
      return { testHistory };
    },
    async getForeignRefs(merkleRoot: BlockMerkleRoot): Promise<readonly ForeignRefRow[]> {
      const rowMeta = rows.get(merkleRoot);
      return rowMeta?.foreignRefs ?? [];
    },
    async getStoredEmbeddingModelId(): Promise<string | null> {
      return null;
    },
    async getStoredEmbeddingDimension(): Promise<number | null> {
      return null;
    },
    async recreateEmbeddingsTable(_newDimension: number): Promise<void> {
      throw new Error("not implemented in mock");
    },
    async listUnsubmittedBlocks(_limit: number): Promise<readonly BlockMerkleRoot[]> {
      return [];
    },
    async markBlockSubmitted(
      _blockMerkleRoot: BlockMerkleRoot,
      _submittedAt: number,
    ): Promise<void> {},
    // DEC-1117-S2-VECREAD-001: new read-back surface; not used by this mock.
    async exportAllEmbeddings(): Promise<
      ReadonlyArray<{
        readonly specHash: import("@yakcc/contracts").SpecHash;
        readonly vector: number[];
      }>
    > {
      return [];
    },
    // DUC implementations (#1279): none in this mock.
    async storeDucImplementation(): Promise<void> {
      throw new Error("not implemented in mock");
    },
    async getDucImplementation(): Promise<null> {
      return null;
    },
    async listDucImplementations(): Promise<readonly string[]> {
      return [];
    },
    async enumerateDucSpecs(): Promise<readonly string[]> {
      return [];
    },
    async getDucContract(): Promise<null> {
      return null;
    },
    async storeDucModule(): Promise<void> {},
    async storeDucDeclarations(): Promise<undefined> {
      return undefined;
    },
    async getDucDeclarations(): Promise<null> {
      return null;
    },
    async listDucDeclarations() {
      return [];
    },
    async getDucModule(): Promise<null> {
      return null;
    },
    async listDucModules(): Promise<readonly never[]> {
      return [];
    },
    async replaceRootNames(): Promise<void> {},
    async listRootNames(): Promise<readonly never[]> {
      return [];
    },
    async findDucImplementationsByRoot(): Promise<readonly never[]> {
      return [];
    },
    async exportDucSignatureVectors(): Promise<readonly never[]> {
      return [];
    },
    async findDucGraphsBySignature(): Promise<readonly never[]> {
      return [];
    },
    async close(): Promise<void> {},
  };
}

// ---------------------------------------------------------------------------
// Tests: recursionParent field
// ---------------------------------------------------------------------------

describe("buildManifest: recursionParent field", () => {
  it("sets recursionParent when the registry row has a non-null parentBlockRoot", async () => {
    const rootA = fakeRoot("a");
    const rootB = fakeRoot("b");
    const resolution = makeResolution([{ root: rootA, specHash: fakeSpec("1"), subBlocks: [] }]);

    const registryRows: Map<
      BlockMerkleRoot,
      { parentBlockRoot: BlockMerkleRoot | null; hasPassing: boolean }
    > = new Map([[rootA, { parentBlockRoot: rootB, hasPassing: false }]]);

    const manifest = await buildManifest(resolution, makeRegistryMock(registryRows));

    expect(manifest.entries).toHaveLength(1);
    const entry = manifest.entries[0];
    expect(entry).toBeDefined();
    expect(entry?.recursionParent).toBe(rootB);
  });

  it("omits recursionParent when the registry row has a null parentBlockRoot", async () => {
    const rootA = fakeRoot("a");
    const resolution = makeResolution([{ root: rootA, specHash: fakeSpec("1"), subBlocks: [] }]);

    const registryRows: Map<
      BlockMerkleRoot,
      { parentBlockRoot: BlockMerkleRoot | null; hasPassing: boolean }
    > = new Map([[rootA, { parentBlockRoot: null, hasPassing: false }]]);

    const manifest = await buildManifest(resolution, makeRegistryMock(registryRows));

    expect(manifest.entries).toHaveLength(1);
    const entry = manifest.entries[0];
    expect(entry).toBeDefined();
    // Field must be absent (not just undefined via property access — check hasOwnProperty).
    expect(Object.prototype.hasOwnProperty.call(entry, "recursionParent")).toBe(false);
  });

  it("omits recursionParent when getBlock returns null (missing row)", async () => {
    const rootA = fakeRoot("a");
    const resolution = makeResolution([{ root: rootA, specHash: fakeSpec("1"), subBlocks: [] }]);

    // Registry returns null from getBlock for this root.
    const registryRows: Map<
      BlockMerkleRoot,
      { parentBlockRoot: BlockMerkleRoot | null; hasPassing: boolean }
    > = new Map();

    const manifest = await buildManifest(resolution, makeRegistryMock(registryRows));

    expect(manifest.entries).toHaveLength(1);
    const entry = manifest.entries[0];
    expect(entry).toBeDefined();
    expect(Object.prototype.hasOwnProperty.call(entry, "recursionParent")).toBe(false);
  });

  it("mixed: two blocks, one with parent and one without", async () => {
    const rootLeaf = fakeRoot("c");
    const rootParent = fakeRoot("d");
    const resolution = makeResolution([
      { root: rootLeaf, specHash: fakeSpec("1"), subBlocks: [] },
      { root: rootParent, specHash: fakeSpec("2"), subBlocks: [rootLeaf] },
    ]);

    const registryRows: Map<
      BlockMerkleRoot,
      { parentBlockRoot: BlockMerkleRoot | null; hasPassing: boolean }
    > = new Map([
      [rootLeaf, { parentBlockRoot: rootParent, hasPassing: false }],
      [rootParent, { parentBlockRoot: null, hasPassing: true }],
    ]);

    const manifest = await buildManifest(resolution, makeRegistryMock(registryRows));

    expect(manifest.entries).toHaveLength(2);

    const leafEntry = manifest.entries.find((e) => e.blockMerkleRoot === rootLeaf);
    const parentEntry = manifest.entries.find((e) => e.blockMerkleRoot === rootParent);

    expect(leafEntry?.recursionParent).toBe(rootParent);
    expect(Object.prototype.hasOwnProperty.call(parentEntry, "recursionParent")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Tests: verificationStatus (regression check)
// ---------------------------------------------------------------------------

describe("buildManifest: verificationStatus", () => {
  it('is "passing" when at least one test run has passed === true', async () => {
    const root = fakeRoot("e");
    const resolution = makeResolution([{ root, specHash: fakeSpec("1"), subBlocks: [] }]);
    const rows: Map<
      BlockMerkleRoot,
      { parentBlockRoot: BlockMerkleRoot | null; hasPassing: boolean }
    > = new Map([[root, { parentBlockRoot: null, hasPassing: true }]]);

    const manifest = await buildManifest(resolution, makeRegistryMock(rows));
    expect(manifest.entries[0]?.verificationStatus).toBe("passing");
  });

  it('is "unverified" when no test run has passed', async () => {
    const root = fakeRoot("f");
    const resolution = makeResolution([{ root, specHash: fakeSpec("1"), subBlocks: [] }]);
    const rows: Map<
      BlockMerkleRoot,
      { parentBlockRoot: BlockMerkleRoot | null; hasPassing: boolean }
    > = new Map([[root, { parentBlockRoot: null, hasPassing: false }]]);

    const manifest = await buildManifest(resolution, makeRegistryMock(rows));
    expect(manifest.entries[0]?.verificationStatus).toBe("unverified");
  });
});

// ---------------------------------------------------------------------------
// Compound production-sequence test: shave→compile parent_block_root chain
// ---------------------------------------------------------------------------

describe("buildManifest: compound shave→compile recursionParent chain", () => {
  it("manifest recursionParent chain matches the parent_block_root chain set by shave() persistence", async () => {
    // @decision DEC-REGISTRY-PARENT-BLOCK-004
    // This test simulates the full shave→compile lineage chain:
    //   1. shave() persists outer atom with parentBlockRoot=null → outerRoot
    //   2. shave() persists inner atom with parentBlockRoot=outerRoot → innerRoot
    //   3. compile's buildManifest reads each row's parentBlockRoot via getBlock
    //   4. The resulting manifest.entries carry recursionParent matching the chain
    //
    // In production, steps 1–2 are done by shave() in index.ts, and steps 3–4
    // are done by buildManifest() in compile/manifest.ts. This test verifies
    // the interface contract between the two packages at the registry boundary.
    //
    // The registry mock returns the parentBlockRoot values that shave() would have
    // written via persistNovelGlueAtom — byte-identical BlockMerkleRoot values.

    const outerRoot = fakeRoot("A");
    const innerRoot = fakeRoot("B");

    // Resolution: inner block is the entry point, outer is a sub-block.
    // (Using a simple two-block resolution — order mimics compile's topological walk.)
    const resolution = makeResolution([
      { root: innerRoot, specHash: fakeSpec("x"), subBlocks: [] },
      { root: outerRoot, specHash: fakeSpec("y"), subBlocks: [innerRoot] },
    ]);

    // Registry mock reflecting what shave() would have written:
    //   - outerRoot → parentBlockRoot=null (it was the first persist, the root atom)
    //   - innerRoot → parentBlockRoot=outerRoot (persisted after outer, outer is its parent)
    const registryRows: Map<
      BlockMerkleRoot,
      { parentBlockRoot: BlockMerkleRoot | null; hasPassing: boolean }
    > = new Map([
      [outerRoot, { parentBlockRoot: null, hasPassing: true }],
      [innerRoot, { parentBlockRoot: outerRoot, hasPassing: false }],
    ]);

    const manifest = await buildManifest(resolution, makeRegistryMock(registryRows));

    // Two entries in the manifest (one per block).
    expect(manifest.entries).toHaveLength(2);

    const outerEntry = manifest.entries.find((e) => e.blockMerkleRoot === outerRoot);
    const innerEntry = manifest.entries.find((e) => e.blockMerkleRoot === innerRoot);

    expect(outerEntry).toBeDefined();
    expect(innerEntry).toBeDefined();

    // Outer atom: parentBlockRoot=null → recursionParent field must be absent.
    expect(Object.prototype.hasOwnProperty.call(outerEntry, "recursionParent")).toBe(false);
    expect(outerEntry?.verificationStatus).toBe("passing");

    // Inner atom: parentBlockRoot=outerRoot → recursionParent must equal outerRoot.
    // This is the lineage chain: inner was shaved from outer, and the manifest
    // exposes that lineage as recursionParent on the inner entry.
    expect(innerEntry?.recursionParent).toBe(outerRoot);
    expect(innerEntry?.verificationStatus).toBe("unverified");
  });
});

// ---------------------------------------------------------------------------
// Compound production-sequence test: end-to-end manifest shape
// ---------------------------------------------------------------------------

describe("buildManifest: compound production-sequence", () => {
  it("builds a full manifest with correct entry, entries order, and all fields", async () => {
    // Simulate a two-block assembly: leaf (shaved atom with parent) → entry (root block).
    const leafRoot = fakeRoot("1");
    const entryRoot = fakeRoot("2");
    const parentRoot = fakeRoot("3"); // the parent from which leaf was shaved

    const resolution = makeResolution([
      { root: leafRoot, specHash: fakeSpec("a"), subBlocks: [] },
      { root: entryRoot, specHash: fakeSpec("b"), subBlocks: [leafRoot] },
    ]);

    const rows: Map<
      BlockMerkleRoot,
      { parentBlockRoot: BlockMerkleRoot | null; hasPassing: boolean }
    > = new Map([
      [leafRoot, { parentBlockRoot: parentRoot, hasPassing: true }],
      [entryRoot, { parentBlockRoot: null, hasPassing: false }],
    ]);

    const manifest = await buildManifest(resolution, makeRegistryMock(rows));

    // entry is the first block in resolution.order (leafRoot, because makeResolution
    // sets entry = blocks[0].root and leafRoot is first in the array).
    expect(manifest.entry).toBe(leafRoot);

    // entries preserves topological order (leaf first, entry last).
    expect(manifest.entries).toHaveLength(2);
    expect(manifest.entries[0]?.blockMerkleRoot).toBe(leafRoot);
    expect(manifest.entries[1]?.blockMerkleRoot).toBe(entryRoot);

    // Leaf: passing, has recursionParent.
    expect(manifest.entries[0]?.verificationStatus).toBe("passing");
    expect(manifest.entries[0]?.recursionParent).toBe(parentRoot);

    // Entry: unverified, no recursionParent.
    expect(manifest.entries[1]?.verificationStatus).toBe("unverified");
    expect(Object.prototype.hasOwnProperty.call(manifest.entries[1], "recursionParent")).toBe(
      false,
    );

    // specHash and subBlocks are carried through.
    expect(manifest.entries[0]?.specHash).toBe(fakeSpec("a"));
    expect(manifest.entries[1]?.subBlocks).toContain(leafRoot);
  });
});

// ---------------------------------------------------------------------------
// Tests: referencedForeign field (L4)
// ---------------------------------------------------------------------------

describe("buildManifest: referencedForeign field", () => {
  it("emits referencedForeign:[] for a non-foreign block with no foreign deps", async () => {
    // A plain local block with no entries in block_foreign_refs.
    const rootA = fakeRoot("a");
    const resolution = makeResolution([{ root: rootA, specHash: fakeSpec("1"), subBlocks: [] }]);

    // No foreignRefs for rootA → getForeignRefs returns [].
    const rows: Map<BlockMerkleRoot, MockRowMeta> = new Map([
      [rootA, { parentBlockRoot: null, hasPassing: false, kind: "local", foreignRefs: [] }],
    ]);

    const manifest = await buildManifest(resolution, makeRegistryMock(rows));

    expect(manifest.entries).toHaveLength(1);
    const entry = manifest.entries[0];
    expect(entry).toBeDefined();
    // Required field, must be an empty array (not undefined, not absent).
    expect(entry?.referencedForeign).toEqual([]);
    expect(Object.prototype.hasOwnProperty.call(entry, "referencedForeign")).toBe(true);
  });

  it("emits the correct referencedForeign list for a block with one or more foreign deps, in registry-declared order", async () => {
    // A local block that references two foreign blocks.
    const localRoot = fakeRoot("b");
    const foreignRoot1 = fakeRoot("c"); // pkg="node:fs", export="readFileSync"
    const foreignRoot2 = fakeRoot("d"); // pkg="ts-morph", export="Project"

    const resolution = makeResolution([
      { root: localRoot, specHash: fakeSpec("2"), subBlocks: [] },
    ]);

    // ForeignRefRow shape: localBlockRoot, foreignBlockRoot, declarationIndex.
    // Declared in order: index=0 → foreignRoot1, index=1 → foreignRoot2.
    const rows: Map<BlockMerkleRoot, MockRowMeta> = new Map([
      [
        localRoot,
        {
          parentBlockRoot: null,
          hasPassing: false,
          kind: "local",
          foreignRefs: [
            {
              parentBlockRoot: localRoot,
              foreignBlockRoot: foreignRoot1,
              declarationIndex: 0,
            },
            {
              parentBlockRoot: localRoot,
              foreignBlockRoot: foreignRoot2,
              declarationIndex: 1,
            },
          ],
        },
      ],
      [
        foreignRoot1,
        {
          parentBlockRoot: null,
          hasPassing: false,
          kind: "foreign",
          foreignPkg: "node:fs",
          foreignExport: "readFileSync",
          foreignRefs: [],
        },
      ],
      [
        foreignRoot2,
        {
          parentBlockRoot: null,
          hasPassing: false,
          kind: "foreign",
          foreignPkg: "ts-morph",
          foreignExport: "Project",
          foreignRefs: [],
        },
      ],
    ]);

    const manifest = await buildManifest(resolution, makeRegistryMock(rows));

    expect(manifest.entries).toHaveLength(1);
    const entry = manifest.entries[0];
    expect(entry).toBeDefined();
    // Must list both foreign deps in registry declaration_index ASC order.
    expect(entry?.referencedForeign).toEqual(["node:fs#readFileSync", "ts-morph#Project"]);
  });

  it("foreign blocks themselves carry referencedForeign:[] in their manifest entry (foreign blocks are opaque leaves)", async () => {
    // A foreign block — it must always carry referencedForeign:[] because
    // foreign blocks are opaque leaves and do not nest.
    const foreignRoot = fakeRoot("e");
    const resolution = makeResolution([
      { root: foreignRoot, specHash: fakeSpec("3"), subBlocks: [] },
    ]);

    const rows: Map<BlockMerkleRoot, MockRowMeta> = new Map([
      [
        foreignRoot,
        {
          parentBlockRoot: null,
          hasPassing: false,
          kind: "foreign",
          foreignPkg: "node:path",
          foreignExport: "join",
          foreignRefs: [],
        },
      ],
    ]);

    const manifest = await buildManifest(resolution, makeRegistryMock(rows));

    expect(manifest.entries).toHaveLength(1);
    const entry = manifest.entries[0];
    expect(entry).toBeDefined();
    // Foreign blocks are leaves — they never reference other foreign blocks.
    expect(entry?.referencedForeign).toEqual([]);
    expect(Object.prototype.hasOwnProperty.call(entry, "referencedForeign")).toBe(true);
  });
});
