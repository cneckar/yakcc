// SPDX-License-Identifier: Apache-2.0
// A CommonJS module whose functions are lone `const f = (…) => …` statements (semver's functions,
// nanoid's index.cjs) is stored as its statements (#2128, cause B). A function one of them binds
// that assigns another statement's binding (nanoid's `fillPool` assigning `pool`) is read from its
// module, where that binding is, not emitted apart from it.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { CollectingLogger } from "../index.js";
import { shave } from "./shave.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-emit-arrows-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

const SOURCES: Record<string, string> = {
  // nanoid's shape: module state a function assigns, read by the exported one.
  "pool.js": [
    "let pool, offset",
    "let fill = (n) => {",
    "  if (!pool || pool.length < n) {",
    "    pool = new Array(n * 4).fill(7)",
    "    offset = 0",
    "  }",
    "  offset += n",
    "}",
    "let take = (n) => {",
    "  fill(n)",
    "  return pool.slice(offset - n, offset).length",
    "}",
    "module.exports = { take }",
    "",
  ].join("\n"),
  // semver's shape: a module of one arrow, required by an index of many.
  "a.js": ["const a = (x) => x + 1", "module.exports = a", ""].join("\n"),
  "b.js": ["const b = (x) => x - 1", "module.exports = b", ""].join("\n"),
  "index.js": [
    "const a = require('./a.js')",
    "const b = require('./b.js')",
    "module.exports = { a, b }",
    "",
  ].join("\n"),
  "task.mjs": [
    'import { a } from "./index.js";',
    'import pool from "./pool.js";',
    "export function task(x) {",
    "  return a(x) + pool.take(2);",
    "}",
    "",
  ].join("\n"),
};

describe("yakcc emit: CommonJS modules of lone arrow statements (#2128)", () => {
  it("split; a function assigning module state is read from its module", async () => {
    vi.stubEnv("YAKCC_SPLIT_MODULES", "1");
    const embeddings = createOfflineEmbeddingProvider();
    const proj = join(dir, "arw");
    mkdirSync(proj, { recursive: true });
    for (const [f, s] of Object.entries(SOURCES)) writeFileSync(join(proj, f), s);
    const registryPath = join(dir, "arw.sqlite");
    expect(
      await shave([proj, "--offline", "--registry", registryPath], new CollectingLogger(), {
        embeddings,
      }),
    ).toBe(0);
    const { openRegistry } = await import("@yakcc/registry");
    const { collectClosure, resolveGraphRoot } = await import("@yakcc/compile");
    const { emitClosure } = await import("@yakcc/duc");
    const registry = await openRegistry(registryPath, { embeddings });
    const task = await collectClosure(registry, [
      await resolveGraphRoot(registry, "arw/task.mjs#task"),
    ]);
    // The export root of pool.js, as B10's need roots it.
    const take = await collectClosure(registry, [
      await resolveGraphRoot(registry, "arw/pool.js#take"),
    ]);
    await registry.close();

    const kept = (c: typeof task, id: string) =>
      c.atoms.find((a) => a.module?.id.endsWith(`/${id}`))?.parts?.flatMap((p) => p.declares);
    // b.js runs nothing: left out.
    expect(kept(task, "b.js") ?? []).toEqual([]);

    const run = async (c: typeof task, file: string, name: string) => {
      const f = join(dir, file);
      writeFileSync(f, String(emitClosure(c, "ts")[0]?.contents));
      return (await import(pathToFileURL(f).href))[name] as (x: number) => number;
    };
    expect((await run(task, "task.ts", "task"))(1)).toBe(4);
    expect(String(emitClosure(task, "ts")[0]?.contents)).not.toMatch(/x - 1/);
    expect((await run(take, "take.ts", "take"))(3)).toBe(3);
  }, 900_000);
});
