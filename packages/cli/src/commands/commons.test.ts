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
import { commons } from "./commons.js";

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
