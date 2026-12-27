// SPDX-License-Identifier: Apache-2.0
// A Babel-compiled package's entry (#2128, validator's shape): modules required through
// `_interopRequireDefault`, one object of their functions, and the trailer `exports.default = o;
// module.exports = exports.default`. A task that reads one function off the default import keeps
// that function's module, and the entry's object holds that key alone: the other modules have no
// load-time effect, so they are left out. The wildcard helper, which the held-out census removed as
// a rule, stays an effect and runs.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { CollectingLogger } from "../index.js";
import { shave } from "./shave.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-emit-babel-entry-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

const INTEROP =
  "function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }";
const WILDCARD =
  'function _interopRequireWildcard(e, t) { if ("function" == typeof WeakMap) var r = new WeakMap(), n = new WeakMap(); return (_interopRequireWildcard = function _interopRequireWildcard(e, t) { if (!t && e && e.__esModule) return e; var o, i, f = { __proto__: null, default: e }; if (null === e || "object" != _typeof(e) && "function" != typeof e) return f; if (o = t ? n : r) { if (o.has(e)) return o.get(e); o.set(e, f); } for (var _t in e) "default" !== _t && {}.hasOwnProperty.call(e, _t) && ((i = (o = Object.defineProperty) && Object.getOwnPropertyDescriptor(e, _t)) && (i.get || i.set) ? o(f, _t, i) : f[_t] = e[_t]); return f; })(e, t); }';
const TYPEOF =
  'function _typeof(o) { "@babel/helpers - typeof"; return _typeof = "function" == typeof Symbol && "symbol" == typeof Symbol.iterator ? function (o) { return typeof o; } : function (o) { return o && "function" == typeof Symbol && o.constructor === Symbol && o !== Symbol.prototype ? "symbol" : typeof o; }, _typeof(o); }';

const lib = (name: string, body: string, extra = ""): string =>
  [
    '"use strict";',
    'Object.defineProperty(exports, "__esModule", { value: true });',
    `exports.default = ${name};`,
    extra,
    `function ${name}(s) { ${body} }`,
    "module.exports = exports.default;",
    "module.exports.default = exports.default;",
    "",
  ].join("\n");

const SOURCES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "bbl", version: "1.0.0", main: "index.js" }),
  "lib/isA.js": lib("isA", 'return s === "a";'),
  // The exports chain, `new Set` and `Object.keys` on literals: no effect, left out when unread.
  "lib/isB.js": lib(
    "isB",
    "return table[s] === true || set.has(s) || keys.length < 0;",
    "var table = exports.table = { b: true };\nvar set = new Set(['bb']);\nvar keys = Object.keys(table);",
  ),
  // Required through the wildcard helper, which reads it (DEC-SHAVE-INTEROP-WILDCARD-001).
  "lib/isC.js": lib("isC", 'return s === "c";'),
  "index.js": [
    '"use strict";',
    TYPEOF,
    'Object.defineProperty(exports, "__esModule", { value: true });',
    "exports.default = void 0;",
    'var _isA = _interopRequireDefault(require("./lib/isA"));',
    'var _isB = _interopRequireDefault(require("./lib/isB"));',
    INTEROP,
    "var version = '1.0.0';",
    "var api = { version: version, isA: _isA.default, isB: _isB.default };",
    "var _default = exports.default = api;",
    "module.exports = exports.default;",
    "module.exports.default = exports.default;",
    // After the trailer: an effect before it would leave the exports unclean, and keep them whole.
    'var _isC = _interopRequireWildcard(require("./lib/isC"));',
    WILDCARD,
    "",
  ].join("\n"),
  "task.mjs": [
    'import api from "./index.js";',
    "export function task(s) {",
    "  return api.isA(s);",
    "}",
    "",
  ].join("\n"),
};

describe("yakcc emit: a Babel package's entry (#2128)", () => {
  it("keeps the module of the function read off the default import, and leaves the others out", async () => {
    vi.stubEnv("YAKCC_SPLIT_MODULES", "1");
    const embeddings = createOfflineEmbeddingProvider();
    const proj = join(dir, "bbl");
    for (const [f, s] of Object.entries(SOURCES)) {
      mkdirSync(join(proj, f, ".."), { recursive: true });
      writeFileSync(join(proj, f), s);
    }
    const registryPath = join(dir, "bbl.sqlite");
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
      await resolveGraphRoot(registry, "bbl/task.mjs#task"),
    ]);
    await registry.close();

    const kept = (id: string) =>
      closure.atoms.find((a) => a.module?.id.endsWith(`/${id}`))?.parts?.flatMap((p) => p.declares);
    expect(kept("lib/isA.js")).toContain("isA");
    // isB runs nothing observable at load: nothing of it is kept.
    expect(kept("lib/isB.js") ?? []).toEqual([]);
    // Babel's wildcard helper reads a module and runs it, nothing else, where its `_typeof` is
    // Babel's (DEC-SHAVE-INTEROP-WILDCARD-001): isC runs nothing at load, so the unread `_isC` and
    // the helpers only it calls are left out, and nothing of isC is kept.
    expect(kept("index.js")).not.toContain("_isC");
    expect(kept("index.js")).not.toContain("_interopRequireWildcard");
    expect(kept("lib/isC.js") ?? []).toEqual([]);

    const file = join(dir, "task.ts");
    writeFileSync(file, String(emitClosure(closure, "ts")[0]?.contents));
    const emitted = (await import(pathToFileURL(file).href)) as { task: (s: string) => boolean };
    const real = (await import(pathToFileURL(join(proj, "task.mjs")).href)) as {
      task: (s: string) => boolean;
    };
    for (const s of ["a", "b", "c", ""]) expect(emitted.task(s)).toBe(real.task(s));
  }, 900_000);
});
