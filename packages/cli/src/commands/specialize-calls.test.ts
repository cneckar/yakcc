// SPDX-License-Identifier: Apache-2.0
// #2022 rules 7 and 8 in `yakcc specialize`: a root that merges its options with a module constant
// (validator's isURL shape) is specialized through the merge, run by establishing `merge` from its
// graph; a constant another function of the module writes is not one.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { CollectingLogger } from "../index.js";
import { shave } from "./shave.js";
import { specializeRoot } from "./specialize.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-specialize-calls-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

/** validator 13.15's util/merge.js, as Babel ships it: `_typeof` reassigns its own binding. */
const MERGE = [
  '"use strict";',
  'Object.defineProperty(exports, "__esModule", { value: true });',
  "exports.default = merge;",
  'function _typeof(o) { "@babel/helpers - typeof"; return _typeof = "function" == typeof Symbol && "symbol" == typeof Symbol.iterator ? function (o) { return typeof o; } : function (o) { return o && "function" == typeof Symbol && o.constructor === Symbol && o !== Symbol.prototype ? "symbol" : typeof o; }, _typeof(o); }',
  "function merge() {",
  "  var obj = arguments.length > 0 && arguments[0] !== undefined ? arguments[0] : {};",
  "  var defaults = arguments.length > 1 ? arguments[1] : undefined;",
  "  if (_typeof(obj) !== 'object' || obj === null) {",
  "    obj = {};",
  "  }",
  "  for (var key in defaults) {",
  "    if (typeof obj[key] === 'undefined') {",
  "      obj[key] = defaults[key];",
  "    }",
  "  }",
  "  return obj;",
  "}",
  "module.exports = exports.default;",
  "module.exports.default = exports.default;",
  "",
].join("\n");

/** isURL's shape: the options merged with a module constant, then read. */
const check = (extra: string): string =>
  [
    '"use strict";',
    'Object.defineProperty(exports, "__esModule", { value: true });',
    "exports.default = check;",
    'var _merge = _interopRequireDefault(require("./merge"));',
    "function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }",
    'var defaults = { strict: false, suffix: "!", min: 3 };',
    "function check(s, options) {",
    "  options = (0, _merge.default)(options, defaults);",
    "  if (options.strict) {",
    "    return s.length > options.min && s.indexOf(' ') < 0;",
    "  }",
    "  return (s + options.suffix).length > options.min;",
    "}",
    extra,
    "module.exports = exports.default;",
    "module.exports.default = exports.default;",
    "",
  ].join("\n");

async function registryOf(name: string, split: boolean) {
  if (split) vi.stubEnv("YAKCC_SPLIT_MODULES", "1");
  const embeddings = createOfflineEmbeddingProvider();
  const proj = join(dir, name);
  mkdirSync(proj, { recursive: true });
  writeFileSync(join(proj, "merge.js"), MERGE);
  writeFileSync(join(proj, "check.js"), check(""));
  // The same, with a function of the module that writes the constant: it is not one.
  writeFileSync(
    join(proj, "touched.js"),
    check("function touch() { defaults.min = 0; }\nexports.touch = touch;").replace(
      "exports.default = check;",
      "exports.default = check;",
    ),
  );
  const registryPath = join(dir, `${name}.sqlite`);
  expect(
    await shave([proj, "--offline", "--registry", registryPath], new CollectingLogger(), {
      embeddings,
    }),
  ).toBe(0);
  const { openRegistry } = await import("@yakcc/registry");
  return openRegistry(registryPath, { embeddings });
}

describe("yakcc specialize through a module's own functions (#2022 rules 7 and 8)", () => {
  for (const split of [false, true])
    it(`folds the merge of its options with a module constant (${split ? "statements" : "whole modules"})`, async () => {
      const name = split ? "calls-split" : "calls-whole";
      const registry = await registryOf(name, split);
      try {
        const r = await specializeRoot(
          registry,
          `${name}/check.js#check`,
          { options: { strict: true } },
          { dryRun: true },
        );
        expect(r.nodes.specialized).toBeLessThan(r.nodes.general);
        // `options.strict` decided: the other side, and its read of the suffix, are gone.
        expect(r.branches).toBeGreaterThan(0);
        expect(r.checked).toBeGreaterThan(0);
        // A constant another function of the module writes is not one: the merge stays a call,
        // and nothing it gives is known.
        await expect(
          specializeRoot(
            registry,
            `${name}/touched.js#check`,
            { options: { strict: true } },
            {
              dryRun: true,
            },
          ),
        ).rejects.toThrow(/nothing folds|would not be smaller/);
      } finally {
        await registry.close();
      }
    });
});
