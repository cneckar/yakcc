// SPDX-License-Identifier: MIT
// `yakcc roots` (#1657): each root listed with the holes of its closure, which `yakcc emit` refuses.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { afterAll, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { roots } from "./roots.js";
import { shave } from "./shave.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-roots-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("yakcc roots: closure holes (#1657)", () => {
  it("lists a name no link reaches as a hole, and none for a closure that is whole", async () => {
    const embeddings = createOfflineEmbeddingProvider();
    const proj = join(dir, "proj");
    mkdirSync(join(proj, "src"), { recursive: true });
    writeFileSync(
      join(proj, "src", "a.ts"),
      [
        "/** Add. */",
        "export function add(a: number, b: number): number {",
        "  return a + b;",
        "}",
        "/** Twice the sum. */",
        "export function twice(a: number, b: number): number {",
        "  return add(a, b) * 2;",
        "}",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(proj, "src", "b.ts"),
      "/** Uses an undefined helper. */\nexport function viaMissing(x: number): number {\n  return missing(x) + 1;\n}\n",
    );
    const registryPath = join(dir, "registry.sqlite");
    const shaved = new CollectingLogger();
    const code = await shave([proj, "--offline", "--registry", registryPath], shaved, {
      embeddings,
    });
    // The gate refuses b.ts's atom (an unresolved name); its root is still cataloged.
    expect(code).toBe(0);
    expect(shaved.logLines).toContain("  refused: 1");
    expect(shaved.logLines).toContain("  roots: 3 named (3 exported, 3 with a graph) as proj");
    const listed = new CollectingLogger();
    expect(await roots(["proj", "--registry", registryPath], listed, { embeddings })).toBe(0);
    const line = (name: string) => listed.logLines.find((l) => l.includes(`proj › ${name}(`));
    expect(line("viaMissing")).toMatch(/; holes: missing\)$/);
    expect(line("twice")).toMatch(/\(closure 1, \d+ chars\)$/);
    expect(line("add")).toMatch(/\(closure 0, \d+ chars\)$/);
  }, 180_000);
});
