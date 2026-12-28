// sliceExportWrites (#2348, item 2 of the steward's 17:29 read): a module's writes to its exports
// that nothing in the closure reads are left out, and nothing with an effect goes with them.
import { liftAtom } from "@yakcc/duc";
import { describe, expect, it } from "vitest";
import {
  memberKeysOfName,
  requireUse,
  sliceExportWrites,
  starKeys,
  writesOnlyOwnExports,
} from "./emit-root.js";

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

// DEC-EMIT-IMPORT-STAR-001: TypeScript's `__importStar(require("./m"))` is read as the module's
// exports are, so a constant-key read of its result keeps only that key of `m` (ip-address's
// `constants.GROUPS` kept all eleven of its constants).
describe("requireUse through __importStar", () => {
  const star = (s: string): boolean => s === "__importStar";
  it("passes the binding through the helper, marked", () => {
    const g = liftAtom('const constants = __importStar(require("./constants"));');
    expect(requireUse(g, "./constants", star)).toEqual({ binding: "constants", star: true });
    // Not the helper (the module's `__importStar` is not TypeScript's): read wholly.
    expect(requireUse(g, "./constants")).toBe("all");
  });

  it("reads the keys read off its result, and `__esModule`, which the helper reads", () => {
    const g = liftAtom('const n = __importStar(require("./constants")).GROUPS + 1;');
    const use = requireUse(g, "./constants", star);
    expect(use).not.toBe("all");
    expect([...((use as { keys: Set<string> }).keys ?? [])].sort()).toEqual([
      "GROUPS",
      "__esModule",
    ]);
  });

  it("reads all of it where `default` is read, or the helper takes more than the module", () => {
    // `default` is the exports object itself.
    const d = liftAtom('const m = __importStar(require("./constants")).default;');
    expect(requireUse(d, "./constants", star)).toBe("all");
    expect(starKeys(new Set(["default", "A"]))).toBe("all");
    // A second argument: not the helper's form.
    const two = liftAtom('const c = __importStar(require("./constants"), 1);');
    expect(requireUse(two, "./constants", star)).toBe("all");
    // The require's result used again beside the call.
    const twice = liftAtom('const r = require("./constants"); const c = __importStar(r); g(r);');
    expect(requireUse(twice, "./constants", star)).toBe("all");
  });
});
