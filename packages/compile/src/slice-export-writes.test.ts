// sliceExportWrites (#2348, item 2 of the steward's 17:29 read): a module's writes to its exports
// that nothing in the closure reads are left out, and nothing with an effect goes with them.
import { liftAtom } from "@yakcc/duc";
import { describe, expect, it } from "vitest";
import { memberKeysOfName, sliceExportWrites, writesOnlyOwnExports } from "./emit-root.js";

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

  it("keeps a call whose value it no longer writes, as a statement of its own", () => {
    // diff's `exports.lineDiff = new LineDiff();`, read by nothing: the call still runs.
    const g = liftAtom("exports.a = f(); exports.b = 1;");
    const call = sliceExportWrites(g, new Set(["b"])) as typeof g;
    expect(writes(call)).toEqual([".b="]);
    expect(call.nodes.some((n) => n.label === "CallExpression")).toBe(true);
    const made = new Set(call.nodes.flatMap((n) => n.outputs as readonly string[]));
    for (const n of call.nodes) for (const v of n.inputs) expect(made.has(v)).toBe(true);
  });

  it("is undefined when nothing is left out, or `exports` is read another way", () => {
    expect(sliceExportWrites(liftAtom("exports.a = void 0;"), new Set(["a"]))).toBeUndefined();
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

// What a statement reads of a module it requires decides which of that module's exports are kept
// (#2128). rfc6902's `subtract` reads `util_1.hasOwnProperty` in a `for…in`, so the loop's body
// reads it under the loop's own invariant: read by that key, not wholly.
describe("memberKeysOfName", () => {
  it("reads a required module's keys inside a loop's body", () => {
    const g = liftAtom(
      "function subtract(a, b) { const keys = []; for (const k in a) { if (util_1.hasOwnProperty.call(a, k) && !util_1.hasOwnProperty.call(b, k)) keys.push(k); } return keys; }",
    );
    expect([...(memberKeysOfName(g, "util_1") ?? [])]).toEqual(["hasOwnProperty"]);
  });

  it("is undefined where a loop iterates it or passes it on", () => {
    expect(
      memberKeysOfName(liftAtom("function f() { for (const k in util_1) g(k); }"), "util_1"),
    ).toBeUndefined();
    expect(
      memberKeysOfName(liftAtom("function f(xs) { for (const x of xs) g(util_1, x); }"), "util_1"),
    ).toBeUndefined();
  });
});
