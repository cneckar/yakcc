// SPDX-License-Identifier: Apache-2.0
// mirrorRoots (#1657): a peer's root catalog, stored for the packages this registry has not shaved.
import { type Registry, type RootNameRow, openRegistry } from "@yakcc/registry";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mirrorRoots } from "./roots-mirror.js";
import { type ServeHandle, serveRegistry } from "./serve.js";

const embeddings = {
  dimension: 384,
  modelId: "test/zero",
  embed: async () => new Float32Array(384),
};

const row = (pkg: string, name: string, over: Partial<RootNameRow> = {}): RootNameRow => ({
  pkg,
  id: `index.js#${name}`,
  name,
  file: "index.js",
  exported: true,
  graphRoot: "a".repeat(64),
  closureSize: 1,
  closureChars: 20,
  version: 2,
  record: JSON.stringify({ name, params: ["x"], closureKeys: ["index.js#helper"] }),
  rendered: `${pkg} › ${name}(x)`,
  source: `function ${name}(x) { return helper(x); }`,
  ...over,
});

let source: Registry;
let target: Registry;
let served: ServeHandle;
beforeEach(async () => {
  source = await openRegistry(":memory:", { embeddings });
  target = await openRegistry(":memory:", { embeddings });
  served = await serveRegistry(source);
});
afterEach(async () => {
  await served.close();
  await source.close();
  await target.close();
});

describe("mirrorRoots (#1657)", () => {
  it("stores a peer's catalog, its name records whole, and keeps a package shaved here", async () => {
    await source.replaceRootNames("p@1", [row("p@1", "f"), row("p@1", "g")]);
    await source.replaceRootNames("q@1", [row("q@1", "h")]);
    const local = row("q@1", "mine", { rendered: "local" });
    await target.replaceRootNames("q@1", [local]);

    const report = await mirrorRoots(served.url, target);
    expect(report).toEqual({ packages: [{ pkg: "p@1", roots: 2 }], kept: ["q@1"] });

    const mirrored = await target.listRootNames("p@1");
    expect(mirrored.map((r) => r.name).sort()).toEqual(["f", "g"]);
    const f = mirrored.find((r) => r.name === "f");
    expect(f?.record).toBe(row("p@1", "f").record);
    expect(f?.source).toBe(row("p@1", "f").source);
    expect((await target.listRootNames("q@1")).map((r) => r.rendered)).toEqual(["local"]);

    // A second mirror finds every package catalogued.
    expect(await mirrorRoots(served.url, target)).toEqual({ packages: [], kept: ["p@1", "q@1"] });
  });

  it("reads the catalog a package at a time, and only the packages it lacks (#2306)", async () => {
    await source.replaceRootNames("p@1", [row("p@1", "f"), row("p@1", "g")]);
    await source.replaceRootNames("q@1", [row("q@1", "h")]);
    await source.replaceRootNames("r@1", [row("r@1", "k")]);
    await target.replaceRootNames("q@1", [row("q@1", "mine")]);
    const asked: string[] = [];
    const recording: typeof fetch = (input, init) => {
      asked.push(new URL(String(input)).pathname + new URL(String(input)).search);
      return fetch(input, init);
    };
    const report = await mirrorRoots(served.url, target, recording);
    expect(report).toEqual({
      packages: [
        { pkg: "p@1", roots: 2 },
        { pkg: "r@1", roots: 1 },
      ],
      kept: ["q@1"],
    });
    // The list, then each package this registry lacks: never the whole catalog, nor `q@1`.
    expect(asked).toEqual(["/v1/roots/packages", "/v1/roots?pkg=p%401", "/v1/roots?pkg=r%401"]);
    expect((await target.listRootNames("r@1")).map((r) => r.name)).toEqual(["k"]);
  });

  it("a peer that does not list its packages (an older one) is read whole, as before", async () => {
    await source.replaceRootNames("p@1", [row("p@1", "f"), row("p@1", "g")]);
    const asked: string[] = [];
    const older: typeof fetch = (input, init) => {
      const url = new URL(String(input));
      asked.push(url.pathname + url.search);
      if (url.pathname === "/v1/roots/packages")
        return Promise.resolve(new Response('{"error":"not_found"}', { status: 404 }));
      return fetch(input, init);
    };
    expect(await mirrorRoots(served.url, target, older)).toEqual({
      packages: [{ pkg: "p@1", roots: 2 }],
      kept: [],
    });
    expect(asked).toEqual(["/v1/roots/packages", "/v1/roots"]);
  });

  it("stores each package's notice as the peer serves it, and not a malformed one (#2960 row 6)", async () => {
    const notice = {
      file: "LICENSE",
      text: "MIT License\n\nCopyright (c) 2024 Ada Example\n",
      copyright: ["Copyright (c) 2024 Ada Example"],
      author: "Ada Example",
    };
    await source.replaceRootNames("p@1", [row("p@1", "f")]);
    await source.replaceNotice?.("p@1", notice);
    await source.replaceRootNames("r@1", [row("r@1", "k")]);
    const bad: typeof fetch = async (input, init) => {
      const res = await fetch(input, init);
      if (!String(input).includes("pkg=r%401")) return res;
      const body = await res.json();
      body.notices = { "r@1": { file: 1, text: null, copyright: "no", author: null } };
      return new Response(JSON.stringify(body), { status: 200 });
    };
    await mirrorRoots(served.url, target, bad);
    expect(await target.getNotice?.("p@1")).toEqual(notice);
    expect(await target.getNotice?.("r@1")).toBeNull();
  });

  it("a peer that serves no notices (an older one) leaves none recorded", async () => {
    await source.replaceRootNames("p@1", [row("p@1", "f")]);
    await source.replaceNotice?.("p@1", { file: null, text: null, copyright: [], author: null });
    const older: typeof fetch = async (input, init) => {
      const res = await fetch(input, init);
      const body = await res.json();
      body.notices = undefined;
      return new Response(JSON.stringify(body), { status: res.status });
    };
    expect((await mirrorRoots(served.url, target, older)).packages).toEqual([
      { pkg: "p@1", roots: 1 },
    ]);
    expect(await target.getNotice?.("p@1")).toBeNull();
  });
});
