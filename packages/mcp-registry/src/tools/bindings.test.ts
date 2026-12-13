// SPDX-License-Identifier: Apache-2.0
// Fixed arguments a root's own source names (#2022 step 3).
import { describe, expect, it } from "vitest";
import { loadFunction } from "../behavior.js";
import { bindingCall, bindingsFromSource } from "./bindings.js";
import { searchBindings } from "./modules.js";

const values = async (source: string, name: string, position: number, limit?: number) =>
  (await bindingsFromSource(source, name, position, limit)).map((b) => b.value);

describe("bindingsFromSource (#2022 step 3)", () => {
  it("reads a table's keys, numbers as numbers, for the parameter's index or `in`", async () => {
    const src = `var uuid = { 1: /a/, 4: /b/, all: /c/ };
      function isUUID(str, version) {
        if (version === undefined || version === null) version = 'all';
        return version in uuid ? uuid[version].test(str) : false;
      }`;
    expect(await values(src, "isUUID", 1)).toEqual([1, 4, "all"]);
  });

  it("follows Babel's defaulted parameter through arguments[i]", async () => {
    const src = `var taxIdFormat = { 'bg-BG': /x/, 'cs-CZ': /y/ };
      function isTaxID(str) {
        var locale = arguments.length > 1 && arguments[1] !== undefined ? arguments[1] : 'en-US';
        if (locale in taxIdFormat) return taxIdFormat[locale].test(str);
        throw new Error('Invalid locale');
      }`;
    expect(await values(src, "isTaxID", 1)).toEqual(["bg-BG", "cs-CZ"]);
  });

  it("reads a field's comparisons through a local, and a field read as a condition", async () => {
    const src = `function formatISO(date, options) {
        const format = options?.format ?? "extended";
        const representation = options?.representation ?? "complete";
        if (representation !== "time") {}
        return format === "basic" ? "b" : "e";
      }
      function isNumeric(str, options) {
        if (options && options.no_symbols) return /^[0-9]+$/.test(str);
        return /^[+-]?[0-9]+$/.test(str);
      }`;
    expect(await values(src, "formatISO", 1)).toEqual([
      { representation: "time" },
      { format: "basic" },
    ]);
    expect(await values(src, "isNumeric", 1)).toEqual([{ no_symbols: true }]);
  });

  it("flips each boolean of a defaults object the parameter is merged with", async () => {
    const src = `var defaults = { require_tld: true, protocols: ['http'], allow_ip: false };
      function isURL(url, options) { options = merge(options, defaults); return !!options; }`;
    expect(await values(src, "isURL", 1)).toEqual([{ require_tld: false }, { allow_ip: true }]);
  });

  it("never reads the examples' own parameters, and keeps to the limit", async () => {
    const src = `var t = { a: 1, b: 2, c: 3 };
      function f(s, mode) { if (s === "x") return 0; return t[mode]; }`;
    expect(await values(src, "f", 1)).toEqual(["a", "b", "c"]);
    expect(await values(src, "f", 1, 2)).toEqual(["a", "b"]);
    // The parameter past the examples' arguments only; none here.
    expect(await values(src, "f", 2)).toEqual([]);
    expect(await values(src, "missing", 1)).toEqual([]);
  });

  it("writes the call with the fixed value in place", () => {
    expect(bindingCall("isUUID", 1, { position: 1, value: 4, from: "table" })).toBe("isUUID(x, 4)");
  });
});

describe("searchBindings (#2022 step 3)", () => {
  const src = `var kinds = { strict: 1, loose: 2 };
    function isDigits(s, mode) {
      if (mode === "strict") return /^[0-9]+$/.test(s);
      return /^[+-]?[0-9.]+$/.test(s);
    }`;
  const examples = [
    { args: ["9081"], returns: true },
    { args: ["+9"], returns: false },
  ];
  const candidate = {
    id: "p/f.js#isDigits",
    name: "isDigits",
    loaded: loadFunction(src, "isDigits"),
    source: src,
  };

  it("finds the value that reproduces every example, from the source alone", async () => {
    const r = await searchBindings([candidate], examples);
    expect(r.tried).toEqual([{ id: "p/f.js#isDigits", bindings: 1 }]);
    expect(r.passing.map((p) => [p.binding.value, p.call])).toEqual([
      ["strict", 'isDigits(x, "strict")'],
    ]);
  });

  it("keeps only what the held-out examples confirm", async () => {
    const ok = await searchBindings([candidate], examples, [], [{ args: ["1.0"], returns: false }]);
    expect(ok.passing[0]?.heldOut).toEqual({ passed: 1, total: 1 });
    const no = await searchBindings([candidate], examples, [], [{ args: ["1"], returns: false }]);
    expect(no.passing).toEqual([]);
  });

  it("tries no more roots than asked, and nothing when the examples' arities differ", async () => {
    const r = await searchBindings([candidate, { ...candidate, id: "b" }], examples, [], [], 1);
    expect(r.tried.map((t) => t.id)).toEqual(["p/f.js#isDigits"]);
    const mixed = await searchBindings(
      [candidate],
      [...examples, { args: ["1", 2], returns: true }],
    );
    expect(mixed.tried).toEqual([]);
  });
});
