// SPDX-License-Identifier: Apache-2.0
// #2022 rule 7, #2128: compilers' module helpers are known by their graph, never by their name.
import { describe, expect, it } from "vitest";
import { knownHelper } from "./helpers.js";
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
});
