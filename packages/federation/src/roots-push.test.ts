// SPDX-License-Identifier: Apache-2.0
// Feeding the commons the root catalogs (DEC-COMMONS-FEED-CATALOGS-001): a global project's catalog,
// queued when a shave replaces it, sent to POST /v1/roots/submit; the commons adds, never replaces.
import { type EmbeddingProvider, type SpecYak, specHash } from "@yakcc/contracts";
import { ECMASCRIPT, byMeaning, contractSignature, liftAtom, packGraph } from "@yakcc/duc";
import { type Registry, type RootNameRow, openRegistry } from "@yakcc/registry";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { receiveDucSubmission } from "./duc-receive.js";
import type { SharedImplementation } from "./duc-submission.js";
import { behaviorParts, pushRoots } from "./roots-push.js";
import {
  type ServeHandle,
  parseBehaviorSubmission,
  parseRootsSubmission,
  serveRegistry,
} from "./serve.js";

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

  it("a commons that never answers is given up on, and the catalog stays queued", async () => {
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      await project.replaceRootNames("demo", [entry("index.js#inc", inc.root)]);
      const silent: typeof fetch = (_to, init) =>
        new Promise((_ok, fail) => {
          init?.signal?.addEventListener("abort", () => fail(init.signal?.reason));
        });
      const started = Date.now();
      const report = await pushRoots(project, served.url, { fetchImpl: silent, timeoutMs: 50 });
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(report).toMatchObject({ packages: 1, sent: 0, failed: 1 });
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

// A package's behavior fragment (#1658): fingerprints and stored module files, keyed `<pkg>/<path>`.
const bEntry = (id: string) => ({
  id,
  pkg: "demo",
  name: id,
  sourceFile: "demo/index.js",
  arity: 1,
  text: id,
  probes: [],
  examples: [],
});
const bFile = (js: string, deps: Record<string, string> = {}) => ({ js, deps });
const fragment = (entries: unknown[], files: Record<string, unknown>) => ({
  pkg: "demo",
  version: 1,
  entries: JSON.stringify(entries),
  files: JSON.stringify(files),
});

describe("behavior fragments through the commons (#1885)", () => {
  it("are sent after the catalog, served by package, and added to, never replaced", async () => {
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      await project.replaceRootNames("demo", [entry("index.js#inc", inc.root)]);
      await project.replaceBehavior?.(
        "demo",
        fragment([bEntry("inc")], {
          "demo/index.js": bFile("const MAX = 1;", { "./c": "demo/c.js" }),
          "demo/c.js": bFile("module.exports = 2;"),
        }),
      );
      expect(await pushRoots(project, served.url)).toMatchObject({ sent: 1, behavior: 1 });
      const got = (await (await fetch(`${served.url}/v1/behavior?pkg=demo`)).json()) as {
        entries: { id: string }[];
        files: Record<string, { js: string }>;
      };
      expect(got.entries.map((e) => e.id)).toEqual(["inc"]);
      expect(Object.keys(got.files).sort()).toEqual(["demo/c.js", "demo/index.js"]);
      // Another's submission adds what is new and keeps what is held.
      const res = await fetch(`${served.url}/v1/behavior/submit`, {
        method: "POST",
        body: JSON.stringify({
          pkg: "demo",
          entries: [bEntry("inc"), bEntry("dec")],
          files: { "demo/index.js": bFile("REPLACED"), "demo/d.js": bFile("3") },
        }),
      });
      expect(await res.json()).toEqual({ pkg: "demo", added: 2, kept: 2 });
      const after = (await commons.listBehavior?.("demo"))?.[0];
      expect(JSON.parse(after?.files ?? "{}")["demo/index.js"].js).toBe("const MAX = 1;");
      expect(JSON.parse(after?.entries ?? "[]").map((e: { id: string }) => e.id)).toEqual([
        "inc",
        "dec",
      ]);
      expect((await fetch(`${served.url}/v1/behavior?pkg=none`)).status).toBe(404);
      expect((await fetch(`${served.url}/v1/behavior`)).status).toBe(400);
    } finally {
      await project.close();
    }
  });

  it("a commons that does not take them still takes the catalog", async () => {
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      await project.replaceRootNames("demo", [entry("index.js#inc", inc.root)]);
      await project.replaceBehavior?.("demo", fragment([bEntry("inc")], {}));
      const older: typeof fetch = async (input, init) =>
        String(input).endsWith("/v1/behavior/submit")
          ? new Response('{"error":"not_found"}', { status: 404 })
          : fetch(input, init);
      expect(await pushRoots(project, served.url, { fetchImpl: older })).toMatchObject({
        sent: 1,
        failed: 0,
        behavior: 0,
      });
      expect(await project.listUnsubmittedRootCatalogs?.()).toEqual([]);
    } finally {
      await project.close();
    }
  });

  it("a part too large or too slow is sent in halves; one file too large alone is left out once (#2306)", async () => {
    const project = await openRegistry(":memory:", { embeddings, commonsSubmit: () => {} });
    try {
      await project.replaceRootNames("demo", [
        entry("index.js#inc", inc.root),
        entry("index.js#a", null),
        entry("index.js#b", null),
      ]);
      const files = Object.fromEntries(
        Array.from({ length: 4 }, (_, i) => [`demo/f${i}.js`, bFile(`module.exports = ${i};`)]),
      );
      files["demo/huge.js"] = bFile("HUGE");
      await project.replaceBehavior?.("demo", fragment([bEntry("inc")], files));
      // A proxy that gives up on a catalog part of more than one entry (524), and refuses a module
      // file part of more than two files, or any with `huge.js`, as too large (413).
      const asked: string[] = [];
      const proxy: typeof fetch = async (input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          roots?: unknown[];
          files?: Record<string, unknown>;
        };
        if (String(input).endsWith("/v1/roots/submit")) {
          asked.push(`roots ${body.roots?.length}`);
          if ((body.roots?.length ?? 0) > 1)
            return new Response("<html>524</html>", { status: 524 });
        }
        if (String(input).endsWith("/v1/behavior/submit")) {
          const names = Object.keys(body.files ?? {});
          asked.push(`files ${names.length}`);
          if (names.length > 2 || names.includes("demo/huge.js"))
            return new Response("<html>413</html>", { status: 413 });
        }
        return fetch(input, init);
      };
      const report = await pushRoots(project, served.url, { fetchImpl: proxy });
      expect(report).toMatchObject({ sent: 1, failed: 0, added: 3, behavior: 1, tooLarge: 1 });
      expect(report.error).toBeUndefined();
      expect(asked[0]).toBe("roots 3");
      expect(asked.filter((a) => a === "roots 1")).toHaveLength(3);
      // Every file but `huge.js` reaches the commons; the package is not queued again.
      const held = (await commons.listBehavior?.("demo"))?.[0];
      expect(Object.keys(JSON.parse(held?.files ?? "{}")).sort()).toEqual(
        Object.keys(files)
          .filter((f) => f !== "demo/huge.js")
          .sort(),
      );
      expect(await project.listUnsubmittedRootCatalogs?.()).toEqual([]);
    } finally {
      await project.close();
    }
  });

  it("are cut into parts below the limit, every entry and file once", () => {
    const files = Object.fromEntries(
      Array.from({ length: 5 }, (_, i) => [`demo/f${i}.js`, bFile("x".repeat(100))]),
    );
    const parts = behaviorParts(fragment([bEntry("a"), bEntry("b")], files), 300);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.flatMap((p) => p.entries)).toHaveLength(2);
    expect(parts.flatMap((p) => Object.keys(p.files)).sort()).toEqual(Object.keys(files).sort());
  });

  it("a submission outside its package, or malformed, is a 400 with the reason", async () => {
    const good = { pkg: "demo", entries: [bEntry("a")], files: { "demo/a.js": bFile("1") } };
    for (const [body, why] of [
      [{ ...good, pkg: "" }, /pkg/],
      [{ ...good, entries: [{ ...bEntry("a"), pkg: "other" }] }, /pkg is not demo/],
      [{ ...good, entries: [{ ...bEntry("a"), sourceFile: "other/a.js" }] }, /sourceFile/],
      [{ ...good, files: { "other/a.js": bFile("1") } }, /not under demo/],
      [{ ...good, files: { "demo/a.js": bFile("1", { x: "other/x.js" }) } }, /outside demo/],
      [{ ...good, files: { "demo/a.js": { deps: {} } } }, /js/],
    ] as const) {
      const res = await fetch(`${served.url}/v1/behavior/submit`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { reason: string }).reason).toMatch(why);
    }
    expect(await commons.listBehavior?.("demo")).toEqual([]);
    expect((await fetch(`${served.url}/v1/behavior/submit`)).status).toBe(405);
    expect(parseBehaviorSubmission(good).entries).toHaveLength(1);
  });
});
