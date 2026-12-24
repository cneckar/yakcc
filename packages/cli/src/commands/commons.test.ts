// SPDX-License-Identifier: Apache-2.0
//
// `yakcc commons status` and `yakcc commons flush` (#1661, DEC-CLI-NETWORK-MODES-001).

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CanonicalAstHash,
  type SpecHash,
  type SpecYak,
  blockMerkleRoot,
  canonicalize,
  specHash,
  validateProofManifestL0,
} from "@yakcc/contracts";
import { type BlockTripletRow, openRegistry } from "@yakcc/registry";
import { describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { commons, feedLine, refusalLines } from "./commons.js";

const EMBEDDINGS = {
  dimension: 384,
  modelId: "test-stub",
  async embed(): Promise<Float32Array> {
    return new Float32Array(384);
  },
};
const SPEC: SpecYak = {
  name: "queued",
  inputs: [],
  outputs: [{ name: "r", type: "number" }],
  preconditions: [],
  postconditions: [],
  invariants: [],
  effects: [],
  level: "L0",
};
const MANIFEST = '{"artifacts":[{"kind":"property_tests","path":"tests.fast-check.ts"}]}';

function row(n: number): BlockTripletRow {
  const implSource = `export function f(): number { return ${n}; }`;
  const artifacts = new Map([["tests.fast-check.ts", new TextEncoder().encode("// t")]]);
  return {
    blockMerkleRoot: blockMerkleRoot({
      spec: SPEC,
      implSource,
      manifest: validateProofManifestL0(JSON.parse(MANIFEST)),
      artifacts,
    }),
    specHash: specHash(SPEC) as SpecHash,
    specCanonicalBytes: canonicalize(SPEC as unknown as Parameters<typeof canonicalize>[0]),
    implSource,
    proofManifestJson: MANIFEST,
    level: "L0",
    createdAt: 1_714_000_000_000 + n,
    canonicalAstHash: String(n).repeat(64).slice(0, 64) as CanonicalAstHash,
    parentBlockRoot: null,
    artifacts,
  };
}

/** A project in `mode` with three atoms: one never offered, two queued. */
async function project(mode: string): Promise<{ dir: string; registry: string }> {
  const dir = mkdtempSync(join(tmpdir(), "yakcc-commons-cmd-"));
  writeFileSync(join(dir, ".yakccrc.json"), JSON.stringify({ version: 1, mode }));
  const registry = join(dir, "registry.sqlite");
  const r = await openRegistry(registry, { embeddings: EMBEDDINGS });
  for (const n of [1, 2, 3]) await r.storeBlock(row(n));
  for (const n of [2, 3]) await r.markBlockSubmitted(row(n).blockMerkleRoot, 0);
  await r.close();
  return { dir, registry };
}

const queued = async (registry: string): Promise<number> => {
  const r = await openRegistry(registry, { embeddings: EMBEDDINGS });
  try {
    return (await r.listUnsubmittedBlocks(10, "queued")).length;
  } finally {
    await r.close();
  }
};

describe("yakcc commons", () => {
  it("status shows the mode and counts only queued atoms", async () => {
    const { dir, registry } = await project("global");
    const logger = new CollectingLogger();
    expect(await commons(["status", "--registry", registry], logger, { projectDir: dir })).toBe(0);
    const out = logger.logLines.join("\n");
    expect(out).toContain("Mode: global.");
    expect(out).toContain("Queued, not confirmed sent: 2 atoms.");
    expect(out).toContain("yakcc commons flush");
  });

  it("flush sends the queued atoms, and not one that was never offered", async () => {
    const { dir, registry } = await project("global");
    const sent: string[] = [];
    const fetchImpl: typeof fetch = async (url, init) => {
      sent.push(`${String(url)} ${JSON.parse(String(init?.body)).blockMerkleRoot}`);
      return new Response("{}", { status: 200 });
    };
    const logger = new CollectingLogger();
    expect(
      await commons(["flush", "--registry", registry], logger, { projectDir: dir, fetchImpl }),
    ).toBe(0);
    expect(sent.map((s) => s.split(" ")[1]).sort()).toEqual(
      [row(2).blockMerkleRoot, row(3).blockMerkleRoot].sort(),
    );
    expect(sent[0]).toContain("/v1/blocks/submit");
    expect(await queued(registry)).toBe(0);
  });

  it("flush stops at a failure, says so, and keeps the rest queued", async () => {
    const { dir, registry } = await project("global");
    const fetchImpl: typeof fetch = async () => new Response("no", { status: 503 });
    const logger = new CollectingLogger();
    expect(
      await commons(["flush", "--registry", registry], logger, { projectDir: dir, fetchImpl }),
    ).toBe(1);
    expect(logger.errLines.join("\n")).toContain("503");
    expect(await queued(registry)).toBe(2);
  });

  it("an atom the commons refuses as too large stays queued; the others are still sent", async () => {
    const { dir, registry } = await project("global");
    const big = row(2).blockMerkleRoot;
    const sent: string[] = [];
    const fetchImpl: typeof fetch = async (_url, init) => {
      const root = JSON.parse(String(init?.body)).blockMerkleRoot;
      if (root === big) return new Response("too large", { status: 413 });
      sent.push(root);
      return new Response("{}", { status: 200 });
    };
    const logger = new CollectingLogger();
    expect(
      await commons(["flush", "--registry", registry], logger, { projectDir: dir, fetchImpl }),
    ).toBe(1);
    expect(sent).toEqual([row(3).blockMerkleRoot]);
    expect(logger.logLines.join("\n")).toContain(`not sent ${big.slice(0, 12)}`);
    expect(await queued(registry)).toBe(1);
  });

  it("flush sends nothing from a local project", async () => {
    const { dir, registry } = await project("local");
    let called = 0;
    const fetchImpl: typeof fetch = async () => {
      called++;
      return new Response("{}", { status: 200 });
    };
    const logger = new CollectingLogger();
    expect(
      await commons(["flush", "--registry", registry], logger, { projectDir: dir, fetchImpl }),
    ).toBe(1);
    expect(called).toBe(0);
    expect(logger.errLines.join("\n")).toContain("local mode");
    expect(await queued(registry)).toBe(2);
  });
});

describe("yakcc commons flush --sent-from (#1886)", () => {
  const graph = (n: number) => ({
    specHash: `spec-${n}`,
    specCanonicalBytes: new TextEncoder().encode(`{"name":"g${n}"}`),
    graphIdentity: `graph-${n}`,
    graphRoot: `root-${n}`,
    formatVersion: 4,
    lifterVersion: 75,
    structure: new Uint8Array([n]),
    links: [],
    signature: "ops",
  });

  it("a graph an earlier registry saw accepted is marked so; a refused one is offered again", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-sent-from-"));
    // Last night's registry: the commons accepted graph 1 and refused graph 2.
    const before = join(dir, "before.sqlite");
    const old = await openRegistry(before, { embeddings: EMBEDDINGS, commonsSubmit: () => {} });
    for (const n of [1, 2]) await old.storeDucImplementation(graph(n));
    await old.markDucImplementationSubmitted?.("spec-1", "root-1", 1_765_000_000_000);
    await old.markDucImplementationSubmitted?.("spec-2", "root-2", -1);
    await old.close();
    // Tonight's, made from empty: all three queued.
    const now = join(dir, "now.sqlite");
    const fresh = await openRegistry(now, { embeddings: EMBEDDINGS, commonsSubmit: () => {} });
    for (const n of [1, 2, 3]) await fresh.storeDucImplementation(graph(n));
    const { markAnsweredFrom } = await import("./commons.js");
    expect(await markAnsweredFrom(fresh, before)).toEqual({ implementations: 1, modules: 0 });
    // Graph 2's refusal is not copied (the commons may hold what it lacked then); graph 3 was never
    // answered. Both stay queued.
    expect(
      ((await fresh.listUnsubmittedDucImplementations?.(10, "queued")) ?? []).map(
        (q) => q.graphRoot,
      ),
    ).toEqual(["root-2", "root-3"]);
    await fresh.close();
  });

  it("status says how many graphs the commons refused, which are not offered again (#2306)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-refused-"));
    const path = join(dir, "registry.sqlite");
    const reg = await openRegistry(path, { embeddings: EMBEDDINGS, commonsSubmit: () => {} });
    for (const n of [1, 2, 3]) await reg.storeDucImplementation(graph(n));
    await reg.markDucImplementationSubmitted?.("spec-1", "root-1", -1);
    await reg.markDucImplementationSubmitted?.("spec-2", "root-2", -1);
    await reg.close();
    const logger = new CollectingLogger();
    expect(await commons(["status", "--registry", path], logger, { projectDir: dir })).toBe(0);
    const out = logger.logLines.join("\n");
    expect(out).toContain("Refused by the commons, not offered again: 2 graph implementations");
    expect(out).toContain("1 graph implementations");
  });

  it("an earlier registry that cannot be opened marks nothing and says why", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-sent-from-"));
    const fresh = await openRegistry(join(dir, "now.sqlite"), { embeddings: EMBEDDINGS });
    const { markAnsweredFrom } = await import("./commons.js");
    expect(await markAnsweredFrom(fresh, join(dir, "missing.sqlite"))).toMatch(/cannot open/);
    await fresh.close();
  });
});

describe("refusalLines (#2306, 12-23 11:40)", () => {
  const h = (c: string) => c.repeat(64);
  it("prints every refusal and every waiting graph, then the contracts they wait on", () => {
    const refused = Array.from({ length: 31 }, (_, n) => ({
      specHash: n === 0 ? h("a") : `${String(n).padStart(2, "0")}${h("e").slice(2)}`,
      root: h("f"),
      check: "closure",
      reason: "the graph is not closed (unlinked or not on the target: require)",
    }));
    const waiting = [
      {
        specHash: h("1"),
        root: h("2"),
        reason: `the graph is not closed (links to contracts absent: ${h("a")})`,
      },
      {
        specHash: h("3"),
        root: h("4"),
        reason: `the graph is not closed (links to contracts absent: ${h("a")})`,
      },
      {
        specHash: h("5"),
        root: h("6"),
        reason: `the graph is not closed (links to contracts absent: ${h("b")})`,
      },
    ];
    const lines = refusalLines({ refused, waiting });
    expect(lines.filter((l) => l.startsWith("  refused "))).toHaveLength(31);
    expect(lines.filter((l) => l.startsWith("  waiting "))).toHaveLength(3);
    expect(lines.some((l) => l.includes("more refused") || l.includes("more waiting"))).toBe(false);
    expect(lines.at(-1)).toBe(
      `  the waiting need 2 contracts: ${h("a").slice(0, 12)} (2, its graph refused here), ${h("b").slice(0, 12)} (1)`,
    );
  });

  it("prints nothing when nothing was refused or left waiting", () => {
    expect(refusalLines({ refused: [], waiting: [] })).toEqual([]);
  });
});

describe("feedLine (#2306)", () => {
  const base = {
    queued: 10,
    accepted: 3,
    refused: [],
    waiting: [],
    modules: 0,
    notOffered: 0,
    held: 0,
  };

  it("says a time budget stopped the push, apart from batches the commons did not answer", () => {
    const line = feedLine(
      {
        ...base,
        failedBatches: 1,
        timeouts: 2,
        notStarted: 7,
        answered: { batches: 3, ms: 45_000 },
        waitedMs: 300_000,
        error: "/v1/duc/submit: 504",
      },
      "https://commons.example",
    );
    expect(line).toContain("; 1 batches not answered (/v1/duc/submit: 504), left queued");
    expect(line).toContain("; 7 batches not started (stopped at its time budget), left queued");
    expect(line).toContain("; 3 batches answered, 15.0 s each on average");
    expect(line).toContain("; 300 s spent on submissions not answered");
  });

  it("says graphs per batch, seconds per graph and the answer time by batch size (12-23 10:40)", () => {
    const line = feedLine(
      {
        ...base,
        failedBatches: 0,
        answered: {
          batches: 12,
          ms: 120_000,
          graphs: 60,
          bySize: { "1": { batches: 4, ms: 8_000 }, "5-16": { batches: 8, ms: 112_000 } },
        },
      },
      "https://commons.example",
    );
    expect(line).toContain(
      "; 12 batches answered, 10.0 s each on average (5.0 graphs per batch, 2.0 s per graph; answer time by graphs in the batch, 1: 4 × 2.0 s, 5-16: 8 × 14.0 s)",
    );
  });

  it("says how it learned what the commons holds (#1667 12-24)", () => {
    const at = "https://commons.example";
    const by = (heldFrom: Parameters<typeof feedLine>[0]["heldFrom"]) =>
      feedLine({ ...base, held: 7, failedBatches: 0, ...(heldFrom ? { heldFrom } : {}) }, at);
    expect(by({ path: "listing" })).toContain("; 7 it held already (by its listing);");
    expect(by({ path: "contracts", contracts: 726 })).toContain(
      "; 7 it held already (asked contract by contract, 726 contracts: it has no listing);",
    );
    expect(by({ path: "unread" })).toContain(
      "(not known: its listing could not be read, so all were offered)",
    );
    expect(by(undefined)).toContain("; 7 it held already;");
  });

  it("names none of them when nothing was left", () => {
    const line = feedLine({ ...base, failedBatches: 0 }, "https://commons.example");
    expect(line).not.toMatch(/not answered|not started|answered,|spent on/);
  });
});
