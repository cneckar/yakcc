// SPDX-License-Identifier: Apache-2.0
// `yakcc roots` (#1657): each root listed with the holes of its closure, which `yakcc emit` refuses.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import Database from "better-sqlite3";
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

  it("a file's atoms link a name its module binds to the module's atom, as its roots do; every implementation of the root's contract and of its function atom's closes, and a lookup finds the function once (#1657, #2454)", async () => {
    // semver: count.js stores `const Range = require('./range')` as an atom of its own; satisfies.js
    // then matches it, and its function's atom (stored beside its root) linked `Range` to that lone
    // statement, whose `require` has no module record: a hole.
    // Since names entered contracts (#2454, DEC-CONTRACT-SOURCE-NAMES-001), the root's contract
    // carries the source's names and the function atom's does not: two contracts, not one. What
    // this protects is unchanged and widened to both: whichever implementation a closure through a
    // link chooses, it closes, and no root lists a hole. And a user's lookup still finds the
    // function once, not once per contract (the steward, #1667 12-23 04:10).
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
      // The root's contract, and the function atom's: the contracts named for satisfies.
      const root = (await registry.listRootNames("sat")).find((r) => r.name === "satisfies");
      const rootSpec = (await registry.findDucImplementationsByRoot(root?.graphRoot ?? ""))[0]
        ?.specHash;
      expect(rootSpec).toBeDefined();
      const contractName = async (spec: string): Promise<string | undefined> => {
        const bytes = await registry.getDucContract(spec);
        return bytes === null || bytes === undefined
          ? undefined
          : (JSON.parse(Buffer.from(bytes).toString("utf8")) as { name?: string }).name;
      };
      // The root's, from the catalog; the function atom's, from the contracts with a block (the
      // root's has none: a root is stored as a graph, not searched as a block).
      expect((await contractName(rootSpec ?? ""))?.startsWith("arrow-const-satisfies-")).toBe(true);
      const satisfiesSpecs = new Set<string>([rootSpec ?? ""]);
      for (const spec of await registry.enumerateSpecs())
        if ((await contractName(spec))?.startsWith("arrow-const-satisfies-"))
          satisfiesSpecs.add(spec);
      expect(satisfiesSpecs.size).toBe(2);
      // Every implementation of each closes: any can be the one a closure through a link chooses.
      for (const spec of satisfiesSpecs) {
        const impls = await registry.listDucImplementations(spec);
        expect(impls.length).toBeGreaterThan(0);
        for (const graphRoot of impls)
          await expect(
            collectClosure(registry, [{ specHash: spec, graphRoot }]),
          ).resolves.toBeDefined();
      }
      // A lookup by what it does returns the function once.
      const found = await registry.findCandidatesByIntent(
        { behavior: "satisfies version range options", inputs: [], outputs: [] },
        { k: 10 },
      );
      const named = found.filter((m) =>
        (
          JSON.parse(Buffer.from(m.block.specCanonicalBytes).toString("utf8")) as { name?: string }
        ).name?.startsWith("arrow-const-satisfies-"),
      );
      expect(named.length).toBe(1);
    } finally {
      await registry.close();
    }
    const listed = new CollectingLogger();
    expect(await roots(["sat", "--registry", registryPath], listed, { embeddings })).toBe(0);
    for (const l of listed.logLines) expect(l).not.toContain("holes:");
  }, 180_000);

  it("a single file's atom that calls a decomposed sibling links it, and its closure is whole (#1652)", async () => {
    // DEC-SHAVE-FILE-FUNCTIONS-001: lastDigit has control flow, so it is shaved into fragments;
    // it is stored whole too, and digitSum3's call links to it.
    const embeddings = createOfflineEmbeddingProvider();
    const proj = join(dir, "single");
    mkdirSync(proj, { recursive: true });
    const file = join(proj, "three.ts");
    writeFileSync(
      file,
      [
        "/** The sum of the decimal digits of a non-negative integer. */",
        "export function digitSum3(n: number): number {",
        "  let total = 0;",
        "  while (n > 0) {",
        "    total = total + lastDigit(n);",
        "    n = Math.floor(n / 10);",
        "  }",
        "  return total;",
        "}",
        "",
        "function lastDigit(n: number): number {",
        '  if (n < 0) throw new Error("negative");',
        "  let r = n % 10;",
        "  if (r < 0) r = r + 10;",
        "  return r;",
        "}",
        "",
      ].join("\n"),
    );
    const registryPath = join(dir, "single.sqlite");
    expect(
      await shave([file, "--offline", "--registry", registryPath], new CollectingLogger(), {
        embeddings,
      }),
    ).toBe(0);
    const { openRegistry } = await import("@yakcc/registry");
    const { collectClosure } = await import("@yakcc/compile");
    const registry = await openRegistry(registryPath, { embeddings });
    try {
      let caller: { specHash: string; graphRoot: string } | undefined;
      for (const spec of await registry.enumerateDucSpecs())
        for (const root of await registry.listDucImplementations(spec)) {
          const impl = await registry.getDucImplementation(spec, root);
          if (impl?.links.some((l) => l.symbol === "lastDigit"))
            caller = { specHash: spec, graphRoot: root };
        }
      expect(caller).toBeDefined();
      const closure = await collectClosure(registry, [
        caller as { specHash: string; graphRoot: string },
      ]);
      expect(closure.atoms.length).toBe(2);
    } finally {
      await registry.close();
    }
  }, 180_000);

  it("a root stored without its TypeScript cache (a graph too large to keep it) is emitted from its graph, as with it (#1877)", async () => {
    const embeddings = createOfflineEmbeddingProvider();
    const proj = join(dir, "nocache");
    mkdirSync(join(proj, "src"), { recursive: true });
    writeFileSync(
      join(proj, "src", "a.ts"),
      [
        "/** The larger of two numbers, doubled when negative. */",
        "export function pick(a: number, b: number): number {",
        "  const m = a > b ? a : b;",
        "  if (m < 0) return m * 2;",
        "  return m;",
        "}",
        "",
      ].join("\n"),
    );
    const registryPath = join(dir, "nocache.sqlite");
    expect(
      await shave([proj, "--offline", "--registry", registryPath], new CollectingLogger(), {
        embeddings,
      }),
    ).toBe(0);
    const emit = async (): Promise<string> => {
      const out = new CollectingLogger();
      expect(
        await roots(["nocache", "--emit", "src/a.ts#pick", "--registry", registryPath], out, {
          embeddings,
        }),
      ).toBe(0);
      return out.logLines.join("\n");
    };
    const first = await emit();
    expect(first).toMatch(/export function/);
    // No cache, as the shave stores none (#2143), and as a specialized root may lack one.
    const db = new Database(registryPath);
    try {
      expect(
        db
          .prepare("SELECT COUNT(*) AS n FROM duc_implementations WHERE ts_cache IS NOT NULL")
          .get(),
      ).toEqual({ n: 0 });
    } finally {
      db.close();
    }
    const emitted = await emit();
    expect(emitted).not.toContain("no TypeScript lowering");
    expect(emitted).toBe(first);
  }, 180_000);
});
