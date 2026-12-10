// SPDX-License-Identifier: Apache-2.0
// Feeding the commons the root catalogs (DEC-COMMONS-FEED-CATALOGS-001): a global project's catalog,
// queued when a shave replaces it, sent to POST /v1/roots/submit; the commons adds, never replaces.
import { type EmbeddingProvider, type SpecYak, specHash } from "@yakcc/contracts";
import { ECMASCRIPT, byMeaning, contractSignature, liftAtom, packGraph } from "@yakcc/duc";
import { type Registry, type RootNameRow, openRegistry } from "@yakcc/registry";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { receiveDucSubmission } from "./duc-receive.js";
import type { SharedImplementation } from "./duc-submission.js";
import { pushRoots } from "./roots-push.js";
import { type ServeHandle, parseRootsSubmission, serveRegistry } from "./serve.js";

const embeddings: EmbeddingProvider = {
  dimension: 384,
  modelId: "test/zero",
  embed: async () => new Float32Array(384),
};

const INC = {
  name: "inc",
  inputs: [{ name: "a0", type: "number" }],
  outputs: [{ name: "result", type: "number" }],
  preconditions: [],
  postconditions: [],
  invariants: [],
  effects: [],
  level: "L0",
} as unknown as SpecYak;
const packed = packGraph(
  byMeaning(
    liftAtom("export function inc(x: number): number { return x + 1; }"),
    contractSignature(INC),
  ),
);
const inc: SharedImplementation = {
  spec: INC,
  specHash: specHash(INC),
  formatVersion: packed.formatVersion,
  structure: packed.structure,
  identity: packed.identity,
  root: packed.root,
  lifterVersion: packed.lifterVersion,
  links: packed.links,
  evidence: [{ inputs: [1], output: 2 }],
  baseSet: { target: ECMASCRIPT.target, version: ECMASCRIPT.version },
};

const entry = (id: string, graphRoot: string | null, name = id): RootNameRow => ({
  pkg: "demo",
  id,
  name,
  file: id.split("#")[0] ?? "",
  exported: true,
  graphRoot,
  closureSize: 1,
  closureChars: 10,
  version: 1,
  record: JSON.stringify({ closureKeys: [id] }),
  rendered: name,
  source: `function ${name}() {}`,
});

let commons: Registry;
let served: ServeHandle;
beforeEach(async () => {
  commons = await openRegistry(":memory:", { embeddings });
  served = await serveRegistry(commons);
  expect((await receiveDucSubmission(commons, [inc])).accepted).toBe(true);
});
afterEach(async () => {
  await served.close();
  await commons.close();
});

describe("pushRoots (DEC-COMMONS-FEED-CATALOGS-001)", () => {
  it("a global project's catalog reaches the commons once; a graph it does not hold is not named", async () => {
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      await project.replaceRootNames("demo", [
        entry("index.js#inc", inc.root),
        entry("index.js#gone", "f".repeat(64)),
      ]);
      expect(await project.listUnsubmittedRootCatalogs?.()).toEqual(["demo"]);
      const report = await pushRoots(project, served.url);
      expect(report).toMatchObject({ packages: 1, sent: 1, added: 2, kept: 0, unlinked: 1 });
      const held = new Map((await commons.listRootNames("demo")).map((r) => [r.id, r.graphRoot]));
      expect(held).toEqual(
        new Map([
          ["index.js#inc", inc.root],
          ["index.js#gone", null],
        ]),
      );
      // Nothing is left queued; a re-shave queues it again, and what the commons holds is kept.
      expect(await project.listUnsubmittedRootCatalogs?.()).toEqual([]);
      expect(await pushRoots(project, served.url)).toMatchObject({ packages: 0, sent: 0 });
      await project.replaceRootNames("demo", [
        entry("index.js#inc", inc.root, "renamed"),
        entry("index.js#added", null),
      ]);
      expect(await pushRoots(project, served.url)).toMatchObject({ sent: 1, added: 1, kept: 1 });
      const names = new Map((await commons.listRootNames("demo")).map((r) => [r.id, r.name]));
      expect(names.get("index.js#inc")).toBe("index.js#inc");
      expect(names.has("index.js#added")).toBe(true);
    } finally {
      await project.close();
    }
  });

  it("a project that sends nothing queues no catalog", async () => {
    const project = await openRegistry(":memory:", { embeddings });
    try {
      await project.replaceRootNames("demo", [entry("index.js#inc", inc.root)]);
      expect(await project.listUnsubmittedRootCatalogs?.()).toEqual([]);
    } finally {
      await project.close();
    }
  });

  it("a commons without the route leaves the catalog queued", async () => {
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      await project.replaceRootNames("demo", [entry("index.js#inc", inc.root)]);
      const old: typeof fetch = async () => new Response('{"error":"not_found"}', { status: 404 });
      const report = await pushRoots(project, served.url, { fetchImpl: old });
      expect(report).toMatchObject({ packages: 1, sent: 0, failed: 1 });
      expect(report.error).toMatch(/404/);
      expect(await project.listUnsubmittedRootCatalogs?.()).toEqual(["demo"]);
    } finally {
      await project.close();
    }
  });

  it("a malformed submission is a 400 with the reason, and stores nothing", async () => {
    const post = (body: unknown) =>
      fetch(`${served.url}/v1/roots/submit`, { method: "POST", body: JSON.stringify(body) });
    const good = { ...entry("a.js#f", null) };
    for (const [body, why] of [
      [{ roots: [] }, /pkg/],
      [{ pkg: "demo", roots: [{ ...good, exported: "yes" }] }, /exported/],
      [{ pkg: "demo", roots: [{ ...good, graphRoot: "nope" }] }, /graphRoot/],
      [{ pkg: "demo", roots: [{ ...good, pkg: "other" }] }, /pkg is not demo/],
      [{ pkg: "demo", roots: [{ ...good, record: "{" }] }, /record/],
    ] as const) {
      const res = await post(body);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { reason: string }).reason).toMatch(why);
    }
    expect(await commons.listRootNames("demo")).toEqual([]);
    expect((await fetch(`${served.url}/v1/roots/submit`)).status).toBe(405);
    expect(parseRootsSubmission({ pkg: "demo", roots: [good] }).rows).toHaveLength(1);
  });
});
