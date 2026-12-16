// SPDX-License-Identifier: Apache-2.0
// #2022 (DEC-SPECIALIZE-001): a root with parameters bound to literals, reduced; the reduction is
// checked against the general root on generated inputs.
import { describe, expect, it } from "vitest";
import { emitTypeScript } from "./emit-ts.js";
import { liftAtom } from "./lift.js";
import { printLineForm } from "./line-form.js";
import {
  type CallResult,
  type EvaluatedCall,
  type Literal,
  SpecializeError,
  differential,
  specialize,
} from "./specialize.js";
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

  it("a closure that captures a bound object reads it folded, in its own graph (rule 9)", () => {
    const src = `export function f(s: string, options: any): string {
  const tag = function (x: string): string { return options.upper ? x.toUpperCase() : x + options.suffix; };
  return tag(s) + tag("b");
}`;
    const g = liftAtom(src);
    const bind = { 1: { upper: false, suffix: "!" } };
    const r = specialize(g, bind);
    const closure = r.graph.nodes.find((n) => n.closure !== undefined);
    expect(closure?.inputs).toHaveLength(0);
    expect(printLineForm(closure?.closure as DucGraph)).not.toContain("toUpperCase");
    expect(differential(load(g), load(r.graph), bind, [["a"], [""]])).toEqual({
      agree: true,
      ran: 2,
    });
  });

  it("a closure that writes the object it captures keeps it (rule 9 refuses)", () => {
    const src = `export function f(s: string, o: any): string {
  const bump = function (): void { o.n = o.n + 1; };
  bump();
  return s + o.n;
}`;
    const r = specialize(liftAtom(src), { 1: { n: 1 } });
    expect(r.graph.nodes.find((n) => n.closure !== undefined)?.inputs).toHaveLength(1);
  });

  it("reads before the object's one escaping use fold; reads after it read the object passed (rule 10)", () => {
    const src = `export function f(s: string, o: any): string {
  if (o.skip) return s;
  const head = o.prefix + s + o.mid + o.mid + o.mid;
  touch(o);
  return head + o.prefix;
}`;
    const g = liftAtom(src);
    const bind = { 1: { skip: false, prefix: "<", mid: "-" } };
    const r = specialize(g, bind);
    expect(r.branches).toBe(1);
    // The read after `touch` stays: `touch` may change the object it is given.
    expect(printLineForm(r.graph).match(/op \.prefix/g)).toHaveLength(1);
    expect(printLineForm(r.graph)).not.toContain("op .mid");
    const touch = (o: { prefix: string }) => {
      o.prefix = ">";
    };
    expect(differential(load(g, { touch }), load(r.graph, { touch }), bind, [["a"], [""]])).toEqual(
      { agree: true, ran: 2 },
    );
  });

  it("a closure called after the object's last use is not folded inside (rules 9 and 10)", () => {
    const src = `export function f(s: string, o: any): string {
  const read = function (): string { return o.v + o.v + o.v; };
  touch(o);
  return read() + s;
}`;
    const g = liftAtom(src);
    const bind = { 1: { v: "a" } };
    const r = specialize(g, bind);
    const touch = (o: { v: string }) => {
      o.v = "b";
    };
    expect(differential(load(g, { touch }), load(r.graph, { touch }), bind, [["x"]])).toEqual({
      agree: true,
      ran: 1,
    });
  });

  it("an array method that only reads its receiver is given a copy of the bound array (rule 11)", () => {
    const src = `export function f(s: string, o: any): boolean {
  if (o.check && o.allowed.indexOf(s) === -1) return false;
  return o.allowed.includes(s) || o.open;
}`;
    const g = liftAtom(src);
    const bind = { 1: { check: true, allowed: ["a", "b"], open: false } };
    const r = specialize(g, bind);
    expect(printLineForm(r.graph)).not.toContain("op .check");
    expect(printLineForm(r.graph)).not.toContain("op .open");
    expect(differential(load(g), load(r.graph), bind, [["a"], ["c"], [""]])).toEqual({
      agree: true,
      ran: 3,
    });
  });

  it("an inherited member is not folded to undefined", () => {
    const src = `export function f(s: string, o: any): any {
  return [typeof o.toString, "toString" in o, "valueOf" in o.list, o.list.concat([s]).length];
}`;
    const g = liftAtom(src);
    const bind = { 1: { list: [1, 2] } };
    const r = specialize(g, bind);
    expect(differential(load(g), load(r.graph), bind, [["a"]])).toEqual({ agree: true, ran: 1 });
  });

  it("a branch whose condition is a decided selection keeps its joins (`o.a ? .. : ..`, `o.a && ..`)", () => {
    const g1 = (x: string) => x.length * 10;
    for (const cond of ["o.a ? s.length > 1 : s.length > 2", "o.a && s.length > 1"]) {
      const g = liftAtom(
        `export function f(s: string, o: any): number { let n = 0; if (${cond}) { n = g1(s); } return n; }`,
      );
      for (const bound of [{ a: false }, { a: true }]) {
        const bind = { 1: bound };
        const r = specialize(g, bind);
        expect(
          differential(load(g, { g1 }), load(r.graph, { g1 }), bind, [["abc"], ["ab"], [""]]),
        ).toEqual({ agree: true, ran: 3 });
      }
    }
  });

  it("a branch inside a side not taken goes with it", () => {
    const src = `export function f(s: string, o: any): number {
  let n = 0;
  if (o.a) {
    if (s.length > 2) { n = g1(s); } else { n = 2; }
  } else {
    n = 3;
  }
  return n;
}`;
    const g = liftAtom(src);
    const bind = { 1: { a: false } };
    const r = specialize(g, bind);
    expect(r.graph.branches ?? []).toHaveLength(0);
    const g1 = (x: string) => x.length;
    expect(differential(load(g, { g1 }), load(r.graph, { g1 }), bind, [["abcd"], ["a"]])).toEqual({
      agree: true,
      ran: 2,
    });
  });

  it("a built-in method on a literal receiver with literal arguments is evaluated (rule 7, isUUID 13.12)", () => {
    const src = `export function u(str: string, version: any): boolean {
  if ([undefined, null].includes(version)) { version = "all"; }
  return version in uuid ? uuid[version].test(str) : false;
}`;
    const g = liftAtom(src);
    const r = specialize(g, { 1: 4 });
    const text = printLineForm(r.graph);
    // The read begins the heap's order, so it stays; the call and the branch go.
    expect(text.match(/CallExpression/g)).toHaveLength(1); // `uuid[version].test(str)` only
    // `version = "all"` is a selection on the folded call: decided, `"all"` goes.
    expect(text).not.toContain('"all"');
    const uuid = { 4: /^4/, all: /./ };
    expect(
      differential(load(g, { uuid }), load(r.graph, { uuid }), { 1: 4 }, [["4a"], ["x"]]),
    ).toEqual({ agree: true, ran: 2 });
  });

  it("string methods and lengths of literal strings fold; of unknown ones they stay (rule 7)", () => {
    const src = `export function f(s: string, o: any): string {
  return o.prefix.toUpperCase() + s.slice(o.n) + o.sep.length + o.sep.repeat(2);
}`;
    const g = liftAtom(src);
    const bind = { 1: { prefix: "ab", n: 1, sep: "--" } };
    const r = specialize(g, bind);
    const text = printLineForm(r.graph);
    expect(text).not.toContain(".toUpperCase");
    expect(text).not.toContain(".repeat");
    expect(text).toContain(".slice");
    expect(differential(load(g), load(r.graph), bind, [["xyz"], [""]])).toEqual({
      agree: true,
      ran: 2,
    });
  });

  it("a module constant read by member folds, in the root and in its closures (rule 8)", () => {
    const src = `export function f(s: string, o: any): string {
  const tail = function (): string { return DEFAULTS.suffix; };
  return DEFAULTS.mode === "x" ? s : s + tail() + o.k;
}`;
    const g = liftAtom(src);
    const DEFAULTS = { mode: "y", suffix: "!" };
    const r = specialize(g, { 1: { k: 1 } }, { constants: { DEFAULTS } });
    expect(printLineForm(r.graph)).not.toContain("free DEFAULTS");
    expect(r.branches).toBe(1);
    expect(
      differential(load(g, { DEFAULTS }), load(r.graph, { DEFAULTS }), { 1: { k: 1 } }, [["a"]]),
    ).toEqual({ agree: true, ran: 1 });
  });

  it("a module constant that escapes, in the root or in a closure, is not read through (rule 8)", () => {
    const DEFAULTS = { a: "1" };
    const touch = (d: { a: string }) => {
      d.a = "2";
    };
    for (const src of [
      "export function f(s: string): string { touch(DEFAULTS); return DEFAULTS.a + s; }",
      "export function f(s: string): string { const g = function (): void { touch(DEFAULTS); }; g(); return DEFAULTS.a + s; }",
    ]) {
      const g = liftAtom(src);
      const r = specialize(g, {}, { constants: { DEFAULTS } });
      expect(printLineForm(r.graph)).toContain("op .a");
      const run = (h: DucGraph) => load(h, { DEFAULTS: { ...DEFAULTS }, touch })("x");
      expect(run(r.graph)).toBe(run(g));
    }
  });

  it("a call the caller evaluates folds, and its object result is read as a bound one (rule 7)", () => {
    const src = `export function f(s: string, options: any): string {
  options = (0, _merge.default)(options, DEFAULTS);
  return options.upper ? s.toUpperCase() : s + options.suffix;
}`;
    const merge = (o: Record<string, unknown>, d: Record<string, unknown>) => {
      for (const k in d) if (o[k] === undefined) o[k] = d[k];
      return o;
    };
    const DEFAULTS = { upper: false, suffix: "!" };
    const seen: unknown[] = [];
    const evaluateCall = (call: EvaluatedCall) => {
      seen.push(call);
      if (call.symbol !== "_merge" || call.path.join(".") !== "default") return undefined;
      const [o, d] = structuredClone(call.args) as [
        Record<string, unknown>,
        Record<string, unknown>,
      ];
      const value = merge(o, d);
      return {
        value: structuredClone(value) as Literal,
        argsAfter: [o, d] as Literal[],
        resultIs: 0,
      };
    };
    const g = liftAtom(src);
    const bind = { 1: { suffix: "?" } };
    const r = specialize(g, bind, { constants: { DEFAULTS }, evaluateCall });
    expect(seen[0]).toMatchObject({ symbol: "_merge", path: ["default"], method: false });
    const text = printLineForm(r.graph);
    // The call and the branch on what it gave go; the read of `_merge.default` begins the heap's
    // order, so it stays, as the first.
    expect(text).not.toContain("CallExpression");
    expect(text).not.toContain("toUpperCase");
    const env = { _merge: { default: merge }, DEFAULTS };
    expect(differential(load(g, env), load(r.graph, env), bind, [["a"], [""]])).toEqual({
      agree: true,
      ran: 2,
    });
  });

  it("an evaluated call is left in place where its writes or its result would be seen (rule 7)", () => {
    const writesSecond = (call: EvaluatedCall) => {
      const [a, b] = structuredClone(call.args) as [
        Record<string, unknown>,
        Record<string, unknown>,
      ];
      b.touched = true;
      return { value: 1, argsAfter: [a, b] as Literal[] };
    };
    const returnsFirst = (call: EvaluatedCall) => {
      const args = structuredClone(call.args);
      return { value: structuredClone(args[0]) as Literal, argsAfter: args, resultIs: 0 };
    };
    const cases: [string, (c: EvaluatedCall) => CallResult][] = [
      // A module constant the call writes: the module's object would change.
      ["export function f(o: any): number { return (0, m.g)(o, K); }", writesSecond],
      // An argument the call writes, read again after it.
      [
        "export function f(o: any, p: any): any { const r = (0, m.g)(p, o); return r + o.k; }",
        writesSecond,
      ],
      // The result is an argument still read elsewhere: one object, two names.
      [
        "export function f(o: any): any { const r = (0, m.g)(o, 1); r.k = 2; return o.k; }",
        returnsFirst,
      ],
    ];
    for (const [src, evaluateCall] of cases) {
      const r = specialize(
        liftAtom(src),
        { 0: { k: 1 } },
        { constants: { K: { c: 1 } }, evaluateCall },
      );
      expect(printLineForm(r.graph), src).toContain("CallExpression");
    }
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
