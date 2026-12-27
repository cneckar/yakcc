// SPDX-License-Identifier: Apache-2.0
// A root's declared types beside its contract (DEC-CONTRACT-DECLARATIONS-001): stored only once
// checked against the stored contract, kept on conflict, and outside every identity.
import type { EmbeddingProvider } from "@yakcc/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Registry } from "./index.js";
import { openRegistry } from "./storage.js";

const embeddings: EmbeddingProvider = {
  dimension: 384,
  modelId: "test/zero",
  embed: async () => new Float32Array(384),
};
const contract = (inputs: object[], outputs: object[]) =>
  new TextEncoder().encode(JSON.stringify({ inputs, outputs }));

let registry: Registry;
beforeEach(async () => {
  registry = await openRegistry(":memory:", { embeddings });
  await registry.storeDucImplementation({
    specHash: "spec-parse",
    graphIdentity: "graph-1",
    graphRoot: "root-1",
    formatVersion: 3,
    lifterVersion: 42,
    structure: new Uint8Array([1]),
    links: [],
    annotations: new Uint8Array([]),
    specCanonicalBytes: contract([{ type: "unknown" }, { type: "number" }], [{ type: "unknown" }]),
  });
});
afterEach(async () => {
  await registry.close();
});

const record = {
  signature: ["<N>(dag: DagRaw<N>, limit: number) => N[]"],
  declarations: "interface DagRaw<N> { nodes: N[] }",
  source: "dist/index.d.ts",
};

describe("declarations records (DEC-CONTRACT-DECLARATIONS-001)", () => {
  it("stores a record its contract admits, and serves it by the spec hash", async () => {
    expect(await registry.storeDucDeclarations("spec-parse", record)).toBeUndefined();
    expect(await registry.getDucDeclarations("spec-parse")).toEqual(record);
    expect(await registry.listDucDeclarations()).toEqual([{ specHash: "spec-parse", record }]);
  });

  it("refuses a record for a contract it does not hold, and one the check refuses", async () => {
    expect(await registry.storeDucDeclarations("spec-none", record)).toMatch(/no contract/);
    expect(
      await registry.storeDucDeclarations("spec-parse", {
        ...record,
        signature: ["<N>(dag: DagRaw<N>, limit: string) => N[]"],
      }),
    ).toMatch(/not the contract's/);
    expect(await registry.getDucDeclarations("spec-parse")).toBeNull();
  });

  it("keeps the first record stored", async () => {
    await registry.storeDucDeclarations("spec-parse", record);
    const other = { ...record, source: "other.d.ts" };
    expect(await registry.storeDucDeclarations("spec-parse", other)).toBeUndefined();
    expect((await registry.getDucDeclarations("spec-parse"))?.source).toBe("dist/index.d.ts");
  });
});
