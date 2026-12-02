// SPDX-License-Identifier: Apache-2.0
/**
 * The lift findings of #1370, fixed together. Each case runs as written (TypeScript's transpile) and
 * as its lifted graph lowered back to TypeScript, on the same inputs, and must agree; its graph has
 * no opaque node, and the round trip gives the same identity.
 *
 * 1. `in` and `instanceof` under a short-circuit or a ternary run only on the paths that reach them.
 * 2. A TypeScript `this:` parameter is no argument.
 * 3. A function declaration or expression is a function (it has a `prototype`, `new` constructs with
 *    it) whether or not it reads `this`.
 * 4. An operator that converts an operand that may be an object (`valueOf`, `toString`) is ordered
 *    with the reads and writes around it, and runs only on its own paths.
 * 5. A function's `length` is its parameters before the first with a default or a rest one, kept
 *    through the round trip.
 * 6. Array destructuring is the iterator protocol, closed when not exhausted.
 * 7. `super` in an object literal's method is the literal's prototype.
 */
import { ts } from "ts-morph";
import { describe, expect, it } from "vitest";
import { runnable } from "./__fixtures__/runnable.js";
import { graphIdentity } from "./canonical.js";
import { LlvmEmitError, emitLlvmBoxed } from "./emit-llvm-boxed.js";
import { emitTypeScript } from "./emit-ts.js";
import { liftFidelity } from "./fidelity.js";
import { liftAtom } from "./lift.js";
import type { DucGraph } from "./types.js";

type Fn = (...a: unknown[]) => unknown;

const opaque = (g: DucGraph): string[] =>
  g.nodes.flatMap((n) => [
    ...(/#[0-9a-f]{16}$/.test(n.label ?? "") ? [n.label as string] : []),
    ...(n.closure !== undefined ? opaque(n.closure) : []),
  ]);

const asWritten = (code: string): Fn =>
  new Function(
    `${ts
      .transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
      .outputText.replace(/^export /m, "")}; return f;`,
  )() as Fn;

const lowered = (code: string): Fn =>
  new Function(
    `${ts
      .transpileModule(runnable(code), { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
      .outputText.replace(/^export /m, "")}; return f;`,
  )() as Fn;

/** A result as text that keeps undefined, NaN, -0, BigInts, Symbols and functions apart. */
const show = (v: unknown): string =>
  JSON.stringify(v, (_k, x) =>
    x === undefined
      ? "<undefined>"
      : typeof x === "bigint"
        ? `<${x}n>`
        : typeof x === "symbol"
          ? `<${String(x)}>`
          : typeof x === "function"
            ? `<fn ${x.name}>`
            : typeof x === "number" && (Number.isNaN(x) || Object.is(x, -0))
              ? `<${Object.is(x, -0) ? "-0" : "NaN"}>`
              : x,
  ) ?? "<undefined>";

const outcome = (run: () => unknown): string => {
  try {
    return `= ${show(run())}`;
  } catch (e) {
    return `throws ${(e as Error)?.constructor?.name ?? String(e)}`;
  }
};

/** The lifted graph agrees with the source on every input, has no opaque node, and round-trips. */
function agrees(code: string, inputs: unknown[][], call?: (f: Fn) => unknown): void {
  const g = liftAtom(code);
  expect(opaque(g), code).toEqual([]);
  const text = emitTypeScript(g);
  const a = asWritten(code);
  const b = lowered(text);
  const cases = call !== undefined ? [[]] : inputs;
  for (const args of cases) {
    const want = outcome(() => (call !== undefined ? call(a) : a(...args)));
    const got = outcome(() => (call !== undefined ? call(b) : b(...args)));
    expect(got, `${code} on ${show(args)}`).toBe(want);
  }
  expect(graphIdentity(liftAtom(text)), code).toBe(graphIdentity(g));
}

describe("1. in and instanceof run only where they are reached", () => {
  it.each([
    ["typeof a === 'object' && 'k' in a", [[5], [{ k: 1 }], [null]]],
    ["a === 1 || 'k' in a", [[1], [{}], [{ k: 0 }]]],
    ["a ?? ('k' in a)", [[1], [null]]],
    ["a ? 'k' in a : 0", [[0], [{ k: 1 }]]],
    ["typeof a === 'function' && 0 instanceof a", [[1], [Array]]],
    ["!!a && !!a.b && 'c' in a.b", [[0], [{ b: 1 }], [{ b: { c: 1 } }]]],
  ] as const)("%s", (expr, inputs) => {
    agrees(`export function f(a) { return ${expr}; }`, inputs as unknown as unknown[][]);
  });

  it("a guard chain over a symbol key", () => {
    agrees(
      "export function f(x) { const sym = Symbol('c'); return x !== null && (typeof x === 'object' || typeof x === 'function') && sym in x; }",
      [[5], [{}], [null], [() => 1]],
    );
  });
});

describe("2. a TypeScript this parameter is erased", () => {
  it("does not shift the arguments", () => {
    agrees(
      "export function f(this: { k: number }, a: number): number { return this.k + a; }",
      [],
      (f) => f.call({ k: 2 }, 1),
    );
  });

  it("does not count in the length, with a default after it", () => {
    agrees(
      "export function f(this: { k: number }, a: number, b = 2): number { return this.k + a + b; }",
      [],
      (f) => [f.call({ k: 1 }, 1), f.length],
    );
  });
});

describe("3. a function is a function whether or not it reads this", () => {
  it.each([
    ["declaration with a prototype method", "function F() {} F.prototype.m = a; return new F().m;"],
    [
      "expression with a prototype",
      "const F = function () { return; }; F.prototype.k = a; return [typeof F.prototype, new F().k];",
    ],
    ["new.target", "function F() { return new.target === F; } return [F(), new F() instanceof F];"],
    [
      "a constructor returning an object",
      "function F() { return new Map(); } F.prototype.k = 1; return [F.prototype.k, new F() instanceof Map];",
    ],
    ["an arrow has none", "const g = () => 1; return [g.prototype, typeof g];"],
    [
      "a method is no constructor",
      "const o = { m() { return 1; } }; try { new o.m(); return 'made'; } catch (e) { return [e.name, o.m.prototype]; }",
    ],
    ["an async function has no prototype", "async function A() {} return [A.prototype, typeof A];"],
    ["a generator has one", "function* G() { yield 1; } return [typeof G.prototype, [...G()]];"],
    ["arguments", "function g() { return arguments.length; } return g(1, 2, a);"],
  ])("%s", (_name, body) => {
    agrees(`export function f(a) { ${body} }`, [[3]]);
  });
});

describe("4. an operand's conversion is ordered, and lazy", () => {
  it.each([
    ["+", "let x = 0; const o = { valueOf() { x++; return 5; } }; return [o + 1, x];"],
    ["<", "let x = 0; const o = { valueOf() { x += 2; return a; } }; return [o < 3, x];"],
    [
      "a template",
      "let x = 'a'; const o = { toString() { x = 'b'; return 'o'; } }; return [`${o}`, x];",
    ],
    ["==", "let x = 0; const o = { valueOf() { x = 7; return a; } }; return [o == 1, x];"],
    [
      "a read before it",
      "let x = 0; const o = { valueOf() { x++; return 5; } }; const before = x; const s = o * 2; return [before, s, x];",
    ],
    [
      "in a for loop",
      "let x = 0; const o = { valueOf() { x++; return 1; } }; let s = 0; for (let i = 0; i < 3; i++) s = s + o; return [s, x];",
    ],
    [
      "read after a while loop",
      "let x = 0; const o = { valueOf() { x += 10; return 1; } }; let i = 0; while (i < 2) { i = i + o; } return [i, x];",
    ],
    [
      "under &&",
      "let n = 0; const v = { valueOf() { n++; return 2; } }; const r = a && v * 3; return [r, n];",
    ],
  ])("%s", (_name, body) => {
    agrees(`export function f(a) { ${body} }`, [[0], [1], [9]]);
  });

  it("a BigInt arm and a Number arm run only when chosen", () => {
    agrees("export function f(x) { return typeof x === 'bigint' ? x + 1n : x + 1; }", [
      [1],
      [BigInt(2)],
    ]);
  });

  it("a Symbol is not converted on the path that tests for it", () => {
    agrees("export function f(s) { return typeof s === 'symbol' ? 'sym' : s + '!'; }", [
      ["a"],
      [Symbol("q")],
    ]);
  });

  it("?? stays a value, null and undefined converting nothing", () => {
    agrees("export function f(a, b) { return a ?? b; }", [
      [null, 2],
      [0, 2],
    ]);
  });
});

describe("5. a function's length", () => {
  it.each([
    [
      "a declaration with a default and a rest",
      "function g(a, b = 1, c) {} function h(a, ...r) {} return [g.length, h.length];",
    ],
    ["a plain declaration", "function g(a, b) {} return g.length;"],
    [
      "an expression and an arrow",
      "const g = function (a, b = 1, ...c) {}; const h = (a, b) => {}; return [g.length, h.length];",
    ],
    ["a default of undefined", "function g(a, b = undefined) {} return g.length;"],
  ])("%s", (_name, body) => {
    agrees(`export function f() { ${body} }`, [[]]);
  });
});

describe("6. array destructuring is the iterator protocol", () => {
  it.each([
    ["a Set", "const [p, q] = new Set([a, 2]); return [p, q];"],
    ["a Map's entries", "const m = new Map([[a, 'x']]); const [[k, v]] = m; return [k, v];"],
    [
      "a generator",
      "function* g() { yield a; yield a + 1; } const [x, y, z] = g(); return [x, y, z];",
    ],
    ["a rest", "const [h, ...t] = new Set([a, 2, 3]); return [h, t];"],
    ["an array with a hole and a default", "const [x, , y = 9] = [a, 2]; return [x, y];"],
    ["a string by code points", "const [c, d] = String(a) + '😀x'; return [c, d];"],
    ["an assignment", "let x, y; [x, y] = new Set([a, a * 2]); return [x, y];"],
    ["a parameter", "const g = ([u, v]) => u + v; return g(new Set([a, 10]));"],
    [
      "a for-of head",
      "let s = 0; for (const [k, v] of new Map([[a, 2], [3, 4]])) s += k * v; return s;",
    ],
    ["a default reading an earlier element", "const [x, y = x * 2] = new Set([a]); return [x, y];"],
    ["the swap", "let b = a + 1; let c = a; [b, c] = [c, b]; return [b, c];"],
    [
      "nested with an object pattern",
      "const [{ k }, [p]] = [{ k: a }, new Set([a + 1])]; return [k, p];",
    ],
  ])("%s", (_name, body) => {
    agrees(`export function f(a) { ${body} }`, [[1], [5]]);
  });

  const iterable = (done: string): string =>
    `let closed = 0; const it = { [Symbol.iterator]() { let i = 0; return { next: () => ({ value: i++, done: ${done} }), return() { closed++; return {}; } }; } };`;

  it.each([
    ["closed when not exhausted", `${iterable("false")} const [x] = it; return [x, closed];`],
    ["closed after a hole", `${iterable("i > 5")} const [, b] = it; return [b, closed];`],
    [
      "not closed when exhausted",
      `${iterable("i > 1")} const [a, b, c] = it; return [a, b, c, closed];`,
    ],
    [
      "a result that is no object",
      "const it = { [Symbol.iterator]() { return { next: () => 5 }; } }; try { const [a] = it; return a; } catch (e) { return e.name; }",
    ],
  ])("%s", (_name, body) => {
    agrees(`export function f() { ${body} }`, [[]]);
  });

  it("a value that is not iterable", () => {
    agrees(
      "export function f(a) { try { const [x] = a; return x; } catch (e) { return e.name; } }",
      [[5], [{}], [[7]]],
    );
  });
});

describe("7. super in an object literal's method", () => {
  it("calls the literal's prototype's method", () => {
    agrees(
      "export function f(a) { const proto = { hi() { return 'p' + a; } }; const o = { __proto__: proto, hi() { return super.hi() + '!'; } }; return o.hi(); }",
      [[1]],
    );
  });

  it("reads the prototype's property in a getter", () => {
    agrees(
      "export function f(a) { const proto = { k: a }; const o = { __proto__: proto, get k2() { return super.k * 2; } }; return o.k2; }",
      [[4]],
    );
  });
});

describe("7. natively, until the runtime knows a literal's home object", () => {
  it("super in an object literal's method is refused, not read as undefined", () => {
    const g = liftAtom(
      "export function f(a) { const proto = { hi() { return 'p' + a; } }; const o = { __proto__: proto, hi() { return super.hi() + '!'; } }; return o.hi(); }",
    );
    expect(() => emitLlvmBoxed(g)).toThrow(LlvmEmitError);
    expect(() => emitLlvmBoxed(g)).toThrow(/super in an object literal/);
  });
});

describe("the round trip and the fidelity of these fixes", () => {
  const roundTrips = (src: string): void => {
    const g = liftAtom(src);
    expect(graphIdentity(liftAtom(emitTypeScript(g)))).toBe(graphIdentity(g));
  };
  it("a literal read in a loop is a primitive, as it is once lowered", () => {
    roundTrips(
      "export function f(p, i) { const m = 3; for (let k = 0; k < 2; k++) { const r = p[k] - i; if (r < m) continue; } return 2; }",
    );
  });
  it("a closure's capture of a literal is a primitive, as it is once lowered", () => {
    roundTrips(
      "const tMin = 1, tMax = 26, base = 36;\nconst f = function (k, bias, w) { for (;;) { for (let j = 0; ; j++) { const t = k <= bias ? tMin : k >= bias + tMax ? tMax : k - bias; if (w < t) break; w = base - t; } return w; } };\nexport { f };",
    );
  });
  it("destructuring reads Symbol, and only that, beyond the source's names", () => {
    for (const src of [
      "export function f(a) { const [x, y] = a; return x + y; }",
      "export function f(a) { let x, y; [x, y] = a; return x; }",
      "export function f(m) { let s = 0; for (const [k, v] of m) s += k * v; return s; }",
    ])
      expect(liftFidelity(src, liftAtom(src))).toEqual({ holds: true, missing: [], extra: [] });
  });
  it("is refused under a Symbol of the program's own, not read through it", () => {
    expect(() =>
      liftAtom("export function f(a) { const Symbol = 1; const [x] = a; return x + Symbol; }"),
    ).toThrow(/Symbol is a binding of the program's own/);
  });
});

describe("8. test262: a read of a name outside the atom where it is written, and the empty pattern", () => {
  it("a bare read of an unresolvable name throws where it stands, in a try", () => {
    agrees(
      "export function f(a) { try { if (a) zzzUnresolvedA; return 'read'; } catch (e) { return e.constructor.name; } }",
      [[0], [1]],
    );
  });

  it("in a closure, when the closure runs", () => {
    agrees(
      "export function f(a) { const g = () => { zzzUnresolvedB; }; if (a) { try { g(); } catch (e) { return e.constructor.name; } } return 'made'; }",
      [[0], [1]],
    );
  });

  it("in order after the calls before it", () => {
    agrees(
      "export function f(a) { const log = [a]; try { log.push(1); zzzUnresolvedC; } catch (e) { log.push(2); } return log; }",
      [[0]],
    );
  });

  it("typeof of a name the atom writes but nothing declares is the reference's", () => {
    agrees(
      "export function f(a) { const g = () => { zzzWrittenD = a; }; return [typeof zzzWrittenD, typeof g]; }",
      [[1]],
    );
  });

  it("an empty object pattern refuses null and undefined", () => {
    agrees(
      "export function f(a) { try { const {} = a; return 'ok'; } catch (e) { return e.constructor.name; } }",
      [[null], [undefined], [{}], [1], ["s"]],
    );
    agrees(
      "export function f(a) { const g = ({}) => 1; try { return g(a); } catch (e) { return e.constructor.name; } }",
      [[null], [{}]],
    );
  });
});

describe("9. a return from a try inside a branch is the function's", () => {
  it.each([
    ["in the try, in an if", "if (a) { try { return 'try'; } catch (e) {} } return 'after';"],
    [
      "in the catch, in an if",
      "if (a) { try { throw 1; } catch (e) { return 'caught'; } } return 'after';",
    ],
    [
      "in the catch, in an else",
      "if (!a) {} else { try { throw 1; } catch (e) { return 'caught'; } } return 'after';",
    ],
    [
      "nested twice",
      "if (a) { if (a > 1) { try { throw a; } catch (e) { return e; } } } return 'after';",
    ],
  ] as const)("%s", (_what, body) => {
    agrees(`export function f(a) { ${body} }`, [[0], [1], [2]]);
  });
});

describe("10. an anonymous function's or class's name is the one ECMAScript gives it where it is written", () => {
  it.each([
    ["a const", "const g = () => 1; return g.name;"],
    ["a let, a function expression", "let h = function () {}; return h.name;"],
    ["an assignment", "let k; k = () => 1; return k.name;"],
    ["a logical assignment", "let k; k ??= () => 1; return k.name;"],
    ["a property", "const o = { m: () => 1, 'q': function () {} }; return [o.m.name, o.q.name];"],
    ["a parameter's default", "const k = (p = () => 1) => p.name; return k();"],
    [
      "a destructuring default",
      "const { d = () => 1 } = {}; const [e = function () {}] = []; return [d.name, e.name];",
    ],
    ["parenthesized", "const g = (() => 1); return g.name;"],
    [
      "not __proto__'s",
      "const o = { __proto__: function () {} }; return typeof Object.getPrototypeOf(o);",
    ],
    // An anonymous class too (test262's fn-name-class), and a class's own name is its own.
    [
      "a class, as a const and a destructuring default",
      "const c = class {}; const [d = class {}, e = class X {}, g = class { static name() {} }] = []; const { h = class {} } = {}; return [c.name, d.name, e.name, typeof g.name, h.name];",
    ],
    [
      "a class whose members read it",
      "const k = class { static self() { return k; } who() { return this.constructor.name; } }; return [k.name, k.self() === k, new k().who()];",
    ],
  ] as const)("%s", (_what, body) => {
    agrees(`export function f(a) { ${body} }`, [[0]]);
  });
});

describe("11. long chains of early exits lift once past a few, with the same meaning (#1444)", () => {
  // Each if's then-side goes on, so it takes the rest on both sides: past MAX_TAIL_COPIES on a path
  // the rest is lifted once under the return state (a function) or the exit flags (a loop body).
  const chain = (n: number, step: (i: number) => string): string =>
    Array.from({ length: n }, (_, i) => step(i)).join(" ");

  it("a function: if (a & bit) { log; if (stop) return } eight deep", () => {
    agrees(
      `export function f(a, stop) { const log = []; ${chain(8, (i) => `if ((a >> ${i}) & 1) { log.push(${i}); if (stop === ${i}) return [log, 'r${i}']; }`)} return [log, 'end']; }`,
      [
        [0, -1],
        [255, -1],
        [255, 3],
        [170, 5],
        [85, 6],
        [255, 7],
      ],
    );
  });

  it("a loop body: break, continue and return, eight deep", () => {
    agrees(
      `export function f(a, n) { const log = []; for (let k = 0; k < n; k++) { ${chain(8, (i) => `if ((a >> ${i}) & 1) { log.push(${i}); if (k === ${i} % 3) ${["continue", "break", "return [log, k]"][i % 3]}; }`)} log.push('t' + k); } return [log, 'end']; }`,
      [
        [0, 4],
        [255, 4],
        [170, 5],
        [85, 3],
        [1, 2],
        [128, 6],
      ],
    );
  });

  it("a loop body whose rest assigns what follows reads", () => {
    agrees(
      `export function f(a) { let s = 0; let i = 0; while (i < 6) { i++; ${chain(6, (j) => `if ((a >> ${j}) & 1) { s += ${j}; if (s > ${j * 3}) continue; }`)} s += 100; } return s; }`,
      [[0], [63], [21], [42], [7]],
    );
  });

  it("stays small: zlib's shape, sixty ifs with returns, lifts to a graph its size", () => {
    const src = (n: number): string =>
      `export function f(a) { let x = 0; ${chain(n, (i) => `if ((a + ${i}) % 7 === 0) { x += ${i}; if (x > ${i * 5}) return x; }`)} return -x; }`;
    const count = (g: DucGraph): number =>
      g.nodes.reduce((n, x) => n + 1 + (x.closure !== undefined ? count(x.closure) : 0), 0);
    // Linear in the chain: before, each if doubled the rest (#1444).
    expect(count(liftAtom(src(60)))).toBeLessThan(20_000);
    agrees(src(12), [[0], [1], [3], [5], [6]]);
  }, 60_000);

  // Shapes a fuzzer of return chains found (as written vs lifted), each wrong at one point (#1444).
  it.each([
    [
      "an if past the bound inside a loop's total side",
      "let x = 1; const log = []; if (a & 1) { if (a & 16) return [42, x, log]; } if (a & 2) { if (a & 32) return [43, x, log]; } if (a & 4) { if (a & 64) return [44, x, log]; } if (a & 8) { if (a & 128) return [45, x, log]; } for (let i = 0; i < 3; i++) { if (x % 3 === 0) return [24, x, log]; } if (a & 1) { if (a & 1) { return [44, x, log]; } } return [-1, x, log];",
    ],
    [
      "a loop's return past the bound guards what follows",
      "let x = 1; const log = []; { if (a & 16) { } else { if (a & 16) return [6, x, log]; } } if (a & 1) { if (a & 16) return [42, x, log]; } { if (a & 4) { for (let i = 0; i < 3; i++) { if (x % 6 === 0) return [40, x, log]; } } } if (a & 4) { { for (let i = 0; i < 3; i++) { if (x % 5 === 0) return [32, x, log]; } } } { if (a & 16) { if (a & 4) { return [36, x, log]; } } else { } } x = x * 3 + 3; if (a & 1) { for (let i = 0; i < 3; i++) { if (x % 3 === 0) return [38, x, log]; } } log.push(x); return [-1, x, log];",
    ],
  ] as const)(
    "%s",
    (_what, body) => {
      agrees(`export function f(a) { ${body} }`, [
        [0],
        [1],
        [2],
        [3],
        [5],
        [7],
        [10],
        [16],
        [17],
        [21],
        [42],
        [56],
        [63],
        [255],
      ]);
    },
    60_000,
  );
});

describe("12. the lifter refusals between yakcc and native yakcc (lane:native's reductions, #1370)", () => {
  it("A: a closure captures a for-let binding the body then reassigns (onnxruntime-web's finalizeGraph)", () => {
    agrees(
      "export function f(xs) { const out = []; for (let e = 0; e < xs.length; e++) { xs[e].forEach((n) => out.push(n + e)); if (xs[e].length === 0) { xs.splice(e, 1); e--; } } return out; }",
      [[[]], [[[1, 2], [], [3]]], [[[], [], [5]]], [[[1], [2], [3]]]],
    );
    // The closure runs after the body's reassignment: it sees the binding, not a copy.
    agrees(
      "export function f(n) { const fs = []; for (let i = 0; i < n; i++) { fs.push(() => i); i++; } return fs.map((g) => g()); }",
      [[0], [1], [5]],
    );
  });

  it("B: a nested function writes a var a for header declares (a promisify helper)", () => {
    agrees(
      "export function f(a, b) { for (var n = [], r = 0, i = 0, o = true; i < 3;) n[r++] = i++; const g = function (t) { if (o) { o = false; r = t; } }; g(a); g(b); return [n, r, o]; }",
      [
        [7, 8],
        [0, 1],
      ],
    );
  });

  it("C: a derived constructor's super(…) inside an expression (assemblyscript's AST nodes)", () => {
    agrees(
      "export function f(k) { class B { constructor(a, b, c) { this.a = a; this.c = c; } } class C extends B { constructor(i) { super('c', false, i), this.kind = 27; } } const o = new C(k); return [o.a, o.c, o.kind]; }",
      [[1], [2]],
    );
    agrees(
      "export function f(k) { class B { constructor(i) { this.i = i; } } class C extends B { constructor(i) { k && super(i); k || super(0); } } return new C(5).i; }",
      [[0], [1]],
    );
  });

  it("D: a labelled block left by break, alone and in a try (Emscripten's runtime in binaryen and onnxruntime-web)", () => {
    agrees(
      "export function f(z) { A: { for (var G = 0; 4 >= G; G++) { if (!z[G]) break A; } throw new Error('x'); } return G; }",
      [[[1, 1, 0, 1, 1]], [[1, 1, 1, 1, 1]], [[0]]],
    );
    agrees(
      "export function f(z) { var G = 0; const h = () => G; A: { for (G = 0; 4 >= G; G++) { if (!z[G]) break A; } return -1; } return h(); }",
      [[[1, 1, 0, 1, 1]], [[1, 1, 1, 1, 1]]],
    );
    agrees(
      "export function f(z) { var G; try { A: { var F = z.length; for (var t, k = G = 0; k < F; k++) { if (!z[k]) break A; } return [1, G, k, t]; } return [2, G, k, F]; } catch (e) { return 3; } }",
      [[[1, 0, 1]], [[1, 1]], [null]],
    );
    // The memory-growth loop: a body var, written in a try a labelled block holds.
    agrees(
      "export function f(n) { const out = []; for (var i = 1; 4 >= i; i *= 2) { var r = i * 10; t: { try { if (r > n) throw r; var a = r; break t; } catch (e) { } a = void 0; } out.push(a); } return out; }",
      [[0], [15], [100]],
    );
    // A plain break in the block leaves the loop around it, not the block.
    agrees(
      "export function f(n) { let s = 0; for (let i = 0; i < n; i++) { A: { if (i === 3) break; if (i % 2) break A; s += i; } s += 100; } return s; }",
      [[0], [2], [6]],
    );
  });

  it("E: a var in a loop that a closure shares is one binding for every pass (binaryen's path lookup)", () => {
    // A try's closure writes a for header's var, the for inside a labelled loop continued from it.
    agrees(
      "export function f(xs) { const out = []; A: for (var j = 0; 3 > j; j++) { for (var n = 0, t = 0; t < xs.length; t++) { try { n = g(n, xs[t]); } catch (e) { if (j === 0) continue A; throw e; } } out.push(n); } return out; function g(a, b) { if (b < 0) throw b; return a + b; } }",
      [[[]], [[1, 2, 3]], [[1, -1]]],
    );
    // Closures made in each pass read the var's last value.
    agrees(
      "export function f(k) { const fs = []; for (var i = 0; i < k; i++) { var v = i * 2; fs.push(() => v); } return fs.map((g) => g()); }",
      [[0], [1], [3]],
    );
    agrees(
      "export function f(k) { const fs = []; while (k-- > 0) { var c = k; fs.push(() => { c += 1; return c; }); } return [fs.map((g) => g()), c]; }",
      [[0], [1], [3]],
    );
  });

  it("F: one comma expression of thousands of operands (binaryen's Emscripten exports)", () => {
    const writes = Array.from({ length: 3000 }, (_, i) => `o.a${i} = x = ${i}`).join(", ");
    agrees(`export function f(o) { var x; return ${writes}, [o.a0, o.a2999, x]; }`, [[{}]]);
  }, 60_000);

  it("G: a continue past the bound of rest copies skips the rest of its block (Node's path.normalize)", () => {
    // lane:native's reduction: past a few ifs that take the rest, the rest is guarded; a block in the
    // guarded if held a continue whose rest ran anyway.
    agrees(
      "export function f(n, k) { let r = 0; let c = 0; for (let i = 0; i <= n; ++i) { if (i < n) c = 1; else if (c === 47) break; else c = 47; if (c === 47) { if (k) { } else if (r >= 0) { if (r > 2) { continue; } r += 100; } } else { r += 1; } } return r; }",
      [
        [0, 0],
        [1, 0],
        [3, 0],
        [5, 0],
        [3, 1],
      ],
    );
    // A continue two guards deep skips both guards' rest; a break ends the loop.
    agrees(
      "export function f(xs) { let s = 0; for (let i = 0; i < xs.length; i++) { const x = xs[i]; if (x === 0) continue; else if (x === 1) s += 1; else s += 2; if (x > 5) { if (x > 8) { if (x === 9) { continue; } s += 1000; if (x === 10) break; } s += 100; } s += 10; } return s; }",
      [[[]], [[0, 1, 2]], [[6, 9, 10, 7]], [[9, 6, 11]], [[10, 1]]],
    );
    // Node's normalizeString, as lib/path.js writes it.
    agrees(
      `export function f(path, allowAboveRoot) {
        let res = ''; let lastSegmentLength = 0; let lastSlash = -1; let dots = 0; let code = 0;
        for (let i = 0; i <= path.length; ++i) {
          if (i < path.length) code = path.charCodeAt(i);
          else if (code === 47) break;
          else code = 47;
          if (code === 47) {
            if (lastSlash === i - 1 || dots === 1) {
            } else if (dots === 2) {
              if (res.length < 2 || lastSegmentLength !== 2 || res.charCodeAt(res.length - 1) !== 46 || res.charCodeAt(res.length - 2) !== 46) {
                if (res.length > 2) {
                  const lastSlashIndex = res.lastIndexOf('/');
                  if (lastSlashIndex === -1) { res = ''; lastSegmentLength = 0; }
                  else { res = res.slice(0, lastSlashIndex); lastSegmentLength = res.length - 1 - res.lastIndexOf('/'); }
                  lastSlash = i; dots = 0; continue;
                } else if (res.length !== 0) {
                  res = ''; lastSegmentLength = 0; lastSlash = i; dots = 0; continue;
                }
              }
              if (allowAboveRoot) { res += res.length > 0 ? '/..' : '..'; lastSegmentLength = 2; }
            } else {
              if (res.length > 0) res += '/' + path.slice(lastSlash + 1, i);
              else res = path.slice(lastSlash + 1, i);
              lastSegmentLength = i - lastSlash - 1;
            }
            lastSlash = i; dots = 0;
          } else if (code === 46 && dots !== -1) { ++dots; } else { dots = -1; }
        }
        return res;
      }`,
      [
        ["a//./b/..", false],
        ["a/b/../../..", true],
        ["a/b/../../..", false],
        ["./x/../y/", false],
        ["a/..", false],
        ["..", true],
        ["a/b/c/../../d", false],
      ],
    );
  });
});

describe("13. a logical assignment evaluates its right side and writes only where the old value does not decide (#1370)", () => {
  it.each([
    [
      "a local: the right side runs only when used",
      "let x = a; let n = 0; const g = () => { n++; return 9; }; x ||= g(); const y = x; x &&= g(); const z = x; x ??= g(); return [y, z, x, n];",
      [[0], [1], [null], [""], [undefined]],
    ],
    [
      // Only the kept paths: a write that fails is silent as written (sloppy) and a TypeError lifted.
      "a getter-only property is not written when kept",
      "const o = { get p() { return a; } }; if (a) { o.p ||= 1; o.p ??= 1; } else { o.p &&= 1; } return 'kept';",
      [[0], [1], [""]],
    ],
    [
      "a frozen object's property is not written when kept",
      "const o = Object.freeze({ p: a }); o.p ??= 2; return o.p;",
      [[3], [0], [false]],
    ],
    [
      "the target's object is evaluated once",
      "let c = 0; const obj = { p: a }; const get = () => { c++; return obj; }; get().p ||= 5; get()['p'] &&= 6; return [obj.p, c];",
      [[0], [1]],
    ],
    [
      "a private field",
      "let n = 0; class C { #x = a; m() { this.#x ||= ++n; this.#x ??= ++n; return this.#x; } } return [new C().m(), n];",
      [[0], [7], [null]],
    ],
  ] as const)("%s", (_what, body, inputs) => {
    agrees(`export function f(a) { ${body} }`, inputs as unknown as unknown[][]);
  });
});

describe("14. a parenthesized target, a tagged template and a lone optional link evaluate as written (#1370)", () => {
  it.each([
    [
      "a parenthesized name or member is the target",
      "let y = a; (y)++; ((y))++; ++(y); (y) += 2; const o = { p: a }; (o.p) = 3; ((o['p'])) *= 2; return [y, o.p];",
      [[1], [0]],
    ],
    [
      "a tagged template whose result is unused still calls its tag",
      "let calls = 0; (function (s) { calls += s.length; })`x${a}y`; return calls;",
      [[1], [null]],
    ],
    [
      "a lone optional link's key and arguments run only when the base is not nullish",
      "let x = 1; a?.[++x]; a?.(++x); a?.b?.(++x); a?.[x++]?.[x++]; return x;",
      [[undefined], [null], [{ b: () => 0 }], [[[1, 2], [3]]], [() => 5]],
    ],
  ] as const)("%s", (_what, body, inputs) => {
    agrees(`export function f(a) { ${body} }`, inputs as unknown as unknown[][]);
  });
});

describe("15. a closure in a destructuring target, a delete of a non-reference and a base class's super lift (#1370)", () => {
  it.each([
    [
      "an accessor in a destructuring target reads a free name",
      "let s; const vals = [a]; [{ get y() { throw new TypeError('read'); }, set y(v) { s = v; } }.y] = vals; return s;",
      [[23], [null]],
    ],
    [
      "delete of a call, a literal or an operator is true, its operand evaluated",
      "let n = 0; const g = () => { n++; return a; }; return [delete g(), delete 1, delete void 0, delete {x:1}, delete !a, n];",
      [[1], [0]],
    ],
    [
      "a base class's member reads super",
      "class A { m() { return [super.x?.c, typeof super.toString, super['hasOwnProperty'].call(this, 'k')]; } static s() { return typeof super.call; } } return [new A().m(), A.s(), a];",
      [[1]],
    ],
    [
      "a class member's computed name is a function",
      "const C = class { [function () {}]() { return a; } }; const names = Object.getOwnPropertyNames(C.prototype); return [names.length, new C()[names[1]]()];",
      [[1], ["x"]],
    ],
    [
      "delete of a parenthesized member deletes it",
      "const o = { p: a, q: 2 }; return [delete (o.p), delete ((o['q'])), Object.keys(o)];",
      [[1], [null]],
    ],
  ] as const)("%s", (_what, body, inputs) => {
    agrees(`export function f(a) { ${body} }`, inputs as unknown as unknown[][]);
  });
});

describe("16. a for-of or for-in whose head is a target assigns it on each pass (#1370)", () => {
  it.each([
    [
      "a member, a parenthesized name and an array pattern",
      "const o = {}; let x, y, n = 0; for (o.p of a) n += o.p; for ((x) of a) n += x; for ([x, y] of [[1, 2], [3, 4]]) n += x * y; return [o.p, x, y, n];",
      [[[1, 2, 3]], [[]]],
    ],
    [
      "an object pattern, with a continue",
      "let x, n = 0; for ({ x } of a.map((v) => ({ x: v }))) { if (x === 2) continue; n += x; } return [x, n];",
      [[[1, 2, 3]], [[2]]],
    ],
    [
      "a for-in into a member",
      "const o = {}; let s = ''; for (o.k in a) s += o.k; return [o.k, s];",
      [[{ p: 1, q: 2 }], [{}]],
    ],
    [
      "a target that throws closes the iterator",
      "const o = { set y(v) { throw v; } }; let closed = 0; const it = { [Symbol.iterator]() { return { next: () => ({ value: a, done: false }), return() { closed++; return {}; } }; } }; try { for (o.y of it) {} } catch (e) { return [e, closed]; }",
      [[7]],
    ],
  ] as const)("%s", (_what, body, inputs) => {
    agrees(`export function f(a) { ${body} }`, inputs as unknown as unknown[][]);
  });
});

describe("17. an object rest leaves out computed keys too; a parenthesized name names no function (#1370)", () => {
  it.each([
    [
      'a function or class assigned to a name in parentheses, or written where no name is, has the name ""',
      "let fn, g, C; (fn) = function () {}; g = () => 1; (C) = class {}; const n = (c) => c.name; return [fn.name, g.name, C.name, n(class {}), n(class extends Array {}), n(class Q {}), a];",
      [[1]],
    ],
    [
      "in an assignment and a declaration",
      "const k = a; let b, rest; ({ [k]: b, ...rest } = { foo: 1, bar: 2, [Symbol.for('s')]: 3 }); const { [k]: c, ...more } = { foo: 4, baz: 5 }; return [b, Object.keys(rest), c, Object.keys(more), Object.getOwnPropertySymbols(rest).length];",
      [["foo"], ["bar"], [Symbol.for("s")]],
    ],
  ] as const)("%s", (_what, body, inputs) => {
    agrees(`export function f(a) { ${body} }`, inputs as unknown as unknown[][]);
  });
});

describe("18. x++ of a bigint, a member as a tag, and an optional method call keep their meaning (#1370)", () => {
  it.each([
    [
      "x++ and x-- are worth the value before, a bigint too, converting an object once",
      "let x = a; const r = x++; let y = a; const s = y--; let n = 0; let o = { valueOf() { n++; return 5; } }; const t = o++; return String([r, x, s, y, t, o, n]);",
      [[0n], [7], ["3"]],
    ],
    [
      "a member as a tag is called with its object; a name holding a member's value is not",
      "let ctx; const obj = { fn() { ctx = this; return 1; } }; obj.fn`t${a}`; const p = ctx === obj; ctx = 0; const m = obj.fn; m`t`; const q = ctx === obj; obj['fn']`u`; return [p, q, ctx === obj];",
      [[1]],
    ],
    [
      "o.m?.(..) followed by more of the chain reads m once and calls it with o",
      "let reads = 0; const o = { get m() { reads++; return function (x) { return { v: this === o ? x : -1 }; }; } }; const p = a ? { m: null } : o; return [o.m?.(3).v, (o.m)?.(4).v, p.m?.(1).v, (a ? null : o)?.m?.(2).v, ((a ? null : o)?.m)?.(5).v, reads];",
      [[0], [1]],
    ],
  ] as const)("%s", (_what, body, inputs) => {
    agrees(`export function f(a) { ${body} }`, inputs as unknown as unknown[][]);
  });
});

describe("19. a literal member name is the property key it is: a bigint's digits, a number's canonical string (#1370)", () => {
  it.each([
    [
      "in an object literal, a declaration's pattern and an assignment's",
      "const o = { 999999999999999999n: 1, 0x10: 2, 1e3: 3, 1n() { return 4; }, .5: a }; const { 0x10: p, 1n: q } = { 16: 'p', 1: 'q' }; let r; ({ 2n: r } = { 2: a }); return [Object.keys(o), o[1](), p, q, r];",
      [[1], ["x"]],
    ],
  ] as const)("%s", (_what, body, inputs) => {
    agrees(`export function f(a) { ${body} }`, inputs as unknown as unknown[][]);
  });
});

describe("20. a loop that returns, in an if whose rest is too long to take twice, lifts (#1370: SQLite's multiSelectByMerge)", () => {
  // The rest after the if: past the size an if takes on both sides, so it runs once, where no
  // return has been taken.
  const tail = Array.from(
    { length: 160 },
    (_, k) => `s = (s * 31 + ${k} + (a[${k % 4}] | 0)) | 0; log.push(s & 255);`,
  ).join(" ");
  it("returns from the loop or runs the rest, as written", () => {
    const body = `const log = []; let s = 0; let i = 0; if (a[0] !== 9) { for (; i < a.length; i++) { if (a[i] === 5) { return ['loop', i, log.length]; } } } ${tail} return ['rest', s, log.length];`;
    const src = `export function f(a) { ${body} }`;
    expect(src.length).toBeGreaterThan(4000);
    const g = liftAtom(src);
    expect(g.obs.length).toBe(1);
    expect(g.nodes.some((n) => (n.label ?? "").startsWith("ForStatement#"))).toBe(false);
    agrees(src, [[[1, 2, 3]], [[1, 5, 3]], [[9, 5]], [[]], [[5]]]);
  });
});

describe("21. a ladder of labelled blocks deeper than the jump rounds lifts, one name saying which block a jump leaves (#1517: raise-c's gotos of a Rust match)", () => {
  // Each `break Lk` leaves k + 1 blocks: one jump at a time, the ladder takes more than the 64 rounds
  // the jumps are first rewritten in.
  // 24 deep: 300 rounds, one jump at a time.
  const depth = 24;
  const open = Array.from({ length: depth }, (_, k) => `L${depth - 1 - k}: do {`).join(" ");
  // raise-c writes a jump as a test of the switch's arm (`if (__sw === k) break L_bb;`).
  const jumps = Array.from({ length: depth }, (_, k) => `if (a === ${k}) break L${k};`).join(" ");
  const close = Array.from({ length: depth }, (_, k) => `} while (false); r = r * 3 + ${k};`).join(
    " ",
  );
  it("takes each jump to its block's end, as written", () => {
    const src = `export function f(a) { let r = 1; ${open} ${jumps} r += 1000; ${close} return r; }`;
    const g = liftAtom(src);
    const opaque = (h: typeof g): string[] =>
      h.nodes.flatMap((n) => [
        ...(/#[0-9a-f]{16}$/.test(n.label ?? "") ? [n.label as string] : []),
        ...(n.closure !== undefined ? opaque(n.closure as typeof g) : []),
      ]);
    expect(opaque(g)).toEqual([]);
    agrees(
      src,
      Array.from({ length: depth + 2 }, (_, k) => [k]),
    );
  }, 60_000);
});

describe("22. a loop holding a switch that is a chain of ifs carries no heap token, as its TypeScript form does not (#1517)", () => {
  it.each([
    [
      "do { switch } while (false)",
      "let r = 1; do { switch (a) { case 0: r = 5; break; default: r = -1; } } while (false); return r;",
    ],
    [
      "a labelled break out of the loop from the switch",
      "let r = 1; L0: do { switch (a) { case 0: break L0; default: r = -1; } r += 1000; } while (false); return r;",
    ],
    [
      "a while loop whose switch sets its condition",
      "let r = 1; let n = 0; while (r < 9 && n < 5) { n++; switch (a) { case 0: r = r + 2; break; case 1: r = 10; break; default: r = r * 2; } } return [r, n];",
    ],
  ] as const)("%s", (_what, body) => {
    agrees(`export function f(a) { ${body} }`, [[0], [1], [2]]);
  });
});

describe("23. a spread runs only on the paths that reach it (#1370: Node's readPackageJSON)", () => {
  it.each([
    ["an array spread in a conditional", "return a === undefined ? undefined : [...a];"],
    [
      "an object spread reads getters only where reached",
      "let n = 0; const o = { get x() { n++; return 1; } }; const r = a ? { ...o } : null; return [r, n];",
    ],
    [
      "a call's spread argument",
      "const g = (...xs) => xs.length; return a === undefined ? -1 : g(...a);",
    ],
    ["in a logical", "return a !== undefined && [...a].length;"],
  ] as const)("%s", (_what, body) => {
    agrees(`export function f(a) { ${body} }`, [[undefined], [[1, 2]], ["ab"], [0]]);
  });
});
