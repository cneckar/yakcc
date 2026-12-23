// SPDX-License-Identifier: Apache-2.0
// A closure carries each atom's contract names to the emitter (DEC-CONTRACT-SOURCE-NAMES-001,
// #2348): a module stored as its statements has them on each part, for every function in it,
// inner functions and class members included, keyed as the emitter names the values.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { CollectingLogger } from "../index.js";
import { shave } from "./shave.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-closure-names-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

const SOURCES: Record<string, string> = {
  "diff.js": [
    '"use strict";',
    "class Differ {",
    "  constructor(options) {",
    "    this.options = options;",
    "  }",
    "  diff(oldStr, newStr) {",
    "    return [oldStr, newStr].map((part, index) => part.length + index);",
    "  }",
    "}",
    "function sizes(left, right) {",
    "  return new Differ({}).diff(left, right);",
    "}",
    "module.exports = { sizes };",
    "",
  ].join("\n"),
};

describe("a closure carries its atoms' contract names (DEC-CONTRACT-SOURCE-NAMES-001)", () => {
  it("each part of a module stored as its statements has its contract's names, class members' and inner functions' included", async () => {
    vi.stubEnv("YAKCC_SPLIT_MODULES", "1");
    const embeddings = createOfflineEmbeddingProvider();
    const proj = join(dir, "names");
    mkdirSync(proj, { recursive: true });
    for (const [f, s] of Object.entries(SOURCES)) writeFileSync(join(proj, f), s);
    const registryPath = join(dir, "names.sqlite");
    expect(
      await shave([proj, "--offline", "--registry", registryPath], new CollectingLogger(), {
        embeddings,
      }),
    ).toBe(0);
    const { openRegistry } = await import("@yakcc/registry");
    const { collectClosure, resolveGraphRoot } = await import("@yakcc/compile");
    const registry = await openRegistry(registryPath, { embeddings });
    try {
      const closure = await collectClosure(registry, [
        await resolveGraphRoot(registry, "names/diff.js#sizes"),
      ]);
      const parts = closure.atoms.flatMap((a) => a.parts ?? []);
      const differ = parts.find((p) => p.declares.includes("Differ"));
      const sizes = parts.find((p) => p.declares.includes("sizes"));
      const values = (names: Readonly<Record<string, string>> | undefined) =>
        Object.values(names ?? {}).sort();
      // The class's constructor and method parameters, and the inner arrow's.
      expect(values(differ?.names)).toEqual(
        expect.arrayContaining(["index", "newStr", "oldStr", "options", "part"]),
      );
      expect(values(sizes?.names)).toEqual(expect.arrayContaining(["left", "right"]));
      // Every key is the emitter's own name for a value inside a function of the part: `$n…_v…`
      // for a class member or inner function, as the emitter writes them.
      for (const k of Object.keys(differ?.names ?? {})) expect(k).toMatch(/^\$(?:n\d+_)+v\d+$/);
    } finally {
      await registry.close();
    }
  }, 180_000);
});
