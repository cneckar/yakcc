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
import { definitionModule, readDefinitionModules } from "./definition-modules.js";
import { DucClientError, createDucClient } from "./duc-client.js";
import { pushDuc, smallestFirst } from "./duc-push.js";
import { ducRowOf, moduleRootOf, receiveDucSubmission } from "./duc-receive.js";
import {
  type ModuleRecord,
  type SharedImplementation,
  refusedForItsModuleNames,
  refusedForWhatTheStoreLacks,
} from "./duc-submission.js";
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

  it("a module's record goes with every batch that holds one of its statements (#2306)", async () => {
    // Two statements of one CommonJS module, each reading the module's `exports`: the receiver
    // provides `exports` only from the statement's record, so a statement sent in a batch without
    // it is refused at closure ("unlinked or not on the target: exports").
    const ONE = contract("one");
    const TWO = contract("two");
    const one = {
      ...implementation(
        ONE,
        liftAtom("export function one(x: number): number { return exports.k + x; }"),
      ),
      evidence: [],
    };
    const two = {
      ...implementation(
        TWO,
        liftAtom("export function two(x: number): number { return exports.k * x; }"),
      ),
      evidence: [],
    };
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      await project.storeDucImplementation(ducRowOf(one, "claimed"));
      await project.storeDucImplementation(ducRowOf(two, "claimed"));
      const record: ModuleRecord = {
        id: "pkg/m.js",
        statements: [
          { specHash: one.specHash, identity: one.identity, kind: "function", declares: ["one"] },
          { specHash: two.specHash, identity: two.identity, kind: "function", declares: ["two"] },
        ],
      } as ModuleRecord;
      await project.storeDucModule({
        moduleRoot: moduleRootOf(record),
        record: JSON.stringify(record),
      });
      const report = await pushDuc(project, served.url, { maxImplementations: 1 });
      expect(report.refused).toEqual([]);
      expect(report).toMatchObject({ queued: 2, accepted: 2, modules: 1 });
    } finally {
      await project.close();
    }
  });

  it("a root's own graph names its module from the catalog, and the record goes with it (#2306)", async () => {
    // The statement declaring `one` is in the record; the root's graph for `one`, lifted from its
    // typed source, is another graph, which no record lists. Its `exports` closes only with the
    // record, named from the catalog's file, even when the record was sent in an earlier push.
    const ONE = contract("one");
    const ROOT = contract("oneRoot");
    const one = {
      ...implementation(
        ONE,
        liftAtom("export function one(x: number): number { return exports.k + x; }"),
      ),
      evidence: [],
    };
    const root = {
      ...implementation(
        ROOT,
        liftAtom("export function one(x: number): number { return exports.k + x + 0; }"),
      ),
      evidence: [],
    };
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      await project.storeDucImplementation(ducRowOf(one, "claimed"));
      const record: ModuleRecord = {
        id: "pkg@1.0.0/lib/m.js",
        statements: [
          { specHash: one.specHash, identity: one.identity, kind: "function", declares: ["one"] },
        ],
      } as ModuleRecord;
      await project.storeDucModule({
        moduleRoot: moduleRootOf(record),
        record: JSON.stringify(record),
      });
      // Without the catalog's row, the root's graph is refused for its `exports`.
      const bare = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
      try {
        await bare.storeDucImplementation(ducRowOf(root, "claimed"));
        await bare.storeDucModule({
          moduleRoot: moduleRootOf(record),
          record: JSON.stringify(record),
        });
        const refused = await pushDuc(bare, served.url);
        expect(refused.refused.map((r) => r.reason).join(" ")).toContain("exports");
      } finally {
        await bare.close();
      }
      expect(await pushDuc(project, served.url)).toMatchObject({ accepted: 1, modules: 1 });
      // Later, the root's graph and its catalog row; the record is not queued any more.
      await project.storeDucImplementation(ducRowOf(root, "claimed"));
      const row = {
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
      };
      await project.replaceRootNames("pkg@1.0.0", [row]);
      const report = await pushDuc(project, served.url);
      expect(report.refused).toEqual([]);
      // Sent again with the root, the record is not counted again.
      expect(report).toMatchObject({ queued: 1, accepted: 1, modules: 0 });
    } finally {
      await project.close();
    }
  });

  it("a file function names the module whose statement has its graph (#2306)", async () => {
    // DEC-SHAVE-FILE-FUNCTIONS-001: a top-level function stored whole under its own contract is its
    // statement's graph, with no catalog row; its module is the one whose statement has that graph.
    const STATEMENT = contract("formatPatch#statement");
    const FILE_FN = contract("formatPatch");
    const graph = liftAtom("export function f(x: number): number { return exports.k + x; }");
    const statement = { ...implementation(STATEMENT, graph), evidence: [] };
    const fileFn = { ...implementation(FILE_FN, graph), evidence: [] };
    expect(fileFn.identity).toBe(statement.identity);
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      await project.storeDucImplementation(ducRowOf(statement, "claimed"));
      await project.storeDucImplementation(ducRowOf(fileFn, "claimed"));
      const record: ModuleRecord = {
        id: "diff@9.0.0/libcjs/patch/create.js",
        statements: [
          {
            specHash: statement.specHash,
            identity: statement.identity,
            kind: "function",
            declares: ["f"],
          },
        ],
      } as ModuleRecord;
      await project.storeDucModule({
        moduleRoot: moduleRootOf(record),
        record: JSON.stringify(record),
      });
      const report = await pushDuc(project, served.url, { maxImplementations: 1 });
      expect(report.refused).toEqual([]);
      expect(report).toMatchObject({ queued: 2, accepted: 2, modules: 1 });
    } finally {
      await project.close();
    }
  });

  it("a graph whose twin under another contract has the catalog row names that row's module (#2306)", async () => {
    // util's `formatValue` (util@0.10.4/util.js): its callee graph has a catalog row, and the same
    // graph is stored again under the contract its doc comment gives, with no row. The module's
    // statement is the whole file, so no statement has the graph either. Without the twin's row the
    // second goes naming no module and is refused for its `exports`.
    const CALLEE = contract("formatValue");
    const DOCUMENTED = contract("function-formatValue-ctx-valu");
    const STATEMENT = contract("util.js#statement");
    // The two copies link `inc` differently (one to its contract, one not), so their roots differ:
    // a root commits to its links, not to its contract.
    const source = "export function f(x: number): number { return exports.k + inc(x); }";
    const callee = {
      ...implementation(
        CALLEE,
        linkReferences(liftAtom(source), (l) => (l.symbol === "inc" ? specHash(INC) : undefined)),
      ),
      evidence: [],
    };
    const documented = { ...implementation(DOCUMENTED, liftAtom(source)), evidence: [] };
    expect(documented.identity).toBe(callee.identity);
    expect(documented.root).not.toBe(callee.root);
    const statement = {
      ...implementation(
        STATEMENT,
        liftAtom("export function file(x: number): number { return exports.k + x + 1; }"),
      ),
      evidence: [],
    };
    const record: ModuleRecord = {
      id: "util@0.10.4/util.js",
      statements: [
        {
          specHash: statement.specHash,
          identity: statement.identity,
          kind: "function",
          declares: ["f", "file", "inc"],
        },
      ],
    } as ModuleRecord;
    const catalogRow = {
      pkg: "util@0.10.4",
      id: "util.js#formatValue",
      name: "formatValue",
      file: "util.js",
      exported: false,
      graphRoot: callee.root,
      closureSize: 1,
      closureChars: 1,
      version: 1,
      record: "{}",
      rendered: "formatValue",
      source: "",
    };
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      for (const impl of [inc, statement, callee, documented])
        await project.storeDucImplementation(ducRowOf(impl, "claimed"));
      await project.storeDucModule({
        moduleRoot: moduleRootOf(record),
        record: JSON.stringify(record),
      });
      await project.replaceRootNames("util@0.10.4", [catalogRow]);
      const dm = await readDefinitionModules(project);
      expect(definitionModule(dm, callee)).toBe("util@0.10.4/util.js");
      expect(definitionModule(dm, documented)).toBe("util@0.10.4/util.js");
      // A statement's own graph still names none, and a graph with no twin and no row names none.
      expect(definitionModule(dm, statement)).toBeUndefined();
      const loner = {
        ...implementation(
          contract("loner"),
          liftAtom("export function g(x: number): number { return exports.j + x; }"),
        ),
        evidence: [],
      };
      expect(definitionModule(dm, loner)).toBeUndefined();
      const report = await pushDuc(project, served.url);
      expect(report.refused).toEqual([]);
      expect(report).toMatchObject({ queued: 4, accepted: 4, modules: 1 });
    } finally {
      await project.close();
    }
  });

  it("a shaved block that is its module's statement, reading only the module's names, is not a fragment (#2306)", async () => {
    // diff's `diffWordsWithSpace`: a block that is the whole function, `return exports.…`; its graph
    // is its module's statement's, under the block's contract. Its links do not close it
    // (DEC-SERVE-SHAREABLE-001), its module does: it goes, naming the module, and is accepted.
    const STATEMENT = contract("diffWordsWithSpace#statement");
    const BLOCK = contract("diffWordsWithSpace");
    const graph = liftAtom("export function f(x: number): number { return exports.k + x; }");
    const statement = { ...implementation(STATEMENT, graph), evidence: [] };
    const block = { ...implementation(BLOCK, graph), evidence: [] };
    // A block reading a name its module does not provide, and a real fragment no module has.
    const OTHER = contract("other#block");
    const other = {
      ...implementation(
        OTHER,
        liftAtom("export function g(x: number): number { return elsewhere + x; }"),
      ),
      evidence: [],
    };
    const FRAGMENT = contract("loop body");
    const fragment = {
      ...implementation(FRAGMENT, liftAtom("export function h(): number { return parts.length; }")),
      evidence: [],
    };
    // A block its module closes, but which links to the fragment: it would wait for a contract
    // that never comes, so it stays back too.
    const LINKER = contract("linker#block");
    const linkerGraph = linkReferences(
      liftAtom("export function q(x: number): number { return exports.k + h(); }"),
      (label) => (label.symbol === "h" ? fragment.specHash : undefined),
    );
    const linker = { ...implementation(LINKER, linkerGraph), evidence: [] };
    expect(linker.links.map((l) => l.spec)).toEqual([fragment.specHash]);
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      await project.storeDucImplementation(ducRowOf(statement, "claimed"));
      const blockRow = (impl: SharedImplementation) => ({
        ...ducRowOf(impl, "claimed"),
        blockRoot: `${impl.root.slice(0, 60)}b0`,
        blockMerkleRoot: `${impl.root.slice(0, 60)}b1`,
      });
      for (const impl of [block, other, fragment, linker])
        await project.storeDucImplementation(blockRow(impl));
      const record: ModuleRecord = {
        id: "diff@9.0.0/libcjs/diff/word.js",
        statements: [
          {
            specHash: statement.specHash,
            identity: statement.identity,
            kind: "function",
            declares: ["f"],
          },
          {
            specHash: other.specHash,
            identity: other.identity,
            kind: "function",
            declares: ["g"],
          },
          {
            specHash: linker.specHash,
            identity: linker.identity,
            kind: "function",
            declares: ["q"],
          },
        ],
      } as ModuleRecord;
      await project.storeDucModule({
        moduleRoot: moduleRootOf(record),
        record: JSON.stringify(record),
      });
      const report = await pushDuc(project, served.url);
      expect(report.refused).toEqual([]);
      expect(report).toMatchObject({ queued: 5, accepted: 2, notOffered: 3, modules: 1 });
      expect(await commons.listDucImplementations(linker.specHash)).toEqual([]);
      expect(await commons.listDucImplementations(block.specHash)).toEqual([block.root]);
      expect(await commons.listDucImplementations(other.specHash)).toEqual([]);
      expect(await commons.listDucImplementations(fragment.specHash)).toEqual([]);
    } finally {
      await project.close();
    }
  });

  it("a graph refused at closure only for its module's names is offered once more, then refused for good (#2306)", async () => {
    // No record lists this statement, so the commons cannot provide its `exports`.
    const LONE = contract("lone");
    const lone = {
      ...implementation(
        LONE,
        liftAtom("export function lone(x: number): number { return exports.k + x; }"),
      ),
      evidence: [],
    };
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      await project.storeDucImplementation(ducRowOf(lone, "claimed"));
      const first = await pushDuc(project, served.url);
      expect(first).toMatchObject({ queued: 1, accepted: 0 });
      expect(first.refused.map((r) => r.reason)).toEqual([
        "the graph is not closed (unlinked or not on the target: exports)",
      ]);
      expect(await project.listUnsubmittedDucImplementations?.(10, "retry")).toHaveLength(1);
      // The next push offers it again; refused again, it is not offered a third time.
      const second = await pushDuc(project, served.url);
      expect(second).toMatchObject({ queued: 1, accepted: 0 });
      expect(second.refused).toHaveLength(1);
      expect(await project.listUnsubmittedDucImplementations?.(10, "retry")).toEqual([]);
      expect(await pushDuc(project, served.url)).toMatchObject({ queued: 0 });
    } finally {
      await project.close();
    }
  });

  it("batches are cut at the commons' count limit as well as its size (2026-12-07: 512)", async () => {
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      await project.storeDucImplementation(ducRowOf(inc, "conforming"));
      await project.storeDucImplementation(ducRowOf(twice, "conforming"));
      const counts: number[] = [];
      const counting: typeof fetch = (input, init) => {
        counts.push(
          (JSON.parse(String(init?.body)) as { implementations: unknown[] }).implementations.length,
        );
        return fetch(input, init);
      };
      const report = await pushDuc(project, served.url, {
        fetchImpl: counting,
        maxImplementations: 1,
      });
      expect(report).toMatchObject({ queued: 2, accepted: 2, failedBatches: 0 });
      // `inc` first, then `twice`, which links to it: each alone, in link order.
      expect(counts).toEqual([1, 1]);
    } finally {
      await project.close();
    }
  });

  it("a busy commons is asked again; one that stays busy stops the push with the rest queued", async () => {
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      await project.storeDucImplementation(ducRowOf(inc, "conforming"));
      await project.storeDucImplementation(ducRowOf(twice, "conforming"));
      const waits: number[] = [];
      const wait = async (ms: number) => {
        waits.push(ms);
      };
      // Busy once, then it takes the batch.
      let busy = 1;
      const onceBusy: typeof fetch = (input, init) =>
        init?.method === "POST" && busy-- > 0
          ? Promise.resolve(new Response('{"error":"busy"}', { status: 429 }))
          : fetch(input, init);
      const ok = await pushDuc(project, served.url, {
        fetchImpl: onceBusy,
        maxImplementations: 1,
        wait,
      });
      expect(ok).toMatchObject({ accepted: 2, failedBatches: 0 });
      expect(waits).toHaveLength(1);

      // Always busy: asked a few times, then nothing more is sent and everything stays queued.
      await project.storeDucImplementation(
        ducRowOf(
          implementation(
            contract("dec"),
            liftAtom("export function dec(x: number): number { return x - 1; }"),
          ),
          "conforming",
        ),
      );
      let asked = 0;
      const alwaysBusy: typeof fetch = async (input, init) => {
        if (init?.method !== "POST") return fetch(input, init);
        asked++;
        return new Response('{"error":"busy"}', { status: 429 });
      };
      const stuck = await pushDuc(project, served.url, { fetchImpl: alwaysBusy, wait });
      expect(stuck).toMatchObject({ accepted: 0, failedBatches: 1 });
      expect(asked).toBe(5);
      expect(await project.listUnsubmittedDucImplementations?.(10)).toHaveLength(1);
    } finally {
      await project.close();
    }
  });

  it("what the commons lists as held is marked sent and not sent again (#1862)", async () => {
    await receiveDucSubmission(commons, [inc]);
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      await project.storeDucImplementation(ducRowOf(inc, "conforming"));
      await project.storeDucImplementation(ducRowOf(twice, "conforming"));
      const submitted: number[] = [];
      const counting: typeof fetch = (input, init) => {
        if (init?.method === "POST")
          submitted.push(
            (JSON.parse(String(init.body)) as { implementations: unknown[] }).implementations
              .length,
          );
        return fetch(input, init);
      };
      const report = await pushDuc(project, served.url, { fetchImpl: counting });
      expect(report).toMatchObject({ queued: 2, held: 1, accepted: 1, failedBatches: 0 });
      expect(report.heldFrom).toEqual({ path: "listing" });
      expect(submitted).toEqual([1]);
      expect(await project.listUnsubmittedDucImplementations?.(10)).toEqual([]);
    } finally {
      await project.close();
    }
  });

  it("a commons without the listing is asked contract by contract what it holds (#1667 12-24)", async () => {
    await receiveDucSubmission(commons, [inc]);
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      await project.storeDucImplementation(ducRowOf(inc, "conforming"));
      await project.storeDucImplementation(ducRowOf(twice, "conforming"));
      const submitted: number[] = [];
      const asked: string[] = [];
      // As the hosted commons: no `GET /v1/duc/impls`, but `/v1/duc/specs` and `/v1/duc/spec/<h>`.
      const noListing: typeof fetch = (input, init) => {
        const path = new URL(String(input)).pathname;
        if (init?.method === "POST")
          submitted.push(
            (JSON.parse(String(init.body)) as { implementations: unknown[] }).implementations
              .length,
          );
        else asked.push(path);
        if (path === "/v1/duc/impls")
          return Promise.resolve(new Response('{"error":"not_found"}', { status: 404 }));
        return fetch(input, init);
      };
      const report = await pushDuc(project, served.url, { fetchImpl: noListing });
      expect(report).toMatchObject({ queued: 2, held: 1, accepted: 1, failedBatches: 0 });
      expect(report.heldFrom).toEqual({ path: "contracts", contracts: 1 });
      expect(submitted).toEqual([1]);
      // Only the contracts queued here that the commons lists are walked: `inc`'s.
      expect(asked.filter((p) => p.startsWith("/v1/duc/spec/"))).toEqual([
        `/v1/duc/spec/${inc.specHash}`,
      ]);
      expect(await project.listUnsubmittedDucImplementations?.(10)).toEqual([]);
    } finally {
      await project.close();
    }
  });

  it("a batch the commons cannot answer stays queued with what links to it; the rest are sent", async () => {
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      // (The helper's evidence for a contract other than `inc` is 1 → 3.)
      const dec = implementation(
        contract("plusTwo"),
        liftAtom("export function plusTwo(x: number): number { return x + 2; }"),
      );
      for (const i of [inc, twice, dec])
        await project.storeDucImplementation(ducRowOf(i, "conforming"));
      // The commons times out on `inc` whenever it is sent.
      const stuckOnInc: typeof fetch = (input, init) =>
        init?.method === "POST" && String(init.body).includes(inc.root)
          ? Promise.resolve(new Response("timeout", { status: 524 }))
          : fetch(input, init);
      const report = await pushDuc(project, served.url, {
        fetchImpl: stuckOnInc,
        maxImplementations: 1,
        wait: async () => {},
      });
      // `twice` links to `inc`: held back, not sent to be refused. `dec` is sent.
      expect(report).toMatchObject({ accepted: 1, refused: [], failedBatches: 1 });
      expect(await commons.listDucImplementations(dec.specHash)).toEqual([dec.root]);
      const left = (await project.listUnsubmittedDucImplementations?.(10)) ?? [];
      expect(left.map((l) => l.graphRoot).sort()).toEqual([inc.root, twice.root].sort());
    } finally {
      await project.close();
    }
  });

  it("a batch the commons' proxy times out on is split, not sent again whole (2026-12-08)", async () => {
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      const plusTwo = implementation(
        contract("plusTwo"),
        liftAtom("export function plusTwo(x: number): number { return x + 2; }"),
      );
      for (const i of [inc, twice, plusTwo])
        await project.storeDucImplementation(ducRowOf(i, "conforming"));
      // The proxy gives up on any batch that carries `inc`.
      const sizes: number[] = [];
      const slowOnInc: typeof fetch = (input, init) => {
        if (init?.method !== "POST") return fetch(input, init);
        sizes.push(
          (JSON.parse(String(init.body)) as { implementations: unknown[] }).implementations.length,
        );
        return String(init.body).includes(inc.root)
          ? Promise.resolve(new Response("<html><title>504</title></html>", { status: 504 }))
          : fetch(input, init);
      };
      const waits: number[] = [];
      const report = await pushDuc(project, served.url, {
        fetchImpl: slowOnInc,
        wait: async (ms) => {
          waits.push(ms);
        },
      });
      // One batch of three, split until `inc` is alone; `twice` links to it and is held back.
      expect(report).toMatchObject({ accepted: 1, refused: [], failedBatches: 1 });
      expect(sizes[0]).toBe(3);
      expect(sizes.reduce((n, s) => n + s, 0)).toBeLessThanOrEqual(3 + 2 + 1 + 1);
      expect(waits).toEqual([]);
      expect(await commons.listDucImplementations(plusTwo.specHash)).toEqual([plusTwo.root]);
      const left = (await project.listUnsubmittedDucImplementations?.(10)) ?? [];
      expect(left.map((l) => l.graphRoot).sort()).toEqual([inc.root, twice.root].sort());
    } finally {
      await project.close();
    }
  });

  it("after a timeout, later batches are cut to the size that went through (2026-12-11)", async () => {
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      // Eight graphs that link to nothing, in batches of four. (The helper's evidence for a
      // contract other than `inc` is 1 → 3.)
      const eight = [1, 2, 3, 4, 5, 6, 7, 8].map((n) =>
        implementation(
          contract(`plusTwo${n}`),
          liftAtom(`export function plusTwo${n}(x: number): number { return x + 2; }`),
        ),
      );
      for (const i of eight) await project.storeDucImplementation(ducRowOf(i, "conforming"));
      // The proxy gives up on any batch of more than two.
      const sizes: number[] = [];
      let timeouts = 0;
      const slowOverTwo: typeof fetch = (input, init) => {
        if (init?.method !== "POST") return fetch(input, init);
        const n = (JSON.parse(String(init.body)) as { implementations: unknown[] }).implementations
          .length;
        sizes.push(n);
        if (n <= 2) return fetch(input, init);
        timeouts++;
        return Promise.resolve(new Response("<html><title>504</title></html>", { status: 504 }));
      };
      const report = await pushDuc(project, served.url, {
        fetchImpl: slowOverTwo,
        maxImplementations: 4,
        wait: async () => {},
      });
      expect(report).toMatchObject({ accepted: 8, refused: [], failedBatches: 0 });
      // The first batch of four times out and is split; the second is cut to two before it is sent.
      expect(sizes).toEqual([4, 2, 2, 2, 2]);
      expect(timeouts).toBe(1);
      expect(await project.listUnsubmittedDucImplementations?.(10)).toEqual([]);
    } finally {
      await project.close();
    }
  });

  it("past its deadline a push starts no batch; the rest stays queued, counted as not started (2026-12-09, #2306)", async () => {
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      for (const i of [inc, twice]) await project.storeDucImplementation(ducRowOf(i, "conforming"));
      // Each batch takes an hour by this clock; the budget is one.
      let clock = 0;
      const slow: typeof fetch = async (input, init) => {
        if (init?.method === "POST") clock += 3_600_000;
        return fetch(input, init);
      };
      const report = await pushDuc(project, served.url, {
        fetchImpl: slow,
        maxImplementations: 1,
        deadline: 3_600_000,
        now: () => clock,
      });
      // Not started is not "not answered": the commons answered every batch it was sent (#2306).
      expect(report).toMatchObject({
        accepted: 1,
        failedBatches: 0,
        notStarted: 1,
        answered: { batches: 1, ms: 3_600_000 },
      });
      expect(report.error).toBeUndefined();
      expect(report.waitedMs).toBeUndefined();
      const left = (await project.listUnsubmittedDucImplementations?.(10)) ?? [];
      expect(left.map((l) => l.graphRoot)).toEqual([twice.root]);
    } finally {
      await project.close();
    }
  });

  it("splitting goes on past any number of timeouts: the whole queue under the size goes (#2306)", async () => {
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      // Ninety graphs that link to nothing; every third is one the commons cannot check in time.
      const ninety = Array.from({ length: 90 }, (_, n) =>
        implementation(
          contract(`plusTwo${n}`),
          liftAtom(`export function plusTwo${n}(x: number): number { return x + 2; }`),
        ),
      );
      for (const i of ninety) await project.storeDucImplementation(ducRowOf(i, "conforming"));
      // (The ninety share one graph, under ninety contracts.)
      const slow = new Set(ninety.filter((_, n) => n % 3 === 0).map((i) => i.specHash));
      // The proxy gives up on a batch of more than three, and on any batch with a slow graph.
      let timeouts = 0;
      const receiver: typeof fetch = (input, init) => {
        if (init?.method !== "POST") return fetch(input, init);
        const sent = (JSON.parse(String(init.body)) as { implementations: { specHash: string }[] })
          .implementations;
        if (sent.length <= 3 && !sent.some((i) => slow.has(i.specHash))) return fetch(input, init);
        timeouts++;
        return Promise.resolve(new Response("<html><title>504</title></html>", { status: 504 }));
      };
      const report = await pushDuc(project, served.url, {
        fetchImpl: receiver,
        wait: async () => {},
      });
      // More timeouts than the 32 after which a push used to stop splitting; every graph that is
      // not slow is sent, and each slow one stays queued alone.
      expect(timeouts).toBeGreaterThan(32);
      expect(report.timeouts).toBe(timeouts);
      expect(report).toMatchObject({ accepted: 60, refused: [], failedBatches: 30 });
      const left = (await project.listUnsubmittedDucImplementations?.(100)) ?? [];
      expect(new Set(left.map((l) => l.specHash))).toEqual(slow);
    } finally {
      await project.close();
    }
  });

  it("a commons that slows down is sent smaller batches before its proxy gives up (#2306)", async () => {
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      const many = Array.from({ length: 96 }, (_, n) =>
        implementation(
          contract(`plusTwo${n}`),
          liftAtom(`export function plusTwo${n}(x: number): number { return x + 2; }`),
        ),
      );
      for (const i of many) await project.storeDucImplementation(ducRowOf(i, "conforming"));
      // By this clock the commons checks a graph in 2 s, and in 4 s once it holds 32: a batch that
      // would take more than 100 s is given up by its proxy.
      let clock = 0;
      let held = 0;
      const sizes: number[] = [];
      let timeouts = 0;
      const receiver: typeof fetch = async (input, init) => {
        if (init?.method !== "POST") return fetch(input, init);
        const n = (JSON.parse(String(init.body)) as { implementations: unknown[] }).implementations
          .length;
        sizes.push(n);
        const takes = n * (held >= 32 ? 4_000 : 2_000);
        if (takes > 100_000) {
          clock += 100_000;
          timeouts++;
          return new Response("<html><title>504</title></html>", { status: 504 });
        }
        clock += takes;
        held += n;
        return fetch(input, init);
      };
      const report = await pushDuc(project, served.url, {
        fetchImpl: receiver,
        wait: async () => {},
        now: () => clock,
      });
      expect(report).toMatchObject({ accepted: 96, refused: [], failedBatches: 0 });
      // The first batch of 64 times out and its half of 32 takes 64 s. After that each batch is cut
      // from the time the last one took, and none times out though the commons slows to half its
      // speed: a batch of 32 would now take 128 s.
      expect(timeouts).toBe(1);
      expect(sizes.slice(0, 2)).toEqual([64, 32]);
      expect(Math.max(...sizes.slice(2))).toBeLessThanOrEqual(16);
    } finally {
      await project.close();
    }
  });

  // #2306, the steward 12-23 10:40: a large graph that times out costs only itself, at the end.
  it("what is free to go is sent smallest first, each still after what it links to", async () => {
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      const big = implementation(
        contract("big"),
        liftAtom(
          `export function big(x: number): number { ${Array.from({ length: 40 }, (_, n) => `if (x === ${n + 1000}) return ${n};`).join(" ")} return x + 2; }`,
        ),
      );
      const small = [1, 2, 3].map((n) =>
        implementation(
          contract(`plusTwo${n}`),
          liftAtom(`export function plusTwo${n}(x: number): number { return x + 2; }`),
        ),
      );
      // Stored big first, so link order alone would send it first.
      for (const i of [big, inc, twice, ...small])
        await project.storeDucImplementation(ducRowOf(i, "conforming"));
      const sent: string[] = [];
      const record: typeof fetch = (input, init) => {
        if (init?.method === "POST")
          sent.push(
            ...(
              JSON.parse(String(init.body)) as { implementations: { spec: { name: string } }[] }
            ).implementations.map((i) => i.spec.name),
          );
        return fetch(input, init);
      };
      const report = await pushDuc(project, served.url, {
        fetchImpl: record,
        maxImplementations: 1,
      });
      expect(report).toMatchObject({ accepted: 6, refused: [], failedBatches: 0 });
      expect(sent.at(-1)).toBe("big");
      expect(sent.indexOf("inc")).toBeLessThan(sent.indexOf("twice"));
    } finally {
      await project.close();
    }
  });

  it("smallestFirst: the fewest bytes among those free to go, never before what it links to", () => {
    const item = (key: string, bytes: number, links: string[] = []) => ({ key, bytes, links });
    // c links to a (by a's contract "A"); a is large, b and c are small.
    const order = [[item("a", 100)], [item("b", 10)], [item("c", 5, ["A"])]];
    const bySpec = new Map([["A", ["a"]]]);
    expect(smallestFirst(order, bySpec).map((c) => c.map((i) => i.key).join())).toEqual([
      "b",
      "a",
      "c",
    ]);
    // A cycle stays one component; ties keep link order.
    const tie = [[item("x", 7)], [item("y", 7)], [item("p", 3), item("q", 3, ["P"])]];
    expect(
      smallestFirst(tie, new Map([["P", ["p"]]])).map((c) => c.map((i) => i.key).join()),
    ).toEqual(["p,q", "x", "y"]);
  });

  // #2306, the steward 12-23 10:40: one early timeout must not hold every later batch small.
  const capRun = async (answerMs: number) => {
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      // Names of one width, so every graph is the same size and the byte cap cuts as the count does.
      const many = Array.from({ length: 96 }, (_, n) => {
        const name = `plusTwo${String(n).padStart(2, "0")}`;
        return implementation(
          contract(name),
          liftAtom(`export function ${name}(x: number): number { return x + 2; }`),
        );
      });
      for (const i of many) await project.storeDucImplementation(ducRowOf(i, "conforming"));
      let clock = 0;
      const sizes: number[] = [];
      const receiver: typeof fetch = async (input, init) => {
        if (init?.method !== "POST") return fetch(input, init);
        const n = (JSON.parse(String(init.body)) as { implementations: unknown[] }).implementations
          .length;
        sizes.push(n);
        // The first submission only is given up by the proxy; every later one is answered.
        if (sizes.length === 1) {
          clock += 100_000;
          return new Response("<html><title>504</title></html>", { status: 504 });
        }
        clock += answerMs;
        return fetch(input, init);
      };
      const report = await pushDuc(project, served.url, {
        fetchImpl: receiver,
        maxImplementations: 16,
        wait: async () => {},
        now: () => clock,
      });
      return { report, sizes };
    } finally {
      await project.close();
    }
  };

  it("after eight fast answers the cap doubles, up to one below the size that timed out", async () => {
    const { report, sizes } = await capRun(1_000);
    expect(report).toMatchObject({ accepted: 96, refused: [], failedBatches: 0, timeouts: 1 });
    // 16 timed out: eight batches of 8 answered fast, then batches of 15 (one below 16).
    expect(sizes.slice(0, 9)).toEqual([16, 8, 8, 8, 8, 8, 8, 8, 8]);
    expect(sizes.slice(9)).toContain(15);
    expect(Math.max(...sizes.slice(1))).toBe(15);
    expect(report.answered).toMatchObject({
      graphs: 96,
      bySize: {
        "5-16": { batches: sizes.length - 1 - sizes.slice(1).filter((n) => n < 5).length },
      },
    });
  });

  it("answers that are not fast leave the cap where the timeout set it", async () => {
    const { report, sizes } = await capRun(12_000);
    expect(report).toMatchObject({ accepted: 96, refused: [], failedBatches: 0, timeouts: 1 });
    expect(Math.max(...sizes.slice(1))).toBe(8);
  });

  it("a batch too large for the commons is split; one graph too large alone is refused once (#2306)", async () => {
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      const plusTwo = implementation(
        contract("plusTwo"),
        liftAtom("export function plusTwo(x: number): number { return x + 2; }"),
      );
      for (const i of [inc, twice, plusTwo])
        await project.storeDucImplementation(ducRowOf(i, "conforming"));
      // A proxy in front of the commons refuses any request that carries `inc` as too large.
      const sizes: number[] = [];
      const limited: typeof fetch = (input, init) => {
        if (init?.method !== "POST") return fetch(input, init);
        sizes.push(
          (JSON.parse(String(init.body)) as { implementations: unknown[] }).implementations.length,
        );
        return String(init.body).includes(inc.root)
          ? Promise.resolve(new Response("<html><title>413</title></html>", { status: 413 }))
          : fetch(input, init);
      };
      const report = await pushDuc(project, served.url, {
        fetchImpl: limited,
        wait: async () => {},
      });
      // `inc` is refused for its size and not offered again; `twice` links to it and stays
      // queued; `plusTwo` is sent. Nothing counts as a commons that did not answer.
      expect(report).toMatchObject({ accepted: 1, failedBatches: 0 });
      expect(report.error).toBeUndefined();
      expect(report.refused).toEqual([
        expect.objectContaining({ specHash: inc.specHash, root: inc.root, check: "size" }),
      ]);
      expect(sizes[0]).toBe(3);
      const left = (await project.listUnsubmittedDucImplementations?.(10)) ?? [];
      expect(left.map((l) => l.graphRoot)).toEqual([twice.root]);
      expect(await commons.listDucImplementations(plusTwo.specHash)).toEqual([plusTwo.root]);
    } finally {
      await project.close();
    }
  });

  it("a submission not answered in the client's time is a timeout (#2306)", async () => {
    // A connection that never answers, only gives up when the request is aborted.
    const never: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    const client = createDucClient("http://commons.invalid", { fetch: never, submitTimeoutMs: 20 });
    const err = await client.submit([inc]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DucClientError);
    expect(err).toMatchObject({ status: 504 });
    expect(String((err as Error).message)).toContain("no answer in 0.02 s");
  });

  it("a graph refused only for a contract the commons lacks stays queued and goes once it has it", async () => {
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      // `twice` alone: the contract it links to is neither in the commons nor sent with it. That is
      // about the commons, not the graph: it is not recorded as refused.
      await project.storeDucImplementation(ducRowOf(twice, "conforming"));
      const first = await pushDuc(project, served.url);
      expect(first).toMatchObject({ accepted: 0, refused: [] });
      expect(first.waiting).toEqual([
        expect.objectContaining({ specHash: specHash(TWICE), root: twice.root }),
      ]);
      expect(
        ((await project.listUnsubmittedDucImplementations?.(10)) ?? []).map((l) => l.graphRoot),
      ).toEqual([twice.root]);
      // The commons gets `inc` (here, from this project's next shave); the next push sends both.
      await project.storeDucImplementation(ducRowOf(inc, "conforming"));
      expect(await pushDuc(project, served.url)).toMatchObject({
        accepted: 2,
        refused: [],
        waiting: [],
      });
      expect(await project.listUnsubmittedDucImplementations?.(10)).toEqual([]);
    } finally {
      await project.close();
    }
  });

  it("what the commons refuses for the graph itself is recorded and not sent again", async () => {
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      // A name nothing links: the graph is not closed whatever the commons holds.
      const open = implementation(
        contract("open"),
        liftAtom("export function g(x: number): number { return x + outerValue; }"),
      );
      await project.storeDucImplementation(ducRowOf(open, "conforming"));
      const report = await pushDuc(project, served.url);
      expect(report.accepted).toBe(0);
      expect(report.waiting).toEqual([]);
      expect(report.refused).toEqual([
        expect.objectContaining({ specHash: open.specHash, check: "closure" }),
      ]);
      expect(report.refused[0]?.reason).toContain("outerValue");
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

describe("refusedForWhatTheStoreLacks", () => {
  const closure = (reason: string) => refusedForWhatTheStoreLacks({ check: "closure", reason });
  it("is true only when the store lacks a linked contract or the base set", () => {
    expect(closure("the graph is not closed (links to contracts absent: ab12, cd34)")).toBe(true);
    expect(closure("the base set ecmascript@9 is not one this store knows")).toBe(true);
    // A format newer than the store reads (#1953): the store is behind, not the graph wrong.
    expect(
      refusedForWhatTheStoreLacks({
        check: "decode",
        reason: "the structure does not decode: graph format 5 is not one this reads (4)",
      }),
    ).toBe(true);
    expect(
      refusedForWhatTheStoreLacks({ check: "decode", reason: "the structure does not decode: x" }),
    ).toBe(false);
    expect(closure("the graph is not closed (unlinked or not on the target: Node)")).toBe(false);
    expect(
      closure(
        "the graph is not closed (unlinked or not on the target: Node; links to contracts absent: ab12)",
      ),
    ).toBe(false);
    expect(
      refusedForWhatTheStoreLacks({
        check: "types",
        reason: "the graph is not closed (links to contracts absent: ab12)",
      }),
    ).toBe(false);
  });
});

describe("refusedForItsModuleNames (#2306)", () => {
  const closure = (reason: string) => refusedForItsModuleNames({ check: "closure", reason });
  it("is true only when every hole is a name the module record provides", () => {
    expect(closure("the graph is not closed (unlinked or not on the target: require)")).toBe(true);
    expect(
      closure("the graph is not closed (unlinked or not on the target: exports, module, require)"),
    ).toBe(true);
    expect(closure("the graph is not closed (unlinked or not on the target: exports, Node)")).toBe(
      false,
    );
    expect(
      closure(
        "the graph is not closed (unlinked or not on the target: require; links to contracts absent: ab12)",
      ),
    ).toBe(false);
    expect(closure("the graph is not closed (links to contracts absent: ab12)")).toBe(false);
    expect(
      refusedForItsModuleNames({
        check: "types",
        reason: "the graph is not closed (unlinked or not on the target: require)",
      }),
    ).toBe(false);
  });
});
