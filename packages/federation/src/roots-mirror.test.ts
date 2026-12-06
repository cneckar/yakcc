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
});
