// SPDX-License-Identifier: Apache-2.0
// The provenance of emitted TypeScript (#2348): a header naming each root and a lock entry beside it.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { afterAll, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { LOCK_FILE, contractLine, lockText, provenanceHeader } from "./emit-provenance.js";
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
});
