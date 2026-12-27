// SPDX-License-Identifier: Apache-2.0
// #2022 rule 7, #2128: compilers' module helpers are known by their graph, never by their name.
import { describe, expect, it } from "vitest";
import { knownHelper, knownHelperSource } from "./helpers.js";
import { liftAtom } from "./lift.js";
import { packGraph } from "./store.js";

const identity = (source: string): string => packGraph(liftAtom(source)).identity;

describe("known helpers (#2022 rule 7)", () => {
  it("Babel's _typeof is known by its graph, however it is laid out", () => {
    // As validator ships it, and as date-fns's bundles lay it out on one line.
    const spaced =
      'function _typeof(o) { "@babel/helpers - typeof"; return _typeof = "function" == typeof Symbol && "symbol" == typeof Symbol.iterator ? function (o) { return typeof o; } : function (o) { return o && "function" == typeof Symbol && o.constructor === Symbol && o !== Symbol.prototype ? "symbol" : typeof o; }, _typeof(o); }';
    const packed =
      'function _typeof(o) {"@babel/helpers - typeof";return _typeof = "function" == typeof Symbol && "symbol" == typeof Symbol.iterator ? function (o) {return typeof o;} : function (o) {return o && "function" == typeof Symbol && o.constructor === Symbol && o !== Symbol.prototype ? "symbol" : typeof o;}, _typeof(o);}';
    for (const source of [spaced, packed]) {
      const helper = knownHelper(identity(source));
      expect(helper?.name).toBe("_typeof");
      expect(helper?.writes).toEqual([]);
      expect(helper?.run(Symbol.iterator)).toBe("symbol");
      expect(helper?.run(null)).toBe("object");
    }
  });

  it("_interopRequireDefault is known, and runs as Babel's", () => {
    const helper = knownHelper(
      identity(
        "function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }",
      ),
    );
    expect(helper?.name).toBe("_interopRequireDefault");
    const esm = { __esModule: true, default: 1 };
    expect(helper?.run(esm)).toBe(esm);
    expect(helper?.run(5)).toEqual({ default: 5 });
    expect(helper?.run(null)).toEqual({ default: null });
  });

  it("a helper's name is not enough: another body under the same name is not known", () => {
    expect(
      knownHelper(
        identity("function _typeof(o) { return typeof o === 'symbol' ? 'x' : typeof o; }"),
      ),
    ).toBeUndefined();
    expect(
      knownHelper(
        identity("function _interopRequireDefault(e) { e.seen = true; return { default: e }; }"),
      ),
    ).toBeUndefined();
  });

  it("the same graph under another name is the helper: names are not identity", () => {
    expect(
      knownHelper(
        identity("function interop(m) { return m && m.__esModule ? m : { default: m }; }"),
      )?.name,
    ).toBe("_interopRequireDefault");
  });

  it("_interopRequireWildcard is known by its graph and its source, and runs as Babel's", () => {
    const source =
      'function _interopRequireWildcard(e, t) { if ("function" == typeof WeakMap) var r = new WeakMap(), n = new WeakMap(); return (_interopRequireWildcard = function _interopRequireWildcard(e, t) { if (!t && e && e.__esModule) return e; var o, i, f = { __proto__: null, default: e }; if (null === e || "object" != _typeof(e) && "function" != typeof e) return f; if (o = t ? n : r) { if (o.has(e)) return o.get(e); o.set(e, f); } for (var _t in e) "default" !== _t && {}.hasOwnProperty.call(e, _t) && ((i = (o = Object.defineProperty) && Object.getOwnPropertyDescriptor(e, _t)) && (i.get || i.set) ? o(f, _t, i) : f[_t] = e[_t]); return f; })(e, t); }';
    for (const helper of [knownHelper(identity(source)), knownHelperSource(source)]) {
      expect(helper?.name).toBe("_interopRequireWildcard");
      // Not an interop helper on its own: only where the module's `_typeof` is Babel's
      // (DEC-SHAVE-INTEROP-WILDCARD-001).
      expect(helper?.interop).toBeUndefined();
      expect(helper?.interopNeeds).toEqual(["_typeof"]);
      const esm = { __esModule: true, a: 1 };
      expect(helper?.run(esm)).toBe(esm);
      const cjs = { a: 1, b: 2 };
      const wrapped = helper?.run(cjs) as Record<string, unknown>;
      expect(wrapped.default).toBe(cjs);
      expect([wrapped.a, wrapped.b]).toEqual([1, 2]);
      expect(Object.getPrototypeOf(wrapped)).toBeNull();
    }
    // Another body is not it, whatever its name.
    expect(knownHelperSource("function _interopRequireWildcard(e) { return e; }")).toBeUndefined();
    // _typeof is no interop helper.
    expect(
      knownHelperSource(
        'function _typeof(o) { "@babel/helpers - typeof"; return _typeof = "function" == typeof Symbol && "symbol" == typeof Symbol.iterator ? function (o) { return typeof o; } : function (o) { return o && "function" == typeof Symbol && o.constructor === Symbol && o !== Symbol.prototype ? "symbol" : typeof o; }, _typeof(o); }',
      )?.interop,
    ).toBeUndefined();
  });
});
