// SPDX-License-Identifier: Apache-2.0
// Sloppy-mode source is marked, and the emit refuses it (#2348, the steward's (a) on #1667). Each
// case that is marked runs differently in sloppy and strict mode; each case that is not runs the
// same, checked here in Node as well where it can be.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { runsStrict, sloppyContextOf, sloppyReason } from "./sloppy.js";

/** Run `body` (defining `f`) in sloppy and in strict mode: the results, or the error names. */
const both = (body: string, call: string): [unknown, unknown] => {
  const run = (prefix: string): unknown => {
    try {
      return runInNewContext(`${prefix}${body}\n;${call}`);
    } catch (e) {
      return `throws ${(e as Error).name}`;
    }
  };
  return [run(""), run('"use strict";\n')];
};

describe("whether a module runs strict", () => {
  it("reads an ES module, a .mjs file and a directive prologue as strict, and nothing else", () => {
    expect(runsStrict('"use strict";\nexports.a = 1;')).toBe(true);
    expect(runsStrict("'use strict'; module.exports = 1;")).toBe(true);
    expect(runsStrict("export const a = 1;")).toBe(true);
    expect(runsStrict("module.exports = 1;", "a.mjs")).toBe(true);
    expect(runsStrict("module.exports = 1;")).toBe(false);
    // Not first, or not the directive as written: not a prologue.
    expect(runsStrict('var a = 1;\n"use strict";')).toBe(false);
    expect(runsStrict('"use\\x20strict";')).toBe(false);
  });
});

describe("what sloppy mode runs otherwise (#2348)", () => {
  const MARKED: [string, string, string][] = [
    ["a write to a member of a parameter", "function f(o) { o.x = 1; return 'done'; }", "f('s')"],
    ["`this` in a function", "function f() { return typeof this; }", "f()"],
    ["an undeclared name assigned", "function f() { leak = 1; return 'done'; }", "f()"],
    ["arguments aliasing a parameter", "function f(a) { a = 2; return arguments[0]; }", "f(1)"],
    ["arguments.callee", "function f() { return typeof arguments.callee; }", "f()"],
    ["a member deleted", "function f(o) { return delete o.length; }", "f([])"],
    ["a function's name written", "function f() { f.name = 'g'; return f.name; }", "f()"],
    // An object the code made can still have a member with a getter and no setter (#2348).
    [
      "a class instance's getter written",
      "class A { get v() { return 1; } } function f() { var a = new A(); a.v = 2; return a.v; }",
      "f()",
    ],
    [
      "a literal's getter written",
      "function f() { var o = { get x() { return 1; } }; o.x = 2; return o.x; }",
      "f()",
    ],
    [
      "a Map's size written",
      "function f() { var m = new Map(); m.size = 3; return m.size; }",
      "f()",
    ],
    [
      "a typed array's length written",
      "function f() { var u = new Uint8Array(2); u.length = 5; return u.length; }",
      "f()",
    ],
    [
      "a typed array's member by a key that may name its length",
      "function f(k) { var u = new Uint8Array(2); u[k] = 5; return u.length; }",
      "f('length')",
    ],
    [
      "a RegExp's source written",
      "function f() { var r = new RegExp('a'); r.source = 'b'; return r.source; }",
      "f()",
    ],
    [
      "a getter inherited through Object.create",
      "function f() { var o = Object.create({ get k() { return 1; } }); o.k = 2; return o.k; }",
      "f()",
    ],
    [
      "a getter a constructor's prototype defines",
      "function F() {} Object.defineProperty(F.prototype, 'k', { get: function () { return 1; } }); function f() { var o = new F(); o.k = 2; return o.k; }",
      "f()",
    ],
    [
      "a class's prototype written",
      "class C {} function f() { C.prototype = {}; return 1; }",
      "f()",
    ],
    [
      "a typed array's member by a counter that a write makes a string",
      "function f(k) { var u = new Uint8Array(2); for (var i = 0; i < 1; i++) { i = k; u[i] = 5; } return u.length; }",
      "f('length')",
    ],
    [
      "a typed array's member by a name a destructuring writes",
      "function f(k) { var u = new Uint8Array(2); var i = 0; [i] = [k]; u[i] = 5; return u.length; }",
      "f('length')",
    ],
  ];
  for (const [name, body, call] of MARKED)
    it(`marks ${name}`, () => {
      expect(sloppyReason(body)).toBeDefined();
      const [sloppy, strict] = both(body, call);
      expect(sloppy).not.toEqual(strict);
    });

  it("marks a function declared in a block", () => {
    expect(sloppyReason("function f(c) { if (c) { function g() {} } return typeof g; }")).toMatch(
      /in a block/,
    );
  });

  const SAME: [string, string, string][] = [
    ["a write to an object it made", "function f() { var o = {}; o.x = 1; return o.x; }", "f()"],
    ["a write to the module's exports", "exports.x = 1; module.exports.y = 2;", "1"],
    [
      "a constructor's prototype",
      "function C() {} C.prototype.m = function () { return 1; };",
      "1",
    ],
    ["arguments read, no parameter written", "function f(a) { return arguments.length; }", "f(1)"],
    [
      "a write to Object.create's object, or to a chain's",
      "function f() { var m = Object.create(null); var out = []; var s = out[0] = {}; m.k = 1; s.k = 2; return m.k + s.k; }",
      "f()",
    ],
    ["an arrow's `this` at the top", "var g = () => typeof this;", "1"],
    [
      "a write to an array `fill` returns",
      "function f(n) { var a = new Array(n).fill(0); a[0] = 7; return a.join(); }",
      "f(3)",
    ],
    [
      "a write by a numeric key to a typed array or an array, either made",
      "function f(s) { var e = typeof Uint8Array > 'u' ? [] : new Uint8Array(4); for (var t = 0; t < 4; t++) e[t + 1 - 1] = s.charCodeAt(t); return e[2]; }",
      "f('abcd')",
    ],
    [
      "a write to a typed array by its loop's counter",
      "function f() { var t = new Int32Array(4); for (var n = 0; n < 4; n++) { var c = n; c -= 1; t[n] = c * 2; t[c + 1] = n; } return t.join(); }",
      "f()",
    ],
    [
      "a class's static member written, as TypeScript emits one",
      "class C {} C.instance = 1; function f() { return C.instance; }",
      "f()",
    ],
    [
      "a literal's member that has a setter",
      "function f() { var v = 0; var o = { get x() { return v; }, set x(y) { v = y; } }; o.x = 2; return o.x; }",
      "f()",
    ],
  ];
  for (const [name, body, call] of SAME)
    it(`leaves ${name}`, () => {
      expect(sloppyReason(body, new Set(["exports", "module"]))).toBeUndefined();
      const [sloppy, strict] = both(
        `var exports = {}, module = { exports: exports };\n${body}`,
        call,
      );
      expect(sloppy).toEqual(strict);
    });

  it("leaves strict code: a directive of its own, or a class", () => {
    expect(sloppyReason('function f(o) { "use strict"; o.x = 1; }')).toBeUndefined();
    expect(sloppyReason("class C { m() { return this; } }")).toBeUndefined();
  });

  it("reads a statement against its module: an object the module made, the global object", () => {
    const mod = "var table = {};\ntable.a = 2;\nglobalThis.ran = 1;\nglobalThis.NaN = 1;";
    const ctx = sloppyContextOf(mod);
    expect(sloppyReason("table.a = 2;", ctx)).toBeUndefined();
    expect(sloppyReason("globalThis.ran = 1;", ctx)).toBeUndefined();
    // A read-only global, or the object rebound anywhere in the module: marked.
    expect(sloppyReason("globalThis.NaN = 1;", ctx)).toMatch(/writes a member/);
    const rebound = sloppyContextOf("var table = {};\ntable = 's';\ntable.a = 2;");
    expect(sloppyReason("table.a = 2;", rebound)).toMatch(/writes a member/);
  });

  it("reads each write's object in its own scope: a local made there, a parameter elsewhere", () => {
    const mod = [
      "function a() { var o = {}; o.x = 1; return o; }",
      "function b(o) { o.x = 1; }",
      "function c() { var o = f(); return o; }",
      "function d() { var r = Array(2); r[0] = 1; var re = RegExp('a', 'g'); re.lastIndex = 1; }",
    ].join("\n");
    const ctx = sloppyContextOf(mod);
    expect(sloppyReason("function a() { var o = {}; o.x = 1; return o; }", ctx)).toBeUndefined();
    expect(sloppyReason("function b(o) { o.x = 1; }", ctx)).toMatch(/writes a member/);
    expect(
      sloppyReason(
        "function d() { var r = Array(2); r[0] = 1; var re = RegExp('a', 'g'); re.lastIndex = 1; }",
        ctx,
      ),
    ).toBeUndefined();
    // A local rebound in its scope, or by a closure inside it: anything.
    expect(sloppyReason("function e() { var o = {}; o = g(); o.x = 1; }", ctx)).toMatch(/writes/);
    expect(
      sloppyReason("function h() { var o = {}; (function () { o = g(); })(); o.x = 1; }", ctx),
    ).toMatch(/writes/);
  });

  it("an object it made is writable only where nothing could have frozen it (#2348)", () => {
    // A module binding made and never rebound, used only through its members: the same in both modes.
    const table = "var table = { a: {} };\nfunction put(k, v) { table[k] = v; }\n";
    const put = "function put(k, v) { table[k] = v; }";
    expect(sloppyReason(put, sloppyContextOf(table))).toBeUndefined();
    // Where the module can freeze, one passed on, aliased, exported or stored may be frozen.
    const freezing = "Object.freeze(other);\n";
    for (const leak of [
      "Object.freeze(table);",
      "helper(table);",
      "var alias = table;",
      "module.exports = table;",
      "var both = { table: table };",
    ]) {
      expect(sloppyReason(put, sloppyContextOf(`${table}${freezing}${leak}\n`)), leak).toMatch(
        /writes a member/,
      );
      // The steward's rule is the module's own source: where nothing in it freezes, nothing does.
      if (!leak.includes("freeze"))
        expect(sloppyReason(put, sloppyContextOf(`${table}${leak}\n`)), leak).toBeUndefined();
    }
    // Never escaping, it stays writable even where the module freezes something else.
    expect(sloppyReason(put, sloppyContextOf(`${table}${freezing}`))).toBeUndefined();
    // A local filled and then returned, bare or inside what is returned: out after its writes.
    const fr = "Object.freeze(x); ";
    expect(sloppyReason(`function a() { ${fr}var o = {}; o.x = 1; return o; }`)).toBeUndefined();
    expect(
      sloppyReason(`function a() { ${fr}var o = {}; o.x = 1; return { o: o, n: 1 }; }`),
    ).toBeUndefined();
    // Returned while a function inside keeps it and writes it later, or passed on before a write.
    expect(
      sloppyReason(
        `function a() { ${fr}var o = {}; o.x = 1; setTimeout(function () { o.y = 2; }); return o; }`,
      ),
    ).toMatch(/writes a member/);
    expect(sloppyReason(`function a() { ${fr}var o = {}; f(o); o.x = 1; }`)).toMatch(
      /writes a member/,
    );
    expect(sloppyReason("function a() { var o = {}; f(o); o.x = 1; }")).toBeUndefined();
  });

  it("CommonJS's wrapper parameters are declared: `exports = module.exports = …` makes no global", () => {
    expect(sloppyReason("exports = module.exports = function f() {};")).toBeUndefined();
  });

  it("an undeclared name assigned only where a test shows the global exists: the same in both modes", () => {
    expect(sloppyReason("var g = {};\nif (typeof __g == 'number') __g = g;")).toBeUndefined();
    expect(sloppyReason("typeof __e !== 'undefined' && (__e = 1);")).toBeUndefined();
    // The test the other way, or none: marked.
    expect(sloppyReason("if (typeof __g == 'undefined') __g = 1;")).toMatch(/assigns __g/);
    expect(sloppyReason("if (typeof __g == 'number') {} __g = 1;")).toMatch(/assigns __g/);
    // The same in Node: an existing global, assigned in strict mode, is assigned.
    const [sloppy, strict] = both(
      "globalThis.__yk = 0;\nfunction f() { if (typeof __yk == 'number') __yk = 5; return globalThis.__yk; }",
      "f()",
    );
    expect(sloppy).toEqual(strict);
  });

  it("a name declared again in a function or block inside is that one's, not the module's (#2348)", () => {
    // A minified module reuses one-letter names: the inner `r`s are written, the top level's is not.
    const mod = [
      "const r = []; r[0] = 1;",
      "function f(t) { let r = t.length - 1; if (t) r = 0; return r; }",
      "function g(r) { r = 2; return r; }",
      "function h() { for (var i = 0; i < 1; i++) { var r = i; r++; } }",
      "function k() { try { x(); } catch (r) { r = 1; } }",
      "const m = (r) => { r = 3; };",
      "{ let r = 5; r = 6; }",
      "for (let r = 0; r < 1; r++) {}",
      "switch (1) { case 1: let r = 's'; r = 't'; }",
    ].join("\n");
    const ctx = sloppyContextOf(mod);
    expect(ctx.made.has("r")).toBe(true);
    expect(sloppyReason("r[0] = 1;", ctx)).toBeUndefined();
    expect(both(`${mod}\nfunction run() { r[0] = 1; return r[0]; }`, "run()")).toEqual([1, 1]);
    // An inner function or block that writes the module's own `r` (beside a declaration of its
    // own of another name): still the module's, so anything.
    for (const writes of [
      "function w() { r = 's'; }",
      "function w() { { let q; } r = 's'; }",
      "{ let q = 1; r = 's'; }",
      "for (const x of []) { r = 's'; }",
      "try {} catch (q) { r = 's'; }",
    ]) {
      const c = sloppyContextOf(`const r = [];\n${writes}\nr[0] = 1;`);
      expect(c.made.has("r"), writes).toBe(false);
      expect(sloppyReason("r[0] = 1;", c), writes).toMatch(/writes a member/);
    }
    // A `var` in an inner function's block is that function's, wherever in it it is written.
    const hoisted = sloppyContextOf(
      "const r = [];\nfunction w() { r = 's'; { var r; } }\nr[0] = 1;",
    );
    expect(hoisted.made.has("r")).toBe(true);
    // A block's own `r` is read in that block: rebound there, or a loop's value, it is anything.
    expect(sloppyReason("{ let r = []; r = 5; r[0] = 1; }", ctx)).toMatch(/writes a member/);
    expect(sloppyReason("for (const r of [1]) { r[0] = 1; }", ctx)).toMatch(/writes a member/);
    expect(sloppyReason("{ const r = []; r[0] = 1; }", ctx)).toBeUndefined();
    expect(
      both("function run() { let r = []; { let r = 5; r[0] = 1; } return r; }", "run()"),
    ).toEqual([[], "throws TypeError"]);
  });

  it("a module-level name may be assigned", () => {
    expect(sloppyReason("function f() { count = 1; }", new Set(["count"]))).toBeUndefined();
    expect(sloppyReason("function f() { count = 1; }")).toMatch(/count/);
  });
});
