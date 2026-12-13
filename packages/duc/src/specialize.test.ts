// SPDX-License-Identifier: Apache-2.0
// #2022 (DEC-SPECIALIZE-001): a root with parameters bound to literals, reduced; the reduction is
// checked against the general root on generated inputs.
import { describe, expect, it } from "vitest";
import { emitTypeScript } from "./emit-ts.js";
import { liftAtom } from "./lift.js";
import { printLineForm } from "./line-form.js";
import { SpecializeError, differential, specialize } from "./specialize.js";
import type { DucGraph } from "./types.js";

/** A graph as a function, its free names given. */
const load = (g: DucGraph, env: Record<string, unknown> = {}): ((...a: unknown[]) => unknown) =>
  new Function(...Object.keys(env), `${emitTypeScript(g).replace("export ", "")}; return f;`)(
    ...Object.values(env),
  ) as (...a: unknown[]) => unknown;

const IS_NUMERIC = `export function isNumeric(str: string, options: any): boolean {
  assertString(str);
  if (options && options.no_symbols) { return numericNoSymbols.test(str); }
  return new RegExp("^[+-]?([0-9]*[".concat((options || {}).locale ? decimal[options.locale] : ".", "])?[0-9]+$")).test(str);
}`;
const NUMERIC_ENV = {
  assertString: (s: unknown) => {
    if (typeof s !== "string") throw new TypeError("not a string");
  },
  numericNoSymbols: /^[0-9]+$/,
  decimal: { "en-US": "." },
};

const FORMAT = `export function fmt(d: number, options: any): string {
  const format = options?.format ?? "extended";
  const representation = options?.representation ?? "complete";
  let result = "";
  const dl = format === "extended" ? "-" : "";
  if (representation !== "time") { result = String(d) + dl + "date"; }
  if (representation !== "date") { const off = d % 60; result = result + (off < 0 ? "+" : "-") + String(off); }
  return result;
}`;

describe("specialize (#2022)", () => {
  it("an option that decides a branch drops the other side and what only it reads", () => {
    const g = liftAtom(IS_NUMERIC);
    const r = specialize(g, { 1: { no_symbols: true } });
    expect(r.nodesAfter).toBeLessThan(r.nodesBefore / 3);
    const text = printLineForm(r.graph);
    expect(text).toContain("free numericNoSymbols");
    expect(text).not.toContain("free decimal");
    expect(text).not.toContain("RegExp");
    const d = differential(
      load(g, NUMERIC_ENV),
      load(r.graph, NUMERIC_ENV),
      { 1: { no_symbols: true } },
      [["123"], ["12.5"], ["-4"], [""], ["abc"], [7]],
    );
    expect(d).toEqual({ agree: true, ran: 6 });
  });

  it("defaulted options fold, and decided branches keep one side (formatISO's representation)", () => {
    const g = liftAtom(FORMAT);
    const r = specialize(g, { 1: { representation: "date" } });
    expect(r.branches).toBe(2);
    expect(r.nodesAfter).toBeLessThan(r.nodesBefore / 2);
    expect(printLineForm(r.graph)).not.toContain("js.mod");
    const inputs = [[0], [61], [-61], [3600.5]];
    expect(differential(load(g), load(r.graph), { 1: { representation: "date" } }, inputs)).toEqual(
      {
        agree: true,
        ran: 4,
      },
    );
  });

  it("a bound object that escapes (passed to a call) is not read through", () => {
    const src =
      "export function esc(s: string, options: any): any { const m = merge(options, { a: 1 }); if (options.a) return m.a + s; return s; }";
    const r = specialize(liftAtom(src), { 1: { a: 2 } });
    expect(r.folded).toBe(0);
    expect(printLineForm(r.graph)).toContain("op .a");
  });

  it("what it cannot decide stays: a key looked up in a module's table", () => {
    const src = `export function u(str: string, version: any): boolean { if (version === undefined || version === null) { version = "all"; } return version in uuid ? uuid[version].test(str) : false; }`;
    const g = liftAtom(src);
    const r = specialize(g, { 1: 4 });
    expect(printLineForm(r.graph)).toContain("js.in");
    const uuid = { 4: /^4/, all: /./ };
    expect(
      differential(load(g, { uuid }), load(r.graph, { uuid }), { 1: 4 }, [["4a"], ["x"]]),
    ).toEqual({
      agree: true,
      ran: 2,
    });
  });

  it("refuses what is not a literal, a rest parameter, a parameter the root lacks", () => {
    const g = liftAtom(
      "export function f(a: number, ...rest: number[]): number { return a + rest.length; }",
    );
    expect(() => specialize(g, { 0: (() => 1) as never })).toThrow(SpecializeError);
    expect(() => specialize(g, { 1: [1] })).toThrow(/rest parameter/);
    expect(() => specialize(g, { 5: 1 })).toThrow(/no parameter 5/);
  });

  it("a differing specialization is reported with the input", () => {
    const d = differential(
      (x) => (x as number) + 1,
      (x) => (x as number) + 2,
      {},
      [[1]],
    );
    expect(d).toMatchObject({ agree: false, input: [1] });
  });
});
