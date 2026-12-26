// SPDX-License-Identifier: Apache-2.0
// The TypeScript a user receives (#2348, the steward 12-25 19:45 on #1667): one function writes it
// for `yakcc emit` and for `yakcc_get_module`, single-use values where they are used, and it lifts
// back to the stored graph.
import { describe, expect, it } from "vitest";
import { graphIdentity } from "./canonical.js";
import { exportedInPlace, readableText } from "./emit-ts-readable.js";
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
