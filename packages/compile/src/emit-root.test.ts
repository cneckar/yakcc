// SPDX-License-Identifier: Apache-2.0
// A registry root emitted with its closure (#1651): the closure collected by following the stored
// links, each dependency's implementation chosen deterministically, the holes of an unclosed root
// named, and the closure emitted to TypeScript and run.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  type EmbeddingProvider,
  type SpecYak,
  canonicalize,
  declarationsHash,
  specHash,
} from "@yakcc/contracts";
import {
  type DucGraph,
  byMeaning,
  contractSignature,
  emitClosure,
  liftAtom,
  linkReferences,
  packGraph,
} from "@yakcc/duc";
import { type Registry, openRegistry } from "@yakcc/registry";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ClosureHolesError,
  type GraphRootRef,
  collectClosure,
  resolveGraphRoot,
} from "./emit-root.js";

const embeddings: EmbeddingProvider = {
  dimension: 384,
  modelId: "test/zero",
  embed: async () => new Float32Array(384),
};

const work = mkdtempSync(join(tmpdir(), "yakcc-emit-root-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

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

const INC = contract("inc", ["number"], "number");
const TWICE = contract("twice", ["number"], "number");
const QUAD = contract("quad", ["number"], "number");
const LOOSE = contract("loose", ["number"], "number");
const DANGLING = contract("dangling", ["number"], "number");
const MISSING = contract("missing", ["number"], "number");

const specs: Record<string, string> = {
  inc: specHash(INC),
  twice: specHash(TWICE),
  quad: specHash(QUAD),
  missing: specHash(MISSING),
};

/** An implementation stored under its contract, its references linked to the named contracts. */
async function store(
  registry: Registry,
  spec: SpecYak,
  source: string,
  blockMerkleRoot?: string,
): Promise<string> {
  const graph: DucGraph = linkReferences(
    byMeaning(liftAtom(source), contractSignature(spec)),
    (l) => specs[l.symbol],
  );
  const packed = packGraph(graph);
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
    ...(blockMerkleRoot !== undefined ? { blockMerkleRoot } : {}),
  });
  return packed.root;
}

/**
 * A function its module assigns to a property (#1832, bcryptjs's `bcrypt.compareSync = function …`):
 * stored as a function root of its own, it reads the module's names `lib` and `k`, which only the
 * module binds, and `sq`, linked to the module it requires (jsonwebtoken's `verify` reading
 * `timespan`): that module's exports. `peekN` reads `n`, which `lib.bump` assigns: the module holds
 * it in a cell.
 */
async function propertyFunction(
  registry: Registry,
): Promise<{ ref: GraphRootRef; refN: GraphRootRef; module: string; sq: string }> {
  const SQ = contract("sqmod", [], "unknown");
  const sqm = await store(registry, SQ, "module.exports = function (x) { return x * x; };");
  const sqIdentity = (await registry.getDucImplementation(specHash(SQ), sqm))
    ?.graphIdentity as string;
  await registry.storeDucModule({
    moduleRoot: "prop/sq.js",
    record: JSON.stringify({
      id: "prop/sq.js",
      statements: [{ specHash: specHash(SQ), identity: sqIdentity, kind: "statement" }],
      requires: {},
    }),
  });
  const L = contract("lib", [], "unknown");
  const P = contract("peek", [], "number");
  const PN = contract("peekN", [], "number");
  const l = specHash(L);
  specs.lib = l;
  specs.n = l;
  specs.k = l;
  specs.sq = specHash(SQ);
  const m = await store(
    registry,
    L,
    "var lib = {}; var n = 0; var k = 5; var m = 0; lib.bump = function () { n = n + 1; return n; }; module.exports = lib;",
  );
  const peek = await store(
    registry,
    P,
    "export function peek(): number { return lib.bump() + k * 10 + sq(3); }",
  );
  const peekN = await store(
    registry,
    PN,
    "export function peekN(): number { return lib.bump() + n * 10; }",
  );
  for (const k of ["lib", "n", "k", "sq"]) delete specs[k];
  const identity = (await registry.getDucImplementation(l, m))?.graphIdentity as string;
  await registry.storeDucModule({
    moduleRoot: "prop/lib.js",
    record: JSON.stringify({
      id: "prop/lib.js",
      statements: [{ specHash: l, identity, kind: "statement" }],
      requires: {},
    }),
  });
  return {
    ref: { specHash: specHash(P), graphRoot: peek },
    refN: { specHash: specHash(PN), graphRoot: peekN },
    module: `module_${l.slice(0, 12)}`,
    sq: `module_${specHash(SQ).slice(0, 12)}`,
  };
}

let registry: Registry;
let roots: Record<string, string>;
beforeEach(async () => {
  registry = await openRegistry(":memory:", { embeddings });
  roots = {
    inc: await store(registry, INC, "export function inc(x: number): number { return x + 1; }"),
    // An implementation of inc whose reference is not linked: never chosen while a closed one is.
    incLoose: await store(
      registry,
      INC,
      "export function inc(x: number): number { return add1(x); }",
    ),
    twice: await store(
      registry,
      TWICE,
      "export function twice(x: number): number { return inc(inc(x)); }",
    ),
    quad: await store(
      registry,
      QUAD,
      "export function quad(x: number): number { return twice(twice(x)); }",
    ),
    loose: await store(
      registry,
      LOOSE,
      "export function loose(x: number): number { return dec(x) + inc(x); }",
    ),
    dangling: await store(
      registry,
      DANGLING,
      "export function dangling(x: number): number { return missing(x); }",
    ),
  };
});
afterEach(async () => {
  await registry.close();
});

describe("collectClosure (#1651)", () => {
  it("follows the links from a root: its closure, each atom after what it references", async () => {
    const closure = await collectClosure(registry, [
      { specHash: specs.quad as string, graphRoot: roots.quad as string },
    ]);
    expect(closure.atoms.map((a) => a.name)).toEqual(["inc", "twice", "quad"]);
    expect(closure.exports).toEqual(["quad"]);
    expect(closure.atoms.map((a) => a.graphRoot)).toEqual([roots.inc, roots.twice, roots.quad]);
    // The root's boundary carries its contract's types.
    expect(closure.atoms[2]?.signature).toEqual({
      inputs: ["number"],
      output: "number",
      names: ["a0"],
    });
  });

  it("several roots: exactly their union, as one library", async () => {
    const closure = await collectClosure(registry, [
      { specHash: specs.twice as string, graphRoot: roots.twice as string },
      { specHash: specs.inc as string, graphRoot: roots.inc as string },
    ]);
    expect(closure.atoms.map((a) => a.name)).toEqual(["inc", "twice"]);
    expect(closure.exports).toEqual(["twice", "inc"]);
  });

  it("an unclosed root fails with its holes: unlinked references, contracts with no implementation", async () => {
    const holes = async (name: string): Promise<unknown> => {
      try {
        await collectClosure(registry, [
          {
            specHash: specHash(name === "loose" ? LOOSE : DANGLING),
            graphRoot: roots[name] as string,
          },
        ]);
        return "closed";
      } catch (e) {
        expect(e).toBeInstanceOf(ClosureHolesError);
        return (e as ClosureHolesError).holes.map((h) => [h.symbol, h.kind]);
      }
    };
    expect(await holes("loose")).toEqual([["dec", "unlinked"]]);
    expect(await holes("dangling")).toEqual([["missing", "unimplemented"]]);
  });

  it("a root is named by the root catalog's name for its definition, before its contract's (#1657)", async () => {
    const ADD_ONE = contract("add one", ["number"], "number");
    const root = await store(
      registry,
      ADD_ONE,
      "export function f(x: number): number { return x + 1; }",
    );
    const ref = { specHash: specHash(ADD_ONE), graphRoot: root };
    expect((await collectClosure(registry, [ref])).exports).toEqual([
      `atom_${ref.specHash.slice(0, 12)}`,
    ]);
    await registry.replaceRootNames("pkg", [
      {
        pkg: "pkg",
        id: "index.js#addOne",
        name: "addOne",
        file: "index.js",
        exported: true,
        graphRoot: root,
        closureSize: 0,
        closureChars: 0,
        version: 1,
        record: "{}",
        rendered: "addOne",
        source: "function addOne(x) { return x + 1; }",
      },
    ]);
    expect((await collectClosure(registry, [ref])).exports).toEqual(["addOne"]);
  });

  it("resolves a root by graph root, by contract, or by spec:root, each by a prefix", async () => {
    const quad = { specHash: specs.quad, graphRoot: roots.quad };
    expect(await resolveGraphRoot(registry, roots.quad as string)).toEqual(quad);
    expect(await resolveGraphRoot(registry, (roots.quad as string).slice(0, 16))).toEqual(quad);
    expect(await resolveGraphRoot(registry, specs.quad as string)).toEqual(quad);
    expect(
      await resolveGraphRoot(
        registry,
        `${(specs.quad as string).slice(0, 12)}:${(roots.quad as string).slice(0, 12)}`,
      ),
    ).toEqual(quad);
    // A contract with two implementations: the closed one.
    expect(await resolveGraphRoot(registry, specs.inc as string)).toEqual({
      specHash: specs.inc,
      graphRoot: roots.inc,
    });
    await expect(resolveGraphRoot(registry, "ffffffffffff")).rejects.toThrow(
      /no graph root, contract or block/,
    );
  });

  it("resolves a block id, or its prefix, to the implementation stored with it (#1819)", async () => {
    // What `yakcc query` prints for an atom is its block id.
    const block = "b10c".repeat(16);
    const ADD_ONE = contract("add one", ["number"], "number");
    const root = await store(
      registry,
      ADD_ONE,
      "export function addOne(x: number): number { return 1 + x; }",
      block,
    );
    const ref = { specHash: specHash(ADD_ONE), graphRoot: root };
    expect(await resolveGraphRoot(registry, block)).toEqual(ref);
    expect(await resolveGraphRoot(registry, block.slice(0, 12))).toEqual(ref);
  });

  it("a root catalog id is resolved by the root's index, not by walking every contract (#2346)", async () => {
    const graphRoot = "a".repeat(64);
    const catalog = async () => [
      { pkg: "tally@1.2.3", id: "index.js#count", file: "index.js", graphRoot },
    ];
    // Two contracts the root implements, out of order: the first in order is chosen.
    const byRoot = async () => [{ specHash: "c2".repeat(32) }, { specHash: "c1".repeat(32) }];
    const want = { specHash: "c1".repeat(32), graphRoot, module: "tally@1.2.3/index.js" };
    const indexed = {
      listRootNames: catalog,
      findDucImplementationsByRoot: byRoot,
      enumerateDucSpecs: async () => {
        throw new Error("walked every contract");
      },
    } as unknown as Parameters<typeof resolveGraphRoot>[0];
    expect(await resolveGraphRoot(indexed, "tally@1.2.3/index.js#count")).toEqual(want);
    expect(await resolveGraphRoot(indexed, "tally/index.js#count")).toEqual(want);
    // A registry without the index is walked, with the same answer.
    const walked = {
      listRootNames: catalog,
      enumerateDucSpecs: async () => ["c2".repeat(32), "c1".repeat(32), "c3".repeat(32)],
      listDucImplementations: async (spec: string) => (spec === "c3".repeat(32) ? [] : [graphRoot]),
    } as unknown as Parameters<typeof resolveGraphRoot>[0];
    expect(await resolveGraphRoot(walked, "tally@1.2.3/index.js#count")).toEqual(want);
  });

  it("a root catalog id names the contract its record gives, whatever else the root implements (#2437)", async () => {
    const graphRoot = "a".repeat(64);
    const mine = "c2".repeat(32);
    const record = (contract?: string) => JSON.stringify(contract ? { contract } : {});
    const view = (rec: string, stored: string[]) =>
      ({
        listRootNames: async () => [
          { pkg: "x@1.0.0", id: "x.cjs#xxh64", file: "x.cjs", graphRoot, record: rec },
        ],
        // Another package's contract for the same graph root, first in order (c1 < c2).
        findDucImplementationsByRoot: async () => stored.map((specHash) => ({ specHash })),
      }) as unknown as Parameters<typeof resolveGraphRoot>[0];
    const want = { specHash: mine, graphRoot, module: "x@1.0.0/x.cjs" };
    expect(await resolveGraphRoot(view(record(mine), [mine]), "x@1.0.0/x.cjs#xxh64")).toEqual(want);
    expect(
      await resolveGraphRoot(view(record(mine), ["c1".repeat(32), mine]), "x@1.0.0/x.cjs#xxh64"),
    ).toEqual(want);
    // A record from before, or one naming a contract not stored for the root: the first in order.
    for (const rec of [record(), record("c9".repeat(32))])
      expect(
        (await resolveGraphRoot(view(rec, ["c1".repeat(32), mine]), "x@1.0.0/x.cjs#xxh64"))
          .specHash,
      ).toBe("c1".repeat(32));
  });

  it("a root whose entry names a declarations record is refused where the registry lacks it (DEC-CONTRACT-DECLARATIONS-001)", async () => {
    const graphRoot = "a".repeat(64);
    const mine = "c2".repeat(32);
    const held = {
      signature: ["<T>(l: List<T>) => T"],
      declarations: "interface List<T> { items: T[] }",
    };
    const view = (rec: object, stored: typeof held | null) =>
      ({
        listRootNames: async () => [
          {
            pkg: "x@1.0.0",
            id: "x.js#first",
            file: "x.js",
            graphRoot,
            record: JSON.stringify({ contract: mine, ...rec }),
          },
        ],
        findDucImplementationsByRoot: async () => [{ specHash: mine }],
        getDucDeclarations: async (spec: string) => (spec === mine ? stored : null),
      }) as unknown as Parameters<typeof resolveGraphRoot>[0];
    const id = "x@1.0.0/x.js#first";
    // The record the entry names is here: resolved as before.
    expect(
      (await resolveGraphRoot(view({ declarations: declarationsHash(held) }, held), id)).specHash,
    ).toBe(mine);
    // Not here, or another one here: refused by name.
    await expect(
      resolveGraphRoot(view({ declarations: declarationsHash(held) }, null), id),
    ).rejects.toThrow(/declarations record missing: .* holds none/);
    await expect(
      resolveGraphRoot(
        view({ declarations: declarationsHash(held) }, { ...held, signature: ["<T>(l: T) => T"] }),
        id,
      ),
    ).rejects.toThrow(/declarations record missing: .* holds [0-9a-f]{12}/);
    // A record the shave refused: the surface its contract states, as before.
    expect(
      (
        await resolveGraphRoot(
          view({ declarationsRefused: "overloads that name declared types" }, null),
          id,
        )
      ).specHash,
    ).toBe(mine);
    // An entry that needs none: resolved as before.
    expect((await resolveGraphRoot(view({}, null), id)).specHash).toBe(mine);
  });

  it("a graph root under two contracts resolves to the one stating conditions, whatever their order", async () => {
    const graphRoot = "b".repeat(64);
    for (const [stated, derived] of [
      ["c1".repeat(32), "c2".repeat(32)],
      ["c2".repeat(32), "c1".repeat(32)],
    ] as const) {
      const contracts: Record<string, object> = {
        [stated]: { postconditions: ["result >= 0"], preconditions: [] },
        [derived]: { postconditions: [], preconditions: [], names: { $v0: "x" } },
      };
      const view = {
        enumerateDucSpecs: async () => [stated, derived],
        listDucImplementations: async () => [graphRoot],
        getDucContract: async (spec: string) =>
          new TextEncoder().encode(JSON.stringify(contracts[spec])),
      } as unknown as Parameters<typeof resolveGraphRoot>[0];
      expect(await resolveGraphRoot(view, graphRoot.slice(0, 12))).toEqual({
        specHash: stated,
        graphRoot,
      });
    }
  });

  it("the closure emitted to TypeScript runs; the same roots give the same bytes", async () => {
    const root = [{ specHash: specs.quad as string, graphRoot: roots.quad as string }];
    const a = emitClosure(await collectClosure(registry, root), "ts");
    const b = emitClosure(await collectClosure(registry, root), "ts");
    expect(String(a[0]?.contents)).toBe(String(b[0]?.contents));
    const file = join(work, "quad.mjs");
    // TypeScript's annotations off: the module is run by Node as JavaScript.
    writeFileSync(file, String(a[0]?.contents).replace(/: number/g, ""));
    const m = (await import(pathToFileURL(file).href)) as { quad: (x: number) => number };
    expect(m.quad(1)).toBe(5);
  });

  it("a module's statements as a root: the names it declares exported, its module object its own", async () => {
    const IDS = contract("ids", [], "unknown");
    specs.ids = specHash(IDS);
    const root = await store(
      registry,
      IDS,
      "const one = (x) => inc(x); const two = (x) => one(one(x)); module.exports = { one, two };",
    );
    // The module's names link to its contract, as the shave links them (linkPlanAtoms).
    specs.one = specs.ids;
    specs.two = specs.ids;
    const USER = contract("user", ["number"], "number");
    const user = await store(
      registry,
      USER,
      "export function user(x: number): number { return two(x); }",
    );
    const ref = { specHash: specs.ids as string, graphRoot: root };
    const all = await collectClosure(registry, [ref]);
    expect(all.exports).toEqual(["one", "two"]);
    expect(all.atoms.map((a) => a.name)).toEqual([
      "inc",
      `module_${(specs.ids as string).slice(0, 12)}`,
    ]);
    const chosen = await collectClosure(registry, [ref], { exports: ["two"] });
    expect(chosen.exports).toEqual(["two"]);
    await expect(collectClosure(registry, [ref], { exports: ["three"] })).rejects.toThrow(
      /the export three is not a name the root modules declare/,
    );
    // A function that references a module's name: the module in its closure, under its own name.
    const closure = await collectClosure(registry, [{ specHash: specHash(USER), graphRoot: user }]);
    expect(closure.atoms.map((a) => a.name)).toEqual([
      "inc",
      `module_${(specs.ids as string).slice(0, 12)}`,
      "user",
    ]);
    const file = join(work, "user.mjs");
    writeFileSync(file, String(emitClosure(closure, "ts")[0]?.contents).replace(/: number/g, ""));
    const m = (await import(pathToFileURL(file).href)) as { user: (x: number) => number };
    expect(m.user(1)).toBe(3);
    for (const k of ["ids", "one", "two"]) delete specs[k];
  });
  it("a module's require() resolved through its stored record; a definition read from its own module", async () => {
    const A = contract("a", [], "unknown");
    const B = contract("b", [], "unknown");
    const F = contract("f", ["number"], "number");
    specs.a = specHash(A);
    specs.b_mod = specHash(B);
    // The module's names link to its own contract, as the shave links them.
    specs.b = specs.a;
    specs.f = specs.a;
    const a = await store(
      registry,
      A,
      'const b = require("./b"); const f = (x) => b.g(x) * 2; module.exports = f;',
    );
    for (const k of ["b", "f"]) delete specs[k];
    specs.g = specs.b_mod;
    const b = await store(registry, B, "const g = (x) => inc(x); module.exports = { g };");
    for (const k of ["g"]) delete specs[k];
    specs.b = specs.a;
    const f = await store(
      registry,
      F,
      "export function f(x: number): number { return b.g(x) * 2; }",
    );
    for (const k of ["b"]) delete specs[k];
    const identity = async (spec: string, root: string) =>
      (await registry.getDucImplementation(spec, root))?.graphIdentity as string;
    const record = async (id: string, spec: string, root: string, requires = {}) =>
      registry.storeDucModule({
        moduleRoot: id,
        record: JSON.stringify({
          id,
          statements: [{ specHash: spec, identity: await identity(spec, root), kind: "statement" }],
          requires,
        }),
      });
    const ref = { specHash: specHash(F), graphRoot: f };
    // With no records: a module's require() is a hole.
    await expect(
      collectClosure(registry, [{ specHash: specs.a as string, graphRoot: a }]),
    ).rejects.toThrow(/require/);
    await record("pkg/a.js", specs.a as string, a, { "./b": "pkg/b.js" });
    // The record names a module that is not stored: the require() is a hole, named.
    const holes = await collectClosure(registry, [ref]).catch((e) => e);
    expect(holes).toBeInstanceOf(ClosureHolesError);
    expect((holes as ClosureHolesError).holes.map((h) => h.symbol)).toEqual(['require("./b")']);
    await record("pkg/b.js", specs.b_mod as string, b);
    const closure = await collectClosure(registry, [ref]);
    const ma = `module_${(specs.a as string).slice(0, 12)}`;
    const mb = `module_${(specs.b_mod as string).slice(0, 12)}`;
    expect(closure.atoms.map((x) => x.name)).toEqual(["inc", mb, ma, "f"]);
    expect(closure.atoms.find((x) => x.name === ma)?.module).toEqual({
      id: "pkg/a.js",
      requires: { "./b": mb },
    });
    expect(closure.atoms.find((x) => x.name === "f")?.binding).toEqual({ module: ma, name: "f" });
    // TypeScript, run as written: the module loader carries its own types.
    const file = join(work, "f.ts");
    writeFileSync(file, String(emitClosure(closure, "ts")[0]?.contents));
    const m = (await import(pathToFileURL(file).href)) as { f: (x: number) => number };
    expect(m.f(3)).toBe(8);
    for (const k of ["a", "b_mod"]) delete specs[k];
  });

  it("a function defined outside its module reads the module's names from it, where it reads them (#1832)", async () => {
    const { ref, refN, module, sq } = await propertyFunction(registry);
    const closure = await collectClosure(registry, [ref]);
    expect(closure.atoms.map((x) => x.name).sort()).toEqual([module, sq, "peek"].sort());
    const peek = closure.atoms.find((x) => x.name === "peek");
    expect(peek?.binding).toBeUndefined();
    expect(peek?.reads).toEqual({
      k: { binding: { module, name: "k" } },
      lib: { binding: { module, name: "lib" } },
      sq: { exports: { module: sq } },
    });
    const file = join(work, "peek.ts");
    writeFileSync(file, String(emitClosure(closure, "ts")[0]?.contents));
    const m = (await import(pathToFileURL(file).href)) as { peek: () => number };
    // As Node runs it: the module's lib, its bump's state kept between calls; sq's exports.
    expect(m.peek()).toBe(60);
    expect(m.peek()).toBe(61);
    // A backend with no modules of their own refuses it, naming the read.
    expect(() => emitClosure(closure, "python")).toThrow(/peek reads (k|lib|sq) from the module/);
    // n is assigned by bump, a function of the module: held in a cell. The module binds n to its
    // cell and peekN reads its value where it reads it, after bump, as Node does (#2022): 1 + 10,
    // then 2 + 20. Read from the module's value when it ran, it would be 1, then 2.
    const withN = await collectClosure(registry, [refN]);
    const fileN = join(work, "peekN.ts");
    writeFileSync(fileN, String(emitClosure(withN, "ts")[0]?.contents));
    const mN = (await import(pathToFileURL(fileN).href)) as { peekN: () => number };
    expect([mN.peekN(), mN.peekN()]).toEqual([11, 22]);
    // A backend that does not read a cell live refuses it, not lowered stale.
    expect(() => emitClosure(withN, "wasm-gc")).toThrow(
      /peekN reads n of .*, which a function of that module assigns|peekN reads n from the module/,
    );
  });

  it("a class root its module binds is read from the module, exported once (#1832)", async () => {
    // ajv's `Ajv2020`: the class lifted as statements (it declares exactly its own name, with no
    // record), defined in a module of its own that reads `k`.
    const M = contract("cmod", [], "unknown");
    const K = contract("C", [], "unknown");
    const m = specHash(M);
    specs.k = m;
    specs.C = m;
    const mod = await store(
      registry,
      M,
      "var k = 4; class C { twice() { return k * 2; } } module.exports = { C };",
    );
    const cls = await store(registry, K, "class C { twice() { return k * 2; } }");
    for (const n of ["k", "C"]) delete specs[n];
    const identity = (await registry.getDucImplementation(m, mod))?.graphIdentity as string;
    await registry.storeDucModule({
      moduleRoot: "cls/m.js",
      record: JSON.stringify({
        id: "cls/m.js",
        statements: [{ specHash: m, identity, kind: "statement" }],
        requires: {},
      }),
    });
    const closure = await collectClosure(registry, [{ specHash: specHash(K), graphRoot: cls }]);
    const module = `module_${m.slice(0, 12)}`;
    expect(closure.exports).toEqual(["C"]);
    expect(closure.atoms.map((x) => x.name)).toEqual([module, "C"]);
    expect(closure.atoms.find((x) => x.name === "C")?.binding).toEqual({ module, name: "C" });
    const text = String(emitClosure(closure, "ts")[0]?.contents);
    expect(text.match(/export \{ C \}/g)).toHaveLength(1);
    const file = join(work, "cls.ts");
    writeFileSync(file, text);
    const out = (await import(pathToFileURL(file).href)) as { C: new () => { twice(): number } };
    expect(new out.C().twice()).toBe(8);
  });

  it("a function root its module also declares, read by graph root alone, is exported once (#2348)", async () => {
    // buffer-crc32's `crc32` emitted by its graph root: a root of its own (no catalog record names
    // its module) that calls `h`, which reads `k` from the module; the module declares `cc` too.
    const M = contract("ccmod", [], "unknown");
    const H = contract("h", [], "number");
    const C = contract("cc", [], "number");
    const m = specHash(M);
    specs.k = m;
    specs.h = specHash(H);
    const mod = await store(
      registry,
      M,
      "var k = 3; function h() { return k; } function cc() { return h() + 1; } module.exports = cc;",
    );
    await store(registry, H, "export function h(): number { return k; }");
    const cc = await store(registry, C, "export function cc(): number { return h() + 1; }");
    for (const n of ["k", "h"]) delete specs[n];
    const identity = (await registry.getDucImplementation(m, mod))?.graphIdentity as string;
    await registry.storeDucModule({
      moduleRoot: "cc/m.js",
      record: JSON.stringify({
        id: "cc/m.js",
        statements: [{ specHash: m, identity, kind: "statement" }],
        requires: {},
      }),
    });
    const closure = await collectClosure(registry, [{ specHash: specHash(C), graphRoot: cc }]);
    expect(closure.exports).toEqual(["cc"]);
    expect(closure.atoms.find((x) => x.name === "cc")?.binding).toBeUndefined();
    const text = String(emitClosure(closure, "ts")[0]?.contents);
    expect(text.match(/export (function cc\b|\{ cc \})/g), text).toHaveLength(1);
    const file = join(work, "cc.ts");
    writeFileSync(file, text);
    const out = (await import(pathToFileURL(file).href)) as { cc: () => number };
    expect(out.cc()).toBe(4);
  });

  it("a module's anonymous export is a module of its own: a root exports it, a link reads it (#1832)", async () => {
    // jsonwebtoken's `decode.js`: `module.exports = function (jwt, options) { … }`, stored with no
    // record, and `verify` linking `decode` to it.
    const SQ = contract("sqanon", [], "unknown");
    const U = contract("useSq", ["number"], "number");
    const sq = await store(registry, SQ, "module.exports = function (x) { return x * x; };");
    specs.sqfn = specHash(SQ);
    const use = await store(
      registry,
      U,
      "export function useSq(x: number): number { return sqfn(x) + 1; }",
    );
    for (const k of ["sqfn"]) delete specs[k];
    const module = `module_${specHash(SQ).slice(0, 12)}`;
    const root = await collectClosure(registry, [{ specHash: specHash(SQ), graphRoot: sq }]);
    expect(root.atoms.map((x) => x.name)).toEqual([module]);
    const [as] = root.exports;
    expect(root.atoms[0]?.module?.exports).toEqual({
      [as as string]: { exports: { module } },
    });
    const file = join(work, "anon.ts");
    writeFileSync(file, String(emitClosure(root, "ts")[0]?.contents));
    const m = (await import(pathToFileURL(file).href)) as Record<string, (x: number) => number>;
    expect(m[as as string]?.(4)).toBe(16);
    const closure = await collectClosure(registry, [{ specHash: specHash(U), graphRoot: use }]);
    expect(closure.atoms.find((x) => x.name === "useSq")?.reads).toEqual({
      sqfn: { exports: { module } },
    });
    const file2 = join(work, "anon-use.ts");
    writeFileSync(file2, String(emitClosure(closure, "ts")[0]?.contents));
    const m2 = (await import(pathToFileURL(file2).href)) as { useSq: (x: number) => number };
    expect(m2.useSq(4)).toBe(17);
    // The loader's own names begin `__yk_` (ms's `var m` shadowed its `m`): a module declaring one
    // is refused, not shadowed.
    const RES = contract("reserved", [], "unknown");
    const res = await store(
      registry,
      RES,
      "var __yk_m = 2; module.exports = function () { return __yk_m; };",
    );
    await registry.storeDucModule({
      moduleRoot: "res/r.js",
      record: JSON.stringify({
        id: "res/r.js",
        statements: [
          {
            specHash: specHash(RES),
            identity: (await registry.getDucImplementation(specHash(RES), res))?.graphIdentity,
            kind: "statement",
          },
        ],
        requires: {},
      }),
    });
    const reserved = await collectClosure(registry, [{ specHash: specHash(RES), graphRoot: res }]);
    expect(() => emitClosure(reserved, "ts")).toThrow(
      /declares __yk_m, a name the loader reserves/,
    );
  });

  it("a module runs as a block of its own: the wrapper's names assignable, declaring one refused (#1958, #2124)", async () => {
    // semver's `exports = module.exports = {}`; a module's own `var exports`, which in Node is the
    // wrapper's binding (babel-preset-es2015's for-of, #2128); and a module declaring `require`,
    // refused rather than guessed at.
    const A = contract("assigns", [], "unknown");
    const B = contract("declares", [], "unknown");
    const C = contract("varExports", [], "unknown");
    const MAIN = contract("main1958", [], "unknown");
    specs.x = specHash(MAIN);
    const m = await store(
      registry,
      MAIN,
      'const x = require("./a").v + require("./a").w * 10 + require("./b") + require("./c") * 1000;',
    );
    for (const k of ["x"]) delete specs[k];
    const a = await store(registry, A, "exports = module.exports = { v: 3 }; exports.w = 4;");
    const b = await store(registry, B, "module.exports = 600;");
    const c = await store(registry, C, "var exports = 5; module.exports = exports + 1;");
    const bad = await store(registry, B, "var require = 5; module.exports = require + 1;");
    const record = async (id: string, spec: string, root: string, requires = {}) =>
      registry.storeDucModule({
        moduleRoot: id,
        record: JSON.stringify({
          id,
          statements: [
            {
              specHash: spec,
              identity: (await registry.getDucImplementation(spec, root))?.graphIdentity,
              kind: "statement",
            },
          ],
          requires,
        }),
      });
    await record("w/main.js", specHash(MAIN), m, {
      "./a": "w/a.js",
      "./b": "w/b.js",
      "./c": "w/c.js",
    });
    await record("w/a.js", specHash(A), a);
    await record("w/b.js", specHash(B), b);
    await record("w/c.js", specHash(C), c);
    await record("w/bad.js", specHash(B), bad);
    const refused = await collectClosure(registry, [{ specHash: specHash(B), graphRoot: bad }]);
    expect(() => emitClosure(refused, "ts")).toThrow(/declares require, the CommonJS wrapper's/);
    const closure = await collectClosure(registry, [{ specHash: specHash(MAIN), graphRoot: m }]);
    const text = String(emitClosure(closure, "ts")[0]?.contents);
    // Each module is a block of one scope (#2124): no loader, no require table, and no getter,
    // since no name here is reassigned after its export.
    expect(text).not.toMatch(/__yk_require|Object\.defineProperties/);
    // A module required twice runs once: its body is written once.
    expect(text.match(/\{ "?v"?: 3 \}/g)).toHaveLength(1);
    expect(text.match(/\b600\b/g)).toHaveLength(1);
    const file = join(work, "wrapper.ts");
    writeFileSync(file, text);
    const out = (await import(pathToFileURL(file).href)) as { x: unknown };
    expect(out.x).toBe(3 + 4 * 10 + 600 + 6 * 1000);
  });

  it("a module whose strings say `var` and whose code reads `o.require` is still a block (#2128)", async () => {
    // lodash's template source (`"var __t, __p = ''"`) and its `freeModule.require`: neither a
    // declaration nor a read of `require`, so neither keeps the loaders.
    const S = contract("strings2128", [], "unknown");
    const MAIN = contract("main2128", [], "unknown");
    specs.x = specHash(MAIN);
    const m = await store(registry, MAIN, 'const x = require("./s");');
    for (const k of ["x"]) delete specs[k];
    const s = await store(
      registry,
      S,
      'const inc = (n) => n + 1; const o = { require: inc }; module.exports = "var t = " + o.require(1);',
    );
    const record = async (id: string, spec: string, root: string, requires = {}) =>
      registry.storeDucModule({
        moduleRoot: id,
        record: JSON.stringify({
          id,
          statements: [
            {
              specHash: spec,
              identity: (await registry.getDucImplementation(spec, root))?.graphIdentity,
              kind: "statement",
            },
          ],
          requires,
        }),
      });
    await record("v/main.js", specHash(MAIN), m, { "./s": "v/s.js" });
    await record("v/s.js", specHash(S), s);
    const closure = await collectClosure(registry, [{ specHash: specHash(MAIN), graphRoot: m }]);
    const text = String(emitClosure(closure, "ts")[0]?.contents);
    expect(text).toContain('"var t = "');
    expect(text).not.toMatch(/__yk_require|__yk_cached/);
    const file = join(work, "strings2128.ts");
    writeFileSync(file, text);
    const out = (await import(pathToFileURL(file).href)) as { x: unknown };
    expect(out.x).toBe("var t = 2");
  });

  it("two modules of one contract are two atoms: each require() gets its own (#1659)", async () => {
    // lodash's _Map.js and _Set.js: `module.exports = getNative(root, "Map")` and `"Set"`, one
    // contract (a module of one value) and two implementations.
    const ONE = contract("one", [], "unknown");
    const MAIN = contract("main", [], "unknown");
    const one = specHash(ONE);
    const main = specHash(MAIN);
    specs.x = main;
    specs.y = main;
    const m = await store(
      registry,
      MAIN,
      'const x = require("./m1"); const y = require("./m2"); module.exports = { x, y };',
    );
    for (const k of ["x", "y"]) delete specs[k];
    const m1 = await store(registry, ONE, "module.exports = 1;");
    const m2 = await store(registry, ONE, "module.exports = 2;");
    const identity = async (spec: string, root: string) =>
      (await registry.getDucImplementation(spec, root))?.graphIdentity as string;
    const record = async (id: string, spec: string, root: string, requires = {}) =>
      registry.storeDucModule({
        moduleRoot: id,
        record: JSON.stringify({
          id,
          statements: [{ specHash: spec, identity: await identity(spec, root), kind: "statement" }],
          requires,
        }),
      });
    expect(await identity(one, m1)).not.toBe(await identity(one, m2));
    await record("pkg/main.js", main, m, { "./m1": "pkg/m1.js", "./m2": "pkg/m2.js" });
    await record("pkg/m1.js", one, m1);
    await record("pkg/m2.js", one, m2);
    const closure = await collectClosure(registry, [{ specHash: main, graphRoot: m }]);
    const requires = closure.atoms.find((x) => x.module?.id === "pkg/main.js")?.module?.requires;
    expect(requires?.["./m1"]).toBeDefined();
    expect(requires?.["./m2"]).toBeDefined();
    expect(requires?.["./m1"]).not.toBe(requires?.["./m2"]);
    expect(closure.atoms.filter((x) => x.module !== undefined)).toHaveLength(3);
    const file = join(work, "main.ts");
    writeFileSync(file, String(emitClosure(closure, "ts")[0]?.contents));
    const out = (await import(pathToFileURL(file).href)) as { x: unknown; y: unknown };
    expect([out.x, out.y]).toEqual([1, 2]);
  });

  it("a Node built-in a module requires is the host's: given in TypeScript, refused natively (#1659)", async () => {
    const H = contract("hashed", [], "unknown");
    const h = specHash(H);
    specs.c = h;
    specs.digest = h;
    const m = await store(
      registry,
      H,
      'const c = require("crypto"); const digest = c.createHash("sha256").update("a").digest("hex"); module.exports = { digest };',
    );
    for (const k of ["c", "digest"]) delete specs[k];
    const identity = (await registry.getDucImplementation(h, m))?.graphIdentity as string;
    await registry.storeDucModule({
      moduleRoot: "pkg/h.js",
      record: JSON.stringify({
        id: "pkg/h.js",
        statements: [{ specHash: h, identity, kind: "statement" }],
        requires: {},
      }),
    });
    const closure = await collectClosure(registry, [{ specHash: h, graphRoot: m }]);
    expect(closure.atoms.find((x) => x.module?.id === "pkg/h.js")?.module?.requires).toEqual({
      crypto: "node:crypto",
    });
    const file = join(work, "h.ts");
    writeFileSync(file, String(emitClosure(closure, "ts")[0]?.contents));
    const out = (await import(pathToFileURL(file).href)) as { digest: string };
    expect(out.digest).toBe(createHash("sha256").update("a").digest("hex"));
    expect(() => emitClosure(closure, "llvm")).toThrow(/no Node built-ins/);
  });
  it("a free name a module does not declare is its host's global: read in TypeScript, refused natively (#2128)", async () => {
    const U = contract("umd", [], "unknown");
    const h = specHash(U);
    specs.amd = h;
    const m = await store(
      registry,
      U,
      'const amd = typeof define == "function" && define.amd ? 1 : 2; module.exports = { amd };',
    );
    Reflect.deleteProperty(specs, "amd");
    const identity = (await registry.getDucImplementation(h, m))?.graphIdentity as string;
    await registry.storeDucModule({
      moduleRoot: "pkg/umd.js",
      record: JSON.stringify({
        id: "pkg/umd.js",
        statements: [{ specHash: h, identity, kind: "statement" }],
        requires: {},
      }),
    });
    const closure = await collectClosure(registry, [{ specHash: h, graphRoot: m }]);
    expect(closure.atoms.find((x) => x.module?.id === "pkg/umd.js")?.globals).toEqual(["define"]);
    const file = join(work, "umd.ts");
    writeFileSync(file, String(emitClosure(closure, "ts")[0]?.contents));
    // Node has no `define`: the probe sees none, as the module did under Node.
    const out = (await import(pathToFileURL(file).href)) as { amd: number };
    expect(out.amd).toBe(2);
    expect(() => emitClosure(closure, "llvm")).toThrow(/"define", its host's global/);
  });
  it("ES modules: a Node built-in's import is the host's module or its member; its namespace is refused (#2128)", async () => {
    const storeEsm = async (file: string, source: string, record: object) => {
      const spec = contract(`m_${file.replace(".js", "")}`, [], "unknown");
      const root = await store(registry, spec, source);
      const identity = (await registry.getDucImplementation(specHash(spec), root))
        ?.graphIdentity as string;
      await registry.storeDucModule({
        moduleRoot: `pkg/${file}`,
        record: JSON.stringify({
          id: `pkg/${file}`,
          statements: [{ specHash: specHash(spec), identity, kind: "statement" }],
          requires: {},
          ...record,
        }),
      });
      return { specHash: specHash(spec), graphRoot: root };
    };
    const hb = await storeEsm(
      "hb.js",
      'import crypto from "crypto"; import { createHash } from "crypto"; export const a = crypto.createHash("sha256").update("a").digest("hex"); export const b = createHash("md5").update("b").digest("hex");',
      {
        imports: [
          { local: "crypto", module: "node:crypto", name: "default" },
          { local: "createHash", module: "node:crypto", name: "createHash" },
        ],
        exports: { a: "a", b: "b" },
      },
    );
    const closure = await collectClosure(registry, [hb]);
    const file = join(work, "hb.ts");
    writeFileSync(file, String(emitClosure(closure, "ts")[0]?.contents));
    const out = (await import(pathToFileURL(file).href)) as { a: string; b: string };
    expect(out.a).toBe(createHash("sha256").update("a").digest("hex"));
    expect(out.b).toBe(createHash("md5").update("b").digest("hex"));
    // A backend that links modules itself has no host module to name: refused.
    expect(() => emitClosure(closure, "llvm")).toThrow();
    // Node's namespace of a built-in is not its module object: refused, not approximated.
    const hn = await storeEsm(
      "hn.js",
      'import * as c from "crypto"; export const n = typeof c.createHash;',
      { imports: [{ local: "c", module: "node:crypto", name: "*" }], exports: { n: "n" } },
    );
    await expect(collectClosure(registry, [hn])).rejects.toThrow(/import \* from "node:crypto"/);
  });
  it("ES modules: imports run first in their order and read what their exporters export, as Node runs them (#1882)", async () => {
    // Each module logs when it runs: the order is ECMAScript's, its first request of each module.
    const sources: Record<string, string> = {
      "u.js":
        'globalThis.__ykLog.push("u"); export const util = { x: 2 }; const ten = 10; export default ten;',
      "mid.js": 'globalThis.__ykLog.push("mid"); export * from "./u.js";',
      "e.js": 'globalThis.__ykLog.push("e"); module.exports = { k: 5 };',
      "main.js":
        'import { util as u } from "./mid.js"; import d from "./u.js"; import * as ns from "./mid.js"; import c from "./e.js"; globalThis.__ykLog.push("main"); export const r = u.x + d + c.k; export { ns };',
    };
    const records: Record<string, object> = {
      "u.js": { exports: { util: "util", default: "ten" } },
      "mid.js": { exportStar: ["pkg/u.js"] },
      "e.js": {},
      "main.js": {
        imports: [
          { local: "u", module: "pkg/mid.js", name: "util" },
          { local: "d", module: "pkg/u.js", name: "default" },
          { local: "ns", module: "pkg/mid.js", name: "*" },
          { local: "c", module: "pkg/e.js", name: "default" },
        ],
        exports: { r: "r", ns: "ns" },
      },
    };
    const stored: Record<string, { spec: string; root: string }> = {};
    for (const [file, source] of Object.entries(sources)) {
      const spec = contract(`m_${file.replace(".js", "")}`, [], "unknown");
      stored[file] = { spec: specHash(spec), root: await store(registry, spec, source) };
      const identity = (await registry.getDucImplementation(stored[file].spec, stored[file].root))
        ?.graphIdentity as string;
      await registry.storeDucModule({
        moduleRoot: `pkg/${file}`,
        record: JSON.stringify({
          id: `pkg/${file}`,
          statements: [{ specHash: stored[file].spec, identity, kind: "statement" }],
          requires: {},
          ...records[file],
        }),
      });
    }
    const main = stored["main.js"] as { spec: string; root: string };
    const closure = await collectClosure(registry, [{ specHash: main.spec, graphRoot: main.root }]);
    expect(closure.exports).toEqual(["r", "ns"]);
    // Node, on the same sources.
    const dir = join(work, "esm-node");
    mkdirSync(dir, { recursive: true });
    for (const [file, source] of Object.entries(sources))
      writeFileSync(
        join(dir, file.replace(/\.js$/, file === "e.js" ? ".cjs" : ".mjs")),
        source.replace(/\.\/(\w+)\.js/g, (_, f) => `./${f}.${f === "e" ? "cjs" : "mjs"}`),
      );
    const log: string[] = [];
    (globalThis as { __ykLog?: string[] }).__ykLog = log;
    const node = (await import(pathToFileURL(join(dir, "main.mjs")).href)) as {
      r: number;
      ns: Record<string, unknown>;
    };
    const nodeLog = [...log];
    log.length = 0;
    const file = join(work, "esm.ts");
    writeFileSync(file, String(emitClosure(closure, "ts")[0]?.contents));
    const out = (await import(pathToFileURL(file).href)) as typeof node;
    expect(nodeLog).toEqual(["u", "mid", "e", "main"]);
    expect(log).toEqual(nodeLog);
    expect(out.r).toBe(node.r);
    expect(Object.keys(out.ns)).toEqual(Object.keys(node.ns));
    expect(out.ns.util).toBe((out.ns as { util: unknown }).util);
    expect(Object.getPrototypeOf(out.ns)).toBe(null);
    expect(Object.prototype.toString.call(out.ns)).toBe("[object Module]");
    expect(Object.isExtensible(out.ns)).toBe(false);
  });

  it("ES modules: a module that is its one function reads its imports as a module of statements does (#2128)", async () => {
    // As the shave stores date-fns's `_lib/normalizeInterval.js`: one statement, the function.
    const sources: Record<string, string> = {
      "nd.js": "export function nd(x) { return x * 2; }",
      "ni.js": "export function ni(x) { return nd(x) + 1; }",
      "main.js": 'import { ni } from "./ni.js"; export const r = ni(5);',
    };
    const records: Record<string, object> = {
      "nd.js": { exports: { nd: "nd" } },
      "ni.js": {
        imports: [{ local: "nd", module: "pkg/nd.js", name: "nd" }],
        requests: ["pkg/nd.js"],
        exports: { ni: "ni" },
      },
      "main.js": {
        imports: [{ local: "ni", module: "pkg/ni.js", name: "ni" }],
        requests: ["pkg/ni.js"],
        exports: { r: "r" },
      },
    };
    const kinds: Record<string, object> = {
      "nd.js": { kind: "function", declares: ["nd"] },
      "ni.js": { kind: "function", declares: ["ni"] },
      "main.js": { kind: "statement" },
    };
    const stored: Record<string, { spec: string; root: string }> = {};
    for (const [file, source] of Object.entries(sources)) {
      const spec = contract(`f_${file.replace(".js", "")}`, [], "unknown");
      stored[file] = { spec: specHash(spec), root: await store(registry, spec, source) };
      const identity = (await registry.getDucImplementation(stored[file].spec, stored[file].root))
        ?.graphIdentity as string;
      await registry.storeDucModule({
        moduleRoot: createHash("sha256").update(`one-function:${file}`).digest("hex"),
        record: JSON.stringify({
          id: `pkg/${file}`,
          statements: [{ specHash: stored[file].spec, identity, ...kinds[file] }],
          requires: {},
          ...records[file],
        }),
      });
    }
    const main = stored["main.js"] as { spec: string; root: string };
    const closure = await collectClosure(registry, [{ specHash: main.spec, graphRoot: main.root }]);
    const file = join(work, "esm-one-function.ts");
    writeFileSync(file, String(emitClosure(closure, "ts")[0]?.contents));
    const out = (await import(pathToFileURL(file).href)) as { r: number };
    expect(out.r).toBe(11);
  });

  it("ES modules: a function root whose module runs nothing reads its imports through its record (#1667)", async () => {
    // As uuid's `validate`: a module of one function that imports a module whose one statement has
    // no effect (`export default /re/`). Nothing runs before the root, and its import is still read.
    const sources: Record<string, string> = {
      "re.js": "export default 7;",
      "ni.js": "function ni(x) { return x + k; }",
    };
    const stored: Record<string, { spec: string; root: string; identity: string }> = {};
    for (const [file, source] of Object.entries(sources)) {
      const spec = contract(`g_${file.replace(".js", "")}`, ["number"], "number");
      const root = await store(registry, spec, source);
      const identity = (await registry.getDucImplementation(specHash(spec), root))
        ?.graphIdentity as string;
      stored[file] = { spec: specHash(spec), root, identity };
    }
    const re = stored["re.js"] as { spec: string; identity: string };
    const ni = stored["ni.js"] as { spec: string; root: string; identity: string };
    // The root's own contract (its names) is not the module statement's: the same graph under both.
    const ROOT = contract("ni, the root", ["number"], "number");
    expect(await store(registry, ROOT, sources["ni.js"] as string)).toBe(ni.root);
    // The package's two builds hold the same function (uuid's `dist/` and `dist-node/`): the
    // atom's module is the one the root catalog names it in.
    for (const dir of ["", "b/"]) {
      await registry.storeDucModule({
        moduleRoot: createHash("sha256").update(`quiet-import:${dir}re.js`).digest("hex"),
        record: JSON.stringify({
          id: `pkg/${dir}re.js`,
          statements: [
            {
              specHash: re.spec,
              identity: re.identity,
              kind: "statement",
              declares: ["default"],
              reads: [],
              effect: "none",
            },
          ],
          requires: {},
          exports: { default: "default" },
        }),
      });
      await registry.storeDucModule({
        moduleRoot: createHash("sha256").update(`quiet-import:${dir}ni.js`).digest("hex"),
        record: JSON.stringify({
          id: `pkg/${dir}ni.js`,
          statements: [
            {
              specHash: ni.spec,
              identity: ni.identity,
              kind: "function",
              declares: ["ni"],
              reads: [],
              effect: "none",
            },
          ],
          requires: {},
          imports: [{ local: "k", module: `pkg/${dir}re.js`, name: "default" }],
          requests: [`pkg/${dir}re.js`],
          exports: { ni: "ni" },
        }),
      });
    }
    await registry.replaceRootNames("pkg", [
      {
        pkg: "pkg",
        id: "ni.js#ni",
        name: "ni",
        file: "ni.js",
        exported: true,
        graphRoot: ni.root,
        closureSize: 0,
        closureChars: 0,
        version: 1,
        record: "{}",
        rendered: "ni",
        source: "export function ni(x) { return x + k; }",
      },
    ]);
    const closure = await collectClosure(registry, [
      { specHash: specHash(ROOT), graphRoot: ni.root },
    ]);
    const file = join(work, "esm-quiet-import.ts");
    writeFileSync(file, String(emitClosure(closure, "ts")[0]?.contents));
    const out = (await import(pathToFileURL(file).href)) as { ni: (x: number) => number };
    expect(out.ni(1)).toBe(8);

    // A module that requests it and reads nothing of it (uuid's `stringify.js`, whose
    // `unsafeStringify` does not call `validate`): its import, which nothing kept reads, is not
    // written, since what it reads is not kept either.
    const TWO = contract("two", [], "number");
    const twoRoot = await store(registry, TWO, "function two() { return 2; }");
    const twoIdentity = (await registry.getDucImplementation(specHash(TWO), twoRoot))
      ?.graphIdentity as string;
    const LOG = contract("st log", [], "unknown");
    const logRoot = await store(registry, LOG, "globalThis.__ykQuiet = 1;");
    const logIdentity = (await registry.getDucImplementation(specHash(LOG), logRoot))
      ?.graphIdentity as string;
    await registry.storeDucModule({
      moduleRoot: createHash("sha256").update("quiet-import:st.js").digest("hex"),
      record: JSON.stringify({
        id: "pkg/st.js",
        statements: [
          {
            specHash: specHash(LOG),
            identity: logIdentity,
            kind: "statement",
            declares: [],
            reads: [],
            effect: "some",
          },
          {
            specHash: specHash(TWO),
            identity: twoIdentity,
            kind: "function",
            declares: ["two"],
            reads: [],
            effect: "none",
          },
        ],
        requires: {},
        requests: ["pkg/ni.js"],
        exports: { two: "two" },
      }),
    });
    const ROOT2 = contract("two, the root", [], "number");
    expect(await store(registry, ROOT2, "function two() { return 2; }")).toBe(twoRoot);
    await registry.replaceRootNames("pkg", [
      {
        pkg: "pkg",
        id: "st.js#two",
        name: "two",
        file: "st.js",
        exported: true,
        graphRoot: twoRoot,
        closureSize: 0,
        closureChars: 0,
        version: 1,
        record: "{}",
        rendered: "two",
        source: "function two() { return 2; }",
      },
    ]);
    const closure2 = await collectClosure(registry, [
      { specHash: specHash(ROOT2), graphRoot: twoRoot },
    ]);
    const text2 = String(emitClosure(closure2, "ts")[0]?.contents);
    const file2 = join(work, "esm-quiet-request.ts");
    writeFileSync(file2, text2);
    const out2 = (await import(pathToFileURL(file2).href)) as { two: () => number };
    expect(out2.two()).toBe(2);
    expect(text2).not.toMatch(/const k = /);
  });

  it("ES modules: a module that runs as it loads, read only by the root, runs at load in the flat file, in Node's order (#1667)", async () => {
    // As is-ip's parse.js: `const parser = new Parser()` at load, read by the exported functions.
    const files: Record<string, { statements: [string, string, string[]][]; record: object }> = {
      "p.js": {
        statements: [
          ["statement", 'globalThis.__ykLog.push("p");', []],
          ["statement", "class P { m(x) { return x + 1; } }", ["P"]],
        ],
        record: { exports: { P: "P" } },
      },
      "ni.js": {
        statements: [
          ["statement", 'const p = (globalThis.__ykLog.push("ni"), new P());', ["p"]],
          ["function", "function ni(x) { return p.m(x); }", ["ni"]],
        ],
        record: {
          imports: [{ local: "P", module: "pkg/p.js", name: "P" }],
          requests: ["pkg/p.js"],
          exports: { ni: "ni" },
        },
      },
    };
    let niRoot = "";
    let niSpec = "";
    for (const [file, { statements, record }] of Object.entries(files)) {
      const rows = [];
      for (const [i, [kind, source, declares]] of statements.entries()) {
        const spec = contract(`atload_${file.replace(".js", "")}_${i}`, [], "unknown");
        const root = await store(registry, spec, source);
        const identity = (await registry.getDucImplementation(specHash(spec), root))
          ?.graphIdentity as string;
        if (kind === "function") [niRoot, niSpec] = [root, specHash(spec)];
        rows.push({
          specHash: specHash(spec),
          identity,
          kind,
          declares,
          reads: [],
          effect: kind === "function" ? "none" : "some",
        });
      }
      await registry.storeDucModule({
        moduleRoot: createHash("sha256").update(`at-load:${file}`).digest("hex"),
        record: JSON.stringify({ id: `pkg/${file}`, statements: rows, requires: {}, ...record }),
      });
    }
    await registry.replaceRootNames("pkg", [
      {
        pkg: "pkg",
        id: "ni.js#ni",
        name: "ni",
        file: "ni.js",
        exported: true,
        graphRoot: niRoot,
        closureSize: 0,
        closureChars: 0,
        version: 1,
        record: "{}",
        rendered: "ni",
        source: "export function ni(x) { return p.m(x); }",
      },
    ]);
    const closure = await collectClosure(registry, [{ specHash: niSpec, graphRoot: niRoot }]);
    const text = String(emitClosure(closure, "ts")[0]?.contents);
    // Flat: no module object, no loader, no run at a first read.
    expect(text).not.toMatch(/__yk_load_|__yk_run_|__yk_modules|module_[0-9a-f]/);
    // Node, on the same modules.
    const dir = join(work, "esm-at-load-node");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "p.mjs"),
      'globalThis.__ykLog.push("p"); export class P { m(x) { return x + 1; } }',
    );
    writeFileSync(
      join(dir, "ni.mjs"),
      'import { P } from "./p.mjs"; const p = (globalThis.__ykLog.push("ni"), new P()); export function ni(x) { return p.m(x); }',
    );
    const log: string[] = [];
    (globalThis as { __ykLog?: string[] }).__ykLog = log;
    const node = (await import(pathToFileURL(join(dir, "ni.mjs")).href)) as {
      ni: (x: number) => number;
    };
    const nodeLog = [...log];
    log.length = 0;
    const file = join(work, "esm-at-load.ts");
    writeFileSync(file, text);
    const out = (await import(pathToFileURL(file).href)) as typeof node;
    expect(nodeLog).toEqual(["p", "ni"]);
    expect(log).toEqual(nodeLog);
    expect(out.ni(1)).toBe(node.ni(1));
  });

  it("ES modules: a name the module writes as it runs is its value at the end; one a function writes is live (#2128)", async () => {
    // zod's errorUtil: `errorUtil || (errorUtil = {})` as the module runs; and a counter a function
    // bumps after it has run, read live through the namespace, and refused as an import of it.
    const sources: Record<string, string> = {
      "u.js":
        "export var eu; (function (e) { e.x = 2; })(eu || (eu = {})); export let n = 0; export function bump() { n = n + 1; }",
      "main.js":
        'import { eu } from "./u.js"; import * as u from "./u.js"; u.bump(); export const r = eu.x * 10 + u.n;',
      "stale.js": 'import { n, bump } from "./u.js"; bump(); export const r = n;',
    };
    const imports = (...names: string[]) =>
      names.map((n) => ({ local: n, module: "pkg/u.js", name: n }));
    const records: Record<string, object> = {
      "u.js": { exports: { eu: "eu", n: "n", bump: "bump" } },
      "main.js": {
        imports: [...imports("eu"), { local: "u", module: "pkg/u.js", name: "*" }],
        requests: ["pkg/u.js"],
        exports: { r: "r" },
      },
      "stale.js": { imports: imports("n", "bump"), requests: ["pkg/u.js"], exports: { r: "r" } },
    };
    const stored: Record<string, { spec: string; root: string }> = {};
    for (const [file, source] of Object.entries(sources)) {
      const spec = contract(`w_${file.replace(".js", "")}`, [], "unknown");
      stored[file] = { spec: specHash(spec), root: await store(registry, spec, source) };
      const identity = (await registry.getDucImplementation(stored[file].spec, stored[file].root))
        ?.graphIdentity as string;
      await registry.storeDucModule({
        moduleRoot: createHash("sha256").update(`later-writes:${file}`).digest("hex"),
        record: JSON.stringify({
          id: `pkg/${file}`,
          statements: [{ specHash: stored[file].spec, identity, kind: "statement" }],
          requires: {},
          ...records[file],
        }),
      });
    }
    const rootOf = async (file: string) => {
      const m = stored[file] as { spec: string; root: string };
      return collectClosure(registry, [{ specHash: m.spec, graphRoot: m.root }]);
    };
    const text = String(emitClosure(await rootOf("main.js"), "ts")[0]?.contents);
    const file = join(work, "esm-later-writes.ts");
    writeFileSync(file, text);
    const out = (await import(pathToFileURL(file).href)) as { r: number };
    expect(out.r).toBe(21);
    // `n` alone is a getter: `eu` is written as the block runs, so its value at the end is its value,
    // and the namespace's member for it is that value.
    expect(text.match(/Object\.defineProperties\(module_[0-9a-f]+\.b/g)).toHaveLength(1);
    expect(text).toMatch(/"n": \{ get: \(\) => module_[0-9a-f]+\.b\["n"\], enumerable: true \}/);
    expect(text).toMatch(/"eu": \{ value: module_[0-9a-f]+\.b\["eu"\], enumerable: true \}/);
    // An import is read once its exporter has run: `n` would be 0, where Node gives 1.
    await expect(rootOf("stale.js").then((c) => emitClosure(c, "ts"))).rejects.toThrow(
      /imports n of module_[0-9a-f]+, which a function of that module assigns/,
    );
  });

  it("ES modules: a record's `requests` gives the order, side-effect imports and re-exports included (#1882)", async () => {
    // The module the refusal below cannot order (an import and an `export *` of different
    // modules), plus a side-effect import, which no other field records.
    const sources: Record<string, string> = {
      "s.js": 'globalThis.__ykLog.push("s"); export {};',
      "d.js": 'globalThis.__ykLog.push("d"); export const b = 1;',
      "e.js": 'globalThis.__ykLog.push("e"); export const e = 2;',
      "c.js":
        'import "./s.js"; import { b } from "./d.js"; export * from "./e.js"; globalThis.__ykLog.push("c"); export const c = b;',
    };
    const records: Record<string, object> = {
      "s.js": { requests: [] },
      "d.js": { exports: { b: "b" } },
      "e.js": { exports: { e: "e" } },
      "c.js": {
        imports: [{ local: "b", module: "req/d.js", name: "b" }],
        exports: { c: "c" },
        exportStar: ["req/e.js"],
        requests: ["req/s.js", "req/d.js", "req/e.js"],
      },
    };
    const stored: Record<string, { spec: string; root: string }> = {};
    for (const [file, source] of Object.entries(sources)) {
      const spec = contract(`r_${file.replace(".js", "")}`, [], "unknown");
      stored[file] = { spec: specHash(spec), root: await store(registry, spec, source) };
      const identity = (await registry.getDucImplementation(stored[file].spec, stored[file].root))
        ?.graphIdentity as string;
      await registry.storeDucModule({
        moduleRoot: `req/${file}`,
        record: JSON.stringify({
          id: `req/${file}`,
          statements: [{ specHash: stored[file].spec, identity, kind: "statement" }],
          requires: {},
          ...records[file],
        }),
      });
    }
    const c = stored["c.js"] as { spec: string; root: string };
    const closure = await collectClosure(registry, [{ specHash: c.spec, graphRoot: c.root }]);
    const dir = join(work, "esm-requests");
    mkdirSync(dir, { recursive: true });
    for (const [file, source] of Object.entries(sources))
      writeFileSync(join(dir, file.replace(/\.js$/, ".mjs")), source.replace(/\.js"/g, '.mjs"'));
    const log: string[] = [];
    (globalThis as { __ykLog?: string[] }).__ykLog = log;
    const node = (await import(pathToFileURL(join(dir, "c.mjs")).href)) as { c: number; e: number };
    const nodeLog = [...log];
    log.length = 0;
    const file = join(work, "esm-requests.ts");
    writeFileSync(file, String(emitClosure(closure, "ts")[0]?.contents));
    const out = (await import(pathToFileURL(file).href)) as typeof node;
    expect(nodeLog).toEqual(["s", "d", "e", "c"]);
    expect(log).toEqual(nodeLog);
    expect(out.c).toBe(node.c);
    expect(out.e).toBe(node.e);
  });

  it("ES modules: an import cycle, and an order the record does not keep, are refused (#1882)", async () => {
    const add = async (file: string, source: string, record: object) => {
      const spec = contract(`c_${file.replace(".js", "")}`, [], "unknown");
      const root = await store(registry, spec, source);
      const identity = (await registry.getDucImplementation(specHash(spec), root))
        ?.graphIdentity as string;
      await registry.storeDucModule({
        moduleRoot: `cyc/${file}`,
        record: JSON.stringify({
          id: `cyc/${file}`,
          statements: [{ specHash: specHash(spec), identity, kind: "statement" }],
          requires: {},
          ...record,
        }),
      });
      return { specHash: specHash(spec), graphRoot: root };
    };
    // Statements (two exports each), not a module of one function.
    const a = await add(
      "a.js",
      'import { b } from "./b.js"; export const a = () => b; export const a1 = 1;',
      {
        imports: [{ local: "b", module: "cyc/b.js", name: "b" }],
        exports: { a: "a", a1: "a1" },
      },
    );
    await add(
      "b.js",
      'import { a } from "./a.js"; export const b = () => a; export const b1 = 1;',
      {
        imports: [{ local: "a", module: "cyc/a.js", name: "a" }],
        exports: { b: "b", b1: "b1" },
      },
    );
    await expect(collectClosure(registry, [a])).rejects.toThrow(/import cycle/);
    const c = await add(
      "c.js",
      'import { b } from "./d.js"; export * from "./e.js"; export const c = b;',
      {
        imports: [{ local: "b", module: "cyc/d.js", name: "b" }],
        exports: { c: "c" },
        exportStar: ["cyc/e.js"],
      },
    );
    await add("d.js", "export const b = 1;", { exports: { b: "b" } });
    await add("e.js", "export const e = 2;", { exports: { e: "e" } });
    await expect(collectClosure(registry, [c])).rejects.toThrow(/does not say in which order/);
  });
  // The native lowering needs LLVM's llc and clang, and the harness a C compiler.
  const native =
    ["llc", "clang", "cc"].every((t) => spawnSync(t, ["--version"]).status === 0) &&
    process.platform === "linux" &&
    process.arch === "x64";
  it.skipIf(!native)(
    "ES modules natively: the same order and bindings as Node (#1882)",
    async () => {
      // A shared module the others log to: the order each runs in is ECMAScript's.
      const sources: Record<string, string> = {
        "log.js": "export const log = []; export const step = (s) => { log.push(s); };",
        "u.js":
          'import { step } from "./log.js"; step("u"); export const util = { x: 2 }; const ten = 10; export default ten;',
        "mid.js": 'export * from "./u.js";',
        "e.js": "module.exports = { k: 5 };",
        "main.js":
          'import { step, log } from "./log.js"; import { util as u } from "./mid.js"; import d from "./u.js"; import * as ns from "./mid.js"; import c from "./e.js"; step("main"); export const r = u.x + d + c.k; export const order = log.join(","); export const keys = Object.keys(ns).join(","); export { ns };',
      };
      const step = { local: "step", module: "nat/log.js", name: "step" };
      const records: Record<string, object> = {
        "log.js": { exports: { log: "log", step: "step" } },
        "u.js": { imports: [step], exports: { util: "util", default: "ten" } },
        "mid.js": { exportStar: ["nat/u.js"] },
        "e.js": {},
        "main.js": {
          imports: [
            step,
            { local: "log", module: "nat/log.js", name: "log" },
            { local: "u", module: "nat/mid.js", name: "util" },
            { local: "d", module: "nat/u.js", name: "default" },
            { local: "ns", module: "nat/mid.js", name: "*" },
            { local: "c", module: "nat/e.js", name: "default" },
          ],
          exports: { r: "r", order: "order", keys: "keys", ns: "ns" },
        },
      };
      let main: GraphRootRef | undefined;
      for (const [file, source] of Object.entries(sources)) {
        const spec = contract(`n_${file.replace(".js", "")}`, [], "unknown");
        const root = await store(registry, spec, source);
        const identity = (await registry.getDucImplementation(specHash(spec), root))
          ?.graphIdentity as string;
        await registry.storeDucModule({
          moduleRoot: `nat/${file}`,
          record: JSON.stringify({
            id: `nat/${file}`,
            statements: [{ specHash: specHash(spec), identity, kind: "statement" }],
            requires: {},
            ...records[file],
          }),
        });
        if (file === "main.js") main = { specHash: specHash(spec), graphRoot: root };
      }
      const closure = await collectClosure(registry, [main as GraphRootRef]);
      // Node, on the same sources.
      const dir = join(work, "esm-native");
      mkdirSync(dir, { recursive: true });
      const ext = (f: string): string => (f === "e" ? "cjs" : "mjs");
      for (const [file, source] of Object.entries(sources)) {
        const base = file.replace(/\.js$/, "");
        writeFileSync(
          join(dir, `${base}.${ext(base)}`),
          source.replace(/\.\/(\w+)\.js/g, (_, f: string) => `./${f}.${ext(f)}`),
        );
      }
      const node = (await import(pathToFileURL(join(dir, "main.mjs")).href)) as Record<
        string,
        unknown
      >;
      const files = emitClosure(closure, "native");
      for (const f of files) writeFileSync(join(dir, f.path), f.contents);
      const symbol = String(files.find((f) => f.path.endsWith(".symbol"))?.contents).trim();
      const names = ["r", "order", "keys"];
      writeFileSync(
        join(dir, "h.c"),
        [
          "#include <stdio.h>",
          "#include <stdint.h>",
          "#include <string.h>",
          "typedef uint64_t yk;",
          "void yk_write(FILE *, yk);",
          "yk yk_get_named(yk, const char *, uint64_t);",
          `extern yk ${symbol}(void);`,
          "int main(void) {",
          `  yk e = ${symbol}();`,
          `  const char *names[] = { ${names.map((n) => JSON.stringify(n)).join(", ")} };`,
          `  for (int i = 0; i < ${names.length}; i++) { yk_write(stdout, yk_get_named(e, names[i], strlen(names[i]))); fputc(10, stdout); }`,
          "  return 0;",
          "}",
        ].join("\n"),
      );
      const objects = files.filter((f) => f.path.endsWith(".o")).map((f) => f.path);
      const cc = spawnSync("cc", ["h.c", ...objects, "-lm", "-o", "run"], {
        cwd: dir,
        encoding: "utf8",
      });
      expect(cc.stderr).toBe("");
      const run = spawnSync(join(dir, "run"), [], { encoding: "utf8" });
      expect(run.stderr).toBe("");
      // yk_write's form: a number as `n` and its IEEE bits, a string as `s<length>:` and its units.
      const value = (line: string): unknown => {
        if (line.startsWith("n")) return Buffer.from(line.slice(1), "hex").readDoubleBE(0);
        const units = line.slice(line.indexOf(":") + 1).match(/.{4}/g) ?? [];
        return String.fromCharCode(...units.map((u) => Number.parseInt(u, 16)));
      };
      expect(run.stdout.trim().split("\n").map(value)).toEqual(names.map((n) => node[n]));
    },
    900_000,
  );
  it.skipIf(!native)(
    "a function defined outside its module reads the module's names natively (#1832)",
    async () => {
      const { ref, refN } = await propertyFunction(registry);
      const closure = await collectClosure(registry, [ref]);
      const dir = join(work, "prop-native");
      mkdirSync(dir, { recursive: true });
      const files = emitClosure(closure, "native");
      for (const f of files) writeFileSync(join(dir, f.path), f.contents);
      const symbol = String(files.find((f) => f.path.endsWith(".symbol"))?.contents).trim();
      writeFileSync(
        join(dir, "h.c"),
        [
          "#include <stdio.h>",
          "#include <stdint.h>",
          "#include <string.h>",
          "typedef uint64_t yk;",
          "void yk_write(FILE *, yk);",
          "yk yk_call_method(yk, const char *, uint64_t, uint64_t, const yk *);",
          `extern yk ${symbol}(void);`,
          "int main(void) {",
          `  yk e = ${symbol}();`,
          '  for (int i = 0; i < 2; i++) { yk_write(stdout, yk_call_method(e, "peek", 4, 0, 0)); fputc(10, stdout); }',
          "  return 0;",
          "}",
        ].join("\n"),
      );
      const objects = files.filter((f) => f.path.endsWith(".o")).map((f) => f.path);
      const cc = spawnSync("cc", ["h.c", ...objects, "-lm", "-o", "run"], {
        cwd: dir,
        encoding: "utf8",
      });
      expect(cc.stderr).toBe("");
      const run = spawnSync(join(dir, "run"), [], { encoding: "utf8" });
      expect(run.stderr).toBe("");
      const value = (line: string): number => Buffer.from(line.slice(1), "hex").readDoubleBE(0);
      expect(run.stdout.trim().split("\n").map(value)).toEqual([60, 61]);
      // peekN reads n, which bump assigns: through its cell, after bump, as Node does (#2022).
      const dirN = join(work, "prop-native-n");
      mkdirSync(dirN, { recursive: true });
      const filesN = emitClosure(await collectClosure(registry, [refN]), "native");
      for (const f of filesN) writeFileSync(join(dirN, f.path), f.contents);
      const symbolN = String(filesN.find((f) => f.path.endsWith(".symbol"))?.contents).trim();
      writeFileSync(
        join(dirN, "h.c"),
        String(readFileSync(join(dir, "h.c")))
          .replaceAll(symbol, symbolN)
          .replace('"peek", 4', '"peekN", 5'),
      );
      const objectsN = filesN.filter((f) => f.path.endsWith(".o")).map((f) => f.path);
      const ccN = spawnSync("cc", ["h.c", ...objectsN, "-lm", "-o", "run"], {
        cwd: dirN,
        encoding: "utf8",
      });
      expect(ccN.stderr).toBe("");
      const runN = spawnSync(join(dirN, "run"), [], { encoding: "utf8" });
      expect(runN.stderr).toBe("");
      expect(runN.stdout.trim().split("\n").map(value)).toEqual([11, 22]);
    },
    900_000,
  );
});
