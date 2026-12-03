// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { ROUTE_LINES, codeLines, describeCode, words } from "../src/code-intent.js";

describe("code-intent (#1654)", () => {
  it("counts code lines, not blank lines or comments", () => {
    expect(codeLines("// a\n\n/* b\n c */\nconst x = 1;\n  return x;\n")).toBe(2);
    expect(ROUTE_LINES).toBe(15);
  });

  it("splits identifiers as the shave names do", () => {
    expect(words("parseCommaSeparatedIntegers")).toEqual([
      "parse",
      "comma",
      "separated",
      "integers",
    ]);
    expect(words("HTTPServer_url2")).toEqual(["http", "server", "url2"]);
  });

  it("describes a declared function by its name's words and its signature", () => {
    const d = describeCode(
      "export function parseCommaSeparatedIntegers(input: string): number[] {\n  return [];\n}",
    );
    expect(d).toEqual({
      name: "parseCommaSeparatedIntegers",
      signature: "parseCommaSeparatedIntegers(input: string): number[]",
      query:
        "parse comma separated integers from input parseCommaSeparatedIntegers(input: string): number[]",
    });
  });

  it("finds arrow functions and function expressions, the first declared", () => {
    expect(describeCode("const toSlug = (title: string): string => title")?.name).toBe("toSlug");
    expect(describeCode("let f = async function (a, b) { }")?.signature).toBe("f(a, b)");
    expect(describeCode("const a = 1; function second() {}")?.name).toBe("second");
  });

  it("keeps the query within Layer 1's 20 words", () => {
    const params = Array.from({ length: 30 }, (_, i) => `p${i}: number`).join(", ");
    const d = describeCode(`function sumManyThings(${params}) {}`);
    expect(d?.query.split(/\s+/).length).toBeLessThanOrEqual(20);
  });

  it("has no description for code that declares no function", () => {
    expect(describeCode("const x = 1;\nexport default x;")).toBeUndefined();
  });
});
