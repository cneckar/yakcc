// SPDX-License-Identifier: Apache-2.0
// Feeding the commons (DEC-COMMONS-FEED-GRAPHS-001): what a global project queued, sent to the
// commons' POST /v1/duc/submit in link order, each one's answer recorded.
import { type EmbeddingProvider, type SpecYak, specHash } from "@yakcc/contracts";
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
import { pushDuc } from "./duc-push.js";
import { ducRowOf, moduleRootOf } from "./duc-receive.js";
import type { ModuleRecord, SharedImplementation } from "./duc-submission.js";
import { type ServeHandle, serveRegistry } from "./serve.js";

const embeddings: EmbeddingProvider = {
  dimension: 384,
  modelId: "test/zero",
  embed: async () => new Float32Array(384),
};

const contract = (name: string): SpecYak =>
  ({
    name,
    inputs: [{ name: "a0", type: "number" }],
    outputs: [{ name: "result", type: "number" }],
    preconditions: [],
    postconditions: [],
    invariants: [],
    effects: [],
    level: "L0",
  }) as unknown as SpecYak;

function implementation(spec: SpecYak, graph: DucGraph): SharedImplementation {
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
    evidence: [{ inputs: [1], output: spec.name === "inc" ? 2 : 3 }],
    baseSet: { target: ECMASCRIPT.target, version: ECMASCRIPT.version },
  };
}

const INC = contract("inc");
const TWICE = contract("twice");
const inc = implementation(
  INC,
  liftAtom("export function inc(x: number): number { return x + 1; }"),
);
const twice = implementation(
  TWICE,
  linkReferences(
    liftAtom("export function twice(x: number): number { return inc(inc(x)); }"),
    (l) => (l.symbol === "inc" ? specHash(INC) : undefined),
  ),
);

let commons: Registry;
let served: ServeHandle;
beforeEach(async () => {
  commons = await openRegistry(":memory:", { embeddings });
  served = await serveRegistry(commons);
});
afterEach(async () => {
  await served.close();
  await commons.close();
});

describe("pushDuc (DEC-COMMONS-FEED-GRAPHS-001)", () => {
  it("a global project's graphs and module records reach the commons, linked-to first", async () => {
    // A registry that sends (a global project's) queues each new graph and record it stores.
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      // `twice` is stored first; it links to `inc`, so it can only be received with or after it.
      await project.storeDucImplementation(ducRowOf(twice, "conforming"));
      await project.storeDucImplementation(ducRowOf(inc, "conforming"));
      const record: ModuleRecord = {
        id: "pkg/inc.js",
        statements: [
          { specHash: inc.specHash, identity: inc.identity, kind: "function", declares: ["inc"] },
        ],
      } as ModuleRecord;
      await project.storeDucModule({
        moduleRoot: moduleRootOf(record),
        record: JSON.stringify(record),
      });
      expect(await project.listUnsubmittedDucImplementations?.(10)).toHaveLength(2);

      const report = await pushDuc(project, served.url);
      expect(report).toMatchObject({
        queued: 2,
        accepted: 2,
        refused: [],
        modules: 1,
        failedBatches: 0,
      });
      expect(await commons.listDucImplementations(specHash(TWICE))).toEqual([twice.root]);
      expect(await commons.listDucImplementations(specHash(INC))).toEqual([inc.root]);
      expect(await commons.getDucModule(moduleRootOf(record))).not.toBeNull();
      // Nothing is left queued, and a second push sends nothing.
      expect(await project.listUnsubmittedDucImplementations?.(10)).toEqual([]);
      expect(await pushDuc(project, served.url)).toMatchObject({ queued: 0, accepted: 0 });
    } finally {
      await project.close();
    }
  });

  it("what the commons refuses is recorded and not sent again", async () => {
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      // `twice` alone: the contract it links to is neither in the commons nor sent with it.
      await project.storeDucImplementation(ducRowOf(twice, "conforming"));
      const report = await pushDuc(project, served.url);
      expect(report.accepted).toBe(0);
      expect(report.refused).toEqual([
        expect.objectContaining({ specHash: specHash(TWICE), check: "closure" }),
      ]);
      expect(await project.listUnsubmittedDucImplementations?.(10)).toEqual([]);
      expect(await pushDuc(project, served.url)).toMatchObject({ queued: 0 });
    } finally {
      await project.close();
    }
  });

  it("a fragment `federation serve` would not offer is not sent", async () => {
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      // Block-backed and not closed by its links: a fragment of a function body.
      const fragment = implementation(
        contract("fragment"),
        liftAtom("export function g(x: number): number { return x + outerValue; }"),
      );
      await project.storeDucImplementation({
        ...ducRowOf(fragment, "claimed"),
        blockMerkleRoot: "b".repeat(64),
      });
      expect(await pushDuc(project, served.url)).toMatchObject({
        queued: 1,
        notOffered: 1,
        accepted: 0,
        refused: [],
      });
      expect(await project.listUnsubmittedDucImplementations?.(10)).toEqual([]);
      expect(await commons.listDucImplementations(fragment.specHash)).toEqual([]);
    } finally {
      await project.close();
    }
  });

  it("a project that sends nothing queues nothing", async () => {
    const project = await openRegistry(":memory:", { embeddings });
    try {
      await project.storeDucImplementation(ducRowOf(inc, "conforming"));
      expect(await pushDuc(project, served.url)).toMatchObject({ queued: 0, accepted: 0 });
      expect(await commons.listDucImplementations(specHash(INC))).toEqual([]);
    } finally {
      await project.close();
    }
  });
});
