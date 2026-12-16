// SPDX-License-Identifier: Apache-2.0
// `yakcc emit --target ts` writes a closure's CommonJS modules as blocks of one scope (#2124): no
// loader, no `require` and no getter for a name that cannot change, each module run where its first
// `require` runs it, in the same order, and a module the closure cannot show that for keeps its
// loader. Whole modules and modules stored as their statements (#1958) both.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { CollectingLogger } from "../index.js";
import { shave } from "./shave.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-emit-hoist-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

/**
 * `main.js` runs `log.js`, then `b.js`, which runs `a.js` (a Node built-in's value in it), each
 * writing to the log as it runs; `order` reads the log, a count it assigns, and what the modules
 * export. `c1.js` and `c2.js` require each other: `c2` sees `c1`'s exports so far. `lazy.js`
 * requires a module inside a function, which may run later or never: its closure keeps loaders.
 */
const SOURCES: Record<string, string> = {
  "log.js": "var entries = [];\nmodule.exports = entries;\n",
  "a.js": [
    "var log = require('./log');",
    "log.push('a');",
    "var path = require('path');",
    "module.exports = { sep: path.sep, tag: 'A' };",
    "",
  ].join("\n"),
  "b.js": [
    "var log = require('./log');",
    "var a = require('./a');",
    "log.push('b' + a.tag);",
    "exports.b = 'B';",
    "",
  ].join("\n"),
  "main.js": [
    "var log = require('./log');",
    "log.push('main');",
    "var b = require('./b');",
    "var a = require('./a');",
    "log.push('end');",
    "var n = 0;",
    "function order() {",
    "  n++;",
    "  return log.join(',') + ':' + a.sep + b.b + n;",
    "}",
    "module.exports = { order: order };",
    "",
  ].join("\n"),
  "c1.js": [
    "exports.early = 1;",
    "var c2 = require('./c2');",
    "exports.late = 2;",
    "function cyc() {",
    "  return c2.seen;",
    "}",
    "exports.cyc = cyc;",
    "",
  ].join("\n"),
  "c2.js": "var c1 = require('./c1');\nexports.seen = c1.early + ':' + c1.late;\n",
  // bcryptjs's shape: a function assigned to a property, a root outside its module, reads the
  // module's own name. The module runs when the function first runs, not when the file loads.
  "api.js": [
    "var log = require('./log');",
    "globalThis.__hoistApiRuns = (globalThis.__hoistApiRuns || 0) + 1;",
    "var api = {};",
    "api.k = 2;",
    "api.get = function get(x) {",
    "  return x * api.k + log.length;",
    "};",
    "module.exports = api;",
    "",
  ].join("\n"),
  "lazy.js": [
    "var log = require('./log');",
    "var first = require('./a');",
    "function getA() {",
    "  return require('./a');",
    "}",
    "function later() {",
    "  return getA().tag + first.tag + log.length;",
    "}",
    "module.exports = { later: later };",
    "",
  ].join("\n"),
};

/** The package shaved (its modules split or whole), each root's TypeScript, and the package. */
async function emitted(name: string, split: boolean) {
  if (split) vi.stubEnv("YAKCC_SPLIT_MODULES", "1");
  const embeddings = createOfflineEmbeddingProvider();
  const proj = join(dir, name);
  mkdirSync(proj, { recursive: true });
  for (const [f, s] of Object.entries(SOURCES)) writeFileSync(join(proj, f), s);
  const registryPath = join(dir, `${name}.sqlite`);
  expect(
    await shave([proj, "--offline", "--registry", registryPath], new CollectingLogger(), {
      embeddings,
    }),
  ).toBe(0);
  const { openRegistry } = await import("@yakcc/registry");
  const { collectClosure, resolveGraphRoot } = await import("@yakcc/compile");
  const { emitClosure } = await import("@yakcc/duc");
  const registry = await openRegistry(registryPath, { embeddings });
  try {
    const text = async (file: string, root: string) =>
      String(
        emitClosure(
          await collectClosure(registry, [
            await resolveGraphRoot(registry, `${name}/${file}#${root}`),
          ]),
          "ts",
        )[0]?.contents,
      );
    return {
      order: await text("main.js", "order"),
      cyc: await text("c1.js", "cyc"),
      get: await text("api.js", "get"),
      // Split, a require inside a function's statement is not linked yet: a hole of the closure.
      later: split ? undefined : await text("lazy.js", "later"),
      pkg: createRequire(join(proj, "main.js")),
    };
  } finally {
    await registry.close();
  }
}

async function load<T>(name: string, text: string): Promise<T> {
  const file = join(dir, `${name}.ts`);
  writeFileSync(file, text);
  return (await import(pathToFileURL(file).href)) as T;
}

describe("yakcc emit --target ts: modules as blocks of one scope (#2124)", () => {
  for (const split of [false, true])
    it(`runs each module where its first require runs it, with no loader (${split ? "split" : "whole"} modules)`, async () => {
      const name = split ? "split" : "whole";
      const { order, cyc, get, later, pkg } = await emitted(name, split);
      for (const text of [order, cyc]) {
        expect(text).not.toMatch(/__yk_modules|__yk_require|function module_|\(\) => \(\{ exports/);
        expect(text).not.toMatch(/__yk_load_|__yk_read_/);
      }
      // The order the package runs its modules in, its count, and its built-in's value.
      const o = await load<{ order: () => string }>(`${name}-order`, order);
      const want = (pkg("./main.js") as { order: () => string }).order;
      expect(o.order()).toBe(want());
      expect(o.order()).toBe(want());
      expect(o.order()).toMatch(/^main,a,bA,end:\/B3$/);
      // A cycle: c2 runs inside c1, and sees c1's exports so far.
      const c = await load<{ cyc: () => string }>(`${name}-cyc`, cyc);
      expect(c.cyc()).toBe((pkg("./c1.js") as { cyc: () => string }).cyc());
      expect(c.cyc()).toBe("1:undefined");
      // A module only a function reads runs at its first read, once, as its loader ran it.
      expect(get).toMatch(/__yk_run_module_/);
      expect(get).not.toMatch(/__yk_modules|__yk_require|function module_/);
      const g = globalThis as { __hoistApiRuns?: number };
      g.__hoistApiRuns = 0;
      const a = await load<{ get: (x: number) => number }>(`${name}-get`, get);
      expect(g.__hoistApiRuns).toBe(0);
      // Its own program: nothing has logged, so log.length is 0.
      expect(a.get(5)).toBe(10);
      expect(a.get(6)).toBe(12);
      expect(g.__hoistApiRuns).toBe(1);
      // A require inside a function: the loaders are kept, and it runs as the package does.
      if (later === undefined) return;
      expect(later).toMatch(/function module_/);
      const l = await load<{ later: () => string }>(`${name}-later`, later);
      // Run on its own, the package logs `a` once (here its log is main.js's too, run above).
      expect(l.later()).toBe("AA1");
    }, 900_000);
});
