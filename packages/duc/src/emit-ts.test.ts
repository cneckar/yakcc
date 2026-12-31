// SPDX-License-Identifier: Apache-2.0
// Lowering to TypeScript (#1275, decision 5A): the emitted code lifts back to the same identity, and
// computes what the original source computes.
import { ts } from "ts-morph";
import { describe, expect, it } from "vitest";
import { EMIT_CASES as CASES } from "./__fixtures__/emit-cases.js";
import { PRIVATE_FIELDS_STREAM } from "./__fixtures__/private-fields-stream.js";
import { runnable } from "./__fixtures__/runnable.js";
import { graphIdentity } from "./canonical.js";
import { inlineSingleUse, liftBack } from "./emit-ts-inline.js";
import { strictTypeScript } from "./emit-ts-strict.js";
import { EmitError, emitTypeScript } from "./emit-ts.js";
import { liftAtom } from "./lift.js";
import { isSourceName, sourceNamesOf } from "./source-names.js";
import type { DucNode } from "./types.js";
import type { DucGraph } from "./types.js";

/** Runs emitted code: it is untyped, so it is valid JavaScript once the export is dropped. */
function run(code: string, args: readonly unknown[]): unknown {
  const fn = new Function(`${runnable(code)}; return f;`)() as (...a: unknown[]) => unknown;
  return fn(...args);
}

function runSource(source: string, args: readonly unknown[]): unknown {
  const js = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;
  return run(js, args);
}

describe("emitting TypeScript from the graph (5A)", () => {
  for (const tc of CASES) {
    it(`round-trips and computes the same: ${tc.name}`, () => {
      const g = liftAtom(tc.source);
      const code = emitTypeScript(g);
      expect(graphIdentity(liftAtom(code)), code).toBe(graphIdentity(g));
      // Each run gets its own copy of the arguments: a case may change them.
      for (const args of tc.args)
        expect(run(code, structuredClone(args)), `${JSON.stringify(args)}\n${code}`).toEqual(
          runSource(tc.source, structuredClone(args)),
        );
    });
  }

  it("refuses an opaque node: a `with` statement's scope has no structure to emit", () => {
    const g = liftAtom("export function f(o: any) { with (o) { return x; } }");
    expect(() => emitTypeScript(g)).toThrow(EmitError);
  });

  it("a derived class's super calls and super reads round-trip (#1294)", () => {
    const g = liftAtom(
      "export function f(m: string) { class A { constructor(v: string) { this.v = v; } d() { return this.v; } static s() { return 1; } } class E extends A { constructor(v: string) { super(v + '!'); } d() { const up = () => super.d(); return up() + super.d; } static s() { return super.s() + 1; } } return new E(m).d(); }",
    );
    expect(graphIdentity(liftAtom(emitTypeScript(g)))).toBe(graphIdentity(g));
  });

  it("a conditional's arm that reads a name the host may not define reads it only on its side (#2128)", () => {
    // core-js's global: `window` is not defined under Node, so it may not be read before the test.
    for (const source of [
      "export function f(a: any, g: any) { return a ? window : g(); }",
      "export function f(a: any, g: any) { return a ? g() : undeclaredHere; }",
      "export function f() { return typeof window != 'undefined' && window.Math == Math ? window : typeof self != 'undefined' && self.Math == Math ? self : Function('return this')(); }",
    ]) {
      const g = liftAtom(source);
      const code = emitTypeScript(g);
      expect(graphIdentity(liftAtom(code)), code).toBe(graphIdentity(g));
      expect(() => run(code, [source.includes("undeclaredHere"), () => 7]), code).not.toThrow();
    }
    expect(
      run(
        emitTypeScript(liftAtom("export function f(a: any, g: any) { return a ? window : g(); }")),
        [0, () => 7],
      ),
    ).toBe(7);
  });
});

describe("a fragment that can return: its completion record (#1297)", () => {
  // Each fragment reads `a` and `t` (free) and is a slice of a function body. The reference runs it
  // in a function: a return is [true, value]; falling off its end is [false, undefined, …declared].
  const FRAGMENTS: [string, string[]][] = [
    ["if (a === undefined) return undefined;", []],
    ["const x = a + 1; if (x > 2) return x; const y = x * 2; t.push(y);", ["x", "y"]],
    [
      "if (a === 0) return 'zero'; const v = a * 3; if (v > 10) return v; const w = v - 1;",
      ["v", "w"],
    ],
    ["for (const k of [1, 2, 3]) { if (k === a) return k * 10; }", []],
    ["return [a, t.length];", []],
  ];
  const run = (fragment: string, names: string[], input: number): unknown => {
    const body = fragment.replace(
      /\breturn\b([^;]*);/g,
      (_m, e: string) => `return [true, ${e.trim() || "undefined"}];`,
    );
    return new Function(
      "a",
      "t",
      `${body}\nreturn [false, undefined${names.map((n) => `, ${n}`).join("")}];`,
    )(input, []);
  };
  const emitted = (fragment: string, input: number): unknown => {
    const code = emitTypeScript(liftAtom(fragment));
    const names = [...code.matchAll(/^export \{ (\w+) \};$/gm)].map((m) => m[1] as string);
    const body = code
      .split("\n")
      .filter((l) => !/^export /.test(l))
      .join("\n");
    const ret = `return [${names.join(", ")}];`;
    return new Function("a", "t", `${runnable(body)}\n${ret}`)(input, []);
  };
  for (const [fragment, names] of FRAGMENTS)
    it(`gives what the function it was cut from gives: ${fragment}`, () => {
      for (const input of [0, 1, 2, 3, 5, -4, Number.NaN]) {
        const want = run(fragment, names, input) as unknown[];
        const got = emitted(fragment, input) as unknown[];
        // A return: the flag and the value. Falling off: the flag and each declared name too.
        expect(got.slice(0, 2)).toEqual(want.slice(0, 2));
        if (want[0] === false) expect(got.slice(2)).toEqual(want.slice(2));
      }
    });
});

describe("the npm closure's last round trips (#1368)", () => {
  const roundTrips = (source: string): string => {
    const g = liftAtom(source);
    const code = emitTypeScript(g);
    expect(graphIdentity(liftAtom(code)), code).toBe(graphIdentity(g));
    return code;
  };

  it("a class's method reads a class declared below it through a cell the declaration writes", () => {
    const source = "class A { m() { return B; } }\nclass B {}";
    const g = liftAtom(source);
    // No free name: B is the module's own class, as a hoisted function's later read is.
    expect(g.nodes.some((n) => n.diamond?.symbol === "B")).toBe(false);
    expect(g.nodes.some((n) => n.label === ".value=")).toBe(true);
    roundTrips(source);
  });

  it("a module's `var` is the module's own, not a binding outside the atom", () => {
    // A bundler's helper binding (zod: `var _a; (_a = globalThis).x ?? ..`).
    const source = "var _a;\n(_a = globalThis).x ?? (_a.x = 1);";
    expect(liftAtom(source).nodes.some((n) => n.label === "binding=")).toBe(false);
    roundTrips(source);
  });

  it("a `for await` at a fragment's top level iterates, as the async body it was cut from", () => {
    const source = "for await (const event of stream) { handle.call(this, event); }";
    expect(liftAtom(source).nodes.some((n) => (n.label ?? "").includes("#"))).toBe(false);
    roundTrips(source);
  });

  it("a nameless class declaration is the class expression it was cut from", () => {
    const source = "class extends Base { m() { return 1; } }";
    const g = liftAtom(source);
    expect(g.nodes.some((n) => (n.label ?? "").includes("#"))).toBe(false);
    expect(graphIdentity(g)).toBe(
      graphIdentity(liftAtom("(class extends Base { m() { return 1; } });")),
    );
    roundTrips(source);
  });

  it("captures used alike for many steps are told apart further along, not by the source's order", () => {
    // Nine cells the constructor uses alike, more of them than the least-identity search tries.
    roundTrips(PRIVATE_FIELDS_STREAM);
  });

  it("a loop whose condition is a call orders the call of each pass after the last", () => {
    // TypeScript's parseJSDocCommentWorker: `while (parseOptionalJsdoc(5)) ;`. Written with its
    // parentheses, `while ((p()))`, the loop carried the heap token; bare, it did not.
    for (const source of ["function g() { while (p(5)) ; }", "function g() { while ((p(5))) ; }"]) {
      const loop = liftAtom(source).nodes.find((n) => n.kind === "loop");
      expect(loop?.loop?.carry.length).toBe(1);
      roundTrips(source);
    }
  });

  it("branches alike inside another branch's side are told apart by what they hold", () => {
    // Node's repl.js: two `if (!e)` on one side of `if (e)`, numbered in the source's order before.
    roundTrips(
      "function f(e) { if (e) { if (e instanceof Rc && !s) { return; } } s = false; if (!e && arguments.length === 2 && !x.u) { } if (!e) { x.d(); } }",
    );
  });

  it("a literal a short circuit's left side holds is written as a const, not folded away", () => {
    // TypeScript's checker: `let hasStringConstituent = false; .. if (hasStringConstituent && x)`.
    // Written inline, `false && x` is one its literal decides, which the lifter reads as `false`.
    for (const source of [
      "function g() { let h = false; if (h && x) {} }",
      "function g() { let h = true; return h || x(); }",
      "function g() { let h = 0; return h ?? x; }",
    ])
      roundTrips(source);
  });

  it("an object rest reads the object where the source does, before a later write to it (#1330)", () => {
    for (const source of [
      "export function f(o) { const { ...r } = o; o.x = 1; return r; }",
      "export function f(o) { let a, r; ({ a, ...r } = o); o.b = 2; return [a, r]; }",
    ]) {
      const code = roundTrips(source);
      expect(run(code, [{ a: 1 }])).toEqual(runSource(source, [{ a: 1 }]));
    }
  });

  it("a loop condition that makes a closure is written at the top of the body", () => {
    const source =
      "export function f(b: number[]) { let i = 0; while (b.some((x) => x > i)) { i++; } return i; }";
    const code = roundTrips(source);
    expect(run(code, [[1, 3, 2]])).toBe(runSource(source, [[1, 3, 2]]));
  });
});

describe("`new RegExp` of literal strings read by a loop or a callback (#2348)", () => {
  it("is written as a regular expression literal, and lifts to the same graph", () => {
    for (const [source, args] of [
      [
        'function f(a) { let n = 0; while (n < a.length && new RegExp("\\\\s").test(a.charAt(n))) n++; return n; }',
        ["  x"],
      ],
      [
        'function f(a) { let n = 0; for (const c of a) { if (new RegExp("^x", "i").test(c)) n++; } return n; }',
        [["X", "y", "xz"]],
      ],
    ] as const) {
      const g = liftAtom(source);
      const code = emitTypeScript(g);
      expect(code).not.toContain("new RegExp");
      expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
      expect(run(code, args)).toBe(runSource(source, args));
    }
  });

  it("keeps `new` where `RegExp` is a binding of the source's own", () => {
    const g = liftAtom(
      'function f(a) { const RegExp = (x) => ({ test: () => x }); return a.map((s) => new RegExp("q").test(s)); }',
    );
    const code = emitTypeScript(g);
    expect(code).toMatch(/new \$v\d+\("q"\)/);
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
  });
});

describe("a call with no `this` through a const of its own (#2348)", () => {
  it("writes `m.f` where `(0, m.f)` is bound to a const and called once through it", () => {
    for (const source of [
      "function f(b) { return (0, b.f)(1); }",
      "function f(b) { return (0, b.f)((0, b.g)(2)); }",
      "function f(b) { return (0, b.f)?.(1); }",
    ]) {
      const g = liftAtom(source);
      const code = emitTypeScript(g);
      expect(code).not.toContain("(0, ");
      expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
      const b = { f: (x: unknown) => [x], g: (x: unknown) => x };
      expect(run(code, [b])).toEqual(runSource(source, [b]));
    }
  });

  it("keeps `(0, …)` where the value is called twice, read as a value, or its left side runs", () => {
    for (const source of [
      "function f(b) { const a = (0, b.f); return a(1) + a(2); }",
      "function f(b) { const a = (0, b.f); return [a]; }",
      "function f(b, x) { return (0, b.f)(x, (0, b.f)); }",
    ]) {
      const g = liftAtom(source);
      const code = emitTypeScript(g);
      expect(code).toContain("(0, ");
      expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
    }
    const effect = liftAtom("function f(b) { return (b.g(), b.f)(1); }");
    const code = emitTypeScript(effect);
    expect(code).toMatch(/\(\$v\d+, \$v\d+\)/);
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(effect));
  });
});

describe("values by the source's names, inner functions' included (#2348, ruling 3 of 12-23)", () => {
  const source =
    "function f(items, step) { const scale = (x) => { const y = x * step; return y + 1; }; let total = 0; for (const it of items) { total = total + scale(it); } return total; }";
  const signature = (values: Record<string, string>) => ({
    inputs: ["unknown", "unknown"],
    names: ["items", "step"],
    values,
  });

  it("writes each value by the name its key gives, and lifts to the same graph", () => {
    const g = liftAtom(source);
    const code = emitTypeScript(
      g,
      signature({ $n4_v1: "x", $n4_v2: "y", $v9: "total", $v11: "it" }),
    );
    expect(code).toContain("const scale = (x) => {");
    expect(code).toContain("const y = x * step;");
    expect(code).toContain("let total = 0;");
    expect(code).toContain("for (const it of items)");
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
    expect(run(code.replace(/: unknown/g, ""), [[1, 2], 3])).toBe(runSource(source, [[1, 2], 3]));
  });

  it("keeps the emitter's name where the source's would hide or meet another", () => {
    const g = liftAtom(source);
    // `total` in the inner function and around it, where the inner one does not read the outer:
    // both have it, each its own binding.
    const nested = emitTypeScript(g, signature({ $n4_v1: "total", $v9: "total" }));
    expect(nested).toContain("const scale = (total) => {");
    expect(nested).toContain("let total = 0;");
    expect(graphIdentity(liftAtom(nested))).toBe(graphIdentity(g));
    expect(run(nested.replace(/: unknown/g, ""), [[1, 2], 3])).toBe(runSource(source, [[1, 2], 3]));
    // Where the inner one reads the outer value (its capture of `base`), neither has the name.
    const reads = liftAtom(
      "function f(items, step) { const base = step * 2; const scale = (x) => { const y = x * base; return y + 1; }; return scale(items) + base; }",
    );
    const unnamed = emitTypeScript(reads, signature({}));
    const base = /const (\$v\d+) = step \* 2;/.exec(unnamed)?.[1] as string;
    const inner = /const (\$n\d+_v\d+) = \$n\d+_v\d+ \* /.exec(unnamed)?.[1] as string;
    expect(base).toBeDefined();
    expect(inner).toBeDefined();
    const hidden = emitTypeScript(reads, signature({ [inner]: "base", [base]: "base" }));
    expect(hidden).not.toMatch(/\bbase\b/);
    // A parameter's name, a function's own name, a free name, a reserved word: none is written.
    const others = emitTypeScript(
      g,
      signature({ $n4_v2: "step", $v9: "scale", $v11: "Math", $v12: "class", $v10: "a b" }),
    );
    expect(others).toContain("const $n4_v2 = $n4_v1 * step;");
    expect(others).toContain("let $v9 = 0;");
    expect(others).toContain("const $v10 =");
    expect(graphIdentity(liftAtom(others))).toBe(graphIdentity(g));
    // A name used in two functions side by side, neither inside the other, is written in both.
    const h = liftAtom(
      "function f(a) { const p = (x) => x + 1; const q = (x) => x * 2; return p(a) + q(a); }",
    );
    const plain = emitTypeScript(h, { inputs: ["unknown"], names: ["a"] });
    const keys = [...plain.matchAll(/\((\$n\d+_v\d+)\) =>/g)].map((m) => m[1] as string);
    expect(keys).toHaveLength(2);
    const both = emitTypeScript(h, {
      inputs: ["unknown"],
      names: ["a"],
      values: Object.fromEntries(keys.map((k) => [k, "x"])),
    });
    expect(both.match(/\(x\) =>/g)).toHaveLength(2);
    expect(graphIdentity(liftAtom(both))).toBe(graphIdentity(h));
  });
});

describe("a free name read through another name, written bare (#2348, item 8)", () => {
  it("writes a name bare and any other expression in parentheses", () => {
    const g = liftAtom("function f(w) { if (w !== NONE) { discoverNode(w); } return RE.test(w); }");
    const code = emitTypeScript(g, undefined, {
      reads: { NONE: "NONE", discoverNode: "discoverNode", RE: "mod.RE" },
    });
    const out = inlineSingleUse(code);
    expect(out).toContain("!== NONE");
    expect(out).toContain("discoverNode($v0);");
    expect(out).toContain("(mod.RE).test($v0)");
    expect(out).not.toContain("(NONE)");
  });

  it("writes a loop's test on a name as `!name`, in the loop's own parentheses", () => {
    const source =
      "function f(s) { let n = 0; let i = 0; let c; for (; (c = s.charAt(i++)); ) { c = c.length; n = n + c; } return n; }";
    const g = liftAtom(source);
    const code = emitTypeScript(g);
    expect(code).toMatch(/while \(!\$v\d+\) \{/);
    expect(code).not.toMatch(/!\(\$v\d+\)|\(\(/);
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
    expect(run(code, ["abc"])).toBe(3);
  });
});

describe("a contract's overloads written above the implementation (#2348)", () => {
  it("writes each overload as a declaration, the parameters named as the implementation's", () => {
    const g = liftAtom(
      "function f(uuid) { return typeof uuid === 'string' ? uuid.length : [uuid[0]]; }",
    );
    const code = emitTypeScript(g, {
      inputs: ["string | ArrayLike<number>"],
      output: "number | number[]",
      names: ["uuid"],
      overloads: [
        { inputs: ["string"], output: "number" },
        { inputs: ["ArrayLike<number>"], optional: [false], rest: [false], output: "number[]" },
      ],
    });
    expect(code).toContain(
      [
        "export function f(uuid: string): number;",
        "export function f(uuid: ArrayLike<number>): number[];",
        "export function f(uuid: string | ArrayLike<number>): number | number[] {",
      ].join("\n"),
    );
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
    expect(() => strictTypeScript(code)).not.toThrow();
    expect(inlineSingleUse(code)).toContain("export function f(uuid: string): number;");
    // The emit's refusal reads the implementation, not the first signature above it (`bytes`).
    expect(() => liftBack(code, [{ name: "f", graph: g }])).not.toThrow();
  });

  it("writes an optional and a rest parameter as the overload has them", () => {
    const g = liftAtom("function f(a, ...b) { return b.length + (a === undefined ? 0 : 1); }");
    const code = emitTypeScript(g, {
      inputs: ["number | undefined", "string[]"],
      output: "number",
      names: ["a", "b"],
      overloads: [
        { inputs: ["number"], optional: [true], output: "number" },
        { inputs: ["number", "string[]"], rest: [false, true], output: "number" },
      ],
    });
    expect(code).toContain("export function f(a?: number): number;");
    expect(code).toContain("export function f(a: number, ...b: string[]): number;");
    // The declarations are types alone: the text lifts as the one without them.
    const without = emitTypeScript(g, {
      inputs: ["number | undefined", "string[]"],
      output: "number",
      names: ["a", "b"],
    });
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(liftAtom(without)));
    expect(() => strictTypeScript(code)).not.toThrow();
  });
});

describe("the values one function gives one name, written as one variable (#2348)", () => {
  // Every value the lift gives a name, as lane:core's shave will name them (a name may repeat).
  const NAMED = new Set(["Parameter", "Capture", "LoopCarry", "LoopElement", "IfJoin"]);
  const everyName = (graph: DucGraph): Record<string, string> => {
    const out: Record<string, string> = {};
    const walk = (g: DucGraph, prefix: string): void => {
      for (const n of g.nodes) {
        const o = n.origin;
        const name =
          o === undefined || n.kind === "literal-source"
            ? undefined
            : (o.name ?? (NAMED.has(o.kind) ? o.text : undefined));
        const v = n.outputs[0];
        if (name !== undefined && v !== undefined && !(n.closure !== undefined && n.name === name))
          out[`$${prefix}${v}`] = name;
        if (n.closure !== undefined) walk(n.closure, `${prefix}${n.id}_`);
      }
    };
    walk(graph, "");
    return out;
  };
  const emitted = (source: string, extra: Record<string, string> = {}) => {
    const g = liftAtom(source);
    const code = emitTypeScript(g, { inputs: [], values: { ...everyName(g), ...extra } });
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
    return { g, code, final: inlineSingleUse(code) };
  };

  it("writes a parameter and its reassignment as the parameter, assigned (item 4)", () => {
    const source =
      "function f(value, options) { options = { a: 1, ...options }; return value + options.a; }";
    // The names lane:core's shave gives (names repeat): both values `options`.
    const { final } = emitted(source, { $v1: "options", $v4: "options" });
    expect(final).toContain("f(value, options) {");
    expect(final).toMatch(/^ {2}options = \{ "?a"?: 1, \.\.\.options \};$/m);
    expect(final).toContain("return value + options.a;");
    expect(final).not.toMatch(/\$v/);
    expect(run(final, [1, { a: 2 }])).toBe(runSource(source, [1, { a: 2 }]));
    expect(run(final, [1, undefined])).toBe(runSource(source, [1, undefined]));
    // The contract's name for the parameter, as a root's signature gives it, reassigned the same.
    const g = liftAtom(source);
    const named = emitTypeScript(g, {
      inputs: [],
      names: ["value", "options"],
      values: { $v4: "options" },
    });
    expect(inlineSingleUse(named)).toMatch(/options = \{ "?a"?: 1, \.\.\.options \};/);
    expect(graphIdentity(liftAtom(named))).toBe(graphIdentity(g));
  });

  it("gives each loop its own value of a name no other loop's sees (@orcish/dag's kahn)", () => {
    const source = [
      "function f(m, out) {",
      "  const a = []; for (const [id, deg] of m) if (deg === 0) a.push(id);",
      "  for (const k of a) for (const w of out) { const deg = (m.get(w) ?? 0) - 1; m.set(w, deg); if (deg === 0) a.push(w); }",
      "  const r = []; for (const [id, deg] of m) if (deg > 0) r.push(id);",
      "  return [a, r];",
      "}",
    ].join("\n");
    const { final } = emitted(source);
    expect(final.match(/\bdeg\b/g)?.length ?? 0).toBeGreaterThanOrEqual(7);
    expect(final).toMatch(/for \(const \[id, deg\] of m\)[\s\S]*for \(const \[id, deg\] of m\)/);
    expect(final).not.toMatch(/\$v\d+\$/);
    const m = () =>
      new Map([
        ["x", 0],
        ["y", 1],
        ["z", 2],
      ]);
    expect(run(final, [m(), ["y"]])).toEqual(runSource(source, [m(), ["y"]]));
  });

  it("keeps the parameter's name where the reassigned value is read beside the parameter", () => {
    const source =
      "function f(value, options) { const o = options; options = { a: 1, ...options }; return [o, options.a]; }";
    const { final } = emitted(source, { $v1: "options", $v4: "options" });
    expect(final).toContain("f(value, options) {");
    expect(final).not.toMatch(/^\s*options = /m);
    expect(run(final, [1, { a: 2 }])).toEqual(runSource(source, [1, { a: 2 }]));
  });

  it("gives a parameter its name where a closure reads it before it is reassigned", () => {
    const source =
      "function f(data, n) { const g = () => data; data = data + n; return [data, g()]; }";
    const g = liftAtom(source);
    const names = everyName(g);
    const reassigned = Object.entries(names).find(([k, v]) => v === "data" && k !== "$v0");
    const { final } = emitted(source, {
      ...(reassigned === undefined ? {} : { [reassigned[0]]: "data" }),
      $v0: "data",
    });
    expect(final).toMatch(/f\(data, /);
    expect(run(final, [1, 2])).toEqual(runSource(source, [1, 2]));
  });

  it("gives a parameter with a default its name where the name is given to its reassignment too", () => {
    const source =
      "function f(arr, offset = 0) { offset = offset + 1; return arr[offset] + arr.length; }";
    const names = everyName(liftAtom(source));
    const given = Object.fromEntries(
      Object.entries(names).filter(([, v]) => v === "offset" || v === "arr"),
    );
    expect(Object.values(given).filter((v) => v === "offset").length).toBeGreaterThan(1);
    const { final } = emitted(source, given);
    expect(final).toMatch(/f\(arr(: \w+)?, offset(: \w+)? = 0\)/);
    for (const args of [[[1, 2, 3]], [[1, 2, 3], 1]])
      expect(run(final, args)).toEqual(runSource(source, args));
  });

  it("writes a join onto a start the lift makes a select as the start's let", () => {
    const source =
      "function f(value, s) { let separator = ''; if (s) { separator = ' '; } if (value > 1) { separator = separator + '-'; } return value + separator; }";
    const { final } = emitted(source);
    expect(final).toContain('let separator = s ? " " : "";');
    expect(final).toContain('separator = separator + "-";');
    expect(final).toContain("return value + separator;");
    for (const args of [
      [2, true],
      [0, false],
      [3, false],
    ])
      expect(run(final, args)).toBe(runSource(source, args));
  });

  it("writes a loop's carry, the join it is assigned in and its value after the loop as one let", () => {
    const source =
      'function f(s) { let total = 0; for (const c of s) { if (c === "a") { total = total + 1; } } return total; }';
    const { code, final } = emitted(source);
    expect(code).toContain("let total = 0;");
    expect(code).toMatch(/^ {6}total = \$v\d+;$/m);
    expect(code).not.toMatch(/\$v\d+\$|total = total;/);
    expect(final).toContain("total = total + 1;");
    expect(final).toContain("return total;");
    expect(run(final, ["banana"])).toBe(runSource(source, ["banana"]));
  });

  it("writes a join and the value its arm makes for it, both named, as one let with no copy", () => {
    const source =
      'function f(xs, sep) { let separator = ""; if (sep) { separator = sep + "!"; } return xs.join(separator); }';
    const g = liftAtom(source);
    // The arm's `sep + "!"`, as the shave names a reassigned value.
    const arm = /const (\$v\d+) = \S+ \+ "!";/.exec(emitTypeScript(g))?.[1];
    expect(arm).toBeDefined();
    const { code, final } = emitted(source, { [arm as string]: "separator" });
    expect(code).toContain('let separator = "";');
    expect(code).not.toMatch(/separator\$|const separator/);
    expect(final).toContain('separator = sep + "!";');
    expect(final).toContain("return xs.join(separator);");
    expect(run(final, [["a", "b"], "-"])).toBe(runSource(source, [["a", "b"], "-"]));
    expect(run(final, [["a", "b"], ""])).toBe(runSource(source, [["a", "b"], ""]));
  });

  it("writes an else-if chain's joins as the one variable each arm assigns", () => {
    const source =
      'function f(mag, map) { let unit = "B"; if (mag >= map.pb) { unit = "PB"; } else if (mag >= map.tb) { unit = "TB"; } else if (mag >= map.gb) { unit = "GB"; } return unit + "/" + mag; }';
    const { code, final } = emitted(source);
    expect(code.match(/\blet /g)).toHaveLength(1);
    expect(code).toMatch(/let unit = /);
    expect(final).not.toMatch(/\$/);
    const map = { pb: 1000, tb: 100, gb: 10 };
    for (const mag of [5000, 500, 50, 5])
      expect(run(final, [mag, map])).toBe(runSource(source, [mag, map]));
  });

  it("writes an else-if chain as the source wrote it, each start in its own arm (item 5)", () => {
    const source =
      'function f(mag, map) { let unit; if (mag >= map.pb) { unit = "PB"; } else if (mag >= map.tb) { unit = "TB"; } else if (mag >= map.gb) { unit = "GB"; } else { unit = "B"; } return unit; }';
    const { final } = emitted(source);
    expect(final).toContain(
      'if (mag >= map.pb) {\n    unit = "PB";\n  } else if (mag >= map.tb) {',
    );
    expect(final).toContain('} else {\n    unit = "B";\n  }');
    expect(final).not.toMatch(/\$|\?/);
    expect(graphIdentity(liftAtom(final))).toBe(graphIdentity(liftAtom(source)));
    const map = { pb: 1000, tb: 100, gb: 10 };
    for (const mag of [5000, 500, 50, 5])
      expect(run(final, [mag, map])).toBe(runSource(source, [mag, map]));
  });

  it("keeps a captured variable's name where a loop of the function that captures it carries it", () => {
    // `list[i] = …` in the closure's loop carries `list`, which the shave names `list` too: the
    // carry is the captured variable, not a second `list` that would keep the name from both.
    const source =
      "function f(max) { const list = new Array(max).fill(0); const grow = (n) => { list.length = n; for (let i = 0; i < n; i++) { list[i] = i * 2; } }; grow(max + 1); return list; }";
    const { code, final } = emitted(source);
    expect(code).toMatch(/\bconst list = /);
    expect(final).toContain("list.length = n;");
    expect(run(final, [3])).toEqual(runSource(source, [3]));
  });

  it("keeps the name for the first value only where the values are two variables, or a function reads one", () => {
    // Two loops, each its own `i`: two lets of one name. The first keeps it (the floor).
    const twice = emitted(
      "function f(a) { let s = 0; for (let i = 0; i < a; i++) { s = s + i; } for (let i = 0; i < a; i++) { s = s * i; } return s; }",
    );
    expect(twice.code.match(/\blet i\b/g)?.length ?? 0).toBeLessThanOrEqual(1);
    expect(run(twice.final, [4])).toBe(
      runSource(
        "function f(a) { let s = 0; for (let i = 0; i < a; i++) { s = s + i; } for (let i = 0; i < a; i++) { s = s * i; } return s; }",
        [4],
      ),
    );
    // A function made in the loop reads the carried value.
    const read = emitted(
      "function f(xs) { let t = 0; const fs = []; for (const x of xs) { fs.push(() => t); if (x) { t = t + x; } } return fs; }",
    );
    expect(read.code).not.toMatch(/\blet t\b/);
  });
});

describe("a character one cannot see is written as its escape (#2348, item 1 of 17:29)", () => {
  it("escapes a no-break space, a zero-width space and a control character; keeps what one sees", () => {
    const source =
      'function f(o) { const sep = o.nbsp ? "\\u00A0" : " "; return ["\\u200B", sep, "\\u0007", "µs → …", `a\\u00A0${o.x}\\uFEFF`, { "k\\u00AD": 1 }]; }';
    const g = liftAtom(source);
    const code = emitTypeScript(g);
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the bell is one of the characters checked not to be written raw
    expect(code).not.toMatch(/[\u00A0\u200B\u0007\uFEFF\u00AD]/);
    expect(code).toContain('"\\u00A0"');
    expect(code).toContain('"\\u200B"');
    expect(code).toContain('"\\u0007"');
    expect(code).toContain('"µs → …"');
    expect(code).toContain("a\\u00A0${");
    expect(code).toContain('"k\\u00AD"');
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
    for (const o of [
      { nbsp: true, x: 1 },
      { nbsp: false, x: 2 },
    ])
      expect(run(code, [o])).toEqual(runSource(source, [o]));
  });

  it("writes a code point past U+FFFF that one cannot see as one escape", () => {
    const source = 'function f() { return "\\u{F0000}"; }';
    const g = liftAtom(source);
    const code = emitTypeScript(g);
    expect(code).toContain('"\\u{F0000}"');
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
  });
});

describe("no parentheses the grammar does not need; identifier keys bare (#2348, item 8)", () => {
  it("writes a call, a `new` and a `typeof` operand bare; a `new` of a call keeps its own", () => {
    const source =
      'function f(o, g) { const a = [g(o).x, new Error("m").message, typeof o === "object", (typeof o.k) ** 0, new (g(o))(1)]; return a; }';
    const g = liftAtom(source);
    const code = inlineSingleUse(emitTypeScript(g));
    expect(code).not.toMatch(/\((?:new [A-Za-z]+\([^()]*\)|typeof [\w$.]+)\)(?! \*\*)/);
    expect(code).toContain("new ($v1($v0))(1)");
    expect(code).toContain("(typeof $v0.k) ** 0");
    expect(code).toContain('"object" === typeof $v0');
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
  });

  it("writes an object's identifier keys bare and others quoted", () => {
    const source = 'function f(x) { return { a: x, "b-c": 1, 2: 3, $d: 4 }; }';
    const g = liftAtom(source);
    const code = emitTypeScript(g);
    expect(code).toMatch(/\{ a: \$v0, /);
    expect(code).toContain('"b-c": 1');
    expect(code).toContain("$d: 4");
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
    expect(run(code, [5])).toEqual(runSource(source, [5]));
  });
});

describe("values by the contract's names where they were refused before (#2348, ruling 3)", () => {
  it("names a callback's parameter that a callback inside it captures: the capture is that variable", () => {
    const g = liftAtom("function f(xs) { return xs.flatMap((p) => p.ds.map((d) => [d, p])); }");
    const plain = emitTypeScript(g, { inputs: ["unknown"], names: ["xs"] });
    const keys = [...plain.matchAll(/\((\$[n\d_]*v\d+)\) =>/g)].map((m) => m[1] as string);
    expect(keys).toHaveLength(2);
    const [outer, inner] = keys as [string, string];
    // The contract names the capture too, as the shaver records it: `$<outer>_n.._v0`.
    const capture = `${inner.replace(/v\d+$/, "")}v0`;
    const code = emitTypeScript(g, {
      inputs: ["unknown"],
      names: ["xs"],
      values: { [outer]: "p", [inner]: "d", [capture]: "p" },
    });
    expect(code).toContain("(p) =>");
    expect(code).toContain("(d) =>");
    expect(code).toMatch(/\[d, p\]/);
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
    expect(run(code.replace(/: unknown/g, ""), [[{ ds: [1] }]])).toEqual(
      runSource("function f(xs) { return xs.flatMap((p) => p.ds.map((d) => [d, p])); }", [
        [{ ds: [1] }],
      ]),
    );
  });

  it("names a parameter the signature does not, by its value's name, unless the body reads that name", () => {
    const g = liftAtom("function f(w) { return Math.abs(w) + 1; }");
    const named = emitTypeScript(g, { inputs: [], values: { $v0: "width" } });
    expect(named).toContain("f(width");
    expect(graphIdentity(liftAtom(named))).toBe(graphIdentity(g));
    const free = emitTypeScript(g, { inputs: [], values: { $v0: "Math" } });
    expect(free).toContain("f($v0");
  });
});

describe("a parameter's default written as the parameter's own (#2348)", () => {
  it("writes `= {}`, a literal and an array of literals as the default, and lifts to the same graph", () => {
    for (const [source, args] of [
      ["function f(value, options = {}) { const x = options.k ?? 1; return value + x; }", [1]],
      ["function f(a, b = 2, c = [1, 'x']) { return a + b + c.length; }", [1]],
      ["function f(a, b = 'x') { return a + b; }", [1, undefined]],
    ] as const) {
      const g = liftAtom(source);
      const code = emitTypeScript(g);
      expect(code).not.toContain("undefined ===");
      expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
      const out = (x: unknown) => (typeof x === "function" ? (x as () => unknown)() : x);
      expect(out(run(code, [...args]))).toEqual(out(runSource(source, [...args])));
    }
    expect(emitTypeScript(liftAtom("function f(v, o = {}) { return o.k; }"))).toMatch(
      /\(\$v0, \$v1 = \{\}\)/,
    );
  });

  it("keeps a default that must be evaluated only when the argument is undefined, or that is read twice", () => {
    const call = liftAtom("function f(a, d = h()) { return a + d; }");
    const code = emitTypeScript(call);
    expect(code).toContain("= undefined)");
    expect(code).toContain("undefined ===");
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(call));
    // The argument itself read as well (`arguments`-free: the parameter read before the default).
    const raw = liftAtom("function f(a, o = {}) { const s = o; return [s, a]; }");
    expect(graphIdentity(liftAtom(emitTypeScript(raw)))).toBe(graphIdentity(raw));
  });
});

describe("a parameter the contract has optional is written optional (#1667)", () => {
  it("writes `long?: boolean`, not with a default, and lifts to the same graph", () => {
    // @lukeed/ms's format(ms, long?), typed by its declaration: a `?` changes no graph.
    const g = liftAtom(
      "function f(ms: number, long?: boolean, at: number = 0) { return long ? ms + at + ' ms' : ms + 'ms'; }",
    );
    const code = emitTypeScript(g, {
      inputs: ["number", "boolean", "number"],
      output: "string",
      optional: [false, true, true],
    });
    expect(code).toContain("f($v0: number, $v1?: boolean, $v2: number | undefined = 0): string");
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
    // Without the flag, as before.
    expect(emitTypeScript(g, { inputs: ["number", "boolean", "number"] })).toContain(
      "$v1: boolean,",
    );
  });
});

describe("parameters by their contract's names (#2348)", () => {
  const signature = (...names: string[]) => ({ inputs: names.map(() => "unknown"), names });

  it("writes each parameter by the name the contract gives it, and lifts to the same graph", () => {
    const g = liftAtom(
      "function f(count, label) { const g = (n) => n + count; return label + g(2); }",
    );
    const code = emitTypeScript(g, signature("count", "label"));
    expect(code).toContain("f(count: unknown, label: unknown)");
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
    expect(run(code.replace(/: unknown/g, ""), [1, "x"])).toBe("x3");
  });

  it("without a contract, or where its name would hide a name the body reads, keeps the emitter's", () => {
    // Names come from the contract, which a mirror holds, not the source text, which it does not.
    expect(emitTypeScript(liftAtom("function f(count) { return count; }"))).not.toContain("count");
    // `t` would hide the free `t` the function reads.
    const g = liftAtom("function f(a, t) { return a + t + globalThis.t; }");
    const free = liftAtom("function f(a, b) { return a + b + t; }");
    expect(emitTypeScript(free, signature("a", "t"))).not.toMatch(/\bt: unknown/);
    expect(emitTypeScript(g, signature("a", "t"))).toContain("a: unknown, t: unknown");
  });
  it("writes a declared type tsc --strict accepts: no interface it does not declare, undefined with a default", () => {
    // uuid's stringify(arr, offset = 0), typed by its declaration (#2449); updateV7State's state
    // is a V7State, an interface the emitted file does not hold.
    const g = liftAtom(
      "function f(arr: Uint8Array, offset: number = 0) { return arr[offset] + offset; }",
    );
    const code = emitTypeScript(g, {
      inputs: ["Uint8Array", "number"],
      output: "number",
      names: ["arr", "offset"],
    });
    expect(code).toContain("f(arr: Uint8Array, offset: number | undefined = 0): number");
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
    expect(() => strictTypeScript(code)).not.toThrow();
    const h = liftAtom("function f(state, now) { return state.msecs + now; }");
    const named = emitTypeScript(h, {
      inputs: ["V7State", "number"],
      output: "V7State",
      names: ["state", "now"],
    });
    expect(named).toContain("f(state: unknown, now: number): unknown");
    expect(named).not.toContain("V7State");
    // `{}` says nothing (a declaration's `string[]` the contract could not write): not known.
    const empty = emitTypeScript(h, { inputs: ["{}", "number"], names: ["state", "now"] });
    expect(empty).toContain("f(state: unknown, now: number)");
    // The contract's text as declared: optional members, readonly and literal types (pretty-bytes'
    // options, @justwant/cookie's `Pick<CookieOptions, "path" | "domain">`).
    const o = liftAtom(
      "function f(n: number, o: { readonly bits?: boolean; mode?: 'a' | 'b' }) { return o.bits ? n : -n; }",
    );
    const declared = emitTypeScript(o, {
      inputs: ["number", '{ readonly bits?: boolean; mode?: "a" | "b"; }'],
      output: "number",
      names: ["n", "o"],
    });
    expect(declared).toContain('o: { readonly bits?: boolean; mode?: "a" | "b"; }');
    expect(graphIdentity(liftAtom(declared))).toBe(graphIdentity(o));
    expect(() => strictTypeScript(declared)).not.toThrow();
  });
});

describe("a variable the source reassigns names each value it takes (#2348 12-24 19:10)", () => {
  it("a reassigned parameter, an if's joins and a loop's carry", () => {
    const names = (src: string, name: string) =>
      Object.entries(sourceNamesOf(liftAtom(src)))
        .filter(([, n]) => n === name)
        .map(([k]) => k);
    // The parameter and the value it is reassigned.
    expect(
      names("function g(options) { options = { a: 1, ...options }; return options.a; }", "options"),
    ).toHaveLength(2);
    // Each join of `unit` in an else-if chain.
    expect(
      names(
        "function u(mag) { let unit = ''; if (mag >= 5) { unit = 'PB'; } else if (mag >= 4) { unit = 'TB'; } else if (mag >= 3) { unit = 'GB'; } return unit; }",
        "unit",
      ).length,
    ).toBeGreaterThanOrEqual(3);
    // `const b = a` leaves `a`'s value named `a`; an assignment of a named value does the same.
    const kept = sourceNamesOf(liftAtom("function h(a) { let b = 0; b = a; return b + 1; }"));
    expect(Object.values(kept)).toContain("a");
    expect(Object.values(kept).filter((n) => n === "b")).toHaveLength(0);
  });

  it("a copy of a variable leaves the value its own name (md5's round; #2348 12-25 03:45)", () => {
    // `a = d; d = c; c = b; b = …`: each carry keeps the name the source gives it, and `let a = a0`
    // leaves the parameter `a0`. Only a value the assignment's own expression makes takes the name
    // of the variable it is assigned to.
    const src =
      "function round(a0, b0, c0, d0, xs) { let a = a0; let b = b0; let c = c0; let d = d0; for (let i = 0; i < xs.length; i++) { const t = (a + xs[i]) | 0; a = d; d = c; c = b; b = (c + ((t << 7) | (t >>> 25))) | 0; } return [a, b, c, d]; }";
    const g = liftAtom(src);
    const named = new Map(Object.entries(sourceNamesOf(g)));
    const nameOfValue = (pick: (n: DucNode) => boolean): string | undefined => {
      const n = g.nodes.find(pick);
      return n === undefined ? undefined : named.get(`$${n.outputs[0]}`);
    };
    // The parameters keep their names.
    for (const p of ["a0", "b0", "c0", "d0"])
      expect(nameOfValue((n) => n.kind === "param-source" && n.origin?.text === p)).toBe(p);
    // Each carry is named after the variable it carries, never after the one it is copied into.
    const loop = g.nodes.find((n) => n.loop !== undefined);
    expect(loop).toBeDefined();
    const carries = (loop?.loop?.carry ?? []).map((v) => {
      const p = g.nodes.find((n) => n.outputs.includes(v));
      return { text: p?.origin?.text, name: named.get(`$${v}`) };
    });
    for (const c of carries.filter((c) => ["a", "b", "c", "d"].includes(c.text ?? "")))
      expect(c.name).toBe(c.text);
    // A destructured element is named by its pattern, not by the iterator protocol's own names.
    const parts = Object.values(
      sourceNamesOf(liftAtom("function f(p) { const [a, b] = p; return a + b; }")),
    );
    expect(parts).toContain("a");
    expect(parts).toContain("b");
    // It still lifts back to the same graph.
    const code = emitTypeScript(g, {
      inputs: ["any", "any", "any", "any", "any"],
      values: sourceNamesOf(g),
    });
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
  });

  it("an arm's store into the variable is written onto it under its name (@allex/crc32's table)", () => {
    // `table[i] = c` in an arm is an update of `table`: written as an assignment, it is the
    // variable's, by the variable's name, never an emitter name nothing declares.
    const src =
      "function f() { var table = new Uint32Array(256); for (var i = 256; i--;) { var c = i; for (var k = 8; k--;) { c = c & 1 ? 0xEDB88320 ^ c >>> 1 : c >>> 1; } table[i] = c; } return table; }";
    const g = liftAtom(src);
    const code = emitTypeScript(g, { inputs: [], values: sourceNamesOf(g) });
    const declared = new Set([...code.matchAll(/(?:let|const) (\$[\w$]+)/g)].map((m) => m[1]));
    for (const m of code.matchAll(/^\s*(\$[\w$]+) = /gm)) expect(declared).toContain(m[1]);
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
    expect(runSource(code, [])).toEqual(run(src, []));
  });

  it("an arm's updates of a loop's variable are written onto it (is-ip's readNumber; #2348)", () => {
    // `result *= radix; result += digit;` in an arm: each value is from the one before, and the
    // arm reads only the last, so the variable keeps its name through them.
    const src =
      "function f(read, radix, max) { let result = 0; while (true) { const digit = read(radix); if (digit === undefined) { break; } result *= radix; result += digit; if (result > max) { return undefined; } } return result; }";
    const g = liftAtom(src);
    const code = emitTypeScript(g, { inputs: ["any", "any", "any"], values: sourceNamesOf(g) });
    expect(code).toContain("let result = 0;");
    expect(code).toContain("result *= radix;");
    expect(code).toContain("result += digit;");
    expect(code).toContain("result > max");
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
    const digits = (ds: readonly (number | undefined)[]) => {
      let i = 0;
      return () => ds[i++];
    };
    for (const [ds, max] of [
      [[1, 2, 3, undefined], 1000],
      [[9, 9, 9, 9, undefined], 1000],
      [[undefined], 5],
    ] as const)
      expect(runSource(code, [digits(ds), 10, max])).toBe(run(src, [digits(ds), 10, max]));
    // An update of a value the variable doesn't name (`s += x` reads `s *= 2`'s value, which
    // `const before = s` names `before`) is left as it was, and means the same.
    const kept =
      "function f(xs, log) { let s = 0; for (const x of xs) { if (x > 0) { s *= 2; const before = s; s += x; log.push(before); } } return [s, log]; }";
    const h = liftAtom(kept);
    const out = emitTypeScript(h, { inputs: ["any", "any"], values: sourceNamesOf(h) });
    expect(graphIdentity(liftAtom(out))).toBe(graphIdentity(h));
    expect(runSource(out, [[1, 2, 3], []])).toEqual(run(kept, [[1, 2, 3], []]));
    // A select that is a branch's join is written by the branch as a declaration of its own, so it
    // is left to it: b2a's `atob`, where `bs = bc % 4 ? bs * 64 + x : x` in an arm was written
    // `const bs = … bs * 64 …`, which reads itself before it is made.
    const atob =
      "function f(str, chars) { var output = ''; for (var bc = 0, bs, buffer, idx = 0; buffer = str.charAt(idx++); ~buffer && (bs = bc % 4 ? bs * 64 + buffer : buffer, bc++ % 4) ? output += String.fromCharCode(255 & bs >> (-2 * bc & 6)) : 0) { buffer = chars.indexOf(buffer); } return output; }";
    const a = liftAtom(atob);
    const written = emitTypeScript(a, { inputs: ["any", "any"], values: sourceNamesOf(a) });
    expect(graphIdentity(liftAtom(written))).toBe(graphIdentity(a));
    const table = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    expect(runSource(written, ["aGVsbG8", table])).toBe("hello");
    expect(run(atob, ["aGVsbG8", table])).toBe("hello");
  });
});

describe("`get`, `set` and `of` are names; `async` is not (#2348, 12-26)", () => {
  it("writes a value the source names `set` by that name, and the file lifts to the same graph", () => {
    const source = [
      "function f(xs, k) {",
      "  const set = new Set(xs);",
      "  const get = (y) => set.has(y);",
      "  const of = xs.length;",
      "  return get(k) ? of : -of;",
      "}",
    ].join("\n");
    const g = liftAtom(source);
    const values = sourceNamesOf(g);
    expect(Object.values(values)).toEqual(expect.arrayContaining(["set", "of"]));
    const code = emitTypeScript(g, { inputs: [], values });
    expect(code).toMatch(/\bconst set = new Set\(/);
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
    for (const args of [
      [[1, 2, 3], 2],
      [[1, 2], 5],
    ])
      expect(run(code, structuredClone(args))).toBe(runSource(source, structuredClone(args)));
  });

  it("keeps `async` reserved: bare as a `for … of` target it does not parse", () => {
    expect(isSourceName("set")).toBe(true);
    expect(isSourceName("get")).toBe(true);
    expect(isSourceName("of")).toBe(true);
    expect(isSourceName("async")).toBe(false);
    expect(() => new Function("for (async of xs) {}")).toThrow(SyntaxError);
    expect(
      () => new Function("let get = 1, of = [3]; for (get of of) {} return get;"),
    ).not.toThrow();
  });

  it("writes a function its object entry's plain key names in that entry, as TypeScript's export getter is", () => {
    for (const key of ["get", "value"]) {
      const source = `export function f(o) { Object.defineProperty(o, "x", { enumerable: true, ${key}: function () { return 7; } }); return o; }`;
      const g = liftAtom(source);
      const code = emitTypeScript(g);
      expect(code).toContain(`${key}: function () {`);
      expect(code).not.toMatch(new RegExp(`const ${key} =`));
      expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
      const desc = (o: object) =>
        Object.getOwnPropertyDescriptor(o, "x") as PropertyDescriptor & {
          [k: string]: () => number;
        };
      const made = desc(run(code, [{}]) as object);
      const fn = (key === "get" ? made.get : made.value) as () => number;
      expect(fn.name).toBe(key);
      if (key === "get") expect(fn()).toBe(7);
    }
  });

  it("keeps a function read twice, or under `__proto__`, out of the entry", () => {
    const twice = liftAtom(
      "export function f() { const g = function () { return 1; }; return [{ g: g }, g]; }",
    );
    const code = emitTypeScript(twice);
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(twice));
    const proto = liftAtom(
      "export function f() { return { __proto__: function () { return 1; } }; }",
    );
    const protoCode = emitTypeScript(proto);
    expect(protoCode).not.toContain("__proto__: function");
    expect(graphIdentity(liftAtom(protoCode))).toBe(graphIdentity(proto));
  });

  it("writes a name a loop only stores through once, a const (glob's `_finish`, format 8)", () => {
    // `set` is never reassigned, only stored through: from format 8 a store rebinds no name, so
    // the `for…in` carries no `set` (version 7 carried it, a `try` reading it) and it is written
    // once, a const under its source name (`out[0]` reads the same object).
    for (const name of ["set", "sett"]) {
      const source = [
        "export function f(matchset, abs) {",
        `  var out = []; var ${name} = out[0] = {};`,
        "  for (var p in matchset) {",
        `    try { p = abs(p); if (p === '/bad') throw { syscall: 'stat' }; ${name}[p] = true; }`,
        `    catch (er) { if (er.syscall === 'stat') ${name}[p + '!'] = true; else throw er; }`,
        "  }",
        "  return JSON.stringify(out);",
        "}",
      ].join("\n");
      const g = liftAtom(source);
      const code = emitTypeScript(g, { inputs: [], values: sourceNamesOf(g) });
      expect(code).toContain(`const ${name} = `);
      expect(code).not.toContain(`let ${name} = `);
      expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
      expect(run(code, [{ a: 1, bad: 1 }, (p: string) => `/${p}`])).toBe(
        '[{"/a":true,"/bad!":true}]',
      );
    }
  });
});

describe("a join whose start is written to its variable before its arms (#2348)", () => {
  it("keeps the value an arm reads where the other arm throws (tinyhttp's `serialize`)", () => {
    const source = [
      "function f(s) {",
      '  let str = s + "=";',
      "  if (s) {",
      "    switch (s) {",
      "      case true:",
      '      case "strict": str += "S"; break;',
      '      case "lax": str += "L"; break;',
      '      case "none": str += "N"; break;',
      '      default: throw new TypeError("bad");',
      "    }",
      "  }",
      "  return str;",
      "}",
    ].join("\n");
    const g = liftAtom(source);
    const code = emitTypeScript(g, { inputs: [], values: sourceNamesOf(g) });
    expect(code).not.toContain("str = undefined;");
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
    for (const s of [true, "strict", "lax", "none"])
      expect(run(code, [s])).toBe(runSource(source, [s]));
  });
});

describe("a function named as a parameter is (#2348)", () => {
  it("names itself, and the parameter keeps its name (path-to-regexp's compile)", () => {
    const g = liftAtom(
      "function f(path, options) { const fn = mk(path, options); return function path(params) { return fn(params); }; }",
    );
    const code = emitTypeScript(g, { inputs: ["any", "any"], names: ["path", "options"] });
    expect(code).toContain("f(path: unknown, options: unknown)");
    expect(code).toMatch(/= function path\(/);
    expect(code).not.toMatch(/const path\b/);
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
  });

  it("is named by the source's names, which keep the parameter's (the name is the function's own too)", () => {
    const g = liftAtom(
      "function f(path, options) { const fn = mk(path, options); return function path(params) { return fn(params); }; }",
    );
    const values = sourceNamesOf(g);
    expect(Object.values(values)).toContain("path");
    const code = emitTypeScript(g, { inputs: ["any", "any"], values });
    expect(code).toContain("f(path: unknown, options: unknown)");
    expect(code).toMatch(/= function path\(/);
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
    // An arrow is named only by the const it is made in, so its name still keeps it from a value.
    const a = liftAtom("function f(go) { const go2 = go; const run = () => go2(); return run; }");
    expect(Object.values(sourceNamesOf(a))).not.toContain("run");
  });
});
