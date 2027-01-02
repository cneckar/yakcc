// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { byMeaning, contractSignature } from "./by-meaning.js";
import { graphIdentity } from "./canonical.js";
import { emitterFetchText } from "./emit-ts-fetch.js";
import {
  LiftBackError,
  type StoredFunction,
  destructuredParameters,
  inlineSingleUse,
  keepStatements,
  liftBack,
  primitivesMarked,
  statementsLiftBack,
  tryReturns,
  undoDrift,
  withEmitted,
} from "./emit-ts-inline.js";
import { strictTypeScript } from "./emit-ts-strict.js";
import { tryReturnsWritten, tryValuesInlined } from "./emit-ts-try.js";
import { emitTypeScript } from "./emit-ts.js";
import { liftAtom } from "./lift.js";
import { packGraph, storedAtOlderFormat, unpackGraph } from "./store.js";

/** A function lifted from its source, as the shave stores it. */
const stored = (name: string, source: string): StoredFunction => ({
  name,
  graph: liftAtom(source),
});

/** The emitter's text of a stored function, as `yakcc emit` writes it before the readable pass. */
const emitted = (s: StoredFunction): string =>
  emitTypeScript(s.graph, undefined, { name: s.name, tryStatements: true }).replace(
    /^export /m,
    "",
  );

describe("the emitted text lifted back to the stored graph (#2348, the steward 12-25 06:45)", () => {
  it("writes the read the heap token names first, where the contract's types left the reads unordered (#2793)", () => {
    // A session's edit distance, cut down: the string reads are unordered under the contract's
    // types, but the write after them still takes `a.length`'s value as its token (the lifter's first
    // heap operation). Written with `b.length` first, the text lifted again named that one.
    const source = [
      "function solve(a: string, b: string): number {",
      "  if (a.length < b.length) {",
      "    const tmp = a;",
      "    a = b;",
      "    b = tmp;",
      "  }",
      "  if (b.length === 0) {",
      "    return a.length;",
      "  }",
      "  const prev: number[] = [];",
      "  prev[0] = 1;",
      "  return prev[0];",
      "}",
    ].join("\n");
    const meaning = contractSignature({
      inputs: [{ type: "string" }, { type: "string" }],
      outputs: [{ type: "number" }],
    });
    const s: StoredFunction = {
      name: "solve",
      graph: byMeaning(liftAtom(source), meaning),
      meaning,
    };
    const raw = emitted(s);
    expect(() => liftBack(raw, [s])).not.toThrow();
    // Format 8: the token no longer names either read, so the source lifts back with either first.
    const bFirst = source.replace(
      "  if (a.length < b.length) {",
      "  const m = b.length;\n  if (a.length < m) {",
    );
    expect(bFirst).not.toBe(source);
    expect(() => liftBack(source, [s])).not.toThrow();
    expect(() => liftBack(bFirst, [s])).not.toThrow();
    expect(() => liftBack(inlineSingleUse(raw), [s])).not.toThrow();
  });

  it("writes a method read that is the chain's first after a string's length it takes (format 8, diff's parseGitDiffHeader)", () => {
    // The literal's `.length` was the lifter's first heap operation; its type makes it unordered,
    // so `line.substring` is first now and takes no token. The length is still the call's argument.
    const source = [
      "function header(line) {",
      '  const rest = line.substring("diff --git ".length);',
      '  return rest.startsWith("x");',
      "}",
    ].join("\n");
    const meaning = contractSignature({
      inputs: [{ type: "unknown" }],
      outputs: [{ type: "boolean" }],
    });
    const s: StoredFunction = {
      name: "header",
      graph: byMeaning(liftAtom(source), meaning),
      meaning,
    };
    const raw = emitted(s);
    expect(raw).toContain('"diff --git ".length');
    expect(() => liftBack(raw, [s])).not.toThrow();
    expect(() => liftBack(inlineSingleUse(raw), [s])).not.toThrow();
  });

  const clampSource = [
    "function clamp(x, lo, hi) {",
    "  if (x < lo) return lo;",
    "  if (x > hi) return hi;",
    "  return x;",
    "}",
  ].join("\n");

  it("passes the emitter's text and the readable text of a stored function", () => {
    const s = stored("clamp", clampSource);
    const raw = emitted(s);
    expect(() => liftBack(raw, [s])).not.toThrow();
    expect(() => liftBack(inlineSingleUse(raw), [s])).not.toThrow();
  });

  it("refuses a text that means something else, naming the function", () => {
    const s = stored("clamp", clampSource);
    const wrong = clampSource.replace("x > hi", "x >= hi");
    expect(() => liftBack(wrong, [s])).toThrow(LiftBackError);
    expect(() => liftBack(wrong, [s])).toThrow(
      /^refused: clamp lifts to graph \w+, not its stored graph \w+$/,
    );
  });

  it("refuses a text that does not declare the function", () => {
    const s = stored("clamp", clampSource);
    expect(() => liftBack("function other(x) { return x; }", [s])).toThrow(
      /refused: clamp is not declared as a function in the text/,
    );
  });

  it("reads a module binding set once at the start as a constant, as the shave did", () => {
    const table: StoredFunction = stored("hex", "function hex(i) { return TABLE[i]; }");
    expect(() =>
      liftBack("let TABLE;\nTABLE = ['0', '1'];\nfunction hex(i) { return TABLE[i]; }", [table]),
    ).not.toThrow();
    // Assigned by another function of the file too: the shave lifted `hex` alone, its `TABLE` free
    // (Babel's `_typeof` reassigns itself, and `merge` reads it so), and so is the text read.
    const reset =
      "let TABLE = [];\nfunction hex(i) { return TABLE[i]; }\nfunction reset() { TABLE = []; }";
    expect(() => liftBack(reset, [table])).not.toThrow();
    // A read of it the text changed is still another graph.
    expect(() => liftBack(reset.replace("TABLE[i]", "TABLE[i + 1]"), [table])).toThrow(
      LiftBackError,
    );
  });
});

describe("a try statement written with the returns it was lifted from (#2348)", () => {
  const source = [
    "function decode(str, f) {",
    "  try {",
    "    return f(str);",
    "  } catch (e) {",
    "    return str;",
    "  }",
    "}",
  ].join("\n");

  it("writes the emitter's completion records back as returns", () => {
    const text = [
      "function decode(str, f) {",
      "  let $v1$;",
      "  try {",
      "    $v1$ = [1, f(str)];",
      "  } catch (e) {",
      "    $v1$ = [1, str];",
      "  }",
      "  const $v1 = $v1$;",
      "  let $v2$ = undefined;",
      "  if ($v1[0] === 1) {",
      "    $v2$ = $v1[1];",
      "  }",
      "  return $v2$;",
      "}",
    ].join("\n");
    expect(tryReturnsWritten(text)).toBe(
      [
        "function decode(str, f) {",
        "  try {",
        "    return f(str);",
        "  } catch (e) {",
        "    return str;",
        "  }",
        "}",
      ].join("\n"),
    );
  });

  it("is taken where the stored graph says so: the readable text then lifts back", () => {
    const s = stored("decode", source);
    const readable = inlineSingleUse(emitted(s));
    const fixed = tryReturns(readable, [s]);
    expect(() => liftBack(fixed, [s])).not.toThrow();
  });

  const parse = [
    "function parse(ver, f, throwErrors) {",
    "  try {",
    "    return f(ver);",
    "  } catch (err) {",
    "    if (!throwErrors) {",
    "      return null;",
    "    } else {",
    "      throw err;",
    "    }",
    "  }",
    "}",
  ].join("\n");
  const parseTuple = [
    "function parse(ver, f, throwErrors) {",
    "  let $v1$;",
    "  try {",
    "    $v1$ = [1, f(ver)];",
    "  } catch (err) {",
    "    if (!throwErrors) {",
    "      $v1$ = [1, null];",
    "    } else {",
    "      throw err;",
    "    }",
    "  }",
    "  const $v1 = $v1$;",
    "  let $v2$ = undefined;",
    "  if ($v1[0] === 1) {",
    "    $v2$ = $v1[1];",
    "  }",
    "  return $v2$;",
    "}",
  ].join("\n");

  it("writes a block whose last `if` writes the result in its arms back as returns (semver-ts's parse, #1667)", () => {
    expect(tryReturnsWritten(parseTuple)).toBe(parse);
  });

  it("is taken where the stored graph says so: the returns lift back (semver-ts's parse, #1667)", () => {
    const s = stored("parse", parse);
    const fixed = tryReturns(parseTuple, [s]);
    expect(fixed).toBe(parse);
    expect(() => liftBack(fixed, [s])).not.toThrow();
  });

  it("leaves a statement in any other form as it is", () => {
    const text =
      "function g(f) {\n  let r$;\n  try {\n    r$ = [2];\n  } catch {\n    r$ = [1, 0];\n  }\n  return r$;\n}";
    expect(tryReturnsWritten(text)).toBe(text);
  });

  it("is taken on the emitter's own text, each value on its own line (lane:c's fetch ladder, rung 3)", () => {
    const s = stored("decode", source);
    const raw = emitted(s);
    expect(() => liftBack(raw, [s])).toThrow(LiftBackError);
    const fixed = tryReturns(raw, [s]);
    expect(fixed).toContain("return $v1($v0);");
    expect(() => liftBack(fixed, [s])).not.toThrow();
  });

  it("is taken on the emitter's own text where the try follows an early return (email-validator's toAsciiDomain)", () => {
    const s = stored(
      "toAsciiDomain",
      [
        "function toAsciiDomain(domain) {",
        '  const trimmed = domain.trim().toLowerCase().replace(/\\.$/, "");',
        "  if (!trimmed || /[\\s/?#@:]/.test(trimmed)) return null;",
        "  try {",
        "    return new URL(`http://${trimmed}`).hostname || null;",
        "  } catch {",
        "    return null;",
        "  }",
        "}",
      ].join("\n"),
    );
    const raw = emitted(s);
    expect(() => liftBack(raw, [s])).toThrow(LiftBackError);
    expect(() => liftBack(tryReturns(raw, [s]), [s])).not.toThrow();
  });

  it("reads the result's names in its own function only (@tinyhttp/cookie's parse beside tryDecode)", () => {
    const decode = [
      "function decode(str, f) {",
      "  let $v1$;",
      "  try {",
      "    $v1$ = [1, f(str)];",
      "  } catch (e) {",
      "    $v1$ = [1, str];",
      "  }",
      "  const $v1 = $v1$;",
      "  let $v2$ = undefined;",
      "  if ($v1[0] === 1) {",
      "    $v2$ = $v1[1];",
      "  }",
      "  return $v2$;",
      "}",
    ].join("\n");
    const other = "function other(s) {\n  const $v1 = -1;\n  return s.slice(1, $v1);\n}";
    expect(tryReturnsWritten(`${decode}\n${other}`)).toBe(`${tryReturnsWritten(decode)}\n${other}`);
    expect(tryReturnsWritten(decode)).not.toBe(decode);
  });

  it("moves no value into a loop or an arm to write it", () => {
    const text = [
      "function g($v0, $v1) {",
      "  const $v2 = $v1($v0);",
      "  while ($v0.length > 0) {",
      "    $v0.pop($v2);",
      "  }",
      "  const $v3 = $v1($v0);",
      "  if ($v0.length > 0) {",
      "    $v0.push($v3);",
      "  }",
      "  let r$;",
      "  try {",
      "    r$ = [1, $v0];",
      "  } catch {",
      "    r$ = [1, null];",
      "  }",
      "  return r$;",
      "}",
    ].join("\n");
    expect(tryValuesInlined(text)).toBe(text);
  });
});

describe("a function whose readable rewrites drifted is written as the emitter wrote it (#2348)", () => {
  it("takes the emitter's body for a function that does not lift back, and names it", () => {
    const s = stored("twice", "function twice(x) { const y = x + x; return y; }");
    const raw = emitted(s);
    const drifted = "function twice(x) {\n  return x * 2;\n}\n";
    const out = undoDrift(drifted, raw, [s]);
    expect(out.undone).toEqual(["twice"]);
    expect(() => liftBack(out.text, [s])).not.toThrow();
  });

  it("leaves a text that lifts back as it is", () => {
    const s = stored("twice", "function twice(x) { const y = x + x; return y; }");
    const raw = emitted(s);
    expect(undoDrift(raw, raw, [s])).toEqual({ text: raw, undone: [] });
  });
});

describe("strict TypeScript keeps a write through a local name a write through the name (#2348)", () => {
  it("declares the name any rather than casting it where it is written", () => {
    const text = [
      "export function put(key: string, value: number): object {",
      "  let o = {};",
      "  o[key] = value;",
      "  return o;",
      "}",
      "",
    ].join("\n");
    const out = strictTypeScript(text, "put.ts");
    expect(out).toContain("let o: any = {};");
    expect(out).toContain("  o[key] = value;");
    expect(out).not.toContain("(o as any)[key] =");
  });
});

describe("a module's statement lifts back to its stored statement where the emitter's does (the steward, #1667 01-02 03:30)", () => {
  // A statement of a module stored as its statements, stored as the shave reads one: its text alone.
  const part = (name: string, source: string) => ({ name, graph: liftAtom(source) });
  const emitted =
    "const limit = 2 ** 10;\nconst f = (x) => {\n  return x < limit;\n};\nexport { f };\n";

  it("passes a text whose statement is written as the emitter wrote it", () => {
    const statements = [part("limit", "const limit = 2 ** 10;")];
    expect(() => statementsLiftBack(emitted, emitted, [], statements)).not.toThrow();
  });

  it("refuses a text whose statement lifted to its stored statement as the emitter wrote it, and not as written", () => {
    const statements = [part("limit", "const limit = 2 ** 10;")];
    const written = emitted.replace("2 ** 10", "1024");
    expect(() => statementsLiftBack(written, emitted, [], statements)).toThrow(
      /^refused: statement limit lifts to its stored statement as the emitter wrote it, and not as written$/,
    );
  });

  it("reads a typed statement with the operations its types choose", () => {
    // Stored with `f64.neg` (its types choose it), which the untyped lift of `-1` is not: the
    // emitter's `-1` lifts to it read with its types, so a text that writes it otherwise is refused.
    const meaning = contractSignature({ inputs: [], outputs: [{ type: "number" }] });
    const graph = byMeaning(liftAtom("const NONE = -1;"), meaning);
    expect(graphIdentity(graph)).not.toBe(graphIdentity(liftAtom("const NONE = -1;")));
    const text = "const NONE = -1;\nexport { NONE };\n";
    const statements = [{ name: "NONE", graph, meaning }];
    expect(() => statementsLiftBack(text, text, [], statements)).not.toThrow();
    expect(() => statementsLiftBack(text.replace("-1", "0 - 1"), text, [], statements)).toThrow(
      /statement NONE/,
    );
  });

  it("leaves `let x;` joined with the emitter's later assignment of it to the check of the module's statements", () => {
    // react-native-uuid's `let byteToHex;`, stored apart from its `exports.byteToHex = void 0;`: the
    // emitter writes the two, and the readable text joins them into one `let byteToHex = void 0;`.
    const statements = [part("byteToHex", "let byteToHex;")];
    const emitted =
      "let byteToHex;\nconst $v13 = void 0;\nbyteToHex = $v13;\nconst f = (i) => {\n  return byteToHex;\n};\nexport { f };\n";
    const written =
      "let byteToHex = void 0;\nconst f = (i) => {\n  return byteToHex;\n};\nexport { f };\n";
    expect(() => statementsLiftBack(written, emitted, [], statements)).not.toThrow(
      /statement byteToHex/,
    );
  });

  it("leaves a statement neither text lifts to its stored statement to the check against the emitter's", () => {
    // The stored statement reads the import the emitter links (`regex_js_1.default`): neither text
    // lifts to it, and the written text is the emitter's, so nothing is refused.
    const statements = [part("validate", "const validate = (u) => regex_js_1.default.test(u);")];
    const text = "const validate = (u) => {\n  return REGEX.test(u);\n};\nexport { validate };\n";
    expect(() => statementsLiftBack(text, text, [], statements)).not.toThrow();
  });
});

describe("the module's statements lift back as the emitter wrote them (#2348)", () => {
  const emitted = [
    "const a = o.x;",
    "g();",
    "const h = (v) => {",
    "  const w = v + 1;",
    "  return w;",
    "};",
    "const b = a + 1;",
    "export { b, h };",
    "",
  ].join("\n");
  const readableH = "const h = (v) => {\n  return v + 1;\n};";

  it("passes a text whose statements are the emitter's", () => {
    expect(() => statementsLiftBack(emitted, emitted, [])).not.toThrow();
  });

  it("refuses a text that reads a property after a call it was read before", () => {
    const moved = `g();\n${readableH}\nconst b = o.x + 1;\nexport { b, h };\n`;
    expect(() => statementsLiftBack(moved, emitted, [])).toThrow(LiftBackError);
    expect(() => statementsLiftBack(moved, emitted, [])).toThrow(
      /^refused: the module's statements \(.*\) lift to another graph than the emitter's, read as one atom and statement by statement$/,
    );
  });

  it("refuses a read moved past a call however the statements are read", () => {
    // Neither the module read as one atom nor each statement alone gives the emitter's graph.
    const before = [
      "let compile = (x) => x;",
      "compile = (x) => x + 1;",
      "const f = (a) => {",
      "  const x = a[0];",
      "  const r = compile(a);",
      "  return [r, x];",
      "};",
      "export { f };",
      "",
    ].join("\n");
    const moved = before.replace(
      /const f = [\s\S]*?\n\};/,
      "const f = (a) => {\n  const r = compile(a);\n  return [r, a[0]];\n};",
    );
    expect(() => statementsLiftBack(moved, before, [])).toThrow(LiftBackError);
  });

  it("reads the emitter's single-use temporary of a module statement with its use", () => {
    // Read as one atom the two differ (the temporary is a binding the atom declares); read as the
    // shave read the statements, the temporary is the emitter's own, written into its one use.
    const temps = "let ID;\nconst $v4 = /^a$/u;\nID = $v4;\nexport { ID };\n";
    const written = "let ID;\nID = /^a$/u;\nexport { ID };\n";
    expect(() => statementsLiftBack(written, temps, [])).not.toThrow();
    // A temporary another statement reads is not one the readable text may drop.
    const read =
      "let ID;\nconst $v4 = /^a$/u;\nID = $v4;\nconst again = $v4;\nexport { ID, again };\n";
    const dropped = "let ID;\nID = /^a$/u;\nconst again = $v4;\nexport { ID, again };\n";
    expect(() => statementsLiftBack(dropped, read, [])).toThrow(LiftBackError);
  });

  it("keeps the emitter's statements where they drifted, and each function bound readable", () => {
    const moved = `g();\n${readableH}\nconst b = o.x + 1;\nexport { b, h };\n`;
    const kept = keepStatements(moved, emitted, []);
    expect(kept).toBe(emitted.replace(/const h = [\s\S]*?\n\};/, readableH));
    expect(() => statementsLiftBack(kept, emitted, [])).not.toThrow();
  });

  it("takes back readable a function bound in a module's block, where the statements drifted", () => {
    // A module not written flat runs as a block, and binds its functions there (deep-object-diff's
    // `addedDiff`), not at the top level.
    const block = (h: string, head: string): string =>
      `${head}let k;\n{\n  ${h.replace(/\n/g, "\n  ")}\n  k = h;\n}\nconst b = a + 1;\nexport { b, k };\n`;
    const emittedH = "const h = (v) => {\n  const w = v + 1;\n  return w;\n};";
    const was = block(emittedH, "const a = o.x;\ng();\n");
    const moved = block(readableH, "g();\nconst a = o.x;\n");
    expect(() => statementsLiftBack(moved, was, [])).toThrow(LiftBackError);
    const kept = keepStatements(moved, was, []);
    expect(kept).toBe(block(readableH, "const a = o.x;\ng();\n"));
    expect(() => statementsLiftBack(kept, was, [])).not.toThrow();
  });

  it("reads a function's call of its own const binding from a closure as the emitter's capture", () => {
    // The emitter writes the function's capture of its own binding as a read when its body
    // starts; the readable text, as the source, reads it in the callback that calls it
    // (deep-object-diff's `addedDiff` inside its `reduce`). For a `const`, the same program.
    const fn = (decl: string, self: boolean, after: string): string =>
      `let h;\n{\n  ${decl} f = (x) => {\n${self ? "    const g = f;\n" : ""}    if (x) {\n      return 0;\n    }\n    return [1].map(() => ${self ? "g" : "f"}(x - 1));\n  };\n${after}  h = f;\n}\nexport { h };\n`;
    expect(() =>
      statementsLiftBack(fn("const", false, ""), fn("const", true, ""), []),
    ).not.toThrow();
    // A binding the module assigns again is read when called, which is not the same.
    const again = "  f = (x) => 1;\n";
    expect(() => statementsLiftBack(fn("let", false, again), fn("let", true, again), [])).toThrow(
      LiftBackError,
    );
  });

  it("leaves a text whose statements lift back as it is", () => {
    const text = emitted.replace(/const h = [\s\S]*?\n\};/, readableH);
    expect(keepStatements(text, emitted, [])).toBe(text);
  });
});

describe("the statements check reads types as types (#2348)", () => {
  it("passes a text that only adds annotations, a function a statement binds included", () => {
    const raw = "const h = (x /*: primitive */) => {\n  return x + x;\n};\nconst k = h(2);\n";
    const typed =
      "const h = (x: any /*: primitive */) => {\n  return x + x;\n};\nconst k: any = h(2);\n";
    expect(() => statementsLiftBack(typed, raw, [])).not.toThrow();
  });
});

describe("liftBack finds a function a module's loader declares (#2348)", () => {
  it("lifts back a function declared once, inside another", () => {
    const s = stored("twice", "function twice(x) { const y = x + x; return y; }");
    const text = `function load() {\n${emitTypeScript(s.graph, undefined, { name: "twice" })}\n  return twice;\n}\n`;
    expect(() => liftBack(text, [s])).not.toThrow();
  });
});

describe("liftBack reads the emitter's links as the stored graph's names (#2348)", () => {
  /** A stored function whose free names are linked, as the shave links a module's names. */
  const linked = (
    name: string,
    source: string,
    specs: Record<string, string>,
    reads?: Record<string, string>,
  ): StoredFunction => {
    const g = liftAtom(source);
    const link = (h: typeof g): typeof g => ({
      ...h,
      nodes: h.nodes.map((n) => {
        const symbol = n.diamond?.symbol;
        const spec = symbol === undefined ? undefined : specs[symbol];
        let m = n;
        if (spec !== undefined && n.diamond !== undefined)
          m = { ...m, diamond: { ...n.diamond, reason: "free-identifier", symbol, spec } };
        return n.closure === undefined ? m : { ...m, closure: link(n.closure) };
      }),
    });
    return { name, graph: link(g), ...(reads !== undefined ? { reads } : {}) };
  };
  const mod = "abcdef123456".padEnd(64, "0");

  it("reads a module's binding through its loader as the name, free as the shave read it", () => {
    // Lifted alone, `self` is the platform's; the shave read the module's `var self` free.
    const s = linked("tag", "function tag(x) { return self.prefix + x; }", { self: mod });
    const text =
      'function tag(x) {\n  return (__yk_run_module_abcdef123456().b["self"]).prefix + x;\n}';
    expect(() => liftBack(text, [s])).not.toThrow();
    // Counterexamples: another name of the module, the same name of another module, and the
    // name read as the platform's.
    for (const other of [
      text.replace('b["self"]', 'b["other"]'),
      text.replace("abcdef123456", "fedcba654321"),
      "function tag(x) {\n  return self.prefix + x;\n}",
      'function tag(x) {\n  return (__yk_run_module_abcdef123456().b["self"]).suffix + x;\n}',
    ])
      expect(() => liftBack(other, [s])).toThrow(LiftBackError);
  });

  it("reads a module's object, which a require binding reads, as the one name linked to it", () => {
    const s = linked("f", "function f(x) { return sq(x) * 2; }", { sq: mod });
    const text = "function f(x) {\n  return (__yk_run_module_abcdef123456().exports)(x) * 2;\n}";
    expect(() => liftBack(text, [s])).not.toThrow();
    // Counterexamples: another module's object, one member of it, and the object read otherwise.
    for (const other of [
      text.replace("abcdef123456", "fedcba654321"),
      text.replace(".exports)", '.exports["sq"])'),
      text.replace("* 2", "* 3"),
      text.replace("(x) * 2", "(x, x) * 2"),
    ])
      expect(() => liftBack(other, [s])).toThrow(LiftBackError);
  });

  it("reads an import the closure records by the name it records", () => {
    const s = linked(
      "task",
      "function task(x) { return pool.take(x); }",
      { pool: "d4156694".padEnd(64, "0") },
      { "module_0654907fe103.exports": "pool" },
    );
    const text =
      "function task(x) {\n  return (__yk_run_module_0654907fe103().exports).take(x);\n}";
    expect(() => liftBack(text, [s])).not.toThrow();
    // Counterexamples: a module the closure does not record, and another member of the import.
    for (const other of [
      text.replace("0654907fe103", "0654907fe104"),
      text.replace(".take(", ".give("),
    ])
      expect(() => liftBack(other, [s])).toThrow(LiftBackError);
  });

  it("reads an import as free only by its own name", () => {
    const g = liftAtom("function f(x) { return parse(x); }");
    // As the shave stores an import: an unlinked reference to the name.
    const graph = {
      ...g,
      nodes: g.nodes.map((n) =>
        n.diamond?.symbol === "parse"
          ? { ...n, diamond: { ...n.diamond, reason: "unlinked-reference" as const } }
          : n,
      ),
    } as typeof g;
    const s: StoredFunction = { name: "f", graph };
    expect(() => liftBack("function f(x) { return parse(x); }", [s])).not.toThrow();
    expect(() => liftBack("function f(x) { return format(x); }", [s])).toThrow(LiftBackError);
  });

  it("reads a module binding the function assigns as the shave did, not as a cell of the file", () => {
    const s = stored("scale", "function scale(x) { calls++; return x * 3; }");
    const text = "let calls;\nfunction scale(x) {\n  calls++;\n  return x * 3;\n}\ncalls = 0;\n";
    expect(() => liftBack(text, [s])).not.toThrow();
    // Counterexamples: another write of it, a write dropped, and a read of it moved past the write.
    for (const other of [
      text.replace("calls++", "calls--"),
      text.replace("  calls++;\n", ""),
      text.replace("return x * 3", "return x * calls"),
    ])
      expect(() => liftBack(other, [s])).toThrow(LiftBackError);
  });
});

describe("a try's completion written through an if's join (#2348)", () => {
  it("writes each arm's completion as its return, in a method too", () => {
    const text = [
      "const C = class extends B {",
      "  m(k) {",
      "    let r$;",
      "    try {",
      "      let x$ = undefined;",
      "      if (k > 5) {",
      '        throw (new Error("big"));',
      "      } else {",
      "        x$ = [1, 0];",
      "      }",
      "      r$ = x$;",
      "    } catch (e) {",
      "      r$ = [1, super.m(k)];",
      "    }",
      "    const r = r$;",
      "    let s$ = undefined;",
      "    if (r[0] === 1) {",
      "      s$ = r[1];",
      "    }",
      "    return s$;",
      "  }",
      "};",
    ].join("\n");
    const out = tryReturnsWritten(text);
    expect(out).toContain("      } else {\n        return 0;\n      }");
    expect(out).toContain("      return super.m(k);");
    expect(out).not.toContain("x$");
    expect(out).not.toContain("s$");
  });

  it("leaves an arm that neither completes nor throws as it is", () => {
    const text =
      "function f(k) {\n  let r$;\n  try {\n    let x$ = undefined;\n    if (k > 5) {\n      g();\n    } else {\n      x$ = [1, 0];\n    }\n    r$ = x$;\n  } catch (e) {\n    r$ = [1, 2];\n  }\n  const r = r$;\n  let s$ = undefined;\n  if (r[0] === 1) {\n    s$ = r[1];\n  }\n  return s$;\n}";
    expect(tryReturnsWritten(text)).toBe(text);
  });

  it("reads the dispatch's flag either way round", () => {
    const text =
      "function f(k) {\n  let r$;\n  try {\n    r$ = [1, g(k)];\n  } catch (e) {\n    r$ = [1, 0];\n  }\n  const r = r$;\n  let s$ = undefined;\n  if (1 === r[0]) {\n    s$ = r[1];\n  }\n  return s$;\n}";
    expect(tryReturnsWritten(text)).toContain("return g(k);");
  });

  it("writes only a return's record as a return, and the result lifts back to the source's graph", () => {
    const source =
      'function f(k) { try { if (k > 5) { throw new Error("big"); } return 0; } catch (e) { return g(k); } }';
    const s: StoredFunction = { name: "f", graph: liftAtom(source) };
    const join =
      'function f(k) {\n  let r$;\n  try {\n    let x$ = undefined;\n    if (k > 5) {\n      throw (new Error("big"));\n    } else {\n      x$ = [1, 0];\n    }\n    r$ = x$;\n  } catch (e) {\n    r$ = [1, g(k)];\n  }\n  const r = r$;\n  let s$ = undefined;\n  if (1 === r[0]) {\n    s$ = r[1];\n  }\n  return s$;\n}';
    const written = tryReturnsWritten(join);
    expect(written).not.toContain("r$");
    expect(() => liftBack(written, [s])).not.toThrow();
    // Counterexamples: a record that is not a return's is left as it is, and a return of another
    // value, or a throw dropped, is another graph.
    const notReturn = join.replace("1 === r[0]", "2 === r[0]");
    expect(tryReturnsWritten(notReturn)).toBe(notReturn);
    for (const other of [
      written.replace("return 0;", "return 1;"),
      written.replace(/ *throw \(new Error\("big"\)\);\n/, ""),
    ])
      expect(() => liftBack(other, [s])).toThrow(LiftBackError);
  });
});

describe("liftBack reads an operation ordered after a literal as ordered after nothing (#2348)", () => {
  it("passes a specialized graph whose decided condition was the token", () => {
    // `yakcc specialize` decides `if (options.no_symbols)` and leaves the regexp ordered after
    // the literal `true` it became; the text lifts it first, ordered after nothing.
    const source = "function f(s) { return /^a$/.test(s); }";
    const g = liftAtom(source);
    const made = g.nodes.find((n) => n.label === "NewExpression");
    expect(made?.order).toBeUndefined();
    const graph = {
      ...g,
      values: [...g.values, "vtrue"],
      nodes: [
        ...g.nodes.map((n) =>
          n === made ? { ...n, inputs: [...n.inputs, "vtrue"], order: 1 as const } : n,
        ),
        {
          id: "ntrue",
          inputs: [],
          outputs: ["vtrue"],
          kind: "literal-source" as const,
          label: "true",
        },
      ],
    } as typeof g;
    const s: StoredFunction = { name: "f", graph };
    expect(() => liftBack(source, [s])).not.toThrow();
    expect(() => liftBack(source.replace("^a$", "^b$"), [s])).toThrow(LiftBackError);
  });

  it("keeps an operation ordered after a call ordered: only a literal's order is read away", () => {
    // Counterexample: the regexp made after `g()` is not the one made first.
    const ordered = "function f(s) { g(); return /^a$/.test(s); }";
    const s: StoredFunction = { name: "f", graph: liftAtom(ordered) };
    expect(() => liftBack(ordered, [s])).not.toThrow();
    expect(() =>
      liftBack("function f(s) { const r = /^a$/; g(); return r.test(s); }", [s]),
    ).toThrow(LiftBackError);
  });
});

describe("a parameter lifted from a pattern (#1667, the steward 12-27 20:45)", () => {
  it("is written as the pattern where its function then lifts back", () => {
    const s = stored(
      "isWrite",
      'function isWrite({ op }) { return op === "add" || op === "remove"; }',
    );
    const text = emitted(s);
    expect(text).toMatch(/const [\w$]+ = [\w$]+\.op;/);
    const out = destructuredParameters(text, [s]);
    expect(out).toMatch(/function isWrite\(\{ op(: [\w$]+)? \}\)/);
    expect(out).not.toMatch(/\.op;/);
    liftBack(out, [s]);
  });

  it("is left where the parameter is read otherwise too", () => {
    const s = stored("both", "function both(o) { const k = o.k; return [k, o]; }");
    const text = emitted(s);
    expect(destructuredParameters(text, [s])).toBe(text);
  });
});

describe("a parameter typed as a primitive, its types erased (primitivesMarked)", () => {
  // Each type the lifter reads as a primitive (lift.ts's declaredPrimitive, which primitivesMarked
  // calls), and some it does not: marked exactly where the lift of `x: T` is the lift of
  // `x /*: primitive */`, so erasing the types keeps what the lift reads.
  const types = [
    "number",
    "string",
    "boolean",
    "undefined",
    "null",
    "1",
    "-1",
    "'a'",
    "true",
    "`a${string}`",
    "number | undefined",
    "(string | null)",
    "1n",
    "bigint",
    "symbol",
    "object",
    "unknown",
    "any",
    "number[]",
    "ArrayLike<number>",
    "number | object",
  ];
  for (const t of types)
    it(`agrees with the lift on \`${t}\``, () => {
      const typed = `function f(x: ${t}) { return x + 1; }`;
      const marked = graphIdentity(liftAtom("function f(x /*: primitive */) { return x + 1; }"));
      const plain = graphIdentity(liftAtom("function f(x) { return x + 1; }"));
      const lifted = graphIdentity(liftAtom(typed));
      expect([marked, plain]).toContain(lifted);
      expect(primitivesMarked(typed).includes("/*: primitive */")).toBe(
        lifted === marked && marked !== plain,
      );
    });

  it("lets a function typed in its object be taken out of it, as the untyped one is", () => {
    // react-native-uuid's unsafeStringify: the emitter's temporaries, written into one expression in
    // another order, lift alike only where `offset` is a primitive (`offset + 6` then calls no code).
    const emitted = (sig: string) =>
      `let f;\n{\n  const $v0 = ({ f: ${sig} => {\n    const a = offset + 6;\n    const b = offset + 2;\n    return String(arr[b]) + arr[a];\n  } })["f"];\n  f = $v0;\n}\nexport { f };\n`;
    const written = (sig: string) =>
      `const f = ${sig} => {\n  return String(arr[offset + 2]) + arr[offset + 6];\n};\nexport { f };\n`;
    const plain = "(arr, offset /*: primitive */ = 0)";
    const typed = "(arr: ArrayLike<number>, offset: number = 0): string";
    statementsLiftBack(written(plain), emitted(plain), []);
    statementsLiftBack(written(typed), emitted(typed), []);
    // Without the primitive, the order is the behaviour: refused.
    expect(() =>
      statementsLiftBack(written("(arr, offset = 0)"), emitted("(arr, offset = 0)"), []),
    ).toThrow(LiftBackError);
  });
});

describe("a graph stored at an older format is held to its emitter's text (DEC-DUC-FORMAT-001, version 8)", () => {
  // Version 8 lifts some functions to another graph than version 7 stored for them; a version-8
  // emit over a registry a version-7 install wrote holds the text to what the emitter's own text of
  // the stored graph lifts to under the current rules, not to the stored identity.
  const a = stored("f", "function f(x) { return x + 1; }");
  // Another graph under the same name, standing in for the version-7 graph the current lift does
  // not give: its own emitter text is what the written text must match.
  const other = stored("f", "function f(x) { return x * 2; }");

  it("marks a graph read from an older format, and only such a graph", () => {
    const packed = packGraph(a.graph);
    expect(storedAtOlderFormat(unpackGraph(packed))).toBe(false);
    expect(storedAtOlderFormat(unpackGraph({ ...packed, formatVersion: 7 }))).toBe(true);
  });

  it("passes a text of an older graph that lifts as the emitter's text of it does", () => {
    const text = emitted(other);
    const older: StoredFunction = { ...a, graph: other.graph, older: true };
    // As stored at the current format, the text must lift to the stored identity.
    expect(() => liftBack(text, [{ ...a, graph: unpackGraph(packGraph(a.graph)) }])).toThrow(
      LiftBackError,
    );
    expect(() => liftBack(text, withEmitted(text, [older]))).not.toThrow();
    expect(liftBack(emitted(older), withEmitted(emitted(older), [older]))).toBeUndefined();
  });

  it("writes a fetch of an older graph as the emitter's text, held to what that text lifts to", () => {
    // A fetch writes through emitterFetchText (yakcc_get_module's last rung) with the same check.
    const older: StoredFunction = { ...a, graph: other.graph, older: true };
    const text = emitted(other);
    expect(() => emitterFetchText(text, [older])).not.toThrow();
    // Not marked older, the same text is held to `a`'s stored identity and refused.
    expect(() =>
      emitterFetchText(text, [{ ...a, graph: unpackGraph(packGraph(a.graph)) }]),
    ).toThrow(LiftBackError);
  });

  it("refuses a text of an older graph that does not lift as the emitter's text of it does", () => {
    const older: StoredFunction = { ...other, older: true };
    expect(() => liftBack(emitted(a), withEmitted(emitted(other), [older]))).toThrow(
      /not the graph the emitter's text of it lifts to/,
    );
  });
});

describe("a definition its module binds is checked where its statement writes it as a function (#2348)", () => {
  const graph = liftAtom("function md5(n) {\n  const end = n - 8;\n  return end + 2;\n}\n");
  it("checks `const f = (…) => …` against its stored graph", () => {
    const same = "const md5 = (n) => {\n  const end = n - 8;\n  return end + 2;\n};\n";
    const other = "const md5 = (n) => {\n  const end = n - 8;\n  return end + 3;\n};\n";
    expect(() => liftBack(same, [{ name: "md5", graph, bound: true }])).not.toThrow();
    expect(() => liftBack(other, [{ name: "md5", graph, bound: true }])).toThrow(LiftBackError);
  });
  it("passes over one its statement writes as another value, and refuses a free function missing", () => {
    const value = "const md5 = 42;\n";
    expect(() => liftBack(value, [{ name: "md5", graph, bound: true }])).not.toThrow();
    expect(() => liftBack(value, [{ name: "md5", graph }])).toThrow(LiftBackError);
  });
});
