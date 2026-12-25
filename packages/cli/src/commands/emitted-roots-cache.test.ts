// SPDX-License-Identifier: Apache-2.0
// A project's emitted roots are kept beside its registry (#2347): `init` emits them once, and a new
// MCP server loads each candidate's code from the file instead of emitting it, so its first lookup
// runs its candidates within its budget. Each run is a new process, as each server is. A cache
// written by another build of the emitter is not read: its roots are emitted again.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { afterAll, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { shave } from "./shave.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-emitted-roots-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const cliDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** emitProjectRoots in a new process, as `init` runs it; returns how many roots emitted. */
function emitInNewProcess(registryPath: string): number {
  const out = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { emitProjectRoots } from "@yakcc/mcp-registry/prompt-search";
       console.log(await emitProjectRoots(${JSON.stringify(registryPath)}));`,
    ],
    { cwd: cliDir, encoding: "utf8" },
  );
  return Number(out.trim().split("\n").at(-1));
}

type Cache = {
  format: number;
  emitter: string;
  roots: Record<string, string | null>;
  catalog: string;
  keys: Record<string, string>;
};

describe("emitted roots kept on disk (#2347)", () => {
  it("are written once, read by a new process, and not read when another emitter wrote them", async () => {
    const proj = join(dir, "pkg");
    mkdirSync(proj, { recursive: true });
    writeFileSync(join(proj, "h.mjs"), "export function helper(x) {\n  return x * 2;\n}\n");
    writeFileSync(
      join(proj, "a.mjs"),
      'import { helper } from "./h.mjs";\nexport function twicePlusOne(x) {\n  return helper(x) + 1;\n}\n',
    );
    const registryPath = join(dir, "registry.sqlite");
    expect(
      await shave([proj, "--offline", "--registry", registryPath], new CollectingLogger(), {
        embeddings: createOfflineEmbeddingProvider(),
      }),
    ).toBe(0);
    const file = join(dir, "emitted-roots.cache.json");
    const read = (): Cache => JSON.parse(readFileSync(file, "utf8")) as Cache;

    const emitted = emitInNewProcess(registryPath);
    expect(emitted).toBeGreaterThanOrEqual(2);
    const first = read();
    expect(first.format).toBe(1);
    const code = Object.values(first.roots).filter((v): v is string => typeof v === "string");
    expect(code.length).toBeGreaterThanOrEqual(2);
    expect(code.some((c) => c.includes("function twicePlusOne"))).toBe(true);
    // Each root's key, with the catalog it was worked out from: a new server needs neither the
    // registry nor the closures to find a root's code while the catalog is the same.
    expect(first.catalog).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.keys(first.keys).some((id) => id.endsWith("#twicePlusOne"))).toBe(true);
    for (const key of Object.values(first.keys)) expect(first.roots).toHaveProperty([key]);

    // A new process loads every root from the file: what the file says is what it returns, and,
    // having emitted nothing, it leaves the file as it was.
    const marked: Cache = {
      ...first,
      roots: Object.fromEntries(
        Object.entries(first.roots).map(([k, v]) => [k, v === null ? null : `${v}\n// kept`]),
      ),
    };
    writeFileSync(file, JSON.stringify(marked));
    expect(emitInNewProcess(registryPath)).toBe(emitted);
    expect(read()).toEqual(marked);

    // Keys saved from another catalog (a shave since): not read, the closures collected again;
    // the code they find is the file's, as its keys are the closures' content.
    writeFileSync(file, JSON.stringify({ ...marked, catalog: "0".repeat(64), keys: {} }));
    expect(emitInNewProcess(registryPath)).toBe(emitted);
    expect(read()).toEqual(marked);

    // Written by another build of the emitter: not read, every root emitted afresh.
    writeFileSync(file, JSON.stringify({ ...marked, emitter: "another build" }));
    expect(emitInNewProcess(registryPath)).toBe(emitted);
    expect(read()).toEqual(first);
  }, 120_000);
});
