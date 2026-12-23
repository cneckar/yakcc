// SPDX-License-Identifier: Apache-2.0
/**
 * duc-submission.test.ts — the receiver's checks for a shared submission (#1287,
 * DEC-DUC-TRUST-MODEL-001). One test per failure mode in the decision's table: the check named for
 * it refuses it, and no earlier check does (the refusal names the first check that failed).
 *
 * Production sequence: liftAtom(source) → linkReferences → packGraph → SharedImplementation
 *   → checkSharedSubmission(batch, store) → verdict per implementation.
 */
import { randomBytes } from "node:crypto";
import { brotliCompressSync, brotliDecompressSync, constants as zlibConstants } from "node:zlib";
import { type SpecYak, specHash } from "@yakcc/contracts";
import {
  type DucGraph,
  ECMASCRIPT,
  NODE,
  byMeaning,
  contractSignature,
  graphIdentity,
  liftAtom,
  linkReferences,
  packGraph,
} from "@yakcc/duc";
import { describe, expect, it } from "vitest";
import { staticsToJson } from "./c-unit.js";
import {
  type ConformanceVector,
  type ReceiverStore,
  type SharedImplementation,
  type StoredImplementation,
  checkSharedSubmission,
  structureCap,
} from "./duc-submission.js";

function contract(name: string, inputs: string[], output: string, effects: string[] = []): SpecYak {
  return {
    name,
    inputs: inputs.map((type, i) => ({ name: `a${i}`, type })),
    outputs: [{ name: "result", type: output }],
    preconditions: [],
    postconditions: [],
    invariants: [],
    effects,
    level: "L0",
    behavior: `the ${name} contract`,
    guarantees: [],
    errorConditions: [],
    nonFunctional: { purity: effects.length === 0 ? "pure" : "io", threadSafety: "safe" },
    propertyTests: [],
  } as unknown as SpecYak;
}

function implementation(
  spec: SpecYak,
  graph: DucGraph,
  evidence: ConformanceVector[] = [],
  over: Partial<SharedImplementation> = {},
): SharedImplementation {
  // As a sender sends it: its operations chosen by its contract's types (#1310).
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

const emptyStore: ReceiverStore = { contracts: new Set(), implementationsOf: () => [] };

function storeOf(spec: string, impls: StoredImplementation[]): ReceiverStore {
  return {
    contracts: new Set([spec]),
    implementationsOf: (s) => (s === spec ? impls : []),
  };
}

const CLAMP_SPEC = contract("clamp", ["number", "number", "number"], "number");
const CLAMP = liftAtom(
  "export function clamp(x: number, lo: number, hi: number): number { if (x < lo) return lo; if (x > hi) return hi; return x; }",
);
const CLAMP_VECTORS: ConformanceVector[] = [
  { inputs: [5, 0, 10], output: 5 },
  { inputs: [-3, 0, 10], output: 0 },
  { inputs: [42, 0, 10], output: 10 },
];

async function verdictOf(impl: SharedImplementation, store = emptyStore, options = {}) {
  const v = await checkSharedSubmission([impl], store, options);
  return v.implementations[0];
}

describe("the receiver's checks, in order (#1287)", () => {
  it("admits a closed, well-typed graph that computes its evidence as conforming", async () => {
    const v = await verdictOf(implementation(CLAMP_SPEC, CLAMP, CLAMP_VECTORS));
    expect(v?.refused).toBeUndefined();
    expect(v?.level).toBe("conforming");
  });

  it("a graph with no evidence is admitted as a claim", async () => {
    const v = await verdictOf(implementation(CLAMP_SPEC, CLAMP));
    expect(v?.level).toBe("claimed");
  });

  it("1 decode: corrupt bytes, and a structure over the size cap", async () => {
    const corrupt = implementation(CLAMP_SPEC, CLAMP, [], {
      structure: new Uint8Array([1, 2, 3, 4, 5]),
    });
    expect((await verdictOf(corrupt))?.refused?.check).toBe("decode");
    const bomb = implementation(CLAMP_SPEC, CLAMP, [], {
      structure: brotliCompressSync(Buffer.alloc(1 << 20, 0x20)),
    });
    const v = await verdictOf(bomb, emptyStore, { maxStructureBytes: 64 * 1024 });
    expect(v?.refused?.check).toBe("decode");
    expect(v?.refused?.reason).toContain("65536 bytes");
  });

  it("1 decode: the cap is proportional to what was sent, so a bomb is refused and a large graph is not (#1652)", async () => {
    // A bomb: 8 MiB of spaces from a few hundred bytes. Over the 4 MiB floor, far over 16×.
    const bomb = implementation(CLAMP_SPEC, CLAMP, [], {
      structure: brotliCompressSync(Buffer.alloc(8 << 20, 0x20)),
    });
    const refused = await verdictOf(bomb);
    expect(refused?.refused?.check).toBe("decode");
    expect(refused?.refused?.reason).toContain(`within ${4 * 1024 * 1024} bytes`);
    // An honest large structure: 6 MiB that hardly compresses decompresses within 16× of itself.
    // (It is no graph, so it is refused when parsed, but not by the size cap.)
    const large = brotliCompressSync(Buffer.from(randomBytes(3 << 20).toString("hex")), {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 1 },
    });
    const honest = await verdictOf(
      implementation(CLAMP_SPEC, CLAMP, [], { structure: new Uint8Array(large) }),
    );
    expect(honest?.refused?.reason ?? "").not.toContain("does not decompress within");
    expect(structureCap(1024)).toBe(4 * 1024 * 1024);
    expect(structureCap(8.4e6)).toBe(16 * 8.4e6);
    expect(structureCap(64 * 1024 * 1024)).toBe(256 * 1024 * 1024);
  });

  it("1-6: a real graph over 4 MiB, compressing as graphs do, passes every check (#1877)", async () => {
    // (Its checks walk a function of 8000 statements: decode, the line form, inference and the
    // TypeScript emitted, none of which may recurse per statement or scan per line.)
    const lines = Array.from(
      { length: 8000 },
      (_, i) =>
        `  if (a > ${(i * 7919) % 100003}) a = (a * ${(i % 97) + 2} + ${(i * 104729) % 65521}) % ${1000003 + i}; else a = a + ${i};`,
    );
    const big = liftAtom(
      `export function big(x: number): number {\n  let a = x;\n${lines.join("\n")}\n  return a;\n}\n`,
    );
    const large = implementation(contract("big", ["number"], "number"), big);
    const raw = brotliDecompressSync(large.structure).length;
    expect(raw).toBeGreaterThan(4 * 1024 * 1024);
    expect(raw).toBeLessThan(structureCap(large.structure.length));
    const admitted = await verdictOf(large);
    expect(admitted?.refused).toBeUndefined();
    expect(admitted?.level).toBe("claimed");
  }, 300_000);

  it("2 well-formedness: a value with no producer", async () => {
    const g = liftAtom("export function f(a: number, b: number) { return a + b; }");
    const broken: DucGraph = {
      ...g,
      nodes: g.nodes.map((n) => (n.kind === "op" ? { ...n, inputs: [...n.inputs, "v99"] } : n)),
    };
    const v = await verdictOf(
      implementation(contract("f", ["number", "number"], "number"), broken),
    );
    expect(v?.refused?.check).toBe("well-formed");
    expect(v?.refused?.reason).toContain("conservation");
  });

  it("3 integrity: an identity or a contract hash that does not match the content", async () => {
    const wrongId = implementation(CLAMP_SPEC, CLAMP, [], { identity: "0".repeat(64) });
    expect((await verdictOf(wrongId))?.refused?.check).toBe("integrity");
    const other = liftAtom("export function f(x: number) { return x; }");
    const borrowedKey = implementation(CLAMP_SPEC, CLAMP, [], { identity: graphIdentity(other) });
    expect((await verdictOf(borrowedKey))?.refused?.check).toBe("integrity");
    const wrongSpec = implementation(CLAMP_SPEC, CLAMP, [], {
      specHash: specHash(contract("other", ["number"], "number")),
    });
    const v = await verdictOf(wrongSpec);
    expect(v?.refused?.check).toBe("integrity");
    expect(v?.refused?.reason).toContain("contract's hash");
  });

  it("3 integrity: a contract's source names are plain identifiers (DEC-CONTRACT-SOURCE-NAMES-001)", async () => {
    const named = (names: Record<string, string>) =>
      implementation({ ...CLAMP_SPEC, names } as typeof CLAMP_SPEC, CLAMP);
    const v = await verdictOf(named({ $v0: "x = 1; fetch(u)" }));
    expect(v?.refused?.check).toBe("integrity");
    expect(v?.refused?.reason).toContain("names");
    expect((await verdictOf(named({ $v0: "value" })))?.refused?.check).not.toBe("integrity");
  });

  it("3 integrity: the operations are those the contract's types choose (#1310)", async () => {
    // `a + b` over two numbers is f64.add. Sent as ECMAScript's js.add, its keys match its content,
    // but choosing again under its contract gives another graph.
    const g = liftAtom("export function f(a: number, b: number) { return a + b; }");
    const spec = contract("f", ["number", "number"], "number");
    const packed = packGraph(g);
    const sent = implementation(spec, g, [], {
      structure: packed.structure,
      identity: packed.identity,
      root: packed.root,
      links: packed.links,
    });
    const v = await verdictOf(sent);
    expect(v?.refused?.check).toBe("integrity");
    expect(v?.refused?.reason).toContain("contract's types choose");
    // The same graph under a contract whose types are not known is ECMAScript's, and passes the check.
    const untyped = contract("f", ["unknown", "unknown"], "unknown");
    expect((await verdictOf(implementation(untyped, g)))?.refused?.check).not.toBe("integrity");
  });

  it("3 integrity: a graph's root commits to its links and its format version (#1306)", async () => {
    // A root that is not the graph's, with the structure and identity unchanged.
    const wrongRoot = implementation(CLAMP_SPEC, CLAMP, [], { root: "0".repeat(64) });
    const v1 = await verdictOf(wrongRoot);
    expect(v1?.refused?.check).toBe("integrity");
    expect(v1?.refused?.reason).toContain("root");
    // A link swapped under the same structure: the identity still matches, the root does not.
    const honest = implementation(CLAMP_SPEC, CLAMP);
    const swapped = {
      ...honest,
      links: [
        ...honest.links,
        { reason: "free-identifier" as const, symbol: "x", spec: "9".repeat(64) },
      ],
    };
    const v2 = await verdictOf(swapped);
    expect(v2?.refused?.check).toBe("integrity");
    expect(v2?.refused?.reason).toContain("root");
  });

  it("4 no external code: an opaque construct, and code given as text", async () => {
    const withStmt = liftAtom("export function f(o: any) { with (o) { return x; } }");
    const v1 = await verdictOf(implementation(contract("f", ["unknown"], "unknown"), withStmt));
    expect(v1?.refused?.check).toBe("external-code");
    expect(v1?.refused?.reason).toContain("WithStatement#");
    // eval linked to a stored contract still runs text as code.
    const evalGraph = linkReferences(
      liftAtom('export function f(x: number) { return eval("x"); }'),
      (l) => (l.symbol === "eval" ? "spec-eval" : undefined),
    );
    const v2 = await verdictOf(
      implementation(contract("f", ["number"], "unknown"), evalGraph),
      storeOf("spec-eval", []),
    );
    expect(v2?.refused?.check).toBe("external-code");
    expect(v2?.refused?.reason).toContain("eval");
  });

  it("5 closure: an unlinked name, a link to an absent contract, an unknown base set", async () => {
    const free = liftAtom("export function f(x: number) { return helper(x) + 1; }");
    const spec = contract("f", ["number"], "number");
    const v1 = await verdictOf(implementation(spec, free));
    expect(v1?.refused?.check).toBe("closure");
    expect(v1?.refused?.reason).toContain("helper");
    const linked = linkReferences(free, (l) => (l.symbol === "helper" ? "spec-absent" : undefined));
    const v2 = await verdictOf(implementation(spec, linked));
    expect(v2?.refused?.check).toBe("closure");
    expect(v2?.refused?.reason).toContain("spec-absent");
    const v3 = await verdictOf(
      implementation(CLAMP_SPEC, CLAMP, [], { baseSet: { target: "jvm", version: 1 } }),
    );
    expect(v3?.refused?.check).toBe("closure");
    expect(v3?.refused?.reason).toContain("jvm@1");
  });

  it("5 closure: a module statement's `module` and `exports` are its own, with or without a record", async () => {
    // A package's root `module.exports = …` is stored apart from its module's atom, so no record
    // lists it; the emitter reads its `module` as the statement's own (#1812 follow-up).
    const statement = liftAtom("module.exports = (a) => a + 1;");
    const spec = { ...contract("simplify", [], "unknown"), inputs: [], outputs: [] } as SpecYak;
    const v = await verdictOf(implementation(spec, statement));
    expect(v?.refused).toBeUndefined();
    // A function that reads `module` is not a module statement: it is still a hole.
    const fn = liftAtom("export function f(): unknown { return module.id; }");
    const r = await verdictOf(implementation(contract("f", [], "unknown"), fn));
    expect(r?.refused?.check).toBe("closure");
    expect(r?.refused?.reason).toContain("module");
  });

  it("5 closure: a definition naming its module reads the names the module provides, and runs in it (#2306)", async () => {
    // A root's own graph, lifted from its typed source, is not its statement's graph, so no record
    // lists it: `function diffChars(…) { return exports.characterDiff.diff(…) }` in diff's CommonJS.
    const write = liftAtom("exports.k = 41;");
    const writeSpec = { ...contract("k", [], "unknown"), inputs: [], outputs: [] } as SpecYak;
    const statement = implementation(writeSpec, write);
    const fn = liftAtom("export function f(x: number): number { return exports.k + x; }");
    const fnSpec = contract("f", ["number"], "number");
    const record = {
      id: "pkg@1.0.0/lib/m.js",
      statements: [
        {
          specHash: statement.specHash,
          identity: statement.identity,
          kind: "statement" as const,
          declares: [],
          effect: "some" as const,
        },
      ],
    };
    const evidence = [{ inputs: [1], output: 42 }];
    // Alone, or naming no module: its `exports` is a hole.
    const alone = await checkSharedSubmission(
      [statement, implementation(fnSpec, fn, evidence)],
      emptyStore,
      { modules: [record] },
    );
    expect(alone.implementations[1]?.refused?.check).toBe("closure");
    expect(alone.implementations[1]?.refused?.reason).toContain("exports");
    // Naming its module, with the record: closed, and its evidence runs where `exports.k` is 41.
    const named = await checkSharedSubmission(
      [statement, implementation(fnSpec, fn, evidence, { module: record.id })],
      emptyStore,
      { modules: [record] },
    );
    expect(named.implementations[1]?.refused).toBeUndefined();
    expect(named.implementations[1]?.level).toBe("conforming");
    // A module named without its record in the submission provides nothing.
    const absent = await checkSharedSubmission(
      [statement, implementation(fnSpec, fn, evidence, { module: "pkg@1.0.0/lib/other.js" })],
      emptyStore,
      { modules: [record] },
    );
    expect(absent.implementations[1]?.refused?.check).toBe("closure");
    // Nor does a module provide a name it does not have.
    const other = liftAtom("export function g(x: number): number { return elsewhere + x; }");
    const unprovided = await checkSharedSubmission(
      [statement, implementation(fnSpec, other, [], { module: record.id })],
      emptyStore,
      { modules: [record] },
    );
    expect(unprovided.implementations[1]?.refused?.reason).toContain("elsewhere");
  });

  it("5 closure: a leaf function (`__yk*`, leaves.ts) is not a hole (#1652)", async () => {
    // A raised C atom calls the runtime's leaves by their reserved names; every target has them.
    const leaf = liftAtom(
      "export function mul32(x: number, y: number): number { return __ykI32Mul(x, y); }",
    );
    const v = await verdictOf(
      implementation(contract("mul32", ["number", "number"], "number"), leaf),
    );
    expect(v?.refused).toBeUndefined();
    expect(v?.level).toBe("claimed");
  });

  it("5 closure: a batch closes its own links, and a linked atom runs with its dependency", async () => {
    const helperSpec = contract("double", ["number"], "number");
    const helper = liftAtom("export function double(n: number): number { return n * 2; }");
    const user = linkReferences(
      liftAtom("export function f(x: number): number { return double(x) + 1; }"),
      (l) => (l.symbol === "double" ? specHash(helperSpec) : undefined),
    );
    const v = await checkSharedSubmission(
      [
        implementation(contract("f", ["number"], "number"), user, [{ inputs: [3], output: 7 }]),
        implementation(helperSpec, helper, [{ inputs: [4], output: 8 }]),
      ],
      emptyStore,
    );
    expect(v.accepted).toBe(true);
    expect(v.implementations.map((i) => i.level)).toEqual(["conforming", "conforming"]);
  });

  it("5 closure: a self-recursive atom linked to its own contract closes and runs (#1796)", async () => {
    const factSpec = contract("fact", ["number"], "number");
    const fact = linkReferences(
      liftAtom(
        "export function fact(n: number): number { if (n <= 1) { return 1; } return n * fact(n - 1); }",
      ),
      (l) => (l.symbol === "fact" ? specHash(factSpec) : undefined),
    );
    const v = await verdictOf(
      implementation(factSpec, fact, [
        { inputs: [5], output: 120 },
        { inputs: [1], output: 1 },
      ]),
    );
    expect(v?.refused).toBeUndefined();
    expect(v?.level).toBe("conforming");
    // Unlinked, its call of itself is a hole, as #1796 found.
    const unlinked = liftAtom(
      "export function fact(n: number): number { if (n <= 1) { return 1; } return n * fact(n - 1); }",
    );
    const r = await verdictOf(implementation(factSpec, unlinked));
    expect(r?.refused?.reason).toContain("fact");
  });

  it("6 capabilities: a capability or nondeterminism the contract does not declare", async () => {
    const env = liftAtom("export function f(k: string) { return process.env[k]; }");
    const pure = contract("f", ["string"], "unknown");
    const node = { baseSet: { target: NODE.target, version: NODE.version } };
    const v1 = await verdictOf(implementation(pure, env, [], node));
    expect(v1?.refused?.check).toBe("capabilities");
    expect(v1?.refused?.reason).toContain('"process"');
    // Declared, it is admitted.
    const declared = contract("f", ["string"], "unknown", ["process:env"]);
    expect((await verdictOf(implementation(declared, env, [], node)))?.refused).toBeUndefined();
    const random = liftAtom("export function f(n: number) { return Math.random() * n; }");
    const v2 = await verdictOf(implementation(contract("f", ["number"], "number"), random));
    expect(v2?.refused?.check).toBe("capabilities");
    expect(v2?.refused?.reason).toContain("Math.random");
  });

  it("7 types: a result of the wrong type", async () => {
    const v = await verdictOf(
      implementation(contract("clamp", ["number", "number", "number"], "string"), CLAMP),
    );
    expect(v?.refused?.check).toBe("types");
    expect(v?.refused?.reason).toContain("string");
  });

  it("8 conformance: evidence the graph does not compute", async () => {
    const v = await verdictOf(
      implementation(CLAMP_SPEC, CLAMP, [...CLAMP_VECTORS, { inputs: [42, 0, 10], output: 42 }]),
    );
    expect(v?.refused?.check).toBe("conformance");
    expect(v?.refused?.reason).toContain("[42,0,10]");
  });

  it("8 conformance: evidence in the C front end's encoding is replayed as the shave replays it (#1652)", async () => {
    // A raised function's vectors write integers in decimal: read as the graph's values, `"5"` is
    // not 5 (DEC-DUC-RECEIVE-EVIDENCE-ENCODING-001). They run over the C memory model instead,
    // with the function's C signature, as `yakcc shave` ran them.
    const spec = contract("inc32", ["number"], "number");
    const graph = liftAtom("export function f(x: number): number {\n  return (x + 1) | 0;\n}");
    const signature = { params: ["i32"], ret: "i32", method: false, spelled: "int (int)" };
    const c = (x: string, y: string): ConformanceVector =>
      ({ inputs: [x], output: y, encoding: "c", signature }) as unknown as ConformanceVector;
    const ok = await verdictOf(
      implementation(spec, graph, [c("5", "6"), c("-1", "0"), c("2147483647", "-2147483648")]),
    );
    expect(ok?.refused).toBeUndefined();
    expect(ok?.level).toBe("conforming");
    const wrong = await verdictOf(implementation(spec, graph, [c("5", "7")]));
    expect(wrong?.refused?.check).toBe("conformance");
    expect(wrong?.refused?.reason).toContain("does not reproduce its c evidence");
    // Without its signature the evidence cannot be replayed: a claim, not a refusal.
    const bare = await verdictOf(
      implementation(spec, graph, [{ inputs: ["5"], output: "6", encoding: "c" }]),
    );
    expect(bare?.level).toBe("claimed");
    expect(bare?.unchecked).toContain("no C signature");
  });

  it("8 conformance: a raised function reading its unit's static replays with the unit's record (#1652)", async () => {
    // DEC-DUC-C-UNIT-RECORD-001: the static's data is the unit's, carried by its `c-unit` record.
    const spec = contract("at", ["number"], "number");
    const graph = liftAtom(
      'export function f(i: number): number {\n  return __ykLoad32(__ykStatic("tbl") + i * 4);\n}',
    );
    const signature = { params: ["i32"], ret: "u32", method: false, spelled: "unsigned (int)" };
    const evidence = [
      { inputs: ["0"], output: "10", encoding: "c", signature },
      { inputs: ["2"], output: "30", encoding: "c", signature },
    ] as unknown as ConformanceVector[];
    const impl = implementation(spec, graph, evidence);
    const statics = staticsToJson(
      new Map([
        [
          "tbl",
          {
            size: 16,
            align: 4,
            init: [
              { offset: 0, kind: "i32", value: 10 },
              { offset: 4, kind: "i32", value: 20 },
              { offset: 8, kind: "i64", value: 30n },
            ],
          },
        ],
      ]),
    );
    const unit = {
      id: "c:tbl.c",
      kind: "c-unit" as const,
      statements: [
        {
          specHash: impl.specHash,
          identity: impl.identity,
          kind: "function" as const,
          declares: ["at"],
        },
      ],
      statics,
      initializers: [],
    };
    const without = await verdictOf(impl);
    expect(without?.level).toBe("claimed");
    expect(without?.unchecked).toContain("reads the static tbl");
    const withUnit = await verdictOf(impl, emptyStore, { modules: [unit] });
    expect(withUnit?.refused).toBeUndefined();
    expect(withUnit?.level).toBe("conforming");
  });

  it("8 conformance: a graph that does not finish is stopped", async () => {
    const spin = liftAtom(
      "export function f(n: number): number { while (n > 0) { n = n + 1; } return n; }",
    );
    const v = await verdictOf(
      implementation(contract("f", ["number"], "number"), spin, [{ inputs: [1], output: 0 }]),
      emptyStore,
      { vectorTimeoutMs: 100 },
    );
    expect(v?.refused?.check).toBe("conformance");
    expect(v?.refused?.reason).toContain("timed out");
  });

  it("9 corroboration: agreement with a stored implementation, and disagreement recorded", async () => {
    const spec = specHash(CLAMP_SPEC);
    const sameBehaviour = liftAtom(
      "export function clamp(x: number, lo: number, hi: number): number { return Math.min(Math.max(x, lo), hi); }",
    );
    const agreeing = storeOf(spec, [
      {
        identity: graphIdentity(sameBehaviour),
        graph: sameBehaviour,
        evidence: [{ inputs: [7, 8, 9], output: 8 }],
      },
    ]);
    const v1 = await verdictOf(implementation(CLAMP_SPEC, CLAMP, CLAMP_VECTORS), agreeing);
    expect(v1?.level).toBe("corroborated");
    expect(v1?.disagreements).toEqual([]);
    // Evidence chosen to pass: a "clamp" that ignores the upper bound passes its own vectors, and the
    // stored implementation's vectors show where it is wrong.
    const lowOnly = liftAtom(
      "export function clamp(x: number, lo: number, hi: number): number { return x < lo ? lo : x; }",
    );
    const stored = storeOf(spec, [
      { identity: graphIdentity(CLAMP), graph: CLAMP, evidence: CLAMP_VECTORS },
    ]);
    const v2 = await verdictOf(
      implementation(CLAMP_SPEC, lowOnly, [{ inputs: [5, 0, 10], output: 5 }]),
      stored,
    );
    expect(v2?.refused).toBeUndefined();
    expect(v2?.level).toBe("conforming");
    expect(v2?.disagreements).toContainEqual({
      with: graphIdentity(CLAMP),
      inputs: [42, 0, 10],
      ours: 42,
      theirs: 10,
    });
  });

  it("a batch is accepted only when every implementation in it is admitted", async () => {
    const v = await checkSharedSubmission(
      [
        implementation(CLAMP_SPEC, CLAMP, CLAMP_VECTORS),
        implementation(CLAMP_SPEC, CLAMP, [], { identity: "0".repeat(64) }),
      ],
      emptyStore,
    );
    expect(v.accepted).toBe(false);
    expect(v.implementations.map((i) => i.refused?.check)).toEqual([undefined, "integrity"]);
  });
});
