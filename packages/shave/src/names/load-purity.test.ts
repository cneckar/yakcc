// SPDX-License-Identifier: Apache-2.0
// What a CommonJS module does at load, shown from its sources (#2128, the load-time purity proof
// for validator, as the held-out census left it): Babel's `_interopRequireDefault` on a module whose
// exports can have no accessor, `new Set` and `Object.keys` on literals, the exports chain, and the
// binding the exports are; Babel's wildcard helper where its `_typeof` is Babel's
// (DEC-SHAVE-INTEROP-WILDCARD-001). Refused, not guessed: a helper on a module with an accessor, a
// wildcard helper whose `_typeof` is another function, is missing, or which the module assigns, the
// forms the census removed (table loops, computed strings and RegExps, rule E), an environment read
// and a call of a module function stay effects.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PURITY_RULES, moduleImplementations } from "./root-graphs.js";

const INTEROP =
  "function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }";
const WILDCARD =
  'function _interopRequireWildcard(e, t) { if ("function" == typeof WeakMap) var r = new WeakMap(), n = new WeakMap(); return (_interopRequireWildcard = function _interopRequireWildcard(e, t) { if (!t && e && e.__esModule) return e; var o, i, f = { __proto__: null, default: e }; if (null === e || "object" != _typeof(e) && "function" != typeof e) return f; if (o = t ? n : r) { if (o.has(e)) return o.get(e); o.set(e, f); } for (var _t in e) "default" !== _t && {}.hasOwnProperty.call(e, _t) && ((i = (o = Object.defineProperty) && Object.getOwnPropertyDescriptor(e, _t)) && (i.get || i.set) ? o(f, _t, i) : f[_t] = e[_t]); return f; })(e, t); }';
const TYPEOF =
  'function _typeof(o) { "@babel/helpers - typeof"; return _typeof = "function" == typeof Symbol && "symbol" == typeof Symbol.iterator ? function (o) { return typeof o; } : function (o) { return o && "function" == typeof Symbol && o.constructor === Symbol && o !== Symbol.prototype ? "symbol" : typeof o; }, _typeof(o); }';

const FILES: Record<string, string> = {
  // A clean module: its exports can have no accessor. Its tables are filled at load.
  "clean.js": [
    '"use strict";',
    'Object.defineProperty(exports, "__esModule", { value: true });',
    "exports.default = f;",
    "var table = exports.table = { a: /^a$/, b: /^b$/ };",
    "var extra = exports.extra = ['x', 'y'];",
    "var keys = exports.keys = Object.keys(table);",
    "for (var key, i = 0; i < extra.length; i++) {",
    '  key = "a-".concat(extra[i]);',
    "  table[key] = table.a;",
    "}",
    "var codes = new Set(['AA', 'BB']);",
    "var part = '(a)|' + '(b)';",
    'var seg = "[0-9]";',
    'var re = new RegExp("^".concat(seg, "+$"));',
    'var re2 = new RegExp("(".concat(re.source, ")?"));',
    "function f(s) { return codes.has(s) || re2.test(s) || part.length > 0; }",
    "",
  ].join("\n"),
  // Its exports get a getter: reading them may run code.
  "getter.js": [
    '"use strict";',
    'Object.defineProperty(exports, "x", { enumerable: true, get: function () { return 1; } });',
    "",
  ].join("\n"),
  "user.js": [
    '"use strict";',
    TYPEOF,
    'Object.defineProperty(exports, "__esModule", { value: true });',
    "exports.default = void 0;",
    'var _clean = _interopRequireDefault(require("./clean.js"));',
    'var _wild = _interopRequireWildcard(require("./clean.js"));',
    'var _getter = _interopRequireDefault(require("./getter.js"));',
    INTEROP,
    WILDCARD,
    "var api = { f: _clean.default, keys: _wild.keys };",
    "var only = { f: _clean.default };",
    "var _default = exports.default = api;",
    "module.exports = exports.default;",
    "module.exports.default = exports.default;",
    "",
  ].join("\n"),
  // The steward's four (#2250): exports not made by the module whose source is read.
  "c.js": [
    '"use strict";',
    'Object.defineProperty(exports, "__esModule", { enumerable: true, get: function () { return true; } });',
    "exports.default = 1;",
    "",
  ].join("\n"),
  "fwd.js": ['"use strict";', 'module.exports = require("./c.js");', ""].join("\n"),
  "pkg.js": ['"use strict";', 'module.exports = require("other-package");', ""].join("\n"),
  "created.js": [
    '"use strict";',
    "module.exports = Object.create(null, { default: { get() { return 1; } } });",
    "",
  ].join("\n"),
  "computed.js": [
    '"use strict";',
    'var k = "default";',
    'Object["defineProperty"](exports, k, { get: function () { return 1; } });',
    "",
  ].join("\n"),
  "k.js": ['"use strict";', "module.exports = function K() {};", ""].join("\n"),
  "built.js": ['"use strict";', 'var K = require("./k.js");', "module.exports = new K();", ""].join(
    "\n",
  ),
  "users.js": [
    '"use strict";',
    INTEROP,
    WILDCARD,
    TYPEOF,
    'var _fwd = _interopRequireDefault(require("./fwd.js"));',
    'var _pkg = _interopRequireDefault(require("./pkg.js"));',
    'var _created = _interopRequireDefault(require("./created.js"));',
    'var _computed = _interopRequireDefault(require("./computed.js"));',
    'var _built = _interopRequireDefault(require("./built.js"));',
    'var _fwdW = _interopRequireWildcard(require("./fwd.js"));',
    "",
  ].join("\n"),
  // The wildcard helper refused (DEC-SHAVE-INTEROP-WILDCARD-001): its `_typeof` is another function;
  // it has none; the module assigns the helper; an object for its second argument.
  "wild-typeof.js": [
    '"use strict";',
    WILDCARD,
    "function _typeof(o) { console.log(o); return typeof o; }",
    'var _w = _interopRequireWildcard(require("./clean.js"));',
    "",
  ].join("\n"),
  "wild-none.js": [
    '"use strict";',
    WILDCARD,
    'var _w = _interopRequireWildcard(require("./clean.js"));',
    "",
  ].join("\n"),
  "wild-assigned.js": [
    '"use strict";',
    WILDCARD,
    TYPEOF,
    'var _w = _interopRequireWildcard(require("./clean.js"));',
    "function swap(f) { _interopRequireWildcard = f; }",
    "",
  ].join("\n"),
  "wild-arg.js": [
    '"use strict";',
    WILDCARD,
    TYPEOF,
    'var _w = _interopRequireWildcard(require("./clean.js"), { get t() { return 1; } });',
    'var _ok = _interopRequireWildcard(require("./clean.js"), true);',
    "",
  ].join("\n"),
  // Rule E: a function of a clean module called on literals, and a parameterless IIFE.
  "mre.js": [
    '"use strict";',
    'Object.defineProperty(exports, "__esModule", { value: true });',
    "exports.default = multilineRegexp;",
    "function multilineRegexp(parts, flags) {",
    "  var regexpAsStringLiteral = parts.join('');",
    "  return new RegExp(regexpAsStringLiteral, flags);",
    "}",
    "",
  ].join("\n"),
  "rulee.js": [
    '"use strict";',
    INTEROP,
    'var _mre = _interopRequireDefault(require("./mre.js"));',
    "var semver = (0, _mre.default)(['^(0|[1-9]\\d*)', '\\.(0|[1-9]\\d*)$'], 'i');",
    "var broken = (0, _mre.default)(['(', 'x']);",
    "var cards = { visa: /^4/, amex: /^3[47]/ };",
    "var allCards = function () {",
    "  var tmpCardsArray = [];",
    "  for (var cardProvider in cards) {",
    "    if (cards.hasOwnProperty(cardProvider)) {",
    "      tmpCardsArray.push(cards[cardProvider]);",
    "    }",
    "  }",
    "  return tmpCardsArray;",
    "}();",
    "var noisy = function () {",
    "  var t = [];",
    "  console.log(t);",
    "  return t;",
    "}();",
    "",
  ].join("\n"),
  // Refused: a RegExp that throws, the environment, a call of a module function.
  "refused.js": [
    '"use strict";',
    'var bad = new RegExp("(");',
    "var dbg = process.env.NODE_DEBUG;",
    "function make(p) { return new RegExp(p.join('')); }",
    "var made = make(['a', 'b']);",
    // The loop runs before its array and table are bound: `later.length` throws.
    "for (var j = 0; j < later.length; j++) { tbl[later[j]] = 1; }",
    "var tbl = {};",
    "var later = ['a'];",
    "",
  ].join("\n"),
};

describe("load-time purity (#2128)", () => {
  const dir = mkdtempSync(join(tmpdir(), "yakcc-load-purity-"));
  mkdirSync(dir, { recursive: true });
  for (const [f, s] of Object.entries(FILES)) writeFileSync(join(dir, f), s);
  const sources = Object.entries(FILES).map(([file, source]) => ({
    file,
    path: join(dir, file),
    source,
  }));
  const mods = moduleImplementations("pkg@1.0.0", sources, dir, { split: true });
  type Statement = { declares: string[]; effect: string; runs?: string[]; writes?: string[] };
  const record = (file: string) =>
    JSON.parse(mods.find((x) => x.file === file)?.record.record ?? "{}") as {
      statements: Statement[];
      exportsAlias?: string;
    };
  const effects = (file: string) =>
    Object.fromEntries(
      record(file).statements.map((s, i) => [
        s.declares.join("|") || `#${i}`,
        [s.effect, s.runs ?? [], s.writes ?? []],
      ]),
    );

  it("the built-ins the census kept are no effect; the forms it removed stay effects", () => {
    const e = effects("clean.js");
    // The directive stays as it is.
    expect(e["#0"]).toEqual(["some", [], []]);
    expect(e.table).toEqual(["none", [], ["module.exports"]]);
    expect(e.extra).toEqual(["none", [], ["module.exports"]]);
    // A loop filling the module's own table: removed by the census (#2128), an effect.
    expect(record("clean.js").statements[6]?.effect).toBe("some");
    expect(e.keys).toEqual(["none", [], ["module.exports"]]);
    expect(e.codes).toEqual(["none", [], []]);
    // String `+` of two literals: removed by the census, and back by soundness as static data
    // (DEC-SHAVE-STATIC-DATA-001); an effect with that rule off. `new RegExp` of a `concat` of
    // strings: removed by the census too, and back by soundness (`concat` in static data,
    // `new-regexp`, DEC-SHAVE-NEW-REGEXP-001); an effect with either off. One of a RegExp's
    // `source` stays an effect: the shave does not compute a RegExp's members.
    expect(e.part?.[0]).toBe("none");
    expect(e.re?.[0]).toBe("none");
    expect(e.re2?.[0]).toBe("some");
  });

  it("Babel's interop helper on a clean module only runs it; on one with a getter it stays", () => {
    const e = effects("user.js");
    expect(e._clean).toEqual(["none", ["./clean.js"], []]);
    // The wildcard helper, with Babel's `_typeof` (DEC-SHAVE-INTEROP-WILDCARD-001).
    expect(e._wild).toEqual(["none", ["./clean.js"], []]);
    expect(e._getter?.[0]).toBe("some");
    // Reading what either helper gave is reading data.
    expect(e.only).toEqual(["none", [], []]);
    expect(e.api).toEqual(["none", [], []]);
    // The binding the exports are, by the trailer.
    expect(record("user.js").exportsAlias).toBe("api");
  });

  it("the wildcard helper stays an effect unless its `_typeof` is Babel's, unassigned, and its arguments primitive", () => {
    expect(effects("wild-typeof.js")._w?.[0]).toBe("some");
    expect(effects("wild-none.js")._w?.[0]).toBe("some");
    expect(effects("wild-assigned.js")._w?.[0]).toBe("some");
    expect(effects("wild-arg.js")._w?.[0]).toBe("some");
    expect(effects("wild-arg.js")._ok).toEqual(["none", ["./clean.js"], []]);
  });

  it("a RegExp that throws, the environment and a module function's call stay effects", () => {
    const e = effects("refused.js");
    expect(e.bad?.[0]).toBe("some");
    expect(e.dbg?.[0]).toBe("some");
    expect(e.made?.[0]).toBe("some");
    // Read before they are bound: an effect (it throws), not a write to the table.
    expect(record("refused.js").statements[5]?.effect).toBe("some");
  });

  it("a module whose exports it does not make itself is not clean: the helper on it stays (#2250)", () => {
    const e = effects("users.js");
    // 1. Its exports are another module's (`module.exports = require("./c.js")`, c with a getter).
    expect(e._fwd?.[0]).toBe("some");
    expect(e._fwdW?.[0]).toBe("some");
    // 2. Another package's: not the package's sources, unknown.
    expect(e._pkg?.[0]).toBe("some");
    // 3. `Object.create` with a getter; `Object["defineProperty"]` with a computed name.
    expect(e._created?.[0]).toBe("some");
    expect(e._computed?.[0]).toBe("some");
    // 4. `new K()` with K from another module.
    expect(e._built?.[0]).toBe("some");
  });

  it("rule E's forms, removed by the census, stay effects (#2128)", () => {
    const e = effects("rulee.js");
    expect(e.semver?.[0]).toBe("some");
    expect(e.broken?.[0]).toBe("some");
    expect(e.allCards?.[0]).toBe("some");
    expect(e.noisy?.[0]).toBe("some");
  });
});

describe("each purity rule can be turned off by name, for the held-out census (#2128)", () => {
  const dir = mkdtempSync(join(tmpdir(), "yakcc-load-purity-off-"));
  for (const [f, s] of Object.entries(FILES)) writeFileSync(join(dir, f), s);
  const sources = Object.entries(FILES).map(([file, source]) => ({
    file,
    path: join(dir, file),
    source,
  }));
  const effectOf = (off: string, file: string, name: string): string | undefined => {
    const before = process.env.YAKCC_PURITY_OFF;
    process.env.YAKCC_PURITY_OFF = off;
    try {
      const m = moduleImplementations("pkg@1.0.0", sources, dir, { split: true }).find(
        (x) => x.file === file,
      );
      const r = JSON.parse(m?.record.record ?? "{}") as {
        statements: { declares: string[]; effect: string }[];
      };
      return r.statements.find((s) => s.declares.includes(name))?.effect;
    } finally {
      if (before === undefined) Reflect.deleteProperty(process.env, "YAKCC_PURITY_OFF");
      else process.env.YAKCC_PURITY_OFF = before;
    }
  };

  it("names the four rules the census kept, and those decided by soundness (DEC-SHAVE-INTRINSIC-READ-001, DEC-SHAVE-LITERAL-OPERATORS-001, DEC-SHAVE-TYPESCRIPT-HELPERS-001, DEC-SHAVE-INTEROP-WILDCARD-001, DEC-SHAVE-STATIC-DATA-001, DEC-SHAVE-TYPED-ARRAYS-001, DEC-SHAVE-INTRINSIC-PATHS-001, DEC-SHAVE-EXPORT-DEFAULT-001, DEC-SHAVE-NEW-REGEXP-001, DEC-SHAVE-FRESH-IIFE-001, DEC-SHAVE-EXPORTS-OBJECT-001, DEC-SHAVE-FRESH-STORES-001), once each", () => {
    expect([...PURITY_RULES].sort()).toEqual([
      "conditional",
      "export-default",
      "exports-chain",
      "exports-object",
      "fresh-iife",
      "fresh-stores",
      "interop-default",
      "interop-wildcard",
      "intrinsic-paths",
      "intrinsic-read",
      "literal-arithmetic",
      "new-regexp",
      "new-set",
      "object-keys",
      "static-data",
      "typed-arrays",
      "typescript-helpers",
    ]);
  });

  it("a rule named off no longer discharges its statement; the others still do", () => {
    expect(effectOf("", "clean.js", "codes")).toBe("none");
    // `new Set([…])` is static data too (DEC-SHAVE-STATIC-DATA-001): only both rules off make it one.
    expect(effectOf("new-set", "clean.js", "codes")).toBe("none");
    expect(effectOf("new-set,static-data", "clean.js", "codes")).toBe("some");
    expect(effectOf("static-data", "clean.js", "part")).toBe("some");
    expect(effectOf("new-regexp", "clean.js", "re")).toBe("some");
    expect(effectOf("static-data", "clean.js", "re")).toBe("some");
    expect(effectOf("new-set", "clean.js", "keys")).toBe("none");
    expect(effectOf("object-keys", "clean.js", "keys")).toBe("some");
    expect(effectOf("interop-default", "user.js", "_clean")).toBe("some");
    expect(effectOf("interop-default", "user.js", "only")).toBe("some");
    expect(effectOf("interop-default", "user.js", "_wild")).toBe("none");
    expect(effectOf("interop-wildcard", "user.js", "_wild")).toBe("some");
    expect(effectOf("interop-wildcard", "user.js", "_clean")).toBe("none");
    expect(effectOf(PURITY_RULES.join(","), "clean.js", "table")).toBe("some");
  });
});
