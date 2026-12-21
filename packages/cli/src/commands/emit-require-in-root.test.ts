// SPDX-License-Identifier: Apache-2.0
// A function of a CommonJS module, rooted outside it, that calls `require` in its body (#2128, the
// held-out emit census's group "a `require` stays unlinked": babel-plugin-transform-object-rest-
// spread's default export calls `require("babel-plugin-syntax-object-rest-spread")`). The
// `require` is its module's, as its other free names are: the module runs, its table gives what
// the function requires, and the emitted root returns what the package's does.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { CollectingLogger } from "../index.js";
import { shave } from "./shave.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-emit-require-in-root-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

const SOURCES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "reqfn", version: "1.0.0", main: "lib/plugin.js" }),
  "lib/syntax.js": [
    '"use strict";',
    "module.exports = function syntax(n) { return n * 2; };",
    "",
  ].join("\n"),
  "lib/plugin.js": [
    '"use strict";',
    "exports.__esModule = true;",
    "exports.default = function (n) {",
    '  return { inherits: typeof require("./syntax"), twice: require("./syntax")(n) };',
    "};",
    'module.exports = exports["default"];',
    "",
  ].join("\n"),
};

describe("yakcc emit: a root that calls its module's require (#2128)", () => {
  for (const split of ["", "1"])
    it(`links what it requires through its module, emits and runs${split ? " (modules as statements)" : ""}`, async () => {
      if (split) vi.stubEnv("YAKCC_SPLIT_MODULES", "1");
      const embeddings = createOfflineEmbeddingProvider();
      const proj = join(dir, `reqfn${split}`);
      for (const [f, s] of Object.entries(SOURCES)) {
        mkdirSync(join(proj, f, ".."), { recursive: true });
        writeFileSync(join(proj, f), s);
      }
      const registryPath = join(dir, `reqfn${split}.sqlite`);
      expect(
        await shave([proj, "--offline", "--registry", registryPath], new CollectingLogger(), {
          embeddings,
        }),
      ).toBe(0);
      const { openRegistry } = await import("@yakcc/registry");
      const { collectClosure, resolveGraphRoot } = await import("@yakcc/compile");
      const { emitClosure } = await import("@yakcc/duc");
      const registry = await openRegistry(registryPath, { embeddings });
      const closure = await collectClosure(registry, [
        await resolveGraphRoot(registry, "reqfn/lib/plugin.js#plugin"),
      ]);
      await registry.close();
      // The root reads its module's `require`; the module's table names the module it requires.
      const root = closure.atoms.find((a) => a.reads?.require !== undefined);
      expect(root?.reads?.require).toMatchObject({ binding: { name: "require" } });
      const file = join(dir, `reqfn${split}.ts`);
      writeFileSync(file, String(emitClosure(closure, "ts")[0]?.contents));
      const emitted = (await import(pathToFileURL(file).href)) as {
        plugin: (n: number) => unknown;
      };
      const real = createRequire(join(proj, "x.js"))("./lib/plugin.js") as (n: number) => unknown;
      expect(emitted.plugin(21)).toEqual(real(21));
      expect(emitted.plugin(21)).toEqual({ inherits: "function", twice: 42 });
    }, 900_000);

  it("is refused by a target with no loader to give the require", async () => {
    const embeddings = createOfflineEmbeddingProvider();
    const { openRegistry } = await import("@yakcc/registry");
    const { collectClosure, resolveGraphRoot } = await import("@yakcc/compile");
    const { emitClosure } = await import("@yakcc/duc");
    const registry = await openRegistry(join(dir, "reqfn1.sqlite"), { embeddings });
    const closure = await collectClosure(registry, [
      await resolveGraphRoot(registry, "reqfn/lib/plugin.js#plugin"),
    ]);
    await registry.close();
    expect(() => emitClosure(closure, "native")).toThrow(/calls the require of/);
  }, 900_000);
});
