// sliceExportWrites (#2348, item 2 of the steward's 17:29 read): a module's writes to its exports
// that nothing in the closure reads are left out, and nothing with an effect goes with them.
import { liftAtom } from "@yakcc/duc";
import { describe, expect, it } from "vitest";
import { sliceExportWrites, writesOnlyOwnExports } from "./emit-root.js";

const writes = (g: ReturnType<typeof liftAtom>): string[] =>
  g.nodes.flatMap((n) =>
    n.kind === "op" && /^\.\w+=$/.test(n.label ?? "") ? [n.label as string] : [],
  );

describe("sliceExportWrites", () => {
  it("keeps the writes of the keys read, re-threaded in their order", () => {
    const g = liftAtom("exports.a = exports.b = exports.URL = exports.c = void 0;");
    const s = sliceExportWrites(g, new Set(["b", "c"]));
    expect(s).toBeDefined();
    expect(writes(s as typeof g).sort()).toEqual([".b=", ".c="]);
    // Each heap input is a value the graph still makes.
    const made = new Set((s as typeof g).nodes.flatMap((n) => n.outputs as readonly string[]));
    for (const n of (s as typeof g).nodes) for (const v of n.inputs) expect(made.has(v)).toBe(true);
  });

  it("leaves out every write, and the `void 0` they wrote, when none is read", () => {
    const g = liftAtom("exports.a = exports.b = void 0;");
    const s = sliceExportWrites(g, new Set()) as typeof g;
    expect(writes(s)).toEqual([]);
    expect(s.nodes.some((n) => n.label === "js.void")).toBe(false);
  });

  it("is undefined when nothing is left out, or a write's value may do something", () => {
    expect(sliceExportWrites(liftAtom("exports.a = void 0;"), new Set(["a"]))).toBeUndefined();
    const call = sliceExportWrites(liftAtom("exports.a = f(); exports.b = 1;"), new Set(["b"]));
    expect(call === undefined || writes(call).includes(".a=")).toBe(true);
    // `exports` read another way: not this form.
    expect(sliceExportWrites(liftAtom("exports.a = 1; g(exports);"), new Set())).toBeUndefined();
  });
});

describe("writesOnlyOwnExports", () => {
  it("is true for writes of literals, objects, regular expressions and functions to the exports", () => {
    for (const t of [
      'Object.defineProperty(exports, "__esModule", { value: true });',
      "exports.A = exports.B = void 0;",
      "exports.BITS = 128;",
      'exports.SCOPES = { 0: "Reserved", 1: "Interface local" };',
      "exports.RE = /([^0-9a-f:/%])/gi;",
      'exports.LIST = [["::1/128", "Loopback", false]];',
    ])
      expect(writesOnlyOwnExports(liftAtom(t)), t).toBe(true);
  });

  it("is false where the statement may do anything else", () => {
    for (const t of [
      "exports.A = f();",
      "exports.A = other.b;",
      "g(exports);",
      "module.exports = 1;",
      'Object.defineProperty(other, "x", { value: 1 });',
      "if (c) exports.A = 1;",
    ])
      expect(writesOnlyOwnExports(liftAtom(t)), t).toBe(false);
  });
});
