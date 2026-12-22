// SPDX-License-Identifier: Apache-2.0
// `yakcc emit --target ts` writes a closure's modules flat (#2348): where no module reads its
// CommonJS wrapper, runs only when a function first reads it, or declares a name another module
// or atom of the file has, its statements are the file's own, where its block would have run. No
// module object, no `module`/`exports`, no `M.b[...]` give-outs; an ES module's imports are reads
// by name. The text runs as the package does, and its root lifts back to the same graph.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { CollectingLogger } from "../index.js";
import { shave } from "./shave.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-emit-flat-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

/**
 * `bytes`'s shape: module-level constants (a shift, a regex, an object of them) a function reads,
 * the function given out through `module.exports`. `esm/`: an ES module importing a constant and a
 * function from another, under its own name and another, and computing a constant from them as it
 * loads, which its function reads.
 */
const SOURCES: Record<string, string> = {
  "fmt.js": [
    "'use strict';",
    "var unit = 1 << 10;",
    "var thousands = /\\B(?=(\\d{3})+(?!\\d))/g;",
    "var map = { b: 1, kb: unit };",
    "function group(s) {",
    "  return s.replace(thousands, ',');",
    "}",
    "function fmt(value) {",
    "  return group(String(Math.round(value / map.kb))) + 'KB';",
    "}",
    "module.exports.fmt = fmt;",
    "",
  ].join("\n"),
  "esm/consts.mjs": "export const K = 3;\nexport function triple(x) {\n  return x * K;\n}\n",
  "esm/use.mjs": [
    "import { K, triple as t3 } from './consts.mjs';",
    "const BASE = t3(K);",
    "export function use(x) {",
    "  return t3(x) + BASE;",
    "}",
    "",
  ].join("\n"),
};

async function emitted(name: string) {
  vi.stubEnv("YAKCC_SPLIT_MODULES", "1");
  const embeddings = createOfflineEmbeddingProvider();
  const proj = join(dir, name);
  mkdirSync(join(proj, "esm"), { recursive: true });
  writeFileSync(join(proj, "package.json"), JSON.stringify({ name, version: "1.0.0" }));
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
    const one = async (root: string) => {
      const ref = await resolveGraphRoot(registry, `${name}/${root}`);
      const text = String(emitClosure(await collectClosure(registry, [ref]), "ts")[0]?.contents);
      return { text, ref };
    };
    return {
      fmt: await one("fmt.js#fmt"),
      use: await one("esm/use.mjs#use"),
      registry,
      pkg: createRequire(join(proj, "fmt.js")),
    };
  } catch (e) {
    await registry.close();
    throw e;
  }
}

async function load<T>(name: string, text: string): Promise<T> {
  const file = join(dir, `${name}.ts`);
  writeFileSync(file, text);
  return (await import(pathToFileURL(file).href)) as T;
}

describe("yakcc emit --target ts: modules flat in the file's scope (#2348)", () => {
  it("writes a module's statements as the file's own: no module object, the same results", async () => {
    const { fmt, use, registry, pkg } = await emitted("flatpkg");
    try {
      for (const { text } of [fmt, use]) {
        expect(text).not.toMatch(/\bmodule_[0-9a-f]{12}\b/);
        expect(text).not.toMatch(/\blet (?:module|exports)\b/);
        expect(text).not.toMatch(/\.b\[/);
        expect(text).not.toContain("(#2124)");
        // `"use strict"` writes nothing: no empty block is left for it.
        expect(text).not.toMatch(/^[ \t]*\{\n[ \t]*\}$/m);
      }
      // Its constants and helper are declared once, in the file's scope.
      expect(fmt.text).toMatch(/^let unit\b/m);
      expect(fmt.text).toMatch(/^function group\(/m);
      expect(fmt.text).toMatch(/^export \{ fmt \};$/m);
      const f = await load<{ fmt: (v: number) => string }>("flat-fmt", fmt.text);
      const real = pkg("./fmt.js") as { fmt: (v: number) => string };
      for (const v of [0, 512, 1024, 5_000_000, 1_234_567_890]) expect(f.fmt(v)).toBe(real.fmt(v));
      // The ES import read by name: the renamed function under its own name too.
      expect(use.text).toMatch(/^const t3 = triple;$/m);
      const u = await load<{ use: (x: number) => number }>("flat-use", use.text);
      expect(u.use(5)).toBe(24);

      // The root lifts back to the graph it was emitted from: what is emitted is what was stored.
      const { liftAtom, graphIdentity } = await import("@yakcc/duc");
      const body = /^function fmt\([\s\S]*?^}$/m.exec(fmt.text)?.[0];
      expect(body).toBeDefined();
      const row = await registry.getDucImplementation(fmt.ref.specHash, fmt.ref.graphRoot);
      expect(graphIdentity(liftAtom(body as string))).toBe(row?.graphIdentity);
    } finally {
      await registry.close();
    }
  });
});
