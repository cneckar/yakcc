// SPDX-License-Identifier: Apache-2.0
// Babel's anonymous default export (#2128, the held-out emit path: babel-register and three
// babel-plugin-* packages): `exports.default = function (…) { … }; module.exports =
// exports["default"]`. `default` binds nothing, so the root is named after its file, as `export
// default function` is (NAMES_VERSION 6); its function reads the module's names, and the emitted
// module gives it and runs as the package does. So does a preset's object literal of data.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { CollectingLogger } from "../index.js";
import { shave } from "./shave.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-emit-babel-default-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

const INTEROP =
  "function _interopRequireDefault(obj) { return obj && obj.__esModule ? obj : { default: obj }; }";
const SOURCES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "plug", version: "1.0.0", main: "lib/index.js" }),
  "lib/step.js": [
    '"use strict";',
    "exports.__esModule = true;",
    "exports.default = function (n) { return n + 1; };",
    'module.exports = exports["default"];',
    "",
  ].join("\n"),
  // A preset: an object literal of data as the default export, reading an interop-required module.
  "lib/preset.js": [
    '"use strict";',
    "exports.__esModule = true;",
    'var _step = require("./step");',
    "var _step2 = _interopRequireDefault(_step);",
    INTEROP,
    "exports.default = { plugins: [_step2.default], env: { development: { plugins: [] } } };",
    'module.exports = exports["default"];',
    "",
  ].join("\n"),
  "lib/index.js": [
    '"use strict";',
    "exports.__esModule = true;",
    'var _step = require("./step");',
    "var _step2 = _interopRequireDefault(_step);",
    "exports.default = function (_ref) {",
    "  var t = _ref.types;",
    '  return { name: "plug", next: (0, _step2.default)(t) };',
    "};",
    INTEROP,
    'module.exports = exports["default"];',
    "",
  ].join("\n"),
};

describe("yakcc emit: Babel's anonymous default export (#2128)", () => {
  for (const split of ["", "1"])
    it(`is named after its file, emits and runs${split ? " (modules as statements)" : ""}`, async () => {
      if (split) vi.stubEnv("YAKCC_SPLIT_MODULES", "1");
      const embeddings = createOfflineEmbeddingProvider();
      const proj = join(dir, `plug${split}`);
      for (const [f, s] of Object.entries(SOURCES)) {
        mkdirSync(join(proj, f, ".."), { recursive: true });
        writeFileSync(join(proj, f), s);
      }
      const registryPath = join(dir, `plug${split}.sqlite`);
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
        await resolveGraphRoot(registry, "plug/lib/index.js#lib"),
      ]);
      await registry.close();
      const file = join(dir, `plug${split}.ts`);
      writeFileSync(file, String(emitClosure(closure, "ts")[0]?.contents));
      const emitted = (await import(pathToFileURL(file).href)) as {
        lib: (r: { types: number }) => unknown;
      };
      const real = createRequire(join(proj, "x.js"))("./lib/index.js") as (r: {
        types: number;
      }) => unknown;
      expect(emitted.lib({ types: 4 })).toEqual(real({ types: 4 }));
      expect(emitted.lib({ types: 4 })).toEqual({ name: "plug", next: 5 });

      // The preset: its value, made as the module makes it.
      const registry2 = await openRegistry(registryPath, { embeddings });
      const presetClosure = await collectClosure(registry2, [
        await resolveGraphRoot(registry2, "plug/lib/preset.js#preset"),
      ]);
      await registry2.close();
      const presetFile = join(dir, `preset${split}.ts`);
      writeFileSync(presetFile, String(emitClosure(presetClosure, "ts")[0]?.contents));
      const preset = (
        (await import(pathToFileURL(presetFile).href)) as {
          preset: { plugins: ((n: number) => number)[]; env: unknown };
        }
      ).preset;
      const realPreset = createRequire(join(proj, "x.js"))("./lib/preset.js") as typeof preset;
      expect(preset.plugins.map((f) => f(1))).toEqual(realPreset.plugins.map((f) => f(1)));
      expect(preset.env).toEqual(realPreset.env);
    }, 900_000);
});
