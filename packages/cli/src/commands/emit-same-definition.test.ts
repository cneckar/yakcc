// SPDX-License-Identifier: Apache-2.0
// The same definition in several modules stored as their statements (#2348: react-native-uuid's
// `dist/cjs/utils.js` and `dist/esm/utils.js`): a root is read from the module the root catalog
// names it in, so what is emitted does not depend on what else the catalog holds (the starter
// pack's seed prunes its catalog to the admitted roots, and admission's does not).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { CollectingLogger } from "../index.js";
import { shave } from "./shave.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-emit-same-definition-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

/**
 * A module whose function, an arrow its statement binds, reads a table its other statements fill
 * when it runs: in CommonJS, and as an ES module (`esm/`), as TypeScript builds a package both ways.
 */
const SOURCES: Record<string, string> = {
  "cjs/utils.js": [
    '"use strict";',
    'Object.defineProperty(exports, "__esModule", { value: true });',
    "exports.lookup = void 0;",
    "const table = {};",
    "for (let i = 0; i < 4; i++) {",
    "    table[i] = i * 10;",
    "}",
    "const lookup = (k) => {",
    "    return table[k];",
    "};",
    "exports.lookup = lookup;",
    "",
  ].join("\n"),
  "esm/utils.js": [
    "const table = {};",
    "for (let i = 0; i < 4; i++) {",
    "    table[i] = i * 10;",
    "}",
    "export const lookup = (k) => {",
    "    return table[k];",
    "};",
    "",
  ].join("\n"),
  "esm/package.json": '{ "type": "module" }\n',
};

/** `pkg/cjs/utils.js#lookup` emitted from a registry holding `files`, and the closure's shape. */
async function emitted(name: string, files: string[]) {
  vi.stubEnv("YAKCC_SPLIT_MODULES", "1");
  const embeddings = createOfflineEmbeddingProvider();
  // The same package name in both registries: a module's name in the text is by its id.
  const proj = join(dir, name, "pkg");
  for (const f of files) {
    mkdirSync(join(proj, f, ".."), { recursive: true });
    writeFileSync(join(proj, f), SOURCES[f] as string);
  }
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
      await resolveGraphRoot(registry, "pkg/cjs/utils.js#lookup"),
    ]);
    const text = String(emitClosure(closure, "ts")[0]?.contents);
    return {
      text,
      lookup: closure.atoms.find((a) => a.name === "lookup"),
    };
  } finally {
    await registry.close();
  }
}

describe("yakcc emit: one definition in several modules (#2348)", () => {
  it("reads the root from the module the catalog names, whatever else the catalog holds", async () => {
    const both = await emitted("both", ["cjs/utils.js", "esm/utils.js", "esm/package.json"]);
    const one = await emitted("one", ["cjs/utils.js"]);
    // Read from its own module, as a definition the module binds.
    expect(both.lookup?.binding, both.text).toBeDefined();
    expect(both.text).toBe(one.text);
    const file = join(dir, "both.ts");
    writeFileSync(file, both.text);
    const m = (await import(pathToFileURL(file).href)) as { lookup: (k: number) => unknown };
    expect(m.lookup(3)).toBe(30);
  });
});
