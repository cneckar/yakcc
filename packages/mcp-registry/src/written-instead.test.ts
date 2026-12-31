// SPDX-License-Identifier: Apache-2.0
// #2793 P5 (1) and (3): a written-instead-of link is verified only by running both atoms, and the
// lookup card shows a verified one.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModuleEntry } from "@yakcc/discovery-search";
import { openRegistry } from "@yakcc/registry";
import { describe, expect, it } from "vitest";
import { card, writtenInsteadLine } from "./tools/lookup.js";
import { linkInputs, localRoots } from "./tools/modules.js";
import { WRITTEN_INSTEAD_CHECKER, checkWrittenInstead } from "./written-instead.js";

// The steward's example: months from 0 and Sunday 0, against months from 1 and Sunday 7.
const GET_WEEKDAY =
  "function getWeekday(year, month, day) { return new Date(Date.UTC(year, month, day)).getUTCDay(); }";
const ISO_WEEKDAY =
  "export function isoWeekday(year: number, month: number, day: number): number { const d = new Date(Date.UTC(year, month - 1, day)).getUTCDay(); return d === 0 ? 7 : d; }";
const claim = {
  newRoot: "n".repeat(64),
  declinedRoot: "o".repeat(64),
  reason: "behaviour-differs",
  newCode: ISO_WEEKDAY,
  newName: "isoWeekday",
  declinedCode: GET_WEEKDAY,
  declinedName: "getWeekday",
  examples: [[2024, 1, 7]],
  createdAt: 1,
};

describe("checkWrittenInstead (#2793 P5 (1))", () => {
  it("verifies a difference in behaviour on the example and records what each returns", () => {
    // 2024-01-07 is a Sunday: isoWeekday says 7; getWeekday reads month 1 as February (a Wednesday).
    expect(checkWrittenInstead(claim)).toEqual({
      newRoot: claim.newRoot,
      declinedRoot: claim.declinedRoot,
      reason: "behaviour-differs",
      status: "verified",
      example: [2024, 1, 7],
      newOut: 7,
      declinedOut: 3,
      observedBy: WRITTEN_INSTEAD_CHECKER,
      createdAt: 1,
    });
  });

  it("records the first example that differs, skipping those on which the two agree", () => {
    const sameUpper = "function up(s) { return s.toUpperCase(); }";
    const asciiUpper =
      "function up2(s) { return s.replace(/[a-z]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 32)); }";
    const link = checkWrittenInstead({
      ...claim,
      newCode: asciiUpper,
      newName: "up2",
      declinedCode: sameUpper,
      declinedName: "up",
      examples: [["abc"], ["straße"]],
    });
    expect(link.status).toBe("verified");
    expect(link.example).toEqual(["straße"]);
    expect(link.newOut).toBe("STRAßE");
    expect(link.declinedOut).toBe("STRASSE");
  });

  it("counts a throw on one side as a difference", () => {
    const link = checkWrittenInstead({
      ...claim,
      newCode: "function safeParse(s) { try { return JSON.parse(s); } catch { return null; } }",
      newName: "safeParse",
      declinedCode: "function parse(s) { return JSON.parse(s); }",
      declinedName: "parse",
      examples: [["1"], ["{"]],
    });
    expect(link).toMatchObject({ status: "verified", example: ["{"], newOut: null });
    expect(link.declinedOut).toEqual({ $throws: "SyntaxError" });
  });

  it("does not verify a reason the run refutes: the same output on every example", () => {
    // Sets 4 and 5: a session's own code and the candidate it declined agreed on every input it cited.
    const link = checkWrittenInstead({
      ...claim,
      newCode: "function a(x) { return x * 2; }",
      newName: "a",
      declinedCode: "function b(x) { return x + x; }",
      declinedName: "b",
      examples: [[1], [5]],
    });
    expect(link).toMatchObject({
      status: "unverified",
      detail: { why: "both return the same on every example given", ran: 2 },
    });
    expect(link).not.toHaveProperty("example");
  });

  it("calls the same behaviour with the arguments reordered a difference of shape, not behaviour", () => {
    const link = checkWrittenInstead({
      ...claim,
      newCode: "function pad(s, n) { return s.padStart(n, '0'); }",
      newName: "pad",
      declinedCode: "function padLeft(n, s) { return s.padStart(n, '0'); }",
      declinedName: "padLeft",
      examples: [
        ["7", 3],
        ["42", 5],
      ],
    });
    expect(link).toMatchObject({
      status: "unverified",
      detail: { why: "the same behaviour with the arguments reordered", order: [1, 0] },
    });
  });

  it("leaves unverified what cannot run, has no example, or is not about behaviour", () => {
    expect(
      checkWrittenInstead({
        ...claim,
        declinedCode: "import x from 'y'; export function getWeekday() { return x; }",
      }).status,
    ).toBe("unverified");
    expect(checkWrittenInstead({ ...claim, examples: [] })).toMatchObject({
      status: "unverified",
      detail: { why: "no example given" },
    });
    expect(checkWrittenInstead({ ...claim, reason: "licence" })).toMatchObject({
      status: "unverified",
      detail: { why: "not a reason a run can check" },
    });
  });

  it("verifies too-large by the two sizes and wrong-shape by the two signatures", () => {
    const big = `function getWeekday(y, m, d) {\n${"  let x = 0;\n".repeat(20)}  return new Date(Date.UTC(y, m, d)).getUTCDay();\n}`;
    expect(checkWrittenInstead({ ...claim, reason: "too-large", declinedCode: big })).toMatchObject(
      {
        status: "verified",
        detail: { newLines: 1, declinedLines: 23 },
      },
    );
    expect(checkWrittenInstead({ ...claim, reason: "too-large" }).status).toBe("unverified");
    const signatures = { new: "(year, month, day) → number", declined: "(date: Date) → number" };
    expect(checkWrittenInstead({ ...claim, reason: "wrong-shape", signatures })).toMatchObject({
      status: "verified",
      detail: { signatures },
    });
    expect(checkWrittenInstead({ ...claim, reason: "wrong-shape" }).status).toBe("unverified");
  });
});

describe("the lookup card shows a verified link (#2793 P5 (3))", () => {
  const entry = (writtenInstead: ModuleEntry["writtenInstead"]): ModuleEntry => ({
    id: "dates@1/weekday.js#getWeekday",
    pkg: "dates@1",
    sourceFile: "weekday.js",
    name: "getWeekday",
    text: "getWeekday",
    closureTokens: 20,
    closure: ["dates@1/weekday.js#getWeekday"],
    ...(writtenInstead ? { writtenInstead } : {}),
  });
  const note = {
    id: "app@1/iso.js#isoWeekday",
    reason: "behaviour-differs",
    example: [2024, 1, 7],
    thisOut: 3,
    thatOut: 7,
  };

  it("says which atom was written instead and on what example the two differ", () => {
    expect(writtenInsteadLine(entry([note]))).toBe(
      "app@1/iso.js#isoWeekday was written instead: on [2024,1,7] this returns 3, that returns 7.",
    );
    expect(writtenInsteadLine(entry([note, { ...note, id: "b@1/x.js#x" }]))).toMatch(
      /\(1 more written instead\)$/,
    );
    expect(writtenInsteadLine(entry([{ ...note, thisOut: { $throws: "RangeError" } }]))).toContain(
      "this throws RangeError",
    );
    expect(
      writtenInsteadLine(
        entry([
          { id: "s@1/a.js#a", reason: "too-large", detail: { newLines: 4, declinedLines: 400 } },
        ]),
      ),
    ).toBe("s@1/a.js#a was written instead, smaller: 4 lines against 400.");
    expect(writtenInsteadLine(entry(undefined))).toBeUndefined();
  });

  it("puts the line on the card, above the id", () => {
    const text = card(
      1,
      { id: "dates@1/weekday.js#getWeekday", module: "dates@1 › getWeekday(y, m, d) → number" },
      entry([note]),
    );
    const lines = text.split("\n");
    expect(lines.at(-2)).toBe(
      "   app@1/iso.js#isoWeekday was written instead: on [2024,1,7] this returns 3, that returns 7.",
    );
    expect(lines.at(-1)).toBe("   id: dates@1/weekday.js#getWeekday");
  });

  it("reads verified links from the registry onto the declined root's catalog entry, unverified ones not", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "yakcc-wio-")), "registry.sqlite");
    const G = (c: string) => c.repeat(64);
    const registry = await openRegistry(path, {
      embeddings: {
        dimension: 384,
        modelId: "test/zero",
        embed: async () => new Float32Array(384),
      },
    });
    const row = (pkg: string, name: string, graphRoot: string) => ({
      pkg,
      id: `${name}.js#${name}`,
      name,
      file: `${name}.js`,
      exported: true,
      graphRoot,
      closureSize: 1,
      closureChars: 40,
      version: 1,
      record: "{}",
      rendered: name,
      source: "",
    });
    await registry.replaceRootNames("dates@1", [
      row("dates@1", "getWeekday", G("a")),
      row("dates@1", "dayOf", G("c")),
    ]);
    await registry.replaceRootNames("app@1", [row("app@1", "isoWeekday", G("b"))]);
    await registry.storeWrittenInsteadOf?.(
      checkWrittenInstead({ ...claim, newRoot: G("b"), declinedRoot: G("a") }),
    );
    await registry.storeWrittenInsteadOf?.({
      newRoot: G("b"),
      declinedRoot: G("c"),
      reason: "behaviour-differs",
      status: "unverified",
      observedBy: "t@1",
    });
    await registry.close();
    const before = process.env.YAKCC_REGISTRY_PATH;
    process.env.YAKCC_REGISTRY_PATH = path;
    try {
      const roots = await localRoots();
      const of = (name: string) => roots.find((r) => r.name === name)?.writtenInstead;
      expect(of("getWeekday")).toEqual([
        {
          id: "app@1/isoWeekday.js#isoWeekday",
          reason: "behaviour-differs",
          example: [2024, 1, 7],
          thisOut: 3,
          thatOut: 7,
        },
      ]);
      expect(of("dayOf")).toBeUndefined();
      expect(of("isoWeekday")).toBeUndefined();
    } finally {
      if (before === undefined) Reflect.deleteProperty(process.env, "YAKCC_REGISTRY_PATH");
      else process.env.YAKCC_REGISTRY_PATH = before;
    }
  });

  it("gives the distinguishing run the links' examples first, of the right arity, once each", () => {
    const e = entry([
      note,
      { ...note, id: "b@1/x.js#x" },
      { ...note, example: [1, 2] },
      { id: "s", reason: "too-large" },
    ]);
    expect(linkInputs([e, undefined, e], 3)).toEqual([[2024, 1, 7]]);
    expect(linkInputs([e], 2)).toEqual([[1, 2]]);
  });
});
