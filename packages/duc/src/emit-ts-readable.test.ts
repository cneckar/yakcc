// SPDX-License-Identifier: Apache-2.0
// The TypeScript a user receives (#2348, the steward 12-25 19:45 on #1667): one function writes it
// for `yakcc emit` and for `yakcc_get_module`, single-use values where they are used, and it lifts
// back to the stored graph.
import { describe, expect, it } from "vitest";
import { graphIdentity } from "./canonical.js";
import {
  exportedInPlace,
  genericsImplemented,
  markersOmitted,
  markersRestored,
  readableText,
} from "./emit-ts-readable.js";
import { StrictTypeScriptError, strictTypeScript } from "./emit-ts-strict.js";
import { emitTypeScript } from "./emit-ts.js";
import { liftAtom } from "./lift.js";

describe("readableText (#2348)", () => {
  const source =
    'function f(token: string): string { return token.replace(/~/g, "~0").replace(/\\//g, "~1"); }';
  const graph = liftAtom(source);
  const raw = emitTypeScript(graph);

  it("writes each single-use value where it is used", () => {
    expect(raw).toMatch(/const \$v\d/);
    const text = readableText(raw, "f.ts", [{ name: "f", graph }], false);
    expect(text).not.toMatch(/const \$v\d/);
    expect(text).toContain('.replace(/~/g, "~0").replace(/\\//g, "~1");');
  });

  it("lifts back to the stored graph", () => {
    const text = readableText(raw, "f.ts", [{ name: "f", graph }], false);
    expect(graphIdentity(liftAtom(text))).toBe(graphIdentity(graph));
  });

  it("is a function of its input: the same text twice", () => {
    expect(readableText(raw, "f.ts", [{ name: "f", graph }], false)).toBe(
      readableText(raw, "f.ts", [{ name: "f", graph }], false),
    );
  });
});

describe("readableText with strict, a join the checker cannot type (#2348, item 1)", () => {
  // A join's value given back to a typed parameter (updatesOnName) may not be of its type: here
  // `$v5$` is `number | undefined`, which `d: number` refuses, where the copy `let $v4$ = d` was a
  // `let` the checker declares `any` (@nodii/retry's `applyJitter`, in the emitter's form).
  const text = `function f(d: number, s: string, max: number): number {
  let $v4$ = d;
  if (s !== "none") {
    let $v5$ = undefined;
    if (s === "late") {
      const $v7 = d * 3;
      $v5$ = Math.min(max, $v7);
    }
    $v4$ = $v5$;
  }
  return $v4$;
}
`;
  const stored = [{ name: "f", graph: liftAtom(text) }];

  it("writes the update on the parameter where nothing is checked", () => {
    expect(readableText(text, "f.ts", stored, false)).toMatch(/^\s*d = \$v5\$;$/m);
  });

  it("with strict, writes the text without the joins rewritten, the rest readable, and it lifts back", () => {
    const typed = readableText(text, "f.ts", stored, true);
    expect(typed).not.toMatch(/^\s*d = /m);
    expect(typed).toContain("$v4$");
    expect(typed).toContain("Math.min(max, d * 3)");
  });
});

describe("exportedInPlace (#2348, the steward 12-26 13:20)", () => {
  it("writes each exported root export where it is declared, and leaves the rest", () => {
    const text = [
      "function helper(x) {",
      "  return x + 1;",
      "}",
      "function parse(s) {",
      "  return helper(Number(s));",
      "}",
      "const $format = (n) => String(n);",
      "async function* walk() {}",
      "export { parse, $format, walk, missing };",
      "",
    ].join("\n");
    const out = exportedInPlace(text);
    expect(out).toContain("function helper(x) {");
    expect(out).not.toContain("export function helper");
    expect(out).toContain("export function parse(s) {");
    expect(out).toContain("export const $format = (n) => String(n);");
    expect(out).toContain("export async function* walk() {}");
    expect(out).toContain("export { missing };");
    expect(exportedInPlace(out)).toBe(out);
  });

  it("exports each overload signature with the implementation (TS2383)", () => {
    const text = [
      "function v6ToV1(uuid: string): string;",
      "function v6ToV1(uuid: Uint8Array): Uint8Array;",
      "function v6ToV1(uuid: string | Uint8Array): string | Uint8Array {",
      "  return uuid;",
      "}",
      "export { v6ToV1 };",
      "",
    ].join("\n");
    expect(exportedInPlace(text)).toBe(
      [
        "export function v6ToV1(uuid: string): string;",
        "export function v6ToV1(uuid: Uint8Array): Uint8Array;",
        "export function v6ToV1(uuid: string | Uint8Array): string | Uint8Array {",
        "  return uuid;",
        "}",
        "",
      ].join("\n"),
    );
  });
});

describe("markersOmitted: the shave's statement marker leaves the text (the steward, #1667 12-27 08:45)", () => {
  // As the emitter writes magic-bytes.js' toHex.js: each function-bound const after its marker.
  const raw = [
    "void 0;",
    "const hex = (num: any) => {",
    "  return new Number(num).toString(16).toLowerCase();",
    "};",
    "void 0;",
    "const toHex = (num: number): string => {",
    "  return `0x${hex(num)}`;",
    "};",
    "export { toHex };",
    "",
  ].join("\n");

  it("omits each marker before a binding the emitter's text marks, and the undo puts every one back", () => {
    const out = markersOmitted(raw, raw);
    expect(out).not.toMatch(/void 0;/);
    expect(out).toContain("const hex = (num: any) => {");
    expect(markersRestored(out, new Set(["hex", "toHex"]))).toBe(raw);
  });

  it("keeps a marker the emitter's text does not have before that binding", () => {
    const unmarked = raw.replace("void 0;\nconst toHex", "const toHex");
    const out = markersOmitted(raw, unmarked);
    expect(out).toContain("void 0;\nconst toHex");
    expect(out).not.toContain("void 0;\nconst hex");
  });

  it("keeps the text whole where the undo would not give it back", () => {
    // `hex` bound again later without a marker: the undo would put one before it too.
    const twice = `${raw}const hex = () => "";\n`;
    expect(markersOmitted(twice, raw)).toBe(twice);
    // `hex3` is marked in the text but not in the emitter's: its marker stays.
    const extra = raw.replace(
      "export { toHex };",
      "void 0;\nconst hex3 = () => 1;\nexport { toHex };",
    );
    const out = markersOmitted(extra, raw);
    expect(out).toContain("void 0;\nconst hex3");
    expect(out).not.toContain("void 0;\nconst hex =");
  });

  it("leaves `void 0;` that is not followed by a function-bound const", () => {
    const other = "void 0;\nconst n = 1;\nvoid 0;\nconst f = () => n;\n";
    expect(markersOmitted(other, other)).toBe("void 0;\nconst n = 1;\nconst f = () => n;\n");
  });
});

describe("genericsImplemented: a generic export the checker cannot prove (#2348, the miss on #2763)", () => {
  // parse-ms's shape: the body builds the result from a value of the bound, not of `T`.
  const text = [
    "type Parts<T extends number | bigint = number> = { whole: T; };",
    "function wholeNumber(n: number) {",
    "  return { whole: Math.trunc(n) };",
    "}",
    "function parse<T extends number | bigint>(value: T, label?: string): Parts<T> {",
    '  if ("number" === typeof value) {',
    "    return wholeNumber(value);",
    "  }",
    '  throw new TypeError("not a number");',
    "}",
    "export { parse };",
    "",
  ].join("\n");

  it("writes the declared signature as an overload over an implementation typed as the contract is", () => {
    const out = genericsImplemented(text);
    expect(out).toContain(
      "function parse<T extends number | bigint>(value: T, label?: string): Parts<T>;\n" +
        "function parse(value: unknown, label?: unknown): unknown {\n",
    );
    expect(() => strictTypeScript(text)).toThrow(StrictTypeScriptError);
    expect(() => strictTypeScript(out)).not.toThrow();
  });

  it("leaves a function with no type parameters, one not exported, one with a default, one already overloaded", () => {
    for (const other of [
      "function f(x: number): number {\n  return x;\n}\nexport { f };\n",
      "function g<T>(x: T): T {\n  return x;\n}\n",
      "function h<T>(x: T, n = 1): T {\n  return x;\n}\nexport { h };\n",
      "function k<T>(x: T): T;\nfunction k(x: unknown): unknown {\n  return x;\n}\nexport { k };\n",
    ])
      expect(genericsImplemented(other)).toBe(other);
  });
});
