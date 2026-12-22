// SPDX-License-Identifier: Apache-2.0
import { runInNewContext } from "node:vm";
import { declaredNamesOf, liftAtom } from "@yakcc/duc";
import { describe, expect, it } from "vitest";
import { moduleImplementations, propertyRootSource } from "./root-graphs.js";
import { iifeModule, iifeModuleMapped, umdFactoryModule } from "./umd.js";

/** bcryptjs 2.4.3's dist/bcrypt.js, its shape: AMD, CommonJS and a global, then the factory. */
const UMD = `(function(global, factory) {
    /* AMD */ if (typeof define === 'function' && define["amd"])
        define([], factory);
    /* CommonJS */ else if (typeof require === 'function' && typeof module === "object" && module && module["exports"])
        module["exports"] = factory();
    /* Global */ else
        (global["dcodeIO"] = global["dcodeIO"] || {})["bcrypt"] = factory();
}(this, function() {
    "use strict";
    var bcrypt = {};
    function safeStringCompare(known, unknown) {
        var right = 0, wrong = 0;
        for (var i = 0, k = known.length; i < k; ++i) {
            if (known.charCodeAt(i) === unknown.charCodeAt(i)) ++right; else ++wrong;
        }
        if (right === 0) return false;
        return wrong === 0;
    }
    bcrypt.compareSync = function(s, hash) {
        return safeStringCompare(s, hash);
    };
    return bcrypt;
}));
`;

/** Run `source` as a CommonJS module; its module.exports. */
function runCommonJs(source: string): Record<string, unknown> {
  const module = { exports: {} as Record<string, unknown> };
  runInNewContext(`(function (module, exports, require) {\n${source}\n})`)(
    module,
    module.exports,
    () => {
      throw new Error("no require here");
    },
  );
  return module.exports;
}

const wrap = (factoryBody: string, wrapper = "module.exports = factory();") =>
  `(function (root, factory) { if (typeof module === "object") ${wrapper} }(this, function () {${factoryBody}}));`;

describe("umdFactoryModule (#1832 item 4)", () => {
  it("gives a UMD file as the module CommonJS runs: the factory's body, its return the exports", () => {
    const text = umdFactoryModule(UMD);
    expect(text).toBeDefined();
    expect(text?.trimStart().startsWith('"use strict";')).toBe(true);
    expect(text?.trimEnd().endsWith("module.exports = bcrypt;")).toBe(true);
    // The same exports, doing the same thing, as the file run whole under CommonJS.
    const original = runCommonJs(UMD) as { compareSync: (a: string, b: string) => boolean };
    const unwrapped = runCommonJs(text as string) as typeof original;
    expect(Object.keys(unwrapped)).toEqual(Object.keys(original));
    for (const [a, b] of [
      ["abc", "abc"],
      ["abc", "abd"],
      ["", ""],
    ] as const)
      expect(unwrapped.compareSync(a, b)).toBe(original.compareSync(a, b));
    // Its module declares the factory's names, which a definition inside it reads.
    expect(declaredNamesOf(liftAtom(text as string))).toEqual(
      expect.arrayContaining(["bcrypt", "safeStringCompare"]),
    );
  });

  it("a module made of it declares the factory's names (the file whole declares none)", () => {
    const [mod] = moduleImplementations("bcryptjs", [
      { file: "dist/bcrypt.js", path: "/pkg/dist/bcrypt.js", source: UMD },
    ]);
    expect(mod?.declares).toEqual(expect.arrayContaining(["bcrypt", "safeStringCompare"]));
  });

  it("refuses whatever is not exactly that (refuse, do not guess)", () => {
    const ok = "var x = {}; return x;";
    expect(umdFactoryModule(wrap(ok))).toBeDefined();
    // The factory reads its `this` (undefined there; module.exports in a module).
    expect(umdFactoryModule(wrap("var x = this; return x;"))).toBeUndefined();
    expect(umdFactoryModule(wrap("var f = () => this; return f;"))).toBeUndefined();
    expect(umdFactoryModule(wrap("var a = arguments; return a;"))).toBeUndefined();
    // It returns before its end, or returns nothing.
    expect(umdFactoryModule(wrap("if (Math.random() > 2) return 1; return 2;"))).toBeUndefined();
    expect(umdFactoryModule(wrap("var x = 1;"))).toBeUndefined();
    // The wrapper hands the factory its dependencies, or never exports what it returns.
    expect(umdFactoryModule(wrap(ok, `module.exports = factory(require("dep"));`))).toBeUndefined();
    expect(umdFactoryModule(wrap(ok, "root.x = factory();"))).toBeUndefined();
    // Anything else in the file.
    expect(umdFactoryModule(`var y = 1;\n${wrap(ok)}`)).toBeUndefined();
    // Not a wrapper at all.
    expect(umdFactoryModule("module.exports = function () { return 1; };")).toBeUndefined();
    // A `this` or a return inside a nested function is that function's own.
    expect(
      umdFactoryModule(wrap("function f() { if (this) return 1; return 2; } return f;")),
    ).toBeDefined();
  });
});

describe("propertyRootSource (#1832 item 4)", () => {
  it("gives a function assigned to a property as the binding of its value", () => {
    expect(
      propertyRootSource(
        "bcrypt.compareSync = function(s, hash) { return s === hash; };",
        "compareSync",
      ),
    ).toBe("const compareSync = function(s, hash) { return s === hash; };\n");
    expect(propertyRootSource("o.f = (x) => x + 1;", "f")).toBe("const f = (x) => x + 1;\n");
    // A nested function's `this` is its own.
    expect(
      propertyRootSource("o.f = function () { return function () { return this; }; };", "f"),
    ).toBeDefined();
  });

  it("gives an object literal's function member as the binding of its key (#2348)", () => {
    expect(propertyRootSource("add: function add(a, b) { return a + b; }", "add")).toBe(
      "const add = function add(a, b) { return a + b; };\n",
    );
    expect(propertyRootSource("sub: (a, b) => a - b", "sub")).toBe(
      "const sub = (a, b) => a - b;\n",
    );
    // A method is the arrow it is equal to: not a constructor, no prototype.
    expect(propertyRootSource("mul(a, b) { return a * b; }", "mul")).toBe(
      "const mul = (a, b) => { return a * b; };\n",
    );
    expect(propertyRootSource("async get(k) { return k; }", "get")).toBe(
      "const get = async (k) => { return k; };\n",
    );
    expect(propertyRootSource("*gen() { yield 1; }", "gen")).toBeUndefined();
    expect(propertyRootSource("f: function g() {}", "f")).toBeUndefined();
  });

  it("keeps the assignment when the binding would not be the same function", () => {
    // Its `this` is the object when called as its method; an arrow's is its surroundings'.
    expect(propertyRootSource("o.f = function () { return this.x; };", "f")).toBeUndefined();
    expect(propertyRootSource("o.f = () => this;", "f")).toBeUndefined();
    // Not a function, another property, or more than the one statement.
    expect(propertyRootSource("o.f = 1;", "f")).toBeUndefined();
    expect(propertyRootSource("o.g = function () {};", "f")).toBeUndefined();
    expect(propertyRootSource("o.f = function () {}; o.g = 1;", "f")).toBeUndefined();
    // A function named otherwise binds that name inside itself only.
    expect(propertyRootSource("o.f = function g() { return g; };", "f")).toBeUndefined();
  });

  it("gives TypeScript's inline helper as its function, the binding root-names found certain (#2348)", () => {
    expect(
      propertyRootSource(
        "var __clamp = (this && this.__clamp) || function (x) { return x; };",
        "__clamp",
      ),
    ).toBe("var __clamp = function (x) { return x; };\n");
    // Its right side is no function, or the test reads another name: not a helper.
    expect(
      propertyRootSource("var __e = (this && this.__e) || (function () { return 1; })();", "__e"),
    ).toBeUndefined();
    expect(
      propertyRootSource("var __a = (this && this.__b) || function (x) { return x; };", "__a"),
    ).toBeUndefined();
  });

  it("binds Babel's anonymous default export under the name the catalog gives it (#2128)", () => {
    // `default` is no binding: the root is named after its file, as `export default function` is.
    expect(propertyRootSource("exports.default = function (_ref) { return _ref.t; };", "lib")).toBe(
      "const lib = function (_ref) { return _ref.t; };\n",
    );
    expect(propertyRootSource("exports.other = function () {};", "lib")).toBeUndefined();
  });

  it("binds Babel's default export of a plain object literal under its file's name (#2128)", () => {
    expect(propertyRootSource("exports.default = { presets: [a.default], x: 1 };", "lib")).toBe(
      "const lib = { presets: [a.default], x: 1 };\n",
    );
    // A method, an accessor, a spread or a computed key: not plain, not this root.
    expect(propertyRootSource("exports.default = { f() { return 1; } };", "lib")).toBeUndefined();
    expect(
      propertyRootSource("exports.default = { get g() { return 1; } };", "lib"),
    ).toBeUndefined();
    expect(propertyRootSource("exports.default = { ...o };", "lib")).toBeUndefined();
    expect(propertyRootSource("exports.default = { [k]: 1 };", "lib")).toBeUndefined();
  });
});

describe("iifeModule (#2128: lodash's `(function () { … }.call(this))`)", () => {
  const LODASH_SHAPE = `;(function() {
  var VERSION = '4.0.0';
  var root = typeof self == 'object' ? self : {};
  function identity(value) { return value; }
  var lodash = { identity: identity, VERSION: VERSION };
  var freeModule = typeof module == 'object' && module;
  if (freeModule) {
    (freeModule.exports = lodash)._ = lodash;
  } else {
    root._ = lodash;
  }
}.call(this));
`;

  it("is the function's statements, and runs as the file does", () => {
    const text = iifeModule(LODASH_SHAPE);
    expect(text).toBeDefined();
    expect(text).not.toContain(".call(this)");
    // Each character of the body where it was in the file: a name's offset is the file's.
    expect(text).toHaveLength(LODASH_SHAPE.length);
    const at = LODASH_SHAPE.indexOf("function identity");
    expect(text?.indexOf("function identity")).toBe(at);
    const whole = runCommonJs(LODASH_SHAPE);
    const unwrapped = runCommonJs(text as string);
    expect(Object.keys(unwrapped)).toEqual(Object.keys(whole));
    expect((unwrapped.identity as (x: number) => number)(7)).toBe(7);
    expect(unwrapped.VERSION).toBe("4.0.0");
  });

  it("splits into the module's statements, each its own atom", () => {
    const [mod] = moduleImplementations(
      "lodash",
      [{ file: "lodash.js", path: "/pkg/lodash.js", source: LODASH_SHAPE }],
      undefined,
      { split: true },
    );
    expect(mod?.parts?.length).toBeGreaterThan(1);
    expect(mod?.declaredBy?.has("identity")).toBe(true);
  });

  it("refuses whatever is not exactly that (refuse, do not guess)", () => {
    const call = (body: string) => `(function () {${body}}).call(this);`;
    const plain = (body: string) => `(function () {${body}})();`;
    expect(iifeModule(call("var x = 1;"))).toBeDefined();
    expect(iifeModule(plain("var x = 1;"))).toBeDefined();
    // It reads its `this` (undefined, or module.exports under .call(this)): a statement's is neither.
    expect(iifeModule(call("var x = this;"))).toBeUndefined();
    expect(iifeModule(plain("var x = this;"))).toBeUndefined();
    expect(iifeModule(plain("var f = () => this;"))).toBeUndefined();
    // It returns, or reads its arguments or new.target, at its own level (arrows included).
    expect(iifeModule(call("if (this) return; var x = 1;"))).toBeUndefined();
    expect(iifeModule(call("var a = arguments;"))).toBeUndefined();
    expect(iifeModule(call("var f = () => { return arguments; };"))).toBeUndefined();
    expect(iifeModule(call("var t = new.target;"))).toBeUndefined();
    // An arrow's own return, and a nested function's this, arguments and return, are theirs.
    expect(iifeModule(call("var f = () => { return 1; };"))).toBeDefined();
    expect(iifeModule(call("function g() { return arguments[0] || this; }"))).toBeDefined();
    // Parameters, arguments, another receiver, async or generator functions.
    // A parameter is bound to its argument (#2348); an argument past the parameters is refused.
    expect(iifeModule("(function (a) { var x = a; })(1);")?.startsWith("var a = 1; ")).toBe(true);
    expect(iifeModule("(function () { var x = 1; })(1);")).toBeUndefined();
    expect(iifeModule("(function () { var x = this; }).call(window);")).toBeUndefined();
    expect(iifeModule("(async function () { var x = 1; })();")).toBeUndefined();
    expect(iifeModule("(function* () { var x = 1; })();")).toBeUndefined();
    // It declares a name CommonJS's wrapper gives the module.
    expect(iifeModule(call("var module = {};"))).toBeUndefined();
    expect(iifeModule(call("var require = function () {};"))).toBeUndefined();
    // `exports` declared, and named nowhere before it: the module's is the same once assigned.
    expect(iifeModule(call("var exports = { a: 1 }; module.exports = exports;"))).toBeDefined();
    // Named before it, where the function's own is undefined and the module's is not.
    expect(iifeModule(call("var t = typeof exports; var exports = {};"))).toBeUndefined();
    expect(iifeModule(call("function require() {}"))).toBeUndefined();
    expect(iifeModule(call("function f() { var module = 1; }"))).toBeDefined();
    // Anything else in the file, or not an immediately called function at all.
    expect(iifeModule(`var y = 1;\n${call("var x = 1;")}`)).toBeUndefined();
    expect(iifeModule("module.exports = function () {};")).toBeUndefined();
    expect(iifeModule("(() => { var x = 1; })();")).toBeUndefined();
  });
});

describe("iifeModule of a function whose parameters receive arguments (#2348)", () => {
  // ipaddr.js's shape: the parameter receives the module's `this`.
  const IPADDR = [
    "(function (root) {",
    "  'use strict';",
    "  const ipaddr = {};",
    "  ipaddr.isDot = function (s) { return s.indexOf('.') !== -1; };",
    "  if (typeof module !== 'undefined' && module.exports) { module.exports = ipaddr; } else { root.ipaddr = ipaddr; }",
    "}(this));",
    "",
  ].join("\n");
  // utf8's shape: the parameter receives `exports` under CommonJS.
  const UTF8 = [
    ";(function(root) {",
    "  function encode(s) { return unescape(encodeURIComponent(s)); }",
    "  root.version = '3.0.0';",
    "  root.encode = encode;",
    "}(typeof exports === 'undefined' ? this.utf8 = {} : exports));",
    "",
  ].join("\n");

  it("declares each parameter bound to its argument, the module's `this` as exports", () => {
    const m = iifeModuleMapped(IPADDR);
    expect(m?.text.startsWith("'use strict'; var root = exports; ")).toBe(true);
    const u = iifeModuleMapped(UTF8);
    expect(
      u?.text.startsWith(
        "var root = typeof exports === 'undefined' ? exports.utf8 = {} : exports; ",
      ),
    ).toBe(true);
  });

  it("keeps every line and maps each offset to the file's", () => {
    for (const src of [IPADDR, UTF8]) {
      const m = iifeModuleMapped(src);
      if (m === undefined) throw new Error("not unwrapped");
      expect(m.text.split("\n").length).toBe(src.split("\n").length);
      const name = src === IPADDR ? "ipaddr.isDot" : "function encode";
      expect(m.text.indexOf(name) - m.delta).toBe(src.indexOf(name));
    }
  });

  it("runs as the file does under CommonJS", () => {
    const whole = runCommonJs(UTF8);
    const unwrapped = runCommonJs(iifeModule(UTF8) as string);
    expect(unwrapped.version).toBe(whole.version);
    expect((unwrapped.encode as (s: string) => string)("é")).toBe(
      (whole.encode as (s: string) => string)("é"),
    );
    const ip = runCommonJs(iifeModule(IPADDR) as string) as { isDot: (s: string) => boolean };
    expect(ip.isDot("1.2")).toBe(true);
  });

  it("refuses an argument it cannot bind as written", () => {
    const fn = (params: string, args: string) => `(function (${params}) { var x = 1; })(${args});`;
    expect(iifeModule(fn("a", "function () {}"))).toBeUndefined();
    expect(iifeModule(fn("a", "() => 1"))).toBeUndefined();
    expect(iifeModule(fn("a", "arguments"))).toBeUndefined();
    expect(iifeModule(fn("a", "1, 2"))).toBeUndefined();
    expect(iifeModule(fn("{ a }", "{}"))).toBeUndefined();
    expect(iifeModule(fn("a = 1", ""))).toBeUndefined();
    expect(iifeModule(fn("require", "1"))).toBeUndefined();
    // A parameter with no argument is undefined, as it was.
    expect(iifeModule(fn("a, b", "1"))?.startsWith("var a = 1; var b = undefined; ")).toBe(true);
  });
});

describe("iifeModule of the revealing-module pattern (#2348: fnv-plus)", () => {
  // fnv-plus's shape: `var X = (function () { …; return { … }; })();`, X exported under CommonJS.
  const FNV = [
    "var fnvplus = (function(){",
    "  var hl = [], useUTF8 = false;",
    "  for (var i = 0; i < 4; i++) hl[i] = i * 2;",
    "  function setUTF8(v) { useUTF8 = v; }",
    "  function fast(str) { return hl[str.length % 4] + str.length; }",
    "  return {",
    "    useUTF8: setUTF8,",
    "    fast1a32: fast",
    "  };",
    "})();",
    "",
    'if (typeof module != "undefined" && typeof module.exports != "undefined") module.exports = fnvplus;',
    "",
  ].join("\n");

  it("is the function's statements, its return the module's export, every line and offset the file's", () => {
    const m = iifeModuleMapped(FNV);
    if (m === undefined) throw new Error("not unwrapped");
    expect(m.delta).toBe(0);
    expect(m.text.split("\n").length).toBe(FNV.split("\n").length);
    for (const name of ["function setUTF8", "function fast", "var hl"])
      expect(m.text.indexOf(name)).toBe(FNV.indexOf(name));
    expect(m.text).toContain("module.exports = {");
    expect(m.text).not.toContain("fnvplus");
  });

  it("runs as the file does under CommonJS", () => {
    const whole = runCommonJs(FNV) as { fast1a32: (s: string) => number };
    const unwrapped = runCommonJs(iifeModule(FNV) as string) as typeof whole;
    for (const s of ["", "ab", "abcde"]) expect(unwrapped.fast1a32(s)).toBe(whole.fast1a32(s));
  });

  it("refuses whatever is not exactly that (refuse, do not guess)", () => {
    const shape = (body: string, after = "module.exports = M;") =>
      `var M = (function () { ${body} })();\n${after}\n`;
    expect(iifeModule(shape("function f() {} return { f: f };"))).toBeDefined();
    // A return before the end, `this`, a parameter, an argument.
    expect(iifeModule(shape("if (x) return 1; return { };"))).toBeUndefined();
    expect(iifeModule(shape("var t = this; return { t: t };"))).toBeUndefined();
    expect(
      iifeModule("var M = (function (a) { return { a: a }; })(1);\nmodule.exports = M;\n"),
    ).toBeUndefined();
    // A function made in the returned expression; a name the wrapper gives; its own name read.
    expect(iifeModule(shape("return { f: function () {} };"))).toBeUndefined();
    expect(iifeModule(shape("var exports = {}; return exports;"))).toBeUndefined();
    expect(iifeModule(shape("function f() { return M; } return { f: f };"))).toBeUndefined();
    // After it: anything but the export of M under CommonJS, or a read of its names.
    expect(
      iifeModule(shape("var a = 1; return { a: a };", "module.exports = M; a;")),
    ).toBeUndefined();
    expect(
      iifeModule(shape("return {};", "if (typeof define === 'function') define(M);")),
    ).toBeUndefined();
    expect(iifeModule(shape("return {};", "window.M = M;"))).toBeUndefined();
  });
});

describe("umdFactoryModule of rollup's and named UMD wrappers (#2348)", () => {
  // rollup's UMD: under CommonJS the factory is called with `exports`.
  const ROLLUP = [
    "(function (global, factory) {",
    "    typeof exports === 'object' && typeof module !== 'undefined' ? factory(exports) :",
    "    typeof define === 'function' && define.amd ? define(['exports'], factory) :",
    "    (global = typeof globalThis !== 'undefined' ? globalThis : global || self, factory(global.lib = {}));",
    "})(this, (function (exports) { 'use strict';",
    "    const twice = (x) => x * 2;",
    "    exports.twice = twice;",
    "}));",
    "",
  ].join("\n");
  // slugify's: a name, the module's `this`, and the factory.
  const NAMED = [
    ";(function (name, root, factory) {",
    "  if (typeof exports === 'object') { module.exports = factory(); module.exports['default'] = factory(); }",
    "  else if (typeof define === 'function' && define.amd) { define(factory); }",
    "  else { root[name] = factory(); }",
    "}('lib', this, function () {",
    "  function shout(s) { return s.toUpperCase(); }",
    "  return shout;",
    "}))",
    "",
  ].join("\n");

  it("rollup's: the factory's statements, its `exports` the module's", () => {
    const text = umdFactoryModule(ROLLUP);
    expect(text?.trimStart().startsWith("'use strict';")).toBe(true);
    expect(text).toHaveLength(ROLLUP.length);
    const whole = runCommonJs(ROLLUP) as { twice: (x: number) => number };
    const unwrapped = runCommonJs(text as string) as typeof whole;
    expect(unwrapped.twice(21)).toBe(whole.twice(21));
  });

  it("rollup's with another parameter name: declared after the directive prologue", () => {
    const renamed = ROLLUP.replace(
      "(function (exports) { 'use strict';",
      "(function (out) { 'use strict';",
    ).replace("exports.twice = twice;", "out.twice = twice;");
    const text = umdFactoryModule(renamed) as string;
    expect(text.startsWith("'use strict'; var out = exports; ")).toBe(true);
    expect((runCommonJs(text) as { twice: (x: number) => number }).twice(4)).toBe(8);
  });

  it("a named wrapper: the factory found by its position", () => {
    // slugify's second `module.exports['default'] = factory()` makes a second module: refused.
    expect(umdFactoryModule(NAMED)).toBeUndefined();
    const text = umdFactoryModule(NAMED.replace(" module.exports['default'] = factory();", ""));
    expect(text?.trimEnd().endsWith("module.exports = shout;")).toBe(true);
    expect((runCommonJs(text as string) as unknown as (s: string) => string)("a")).toBe("A");
  });

  it("refuses what CommonJS would run otherwise", () => {
    // The factory handed something other than `exports` in the branch CommonJS takes.
    expect(
      umdFactoryModule(ROLLUP.replace("factory(exports) :", "factory(require('x')) :")),
    ).toBeUndefined();
    // A test CommonJS does not pass for certain: both branches may run.
    expect(
      umdFactoryModule(
        ROLLUP.replace(
          "typeof exports === 'object' && typeof module !== 'undefined'",
          "typeof window === 'undefined'",
        ),
      ),
    ).toBeUndefined();
    // rollup's factory returning at its own level.
    expect(
      umdFactoryModule(
        ROLLUP.replace("exports.twice = twice;", "exports.twice = twice; return 1;"),
      ),
    ).toBeUndefined();
    // An argument that is neither the module's `this`, a literal nor the factory.
    expect(umdFactoryModule(NAMED.replace("'lib', this,", "lib, this,"))).toBeUndefined();
  });

  // babel's UMD (toposort-class): under CommonJS the factory is called with `exports, module`.
  const BABEL = [
    "(function (global, factory) {",
    "  if (typeof define === 'function' && define.amd) { define('Lib', ['exports', 'module'], factory); }",
    "  else if (typeof exports !== 'undefined' && typeof module !== 'undefined') { factory(exports, module); }",
    "  else { var mod = { exports: {} }; factory(mod.exports, mod); global.Lib = mod.exports; }",
    "})(this, function (exports, module) {",
    "  'use strict';",
    "  function half(x) { return x / 2; }",
    "  module.exports = half;",
    "});",
    "",
  ].join("\n");

  it("babel's: the factory's statements, its `exports` and `module` the module's", () => {
    const text = umdFactoryModule(BABEL) as string;
    expect(text).toHaveLength(BABEL.length);
    const whole = runCommonJs(BABEL) as unknown as (x: number) => number;
    expect((runCommonJs(text) as unknown as typeof whole)(8)).toBe(whole(8));
    const renamed = BABEL.replace("function (exports, module)", "function (e, m)").replace(
      "module.exports = half;",
      "m.exports = half;",
    );
    const r = umdFactoryModule(renamed) as string;
    expect(r.startsWith("'use strict'; var e = exports; var m = module; ")).toBe(true);
    expect((runCommonJs(r) as unknown as (x: number) => number)(8)).toBe(4);
  });

  it("refuses babel's shape where a parameter would not be what the wrapper passes", () => {
    // `module` passed nothing: the factory's second parameter is undefined.
    expect(
      umdFactoryModule(BABEL.replace("factory(exports, module); }", "factory(exports); }")),
    ).toBeUndefined();
    // Parameters named as each other: declared at module level, each would read the wrong one.
    expect(
      umdFactoryModule(BABEL.replace("function (exports, module)", "function (module, exports)")),
    ).toBeUndefined();
    // The arguments in another order.
    expect(
      umdFactoryModule(BABEL.replace("factory(exports, module); }", "factory(module, exports); }")),
    ).toBeUndefined();
  });
});
