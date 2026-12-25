// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  LiftBackError,
  type StoredFunction,
  inlineSingleUse,
  liftBack,
  tryReturns,
  undoDrift,
} from "./emit-ts-inline.js";
import { strictTypeScript } from "./emit-ts-strict.js";
import { tryReturnsWritten } from "./emit-ts-try.js";
import { emitTypeScript } from "./emit-ts.js";
import { liftAtom } from "./lift.js";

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
    // Assigned by a function of the file, it is a cell: no longer what the shave read.
    expect(() =>
      liftBack(
        "let TABLE = [];\nfunction hex(i) { return TABLE[i]; }\nfunction reset() { TABLE = []; }",
        [table],
      ),
    ).toThrow(LiftBackError);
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

  it("leaves a statement in any other form as it is", () => {
    const text =
      "function g(f) {\n  let r$;\n  try {\n    r$ = [2];\n  } catch {\n    r$ = [1, 0];\n  }\n  return r$;\n}";
    expect(tryReturnsWritten(text)).toBe(text);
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
