// SPDX-License-Identifier: Apache-2.0
// Two modules of one package with the same text are one atom (#2128: core-js ships `_export.js`
// at `library/modules/` and `modules/library/`; only the first resolves its `require`s, the second
// is a build-time override never loaded). A `require` names one of them: emit reads that module's
// record, not whichever record shares the atom, and the emitted root runs.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { CollectingLogger } from "../index.js";
import { shave } from "./shave.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-same-atom-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

const SAME = 'var g = require("./_g");\nmodule.exports = function x() { return g.v * 2; };\n';
const SOURCES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "same", version: "1.0.0", main: "index.js" }),
  "library/modules/_x.js": SAME,
  "library/modules/_g.js": "exports.v = 21;\n",
  // The same text where `./_g` resolves to nothing.
  "modules/library/_x.js": SAME,
  "index.js":
    'var x = require("./library/modules/_x");\nexports.run = function run() { return x(); };\n',
};

describe("yakcc emit: modules that are one atom (#2128)", () => {
  for (const split of ["", "1"])
    it(`reads the record of the module the require names${split ? " (modules as statements)" : ""}`, async () => {
      if (split) vi.stubEnv("YAKCC_SPLIT_MODULES", "1");
      const embeddings = createOfflineEmbeddingProvider();
      const proj = join(dir, `same${split}`);
      for (const [f, s] of Object.entries(SOURCES)) {
        mkdirSync(join(proj, f, ".."), { recursive: true });
        writeFileSync(join(proj, f), s);
      }
      const registryPath = join(dir, `same${split}.sqlite`);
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
        await resolveGraphRoot(registry, "same/index.js#run"),
      ]);
      await registry.close();
      const file = join(dir, `same${split}.ts`);
      writeFileSync(file, String(emitClosure(closure, "ts")[0]?.contents));
      const emitted = (await import(pathToFileURL(file).href)) as { run: () => unknown };
      const real = createRequire(join(proj, "x.js"))("./index.js") as { run: () => unknown };
      expect(emitted.run()).toBe(real.run());
      expect(emitted.run()).toBe(42);
    }, 900_000);
});
