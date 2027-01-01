// SPDX-License-Identifier: Apache-2.0
import { brotliDecompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { EMIT_CASES } from "./__fixtures__/emit-cases.js";
import { graphIdentity } from "./canonical.js";
import { linkReferences } from "./closure.js";
import { liftAtom } from "./lift.js";
import { GRAPH_FORMAT_VERSION, packGraph, packGraphAsync, unpackGraph } from "./store.js";

describe("the stored form of a graph (#1279)", () => {
  it("packs and unpacks every emitter source with its identity unchanged", () => {
    for (const tc of EMIT_CASES) {
      const g = liftAtom(tc.source);
      const packed = packGraph(g);
      expect(packed.identity).toBe(graphIdentity(g));
      expect(graphIdentity(unpackGraph(packed))).toBe(packed.identity);
    }
  });

  it("the structure holds no origin text and no link", () => {
    const g = liftAtom("export function f(secretName: number) { return helper(secretName); }");
    const linked = linkReferences(g, (d) => (d.symbol === "helper" ? "spec-of-helper" : undefined));
    const packed = packGraph(linked);
    const bare = unpackGraph({ ...packed, links: [], annotations: undefined });
    expect(JSON.stringify(bare)).not.toContain("secretName");
    expect(JSON.stringify(bare)).not.toContain("spec-of-helper");
    // The same structure, linked or not, is the same stored bytes.
    expect(Buffer.from(packPlain(g)).equals(Buffer.from(packed.structure))).toBe(true);
  });

  it("a value's source name comes back in its origin, and the structure stays without it (#2471)", () => {
    const g = liftAtom("export function f(secretName: number): number { return secretName + 1; }");
    const named = g.nodes.find((n) => n.kind === "param-source")?.origin?.name;
    expect(named).toBe("secretName");
    const packed = packGraph(g);
    expect(unpackGraph(packed).nodes.find((n) => n.kind === "param-source")?.origin?.name).toBe(
      "secretName",
    );
    const bare = unpackGraph({ ...packed, annotations: undefined });
    expect(JSON.stringify(bare)).not.toContain("secretName");
  });

  it("links and annotations come back when given", () => {
    const g = liftAtom("export function f(secretName: number) { return helper(secretName); }");
    const linked = linkReferences(g, (d) => (d.symbol === "helper" ? "spec-of-helper" : undefined));
    const packed = packGraph(linked);
    expect(packed.links).toEqual([
      { reason: "free-identifier", symbol: "helper", spec: "spec-of-helper" },
    ]);
    const back = unpackGraph(packed);
    expect(back.nodes.find((n) => n.diamond?.symbol === "helper")?.diamond?.spec).toBe(
      "spec-of-helper",
    );
    expect(JSON.stringify(back)).toContain("secretName");
  });

  it("closures keep their structure, links and annotations", () => {
    const g = liftAtom(
      "export function f(k: number) { const add = (yy: number) => helper(yy) + k; return add(1); }",
    );
    const linked = linkReferences(g, (d) => (d.symbol === "helper" ? "h" : undefined));
    const back = unpackGraph(packGraph(linked));
    expect(graphIdentity(back)).toBe(graphIdentity(g));
    // `helper` is a capture of the closure, so its reference, and its link, are the enclosing graph's.
    expect(back.nodes.find((n) => n.diamond?.symbol === "helper")?.diamond?.spec).toBe("h");
    const closure = back.nodes.find((n) => n.closure !== undefined)?.closure;
    expect(JSON.stringify(closure)).toContain("yy");
  });

  it("a structure is decoded once and shared, frozen: what one read puts back is not in the next", () => {
    const g = liftAtom("export function f(n: number) { return helper(n) + 1; }");
    const packed = packGraph(linkReferences(g, (d) => (d.symbol === "helper" ? "h" : undefined)));
    const linked = unpackGraph(packed);
    const bare = unpackGraph({ ...packed, links: [], annotations: undefined });
    expect(linked.nodes.find((n) => n.diamond?.symbol === "helper")?.diamond?.spec).toBe("h");
    expect(bare.nodes.find((n) => n.diamond?.symbol === "helper")?.diamond?.spec).toBeUndefined();
    expect(unpackGraph(packed)).toEqual(linked);
    const plain = bare.nodes.find((n) => n.diamond === undefined);
    expect(plain).toBeDefined();
    expect(Object.isFrozen(plain)).toBe(true);
    expect(graphIdentity(bare)).toBe(packed.identity);
  });

  it("a graph stored at versions 3 to 8 is read, under its stored version (#1760, #1953, #1825, #2006, format 8, #2896)", () => {
    const packed = packGraph(liftAtom("export function f(x: number) { return x; }"));
    expect(GRAPH_FORMAT_VERSION).toBe(9);
    for (const formatVersion of [3, 4, 5, 6, 7, 8]) {
      const back = unpackGraph({ ...packed, formatVersion });
      expect(graphIdentity(back)).toBe(packed.identity);
    }
  });

  it("a format it does not read is refused", () => {
    const packed = packGraph(liftAtom("export function f(x: number) { return x; }"));
    expect(() => unpackGraph({ ...packed, formatVersion: GRAPH_FORMAT_VERSION + 1 })).toThrow(
      /format/,
    );
  });
});

function packPlain(g: ReturnType<typeof liftAtom>): Uint8Array {
  return packGraph(g).structure;
}

describe("packing a canonical graph without canonicalizing it again (#1652)", () => {
  // A graph `canonicalizeGraph` made, linked or given a mode, is packed as it is: the same root,
  // identity and bytes as the same graph given as a plain copy, which is canonicalized first.
  it("packs a linked lifted graph as its plain copy is packed", () => {
    for (const c of EMIT_CASES) {
      const lifted = liftAtom(c.source);
      const linked = linkReferences(lifted, (label) =>
        label.reason === "free-identifier" ? `spec-${label.symbol}` : undefined,
      );
      const plain = JSON.parse(JSON.stringify(linked));
      const a = packGraph(linked);
      const b = packGraph(plain);
      expect(a.root).toBe(b.root);
      expect(a.identity).toBe(b.identity);
      expect(Buffer.from(a.structure).equals(Buffer.from(b.structure))).toBe(true);
      expect(a.links).toEqual(b.links);
    }
  });
});

describe("packing on the thread pool (#1652)", () => {
  it("gives every emitter source's packed graph byte for byte, links and annotations included", async () => {
    for (const tc of EMIT_CASES) {
      const g = linkReferences(liftAtom(tc.source), (label) =>
        label.reason === "free-identifier" ? "f".repeat(64) : undefined,
      );
      const a = packGraph(g);
      const b = await packGraphAsync(g);
      const { structure: sa, annotations: na, ...ra } = a;
      const { structure: sb, annotations: nb, ...rb } = b;
      expect(rb).toEqual(ra);
      expect(Buffer.from(sb).equals(Buffer.from(sa))).toBe(true);
      expect(nb === undefined).toBe(na === undefined);
      if (na !== undefined && nb !== undefined)
        expect(Buffer.from(nb).equals(Buffer.from(na))).toBe(true);
    }
  });
});

describe("a structure over 4 MiB (#1652)", () => {
  it("is compressed and keeps its identity, its root and its graph", async () => {
    // About 225 bytes of structure a statement: 20,000 statements are over 4 MiB.
    const body = Array.from({ length: 20_000 }, (_, i) => `  x = (x * 31 + ${i}) % 1000003;`);
    const g = liftAtom(
      `export function big(x: number): number {\n${body.join("\n")}\n  return x;\n}`,
    );
    const a = packGraph(g);
    expect(brotliDecompressSync(a.structure).length).toBeGreaterThan(4 * 1024 * 1024);
    expect(a.identity).toBe(graphIdentity(g));
    const b = await packGraphAsync(g);
    expect(b.root).toBe(a.root);
    expect(Buffer.from(b.structure).equals(Buffer.from(a.structure))).toBe(true);
    const back = unpackGraph(a);
    expect(graphIdentity(back)).toBe(a.identity);
    expect(packGraph(back).root).toBe(a.root);
  }, 300_000);
});
