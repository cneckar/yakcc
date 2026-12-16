// SPDX-License-Identifier: Apache-2.0
// #2128: of a module stored as its statements, a root keeps only the exports it reads. A module
// required for `ns.a` (directly, by destructuring, or through a binding the root's statements
// read only by member) keeps the write of `exports.a` and what it reaches, not every export's; a
// module object that escapes (passed to a call, read by a computed key) keeps every export, as
// before. Each closure runs as the package does.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { afterAll, describe, expect, it, vi } from "vitest";
import { CollectingLogger } from "../index.js";
import { shave } from "./shave.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-emit-split-exports-"));
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const SOURCES: Record<string, string> = {
  // Babel's and TypeScript's CommonJS shapes: exports written by name, and one by a getter.
  "ns.js": [
    '"use strict";',
    "exports.small = function small(x) {",
    "  return x + 1;",
    "};",
    "exports.big = function big(x) {",
    "  return helperA(x) + 1000;",
    "};",
    "function helperA(x) {",
    "  return x * 2;",
    "}",
    'Object.defineProperty(exports, "viaGetter", {',
    "  enumerable: true,",
    "  get: function () {",
    "    return extra;",
    "  },",
    "});",
    "function extra(x) {",
    "  return x * 7;",
    "}",
    "",
  ].join("\n"),
  // Reads `ns.small` through a binding.
  "member.js": [
    "var ns = require('./ns');",
    "function useSmall(x) {",
    "  return ns.small(x);",
    "}",
    "module.exports = { useSmall: useSmall };",
    "",
  ].join("\n"),
  // Reads `viaGetter` by destructuring the require.
  "destructure.js": [
    "var { viaGetter } = require('./ns');",
    "function useGetter(x) {",
    "  return viaGetter(x);",
    "}",
    "module.exports = { useGetter: useGetter };",
    "",
  ].join("\n"),
  // Passes the module object to a call: every export is read.
  "escape.js": [
    "var ns = require('./ns');",
    "function useAll(x) {",
    "  return Object.keys(ns).length * 100 + ns.small(x);",
    "}",
    "module.exports = { useAll: useAll };",
    "",
  ].join("\n"),
};

async function closures() {
  vi.stubEnv("YAKCC_SPLIT_MODULES", "1");
  const embeddings = createOfflineEmbeddingProvider();
  const proj = join(dir, "nspkg");
  mkdirSync(proj, { recursive: true });
  for (const [f, s] of Object.entries(SOURCES)) writeFileSync(join(proj, f), s);
  const registryPath = join(dir, "nspkg.sqlite");
  expect(
    await shave([proj, "--offline", "--registry", registryPath], new CollectingLogger(), {
      embeddings,
    }),
  ).toBe(0);
  const { openRegistry } = await import("@yakcc/registry");
  const { collectClosure } = await import("@yakcc/compile");
  const { emitClosure } = await import("@yakcc/duc");
  const registry = await openRegistry(registryPath, { embeddings });
  try {
    const of = async (name: string) => {
      const r = (await registry.listRootNames("nspkg")).find(
        (x) => x.name === name && x.graphRoot !== null,
      );
      const spec = (await registry.findDucImplementationsByRoot(r?.graphRoot ?? ""))[0]
        ?.specHash as string;
      const closure = await collectClosure(registry, [
        { specHash: spec, graphRoot: r?.graphRoot as string },
      ]);
      const ts = String(emitClosure(closure, "ts")[0]?.contents);
      const file = join(dir, `${name}.ts`);
      writeFileSync(file, ts);
      const mod = (await import(pathToFileURL(file).href)) as Record<string, (x: number) => number>;
      return { ts, run: mod[name] as (x: number) => number };
    };
    return {
      member: await of("useSmall"),
      destructure: await of("useGetter"),
      escape: await of("useAll"),
      pkg: (f: string) =>
        createRequire(join(proj, f))(`./${f}`) as Record<string, (x: number) => number>,
    };
  } finally {
    await registry.close();
  }
}

describe("yakcc emit: a split module keeps only the exports read (#2128)", () => {
  it("narrows to the members read, refuses to narrow an object that escapes, and runs as the package does", async () => {
    const { member, destructure, escape: escaped, pkg } = await closures();
    // `ns.small` through a binding: `exports.small` kept; `big`, `helperA`, the getter and
    // `extra` left out.
    expect(member.ts).toMatch(/\.small = /);
    expect(member.ts).not.toMatch(/big|helperA|viaGetter|extra/);
    expect(member.run(4)).toBe(pkg("member.js").useSmall?.(4));
    // Destructured `viaGetter`: the getter's definition and `extra`, not `small` or `big`.
    expect(destructure.ts).toMatch(/viaGetter/);
    expect(destructure.ts).toMatch(/extra/);
    expect(destructure.ts).not.toMatch(/\.small = |big|helperA/);
    expect(destructure.run(3)).toBe(pkg("destructure.js").useGetter?.(3));
    // The module object passed to `Object.keys`: every export kept, the same count as the
    // package's.
    expect(escaped.ts).toMatch(/big/);
    expect(escaped.ts).toMatch(/viaGetter/);
    expect(escaped.run(4)).toBe(pkg("escape.js").useAll?.(4));
    expect(escaped.run(4)).toBe(305);
  }, 900_000);
});
