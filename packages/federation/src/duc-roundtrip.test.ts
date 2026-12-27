// SPDX-License-Identifier: Apache-2.0
// DUC implementations over the wire (#1291): serve → mirror → submit, every implementation received
// through the receiver's checks, stored by contract and root with the trust level it reached.
import {
  type CanonicalAstHash,
  type EmbeddingProvider,
  type SpecHash,
  type SpecYak,
  blockMerkleRoot,
  canonicalize,
  specHash,
  validateProofManifestL0,
} from "@yakcc/contracts";
import {
  type DucGraph,
  ECMASCRIPT,
  byMeaning,
  contractSignature,
  liftAtom,
  linkReferences,
  packGraph,
} from "@yakcc/duc";
import { type Registry, openRegistry } from "@yakcc/registry";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDucClient, mirrorDuc } from "./duc-client.js";
import { ducRowOf, moduleRootOf, receiveDucSubmission } from "./duc-receive.js";
import type { ConformanceVector, ModuleRecord, SharedImplementation } from "./duc-submission.js";
import { type ServeHandle, serveRegistry } from "./serve.js";

const embeddings: EmbeddingProvider = {
  dimension: 384,
  modelId: "test/zero",
  embed: async () => new Float32Array(384),
};

function contract(name: string, inputs: string[], output: string): SpecYak {
  return {
    name,
    inputs: inputs.map((type, i) => ({ name: `a${i}`, type })),
    outputs: [{ name: "result", type: output }],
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
  } as unknown as SpecYak;
}

function implementation(
  spec: SpecYak,
  graph: DucGraph,
  evidence: ConformanceVector[],
  over: Partial<SharedImplementation> = {},
): SharedImplementation {
  const packed = packGraph(byMeaning(graph, contractSignature(spec)));
  return {
    spec,
    specHash: specHash(spec),
    formatVersion: packed.formatVersion,
    structure: packed.structure,
    identity: packed.identity,
    root: packed.root,
    lifterVersion: packed.lifterVersion,
    links: packed.links,
    evidence,
    baseSet: { target: ECMASCRIPT.target, version: ECMASCRIPT.version },
    ...over,
  };
}

const INC = contract("inc", ["number"], "number");
const TWICE = contract("twice", ["number"], "number");
const inc = implementation(
  INC,
  liftAtom("export function inc(x: number): number { return x + 1; }"),
  [{ inputs: [1], output: 2 }],
);
const twice = implementation(
  TWICE,
  linkReferences(
    liftAtom("export function twice(x: number): number { return inc(inc(x)); }"),
    (label) => (label.symbol === "inc" ? specHash(INC) : undefined),
  ),
  [{ inputs: [1], output: 3 }],
);

let source: Registry;
let target: Registry;
let served: ServeHandle;
beforeEach(async () => {
  source = await openRegistry(":memory:", { embeddings });
  target = await openRegistry(":memory:", { embeddings });
  served = await serveRegistry(source);
});
afterEach(async () => {
  await served.close();
  await source.close();
  await target.close();
});

describe("DUC implementations over the wire (#1291)", () => {
  it("received, stored by contract and root with the trust level reached", async () => {
    const verdict = await receiveDucSubmission(source, [inc, twice]);
    expect(verdict.accepted).toBe(true);
    expect(await source.listDucImplementations(specHash(TWICE))).toEqual([twice.root]);
    const row = await source.getDucImplementation(specHash(TWICE), twice.root);
    expect(row?.trustLevel).toBe("conforming");
    expect(row?.links).toEqual([{ reason: "free-identifier", symbol: "inc", spec: specHash(INC) }]);
    expect(
      new TextDecoder().decode((await source.getDucContract(specHash(TWICE))) ?? undefined),
    ).toContain('"name":"twice"');
  });

  it("served and mirrored: the mirror receives through the checks, and holds the same roots", async () => {
    await receiveDucSubmission(source, [inc, twice]);
    const client = createDucClient(served.url);
    expect([...(await client.listSpecs())].sort()).toEqual([specHash(INC), specHash(TWICE)].sort());
    const report = await mirrorDuc(client, target);
    expect(report).toMatchObject({ fetched: 2, stored: 2, refused: [], failures: [] });
    expect(await target.listDucImplementations(specHash(TWICE))).toEqual([twice.root]);
    expect((await target.getDucImplementation(specHash(INC), inc.root))?.trustLevel).toBe(
      "conforming",
    );
    // A second mirror fetches nothing it holds.
    expect(await mirrorDuc(client, target)).toMatchObject({ fetched: 0, stored: 0 });
  });

  it("a sloppy-mode mark is received, served and mirrored, and kept (#2348)", async () => {
    const marked = { ...inc, sloppy: "it reads this in a function" };
    expect((await receiveDucSubmission(source, [marked, twice])).accepted).toBe(true);
    expect((await source.getDucImplementation(specHash(INC), inc.root))?.sloppy).toBe(
      "it reads this in a function",
    );
    await mirrorDuc(createDucClient(served.url), target);
    expect((await target.getDucImplementation(specHash(INC), inc.root))?.sloppy).toBe(
      "it reads this in a function",
    );
    expect(
      (await target.getDucImplementation(specHash(TWICE), twice.root))?.sloppy,
    ).toBeUndefined();
  });

  it("a declarations record is checked, stored, served and mirrored with its contract (DEC-CONTRACT-DECLARATIONS-001)", async () => {
    const declarations = {
      signature: ["(millis: Millis) => number"],
      declarations: "type Millis = number;",
      source: "index.d.ts",
    };
    // One that does not give the contract's signature refuses the implementation, by its reason.
    const wrong = await receiveDucSubmission(source, [
      { ...inc, declarations: { ...declarations, signature: ["(millis: string) => number"] } },
    ]);
    expect(wrong.accepted).toBe(false);
    expect(JSON.stringify(wrong)).toContain(
      "declarations record: the declared types are not the contract's",
    );
    expect(await source.getDucDeclarations(specHash(INC))).toBeNull();
    // One that does is stored beside the contract, served with it, and a mirror stores it too.
    expect((await receiveDucSubmission(source, [{ ...inc, declarations }, twice])).accepted).toBe(
      true,
    );
    expect(await source.getDucDeclarations(specHash(INC))).toEqual(declarations);
    await mirrorDuc(createDucClient(served.url), target);
    expect(await target.getDucDeclarations(specHash(INC))).toEqual(declarations);
    expect(await target.getDucDeclarations(specHash(TWICE))).toBeNull();
  });

  it("a definition's module claim is kept, served and mirrored, and the mirror closes it the same way (#2306)", async () => {
    // The steward's ruling 3 (#1667, 17:45 UTC 12-23): the claim travels with the graph, so a
    // receiver that pulls it recomputes check 5 on the same record.
    const write = implementation(
      { ...contract("k", [], "unknown"), inputs: [], outputs: [] } as SpecYak,
      liftAtom("exports.k = 41;"),
      [],
    );
    const record = {
      id: "pkg@1.0.0/lib/m.js",
      statements: [
        {
          specHash: write.specHash,
          identity: write.identity,
          kind: "statement" as const,
          declares: [],
          effect: "some" as const,
        },
      ],
    } as ModuleRecord;
    const fnSpec = contract("f", ["number"], "number");
    const fn = liftAtom("export function f(x: number): number { return exports.k + x; }");
    const claimed = implementation(fnSpec, fn, [{ inputs: [1], output: 42 }], {
      module: record.id,
    });
    const verdict = await receiveDucSubmission(source, [write, claimed], [record]);
    expect(verdict.implementations.map((v) => v.refused)).toEqual([undefined, undefined]);
    expect((await source.getDucImplementation(specHash(fnSpec), claimed.root))?.module).toBe(
      record.id,
    );
    const report = await mirrorDuc(createDucClient(served.url), target);
    expect(report.refused).toEqual([]);
    expect((await target.getDucImplementation(specHash(fnSpec), claimed.root))?.module).toBe(
      record.id,
    );
    // Without the claim the same graph does not close: the claim, not the record alone, closes it.
    const bare = await openRegistry(":memory:", { embeddings });
    try {
      const v = await receiveDucSubmission(
        bare,
        [write, { ...claimed, module: undefined }],
        [record],
      );
      expect(v.implementations[1]?.refused?.check).toBe("closure");
    } finally {
      await bare.close();
    }
  });

  it("a shaving peer names its definitions' module, and offers a block its module closes, so a mirror takes them (#2306)", async () => {
    // A registry that shaved these holds no claims: `federation serve` names the module as the push
    // does, from the catalog's file, or from the statement whose graph a definition is.
    const fn = liftAtom("export function f(x: number): number { return exports.k + x; }");
    const statement = implementation(contract("f#statement", ["number"], "number"), fn, []);
    const fileFn = implementation(contract("f", ["number"], "number"), fn, []);
    const block = implementation(contract("f#block", ["number"], "number"), fn, []);
    const fragment = implementation(
      contract("loop body", [], "number"),
      liftAtom("export function h(): number { return parts.length; }"),
      [],
    );
    const root = implementation(
      contract("one", ["number"], "number"),
      liftAtom("export function one(x: number): number { return exports.k * x; }"),
      [],
    );
    expect(root.identity).not.toBe(statement.identity);
    const record = {
      id: "pkg@1.0.0/lib/m.js",
      statements: [
        {
          specHash: statement.specHash,
          identity: statement.identity,
          kind: "function" as const,
          declares: ["f"],
        },
      ],
    } as ModuleRecord;
    await source.storeDucModule({
      moduleRoot: moduleRootOf(record),
      record: JSON.stringify(record),
    });
    for (const impl of [statement, fileFn, root])
      await source.storeDucImplementation(ducRowOf(impl, "claimed"));
    for (const impl of [block, fragment])
      await source.storeDucImplementation({
        ...ducRowOf(impl, "claimed"),
        blockRoot: `${impl.root.slice(0, 60)}b0`,
        blockMerkleRoot: `${impl.root.slice(0, 60)}b1`,
      });
    await source.replaceRootNames("pkg@1.0.0", [
      {
        pkg: "pkg@1.0.0",
        id: "lib/m.js#one",
        name: "one",
        file: "lib/m.js",
        exported: true,
        graphRoot: root.root,
        closureSize: 1,
        closureChars: 1,
        version: 1,
        record: "{}",
        rendered: "one",
        source: "",
      },
    ]);
    const report = await mirrorDuc(createDucClient(served.url), target);
    expect(report.refused).toEqual([]);
    expect(report.fetched).toBe(4);
    for (const impl of [fileFn, block, root])
      expect((await target.getDucImplementation(impl.specHash, impl.root))?.module).toBe(record.id);
    // The statement needs no claim; the fragment is not offered.
    expect((await target.getDucImplementation(statement.specHash, statement.root))?.module).toBe(
      undefined,
    );
    expect(await target.listDucImplementations(fragment.specHash)).toEqual([]);
  });

  it("listed in pages and mirrored from the listing, not contract by contract (#1862)", async () => {
    await receiveDucSubmission(source, [inc, twice]);
    // The listing: by contract then root, a page at a time, the cursor the last one's spec:root.
    const all = [
      { specHash: specHash(INC), root: inc.root },
      { specHash: specHash(TWICE), root: twice.root },
    ].sort((a, b) => (a.specHash < b.specHash ? -1 : 1));
    const page = async (q: string) => (await fetch(`${served.url}/v1/duc/impls${q}`)).json();
    const first = await page("?limit=1");
    expect(first).toEqual({ impls: [all[0]], nextCursor: `${all[0]?.specHash}:${all[0]?.root}` });
    expect(await page(`?limit=1&after=${first.nextCursor}`)).toEqual({
      impls: [all[1]],
      nextCursor: null,
    });
    for (const q of ["?limit=0", "?limit=1001", "?after=nope"])
      expect((await fetch(`${served.url}/v1/duc/impls${q}`)).status).toBe(400);
    // The mirror reads the listing: no request per contract.
    const paths: string[] = [];
    const counting: typeof fetch = (input, init) => {
      paths.push(new URL(String(input)).pathname);
      return fetch(input, init);
    };
    const report = await mirrorDuc(createDucClient(served.url, { fetch: counting }), target);
    expect(report).toMatchObject({ fetched: 2, stored: 2, refused: [], failures: [] });
    expect(paths.filter((p) => p.startsWith("/v1/duc/spec/"))).toEqual([]);
    expect(paths.filter((p) => p === "/v1/duc/impls")).toHaveLength(1);
    expect(await target.listDucImplementations(specHash(TWICE))).toEqual([twice.root]);
  });

  it("from a peer without the listing: walked contract by contract, as before (#1862)", async () => {
    await receiveDucSubmission(source, [inc, twice]);
    const older: typeof fetch = (input, init) =>
      new URL(String(input)).pathname === "/v1/duc/impls"
        ? Promise.resolve(new Response('{"error":"not_found"}', { status: 404 }))
        : fetch(input, init);
    const report = await mirrorDuc(createDucClient(served.url, { fetch: older }), target);
    expect(report).toMatchObject({ fetched: 2, stored: 2, refused: [], failures: [] });
    expect(report.complete).toBeUndefined();
    // A deadline already past: nothing more is listed, and the report says so.
    const cut = await mirrorDuc(createDucClient(served.url, { fetch: older }), target, {
      deadline: Date.now(),
    });
    expect(cut.complete).toBe(false);
  });

  it("received after its block: linked to the block keyed on its root, as where it was shaved (#1652)", async () => {
    const manifestJson = '{"artifacts":[{"kind":"property_tests","path":"tests.fast-check.ts"}]}';
    const artifacts = new Map([["tests.fast-check.ts", new TextEncoder().encode("// tests")]]);
    const block = blockMerkleRoot({
      spec: INC,
      implSource: "export function inc(x: number): number { return x + 1; }",
      manifest: validateProofManifestL0(JSON.parse(manifestJson)),
      artifacts,
      graphRoot: inc.root,
    });
    await target.storeBlock({
      blockMerkleRoot: block,
      specHash: specHash(INC) as SpecHash,
      specCanonicalBytes: canonicalize(INC as unknown as Parameters<typeof canonicalize>[0]),
      implSource: "export function inc(x: number): number { return x + 1; }",
      proofManifestJson: manifestJson,
      level: "L0",
      createdAt: 1,
      canonicalAstHash: "a".repeat(64) as CanonicalAstHash,
      parentBlockRoot: null,
      artifacts,
      graphRoot: inc.root,
    });
    expect((await receiveDucSubmission(target, [inc, twice])).accepted).toBe(true);
    expect((await target.getDucImplementation(specHash(INC), inc.root))?.blockMerkleRoot).toBe(
      block,
    );
    // No block is keyed on twice's root: none is linked.
    expect(
      (await target.getDucImplementation(specHash(TWICE), twice.root))?.blockMerkleRoot ?? null,
    ).toBeNull();
  });

  it("submitted: a tampered root is refused and not stored; a good one is stored", async () => {
    const client = createDucClient(served.url);
    const tampered = { ...inc, root: "0".repeat(64) };
    const refused = await client.submit([tampered]);
    expect(refused.accepted).toBe(false);
    expect(refused.implementations[0]?.refused?.check).toBe("integrity");
    expect(await source.listDucImplementations(specHash(INC))).toEqual([]);
    const ok = await client.submit([inc]);
    expect(ok.accepted).toBe(true);
    expect(await source.listDucImplementations(specHash(INC))).toEqual([inc.root]);
  });

  it("evidence the graph does not compute is refused over the wire too", async () => {
    const client = createDucClient(served.url);
    const wrong = implementation(
      INC,
      liftAtom("export function inc(x: number): number { return x + 2; }"),
      [{ inputs: [1], output: 2 }],
    );
    const verdict = await client.submit([wrong]);
    expect(verdict.implementations[0]?.refused?.check).toBe("conformance");
    expect(await source.listDucImplementations(specHash(INC))).toEqual([]);
  });

  it("a module record is stored by its root and served", async () => {
    const module: ModuleRecord = {
      id: "index.js",
      statements: [
        { specHash: specHash(INC), identity: inc.identity, kind: "function", declares: ["inc"] },
      ],
    };
    await receiveDucSubmission(source, [inc], [module]);
    const client = createDucClient(served.url);
    expect(await client.fetchModule(moduleRootOf(module))).toEqual(module);
  });

  it("mirrored with the implementations: the peer's module records are listed, fetched and stored (#1652)", async () => {
    const module: ModuleRecord = {
      id: "index.js",
      statements: [
        { specHash: specHash(INC), identity: inc.identity, kind: "function", declares: ["inc"] },
      ],
    };
    await receiveDucSubmission(source, [inc], [module]);
    const client = createDucClient(served.url);
    expect(await client.listModules()).toEqual([moduleRootOf(module)]);
    const report = await mirrorDuc(client, target);
    expect(report).toMatchObject({ fetched: 1, stored: 1, refused: [], failures: [] });
    expect(JSON.parse((await target.getDucModule(moduleRootOf(module)))?.record ?? "{}")).toEqual(
      module,
    );
    // A second mirror fetches nothing it holds.
    expect(await mirrorDuc(client, target)).toMatchObject({ fetched: 0, stored: 0 });
  });

  it("a malformed submission is a 400 with the reason", async () => {
    const res = await fetch(`${served.url}/v1/duc/submit`, {
      method: "POST",
      body: JSON.stringify({ implementations: [{ specHash: "x" }] }),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { reason: string }).reason).toMatch(/duc wire/);
  });
});
