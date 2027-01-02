// SPDX-License-Identifier: Apache-2.0
// The provenance of emitted TypeScript (#2348): a header naming each root and a lock entry beside it.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { afterAll, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import {
  LOCK_FILE,
  type NoticeRegistry,
  contractLine,
  lockText,
  provenanceHeader,
  rootNotice,
} from "./emit-provenance.js";
import { emit } from "./emit.js";
import { shave } from "./shave.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-emit-provenance-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const root = {
  root: "p/a.js#f",
  specHash: "s".repeat(64),
  graphRoot: "g".repeat(64),
  contract: "f(x: number): number; effects none; level L0",
  verification: "no recorded tests; L2 not run",
};

describe("emit provenance (#2348)", () => {
  it("writes a contract in one line", () => {
    expect(
      contractLine("parse", {
        inputs: [{ name: "str", type: "unknown" }, { type: "number" }],
        outputs: [{ type: "number" }],
        effects: [],
        level: "L0",
      }),
    ).toBe("parse(str: unknown, arg1: number): number; effects none; level L0");
    expect(contractLine("f", undefined)).toBe("f: no contract stored");
  });

  it("writes a type laid out over several lines in the one line, so the comment does not end", () => {
    // B29's s30 (#2793): an agent's return type, a member a line, ended the header's comment and
    // `days: number;` was read as code (TS2693 under --strict).
    const line = contractLine("solve", {
      inputs: [{ name: "o", type: "{\n  a: string;\r\n  b: number;\n}" }],
      outputs: [{ type: "{\n  days: number;\u2028  hours: number;\n}" }],
      effects: [],
      level: "L0",
    });
    expect(line).toBe(
      "solve(o: { a: string; b: number; }): { days: number; hours: number; }; effects none; level L0",
    );
    const h = provenanceHeader([{ ...root, contract: line }], "r");
    expect(h.split("\n").every((l) => l === "" || l.startsWith("//"))).toBe(true);
    // A type on one line is written as it is, its spacing included.
    expect(contractLine("g", { inputs: [{ name: "x", type: "a  |  b" }], outputs: [] })).toBe(
      "g(x: a  |  b): void; effects none; level unknown",
    );
  });

  it("heads a module with each root's hashes and contract, and not what a registry records", () => {
    const h = provenanceHeader([root], "yakcc emit p/a.js#f --target ts");
    expect(h.split("\n").every((l) => l === "" || l.startsWith("//"))).toBe(true);
    expect(h).toContain("yakcc emit p/a.js#f --target ts");
    expect(h).toContain(root.specHash);
    expect(h).toContain(root.graphRoot);
    expect(h).toContain(root.contract);
    // The checks a registry records are the lock's: another registry may record others.
    expect(h).not.toContain(root.verification);
    expect(h).not.toContain("verification");
  });

  it("names what the closure reaches beyond the language, or says it is pure", () => {
    expect(provenanceHeader([root], "r")).toContain("// pure: reads nothing beyond the language\n");
    const uses = provenanceHeader([root], "r", ["Date", "TextEncoder"]);
    expect(uses).toContain("// uses: Date, TextEncoder\n");
    expect(uses).not.toContain("pure");
  });

  it("locks a file by its hash, keeping what is locked for others, in a stable order", () => {
    const path = join(dir, "lock.json");
    writeFileSync(path, lockText(path, [{ file: "z.ts", text: "z", roots: [root] }]));
    const text = lockText(path, [{ file: "a.ts", text: "a", roots: [root] }]);
    const lock = JSON.parse(text);
    expect(Object.keys(lock.files)).toEqual(["a.ts", "z.ts"]);
    expect(lock.files["a.ts"].sha256).toBe(
      "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb",
    );
    expect(lockText(path, [{ file: "a.ts", text: "a", roots: [root] }])).toBe(text);
  });

  it("yakcc emit --target ts writes the header and the lock entry", async () => {
    const embeddings = createOfflineEmbeddingProvider();
    const proj = join(dir, "units");
    mkdirSync(proj, { recursive: true });
    writeFileSync(
      join(proj, "units.js"),
      "function double(n) {\n  return n * 2;\n}\nmodule.exports = { double };\n",
    );
    const registry = join(dir, "units.sqlite");
    expect(
      await shave([proj, "--offline", "--registry", registry], new CollectingLogger(), {
        embeddings,
      }),
    ).toBe(0);
    const out = join(dir, "out");
    const logger = new CollectingLogger();
    const args = ["units/units.js#double", "--target", "ts", "-o", out, "--registry", registry];
    expect(await emit(args, logger, { embeddings }), logger.errLines.join("\n")).toBe(0);
    const text = readFileSync(join(out, "closure.ts"), "utf8");
    expect(text.startsWith("// Emitted by yakcc")).toBe(true);
    expect(text).toContain("//   yakcc emit units/units.js#double --target ts\n");
    expect(text).toMatch(/\/\/ {3}double\(n: [^)]*\): .*; effects none; level L\d/);
    // `n * 2` reads nothing beyond the language.
    expect(text).toContain("// pure: reads nothing beyond the language\n");
    const lock = JSON.parse(readFileSync(join(out, LOCK_FILE), "utf8"));
    expect(lock.files["closure.ts"].roots[0].root).toBe("units/units.js#double");
    expect(lock.files["closure.ts"].roots[0].verification).toBe("no recorded tests; L2 not run");
    // The same root gives the same bytes, header and lock included.
    const lockBytes = readFileSync(join(out, LOCK_FILE), "utf8");
    expect(await emit(args, new CollectingLogger(), { embeddings })).toBe(0);
    expect(readFileSync(join(out, "closure.ts"), "utf8")).toBe(text);
    expect(readFileSync(join(out, LOCK_FILE), "utf8")).toBe(lockBytes);
  });

  it("yakcc emit names the globals a closure reads beyond the language", async () => {
    const embeddings = createOfflineEmbeddingProvider();
    const proj = join(dir, "reach");
    mkdirSync(proj, { recursive: true });
    writeFileSync(
      join(proj, "reach.js"),
      [
        "function bytes(s) {",
        "  return new TextEncoder().encode(s).length + Math.floor(new Date(s).getTime());",
        "}",
        "module.exports = { bytes };",
        "",
      ].join("\n"),
    );
    const registry = join(dir, "reach.sqlite");
    expect(
      await shave([proj, "--offline", "--registry", registry], new CollectingLogger(), {
        embeddings,
      }),
    ).toBe(0);
    const out = join(dir, "reach-out");
    const logger = new CollectingLogger();
    const args = ["reach/reach.js#bytes", "--target", "ts", "-o", out, "--registry", registry];
    expect(await emit(args, logger, { embeddings }), logger.errLines.join("\n")).toBe(0);
    // `Math.floor` is the language's and deterministic: not named.
    expect(readFileSync(join(out, "closure.ts"), "utf8")).toContain("// uses: Date, TextEncoder\n");
  });

  it("emits the same bytes from two registries that record different checks of the root", async () => {
    const embeddings = createOfflineEmbeddingProvider();
    const proj = join(dir, "twice");
    mkdirSync(proj, { recursive: true });
    writeFileSync(
      join(proj, "twice.js"),
      "function half(n) {\n  return n / 2;\n}\nmodule.exports = { half };\n",
    );
    const plain = join(dir, "twice.sqlite");
    expect(
      await shave([proj, "--offline", "--registry", plain], new CollectingLogger(), {
        embeddings,
      }),
    ).toBe(0);
    // The other registry has the same root with an L2 verdict recorded against it.
    const checked = join(dir, "twice-checked.sqlite");
    copyFileSync(plain, checked);
    const { openRegistry } = await import("@yakcc/registry");
    const { resolveGraphRoot } = await import("@yakcc/compile");
    const reg = await openRegistry(checked, { embeddings });
    try {
      const ref = await resolveGraphRoot(reg, "twice/twice.js#half");
      await reg.recordL2RootVerdict?.(ref.graphRoot, ref.specHash, {
        verdict: "proven",
        record: "{}",
        recordHash: "r".repeat(64),
        at: 1,
      });
    } finally {
      await reg.close();
    }
    const emitted = async (registry: string, out: string) => {
      const logger = new CollectingLogger();
      const args = ["twice/twice.js#half", "--target", "ts", "-o", out, "--registry", registry];
      expect(await emit(args, logger, { embeddings }), logger.errLines.join("\n")).toBe(0);
      return {
        text: readFileSync(join(out, "closure.ts"), "utf8"),
        lock: JSON.parse(readFileSync(join(out, LOCK_FILE), "utf8")).files["closure.ts"],
      };
    };
    const a = await emitted(plain, join(dir, "twice-a"));
    const b = await emitted(checked, join(dir, "twice-b"));
    expect(b.text).toBe(a.text);
    expect(b.lock.sha256).toBe(a.lock.sha256);
    // What each registry records is in its lock entry.
    expect(a.lock.roots[0].verification).toBe("no recorded tests; L2 not run");
    expect(b.lock.roots[0].verification).toBe("no recorded tests; L2 proven");
  });

  it("locks the licence and copyright notice of a catalog root's package, and not in the header", async () => {
    const embeddings = createOfflineEmbeddingProvider();
    // The same package shaved twice: once with its LICENSE file, once without one.
    const shaved = async (name: string, licenceFile: boolean) => {
      const proj = join(dir, name, "lic");
      mkdirSync(proj, { recursive: true });
      writeFileSync(
        join(proj, "package.json"),
        JSON.stringify({ name: "lic", version: "1.2.3", license: "MIT", author: "Ada Example" }),
      );
      writeFileSync(
        join(proj, "lic.js"),
        "function triple(n) {\n  return n * 3;\n}\nmodule.exports = { triple };\n",
      );
      if (licenceFile)
        writeFileSync(
          join(proj, "LICENSE"),
          "MIT License\n\nCopyright (c) 2021 Grace Example\n\nPermission is hereby granted.\n",
        );
      const registry = join(dir, `${name}.sqlite`);
      expect(
        await shave([proj, "--offline", "--registry", registry], new CollectingLogger(), {
          embeddings,
        }),
      ).toBe(0);
      return registry;
    };
    const withFile = await shaved("lic-file", true);
    const without = await shaved("lic-none", false);
    const emitted = async (registry: string, root: string, out: string) => {
      const logger = new CollectingLogger();
      const args = [root, "--target", "ts", "-o", out, "--registry", registry];
      expect(await emit(args, logger, { embeddings }), logger.errLines.join("\n")).toBe(0);
      return {
        text: readFileSync(join(out, "closure.ts"), "utf8"),
        entry: JSON.parse(readFileSync(join(out, LOCK_FILE), "utf8")).files["closure.ts"],
      };
    };
    const a = await emitted(withFile, "lic/lic.js#triple", join(dir, "lic-a"));
    expect(a.entry.roots[0].notice).toEqual([
      {
        package: "lic@1.2.3",
        licence: "MIT",
        copyright: ["Copyright (c) 2021 Grace Example"],
        licenceFile: "LICENSE",
      },
    ]);
    // The licence text is named, not copied; the author is not made a copyright line.
    const lockBytes = readFileSync(join(dir, "lic-a", LOCK_FILE), "utf8");
    expect(lockBytes).not.toContain("Permission is hereby granted");
    expect(lockBytes).not.toContain("Ada Example");
    // A package whose files state no copyright line has none, and no licence file.
    const b = await emitted(without, "lic/lic.js#triple", join(dir, "lic-b"));
    expect(b.entry.roots[0].notice).toEqual([
      { package: "lic@1.2.3", licence: "MIT", copyright: [], licenceFile: null },
    ]);
    // The header holds only what the roots' content determines: the same bytes either way.
    expect(b.text).toBe(a.text);
    expect(a.text).not.toContain("Grace Example");
    expect(a.text).not.toContain("MIT");
    // A hash root's package is found through the root catalog.
    const { openRegistry } = await import("@yakcc/registry");
    const { resolveGraphRoot } = await import("@yakcc/compile");
    const reg = await openRegistry(withFile, { embeddings });
    let graphRoot: string;
    try {
      graphRoot = (await resolveGraphRoot(reg, "lic/lic.js#triple")).graphRoot;
    } finally {
      await reg.close();
    }
    const c = await emitted(withFile, graphRoot, join(dir, "lic-c"));
    expect(c.entry.roots[0].notice).toEqual(a.entry.roots[0].notice);
  });

  it("says why a root's notice is not recorded, and lists each package a hash root came from", async () => {
    const g = "g".repeat(64);
    const ref = { specHash: "s".repeat(64), graphRoot: g };
    const name = (pkg: string, id: string, graphRoot: string | null) => ({
      pkg,
      id,
      name: id.slice(id.indexOf("#") + 1),
      file: id.slice(0, id.indexOf("#")),
      exported: true,
      graphRoot,
      closureSize: 1,
      closureChars: 1,
      version: 1,
    });
    const source = (pkg: string, version: string | null, licence: string | null) => ({
      pkg,
      file: "a.js",
      version,
      commit: null,
      sha256: "0".repeat(64),
      shavedAt: 1,
      rootPath: "/p",
      licence,
    });
    const registry = {
      listRootNames: async () => [
        name("b@2.0.0", "b.js#f", g),
        name("a", "a.js#f", g),
        name("c@1.0.0", "c.js#f", "h".repeat(64)),
      ],
      listSources: async (pkg?: string) =>
        pkg === "a" ? [source("a", "0.1.0", "ISC")] : [source("b@2.0.0", "2.0.0", null)],
      getNotice: async (pkg: string) =>
        pkg === "a" ? { file: "COPYING", text: "t", copyright: [], author: "Someone" } : null,
    } as unknown as NoticeRegistry;
    expect(await rootNotice(registry, g, ref)).toEqual([
      { package: "a@0.1.0", licence: "ISC", copyright: [], licenceFile: "COPYING" },
      {
        package: "b@2.0.0",
        licence: null,
        notice: "not recorded: the package has no notice row (shaved before schema 39)",
      },
    ]);
    // A catalog id names its own package, whatever else shares the graph root.
    expect(await rootNotice(registry, "b/b.js#f", ref)).toEqual([
      {
        package: "b@2.0.0",
        licence: null,
        notice: "not recorded: the package has no notice row (shaved before schema 39)",
      },
    ]);
    // A graph root the catalog covers no definition with names no package.
    expect(await rootNotice(registry, "e".repeat(64), { ...ref, graphRoot: "e".repeat(64) })).toBe(
      "not recorded: the root catalog names no definition covered by this graph root, so it names no package",
    );
    // A registry that records no notices says so.
    const { getNotice: _, ...older } = registry as unknown as Record<string, unknown>;
    expect(await rootNotice(older as unknown as NoticeRegistry, "a/a.js#f", ref)).toEqual([
      {
        package: "a@0.1.0",
        licence: "ISC",
        notice: "not recorded: this registry does not record package notices",
      },
    ]);
  });
});
