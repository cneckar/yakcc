// SPDX-License-Identifier: Apache-2.0
// `yakcc emit --target ts` leaves out an ES module's top-level value that nothing reads where
// making it runs nothing (#2348, DEC-EMIT-EXPORTS-AS-BINDINGS-001 item 9): pure-xxhash's
// `const encoder = new TextEncoder();`, which its roots never read. A name another module imports,
// under its own name or another, is kept (a value whose making could run code stays: the unit test
// in packages/duc's exports-bindings.test.ts).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { CollectingLogger } from "../index.js";
import { shave } from "./shave.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-emit-unread-es-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

const SOURCES: Record<string, string> = {
  "esm/words.mjs": [
    "const encoder = new TextEncoder();",
    "const table = new Uint32Array(16);",
    "export const WIDTH = 4;",
    "export function pad(s) {",
    "  return s.padStart(WIDTH, '0');",
    "}",
    "",
  ].join("\n"),
  "esm/use.mjs": [
    "import { pad as fill, WIDTH } from './words.mjs';",
    "export function use(n) {",
    "  return fill(String(n)) + WIDTH;",
    "}",
    "",
  ].join("\n"),
};

describe("yakcc emit --target ts: an ES module's value nothing reads (#2348)", () => {
  it("leaves out what is made without running code and keeps what another module imports", async () => {
    vi.stubEnv("YAKCC_SPLIT_MODULES", "1");
    const embeddings = createOfflineEmbeddingProvider();
    const name = "unreadpkg";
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
      const ref = await resolveGraphRoot(registry, `${name}/esm/use.mjs#use`);
      const text = String(emitClosure(await collectClosure(registry, [ref]), "ts")[0]?.contents);
      expect(text).not.toMatch(/\bencoder\b|\btable\b/);
      expect(text).toMatch(/\bWIDTH\b/);
      const file = join(dir, "unread-use.ts");
      writeFileSync(file, text);
      const m = (await import(pathToFileURL(file).href)) as { use: (n: number) => string };
      expect(m.use(7)).toBe("00074");
    } finally {
      await registry.close();
    }
  });
});
