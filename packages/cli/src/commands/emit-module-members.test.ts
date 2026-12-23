// SPDX-License-Identifier: Apache-2.0
// A function root whose own module sets its members where the module runs (#2396, deepmerge-json's
// `merge.clone = function …`) is read from that module: the emitted function has the members its
// package gives it, whole modules and modules stored as their statements both.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { CollectingLogger } from "../index.js";
import { shave } from "./shave.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-emit-module-members-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

const SOURCE = [
  "function inner(x) { return merge.clone(x); }",
  "function merge(a, b) { return b === undefined ? inner(a) : [a, b]; }",
  "merge.clone = function (x) { return [x, x]; };",
  "module.exports = merge;",
  "",
].join("\n");

// buffer-crc32's `crc32.signed = function …`: a function nothing in its module reads, its members
// set on it directly (no cell).
const DIRECT = [
  "function _crc(x) { return x * 2; }",
  "function crc() { return _crc.apply(null, arguments) + 1; }",
  "crc.signed = function () { return _crc.apply(null, arguments); };",
  "module.exports = crc;",
  "",
].join("\n");

/** `dm.js#merge` shaved (modules whole or split) and emitted as TypeScript, and the package's. */
async function emitted(name: string, split: boolean, source = SOURCE, root = "merge") {
  if (split) vi.stubEnv("YAKCC_SPLIT_MODULES", "1");
  const embeddings = createOfflineEmbeddingProvider();
  const proj = join(dir, name);
  mkdirSync(proj, { recursive: true });
  writeFileSync(join(proj, "dm.js"), source);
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
    const closure = await collectClosure(registry, [
      await resolveGraphRoot(registry, `${name}/dm.js#${root}`),
    ]);
    const text = String(emitClosure(closure, "ts")[0]?.contents);
    const file = join(dir, `${name}.ts`);
    writeFileSync(file, text);
    const m = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
    return { merge: m[root] as (a: unknown, b?: unknown) => unknown, text };
  } finally {
    await registry.close();
  }
}

describe("yakcc emit: a function root whose module sets its members (#2396)", () => {
  const pkg = createRequire(join(dir, "x.js"));
  it.each([
    ["whole", false],
    ["split", true],
  ])("modules %s: the function has the members its module gives it", async (mode, split) => {
    const { merge, text } = await emitted(`members-${mode}`, split);
    writeFileSync(join(dir, `pkg-${mode}.js`), SOURCE);
    const original = pkg(join(dir, `pkg-${mode}.js`)) as (a: unknown, b?: unknown) => unknown;
    expect(typeof merge, text).toBe("function");
    expect(merge(1), text).toEqual(original(1));
    expect(merge(1, 2)).toEqual(original(1, 2));
  });

  it.each([
    ["whole", false],
    ["split", true],
  ])(
    "modules %s: members set on a function never rebound (buffer-crc32, #2348)",
    async (mode, split) => {
      const { merge: crc, text } = await emitted(`direct-${mode}`, split, DIRECT, "crc");
      writeFileSync(join(dir, `direct-${mode}.js`), DIRECT);
      const original = pkg(join(dir, `direct-${mode}.js`)) as ((x: number) => number) & {
        signed: (x: number) => number;
      };
      const emittedCrc = crc as unknown as typeof original;
      expect(emittedCrc(5), text).toBe(original(5));
      expect(typeof emittedCrc.signed, text).toBe("function");
      expect(emittedCrc.signed(5)).toBe(original.signed(5));
    },
  );
});
