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
    expect(
      shaved.logLines.some((l) =>
        l.startsWith("  roots: 3 named (3 exported, 3 with a graph) as proj"),
      ),
    ).toBe(true);
    const listed = new CollectingLogger();
    expect(await roots(["proj", "--registry", registryPath], listed, { embeddings })).toBe(0);
    const line = (name: string) => listed.logLines.find((l) => l.includes(`proj › ${name}(`));
    expect(line("viaMissing")).toMatch(/; holes: missing\)$/);
    expect(line("twice")).toMatch(/\(closure 1, \d+ chars\)$/);
    expect(line("add")).toMatch(/\(closure 0, \d+ chars\)$/);
  }, 180_000);

  it("a module-level name a root reads, bound by a require, is no hole (DEC-SHAVE-MODULE-ATOMS-001)", async () => {
    const embeddings = createOfflineEmbeddingProvider();
    const proj = join(dir, "cjs");
    mkdirSync(proj, { recursive: true });
    writeFileSync(join(proj, "limits.js"), "const LIMIT = 10;\nmodule.exports = { LIMIT };\n");
    writeFileSync(
      join(proj, "clamp.js"),
      "const { LIMIT } = require('./limits');\n/** Clamp to the limit. */\nfunction clamp(x) {\n  return x > LIMIT ? LIMIT : x;\n}\nmodule.exports = { clamp };\n",
    );
    const registryPath = join(dir, "cjs.sqlite");
    const shaved = new CollectingLogger();
    expect(
      await shave([proj, "--offline", "--registry", registryPath], shaved, { embeddings }),
    ).toBe(0);
    expect(shaved.logLines.some((l) => l.endsWith("; 2 of 2 modules stored whole"))).toBe(true);
    const listed = new CollectingLogger();
    expect(await roots(["cjs", "--registry", registryPath], listed, { embeddings })).toBe(0);
    expect(listed.logLines.find((l) => l.includes("cjs › clamp("))).toMatch(
      /\(closure \d+, \d+ chars\)$/,
    );
  }, 180_000);

  it("a file's atoms link a name its module binds to the module's atom, as its roots do (#1657)", async () => {
    // semver: count.js stores `const Range = require('./range')` as an atom of its own; satisfies.js
    // then matches it, and its function's atom (stored beside its root, under the same contract)
    // linked `Range` to that lone statement, whose `require` has no module record: a hole.
    const embeddings = createOfflineEmbeddingProvider();
    const proj = join(dir, "sat");
    mkdirSync(proj, { recursive: true });
    writeFileSync(
      join(proj, "range.js"),
      "class Range {\n  constructor(r) {\n    this.r = r;\n  }\n  test(v) {\n    return v === this.r;\n  }\n}\nmodule.exports = Range;\n",
    );
    writeFileSync(
      join(proj, "count.js"),
      "const Range = require('./range')\nconst count = (versions, range) => {\n  let n = 0\n  for (const v of versions) {\n    if (new Range(range).test(v)) {\n      n++\n    } else if (v === null) {\n      throw new Error('null')\n    }\n  }\n  return n\n}\nmodule.exports = count\n",
    );
    writeFileSync(
      join(proj, "satisfies.js"),
      "'use strict'\n\nconst Range = require('./range')\nconst satisfies = (version, range, options) => {\n  try {\n    range = new Range(range, options)\n  } catch (er) {\n    return false\n  }\n  return range.test(version)\n}\nmodule.exports = satisfies\n",
    );
    const registryPath = join(dir, "sat.sqlite");
    expect(
      await shave([proj, "--offline", "--registry", registryPath], new CollectingLogger(), {
        embeddings,
      }),
    ).toBe(0);
    const { openRegistry } = await import("@yakcc/registry");
    const { collectClosure } = await import("@yakcc/compile");
    const registry = await openRegistry(registryPath, { embeddings });
    try {
      // Every implementation of satisfies's contract (its root, and its function's atom) closes:
      // either can be the one a closure through a link to satisfies chooses.
      const root = (await registry.listRootNames("sat")).find((r) => r.name === "satisfies");
      const spec = (await registry.findDucImplementationsByRoot(root?.graphRoot ?? ""))[0]
        ?.specHash;
      const impls = await registry.listDucImplementations(spec ?? "");
      expect(impls.length).toBeGreaterThan(1);
      for (const graphRoot of impls)
        await expect(
          collectClosure(registry, [{ specHash: spec ?? "", graphRoot }]),
        ).resolves.toBeDefined();
    } finally {
      await registry.close();
    }
    const listed = new CollectingLogger();
    expect(await roots(["sat", "--registry", registryPath], listed, { embeddings })).toBe(0);
    for (const l of listed.logLines) expect(l).not.toContain("holes:");
  }, 180_000);
});
