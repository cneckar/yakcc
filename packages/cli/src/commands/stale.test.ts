/**
 * `yakcc stale` (#1570, DEC-CLI-STALE-001): shave a package, change one source file, and the check
 * flags exactly that file's roots; --reshave shaves it again and records the replaced roots as
 * superseded.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { openRegistry } from "@yakcc/registry";
import { afterAll, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { shave } from "./shave.js";
import { stale } from "./stale.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-stale-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("yakcc stale (#1570)", () => {
  it("records source identity, flags exactly the changed file's roots, and reshaves", async () => {
    const embeddings = createOfflineEmbeddingProvider();
    const proj = join(dir, "proj");
    mkdirSync(join(proj, "src"), { recursive: true });
    writeFileSync(join(proj, "package.json"), JSON.stringify({ name: "proj", version: "1.2.3" }));
    writeFileSync(
      join(proj, "src", "a.ts"),
      "/** Add. */\nexport function add(a: number, b: number): number {\n  return a + b;\n}\n",
    );
    writeFileSync(
      join(proj, "src", "b.ts"),
      "/** Negate. */\nexport function neg(a: number): number {\n  return -a;\n}\n",
    );
    const registryPath = join(dir, "r.sqlite");
    expect(
      await shave([proj, "--offline", "--registry", registryPath], new CollectingLogger(), {
        embeddings,
      }),
    ).toBe(0);

    // Source identity: version, hash and time per file (no git checkout here: no commit).
    const reg = await openRegistry(registryPath, { embeddings });
    const sources = (await reg.listSources?.()) ?? [];
    const before = new Map((await reg.listRootNames("proj@1.2.3")).map((r) => [r.id, r.graphRoot]));
    await reg.close();
    expect(sources.map((s) => [s.pkg, s.file, s.version, s.commit])).toEqual([
      ["proj@1.2.3", "src/a.ts", "1.2.3", null],
      ["proj@1.2.3", "src/b.ts", "1.2.3", null],
    ]);
    expect(sources.every((s) => /^[0-9a-f]{64}$/.test(s.sha256) && s.shavedAt > 0)).toBe(true);

    const clean = new CollectingLogger();
    expect(await stale(["--registry", registryPath], clean, { embeddings })).toBe(0);
    expect(clean.logLines[0]).toMatch(/^Nothing is stale/);

    // Change one file: exactly its root is flagged.
    writeFileSync(
      join(proj, "src", "a.ts"),
      "/** Add. */\nexport function add(a: number, b: number): number {\n  return a + b + 1;\n}\n",
    );
    const flagged = new CollectingLogger();
    expect(await stale(["--registry", registryPath], flagged, { embeddings })).toBe(2);
    expect(flagged.logLines[0]).toMatch(
      /^proj@1\.2\.3 .*: 1 changed, 0 removed, 1 roots affected$/,
    );
    expect(flagged.logLines.slice(1).map((l) => l.trim().replace(/\s+/g, " "))).toEqual([
      "changed src/a.ts",
      expect.stringMatching(/^root [0-9a-f]{12} src\/a\.ts#add$/),
    ]);

    // Reshave: clean again, and the old root of add is superseded by the new one.
    const reshaved = new CollectingLogger();
    expect(
      await stale(["--registry", registryPath, "--reshave", "--offline"], reshaved, {
        embeddings,
      }),
    ).toBe(0);
    expect(reshaved.logLines.some((l) => l.startsWith("  superseded: 1 roots"))).toBe(true);
    expect(await stale(["--registry", registryPath], new CollectingLogger(), { embeddings })).toBe(
      0,
    );
    const after = await openRegistry(registryPath, { embeddings });
    const now = new Map((await after.listRootNames("proj@1.2.3")).map((r) => [r.id, r.graphRoot]));
    const oldAdd = before.get("src/a.ts#add") as string;
    expect(now.get("src/a.ts#add")).not.toBe(oldAdd);
    expect((await after.successorsOf?.([oldAdd]))?.get(oldAdd)).toBe(now.get("src/a.ts#add"));
    expect(now.get("src/b.ts#neg")).toBe(before.get("src/b.ts#neg"));
    await after.close();
  }, 180_000);

  it("leaves out a seed's rows, which were shaved elsewhere (#2634)", async () => {
    const embeddings = createOfflineEmbeddingProvider();
    const seeded = join(dir, "seeded.sqlite");
    const reg = await openRegistry(seeded, { embeddings });
    await reg.replaceSources?.("bytes@3.1.2", [
      {
        pkg: "bytes@3.1.2",
        file: "index.js",
        version: "3.1.2",
        commit: null,
        sha256: "0".repeat(64),
        shavedAt: 1,
        rootPath: "",
        licence: "MIT",
      },
    ]);
    await reg.close();
    const out = new CollectingLogger();
    expect(await stale(["--registry", seeded], out, { embeddings })).toBe(0);
    expect(out.logLines[0]).toMatch(/^No shaved sources are recorded/);
  });
});
