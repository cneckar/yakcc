// SPDX-License-Identifier: Apache-2.0
// The fetch's ladder (the steward, #1667 12-26 17:45): a fetch refuses only what does not mean what
// the registry holds, and otherwise writes a text that lifts back and says which.
import { describe, expect, it } from "vitest";
import { graphIdentity } from "./canonical.js";
import { emitClosure, storedFunctions } from "./emit-closure.js";
import { emitterFetchText, readableFetchText } from "./emit-ts-fetch.js";
import { readableText } from "./emit-ts-readable.js";
import { emitTypeScript } from "./emit-ts.js";
import { liftAtom } from "./lift.js";

describe("readableFetchText and emitterFetchText (#1667 12-26 17:45)", () => {
  // A property the checker cannot find (semver's `Range.loose`, TS2339): `tsc --strict` refuses
  // every form of the text, so `yakcc emit --strict` refuses it.
  const text = `function f(r: { a: number }): number {
  const $v1 = r.a + 1;
  return $v1 + (r as { a: number }).b;
}
`;
  const stored = [{ name: "f", graph: liftAtom(text) }];

  it("strict refuses it, as `yakcc emit --strict` does", () => {
    expect(() => readableText(text, "f.ts", stored, true)).toThrow(/TS2339/);
  });

  it("a fetch writes the readable text emit writes without --strict, and says why its types are not checked", () => {
    const r = readableFetchText(text, "f.ts", stored);
    expect(r.text).toBe(readableText(text, "f.ts", stored, false));
    expect(r.unchecked).toMatch(/TS2339/);
    expect(graphIdentity(liftAtom(r.text))).toBe(graphIdentity(stored[0]?.graph as never));
  });

  it("where strict accepts the text, a fetch writes the strict text with nothing unchecked", () => {
    const ok = "function g(s: string): string { const $v1 = s.trim(); return $v1.toUpperCase(); }";
    const st = [{ name: "g", graph: liftAtom(ok) }];
    expect(readableFetchText(ok, "g.ts", st)).toEqual({ text: readableText(ok, "g.ts", st, true) });
  });

  it("the emitter's own text is written as it is, checked to lift back", () => {
    expect(emitterFetchText(text, stored)).toBe(text);
  });

  it("the emitter's text of a function that returns from a try is written, its try returning (cookie's tryDecode)", () => {
    const source =
      "function tryDecode(str, decode) { try { return decode(str); } catch (e) { return str; } }";
    const st = [{ name: "tryDecode", graph: liftAtom(source) }];
    const raw = emitTypeScript(st[0]?.graph as never, undefined, {
      name: "tryDecode",
      tryStatements: true,
    }).replace(/^export /m, "");
    const out = emitterFetchText(raw, st);
    expect(out).toContain("return $v1($v0);");
    expect(graphIdentity(liftAtom(out))).toBe(graphIdentity(st[0]?.graph as never));
  });

  it("a definition its module binds is checked as its module's statement, not alone (#1667 01-01 03:51)", () => {
    // storedFunctions lists it `bound` for readableText, which checks it alone only where that
    // agrees; the floor leaves it to statementsLiftBack, so a reading of it out of context refuses nothing.
    const elsewhere = liftAtom("function f(r: { a: number }): number { return r.a - 1; }");
    const withBound = [...stored, { name: "f", graph: elsewhere, bound: true as const }];
    expect(emitterFetchText(text, withBound)).toBe(text);
  });

  it("a text that is not the stored graph is refused, not written", () => {
    const other = text.replace("+ 1", "+ 2");
    expect(() => emitterFetchText(other, stored)).toThrow();
    expect(() => readableFetchText(other, "f.ts", stored)).toThrow();
  });
});

describe("a declared surface the body does not type-check against (DEC-CONTRACT-DECLARATIONS-001 point 6)", () => {
  it("is written as the contracts type it, and says why", () => {
    const closure = {
      atoms: [
        {
          name: "size",
          graph: liftAtom("function size(x) { return x.length; }"),
          signature: { inputs: ["unknown"], output: "unknown", names: ["x"] },
        },
      ],
      exports: ["size"],
      declarations: {
        size: { signature: ["(x: Shape) => number"], declarations: "type Shape = { a: number };" },
      },
    };
    const [file] = emitClosure(closure, "ts");
    expect(file?.contents).toContain("type Shape");
    expect(file?.undeclared).toBeDefined();
    const made = readableFetchText(
      file?.contents as string,
      "closure.ts",
      storedFunctions(file?.from ?? closure),
      file?.undeclared,
    );
    expect(made.undeclared).toMatch(/length/);
    expect(made.text).not.toContain("Shape");
  });
});
