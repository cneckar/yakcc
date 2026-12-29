// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  adapt,
  asPostcondition,
  call,
  callEach,
  callMany,
  loadFunction,
  unreadExamples,
  unreadValue,
} from "./behavior.js";

describe("a candidate that returns a promise (B22 stage 2, #2023)", () => {
  it("is the failure async, and its rejection does not reach the host", async () => {
    let unhandled = 0;
    const count = () => {
      unhandled++;
    };
    process.on("unhandledRejection", count);
    try {
      const f = loadFunction("async function f(n) { return crypto.getRandomValues(n); }", "f");
      expect(call(f, [3])).toEqual({ ok: false, error: "async" });
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toBe(0);
    } finally {
      process.off("unhandledRejection", count);
    }
  });

  it("is the failure async through an adapter that runs it per element (B22 stage 1 rerun)", async () => {
    let unhandled = 0;
    const count = () => {
      unhandled++;
    };
    process.on("unhandledRejection", count);
    try {
      // As bcryptjs' compare: a promise whose executor throws.
      const f = loadFunction(
        "function f(s) { return new Promise(function () { throw new TypeError('x'); }); }",
        "f",
      );
      for (const each of ["filter", "map"] as const)
        expect(call(adapt(f, { each }), [["a", "b"]])).toEqual({ ok: false, error: "async" });
      expect(call(adapt(f, {}), ["a"])).toEqual({ ok: false, error: "async" });
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toBe(0);
    } finally {
      process.off("unhandledRejection", count);
    }
  });

  it("still returns a synchronous result", () => {
    const f = loadFunction("function g(n) { return n + 1; }", "g");
    expect(call(f, [2]).ok).toBe(true);
  });
});

describe("code that defines the require it calls (#2022)", () => {
  // An emitted closure: its CommonJS module calls the closure's own require over its table.
  const closure = [
    "function __yk_require(table) { return (s) => table[s]().exports; }",
    "const require = __yk_require({ './k': () => ({ exports: { k: 3 } }) });",
    "function f(x) { return x * require('./k').k; }",
  ].join("\n");

  it("loads with ownRequire, and runs", () => {
    const f = loadFunction(closure, "f", { ownRequire: true });
    expect(call(f, [2])).toMatchObject({ ok: true, key: JSON.stringify(6) });
  });

  it("is refused without it, and a require of a module outside it always is", () => {
    expect(() => loadFunction(closure, "f")).toThrow(/no imports/);
    expect(() =>
      loadFunction("function g() { return require('fs'); }", "g", { ownRequire: true }),
    ).toThrow(/no imports/);
  });
});

describe("asPostcondition (held-out set 2, 12-25)", () => {
  it("keeps a function expression as it is", () => {
    expect(asPostcondition("(out) => out > 0")).toBe("(out) => out > 0");
  });
  it("wraps a bare expression over out and args", () => {
    expect(asPostcondition("out.length === args[0].length")).toBe(
      "(out, ...args) => (out.length === args[0].length)",
    );
  });
  it("refuses statements and what does not parse", () => {
    expect(asPostcondition("out > 0; out < 9")).toBeUndefined();
    expect(asPostcondition("return out")).toBeUndefined();
  });
});

describe("callMany: several calls in one sandboxed run (#2347)", () => {
  it("gives what one call at a time gives, in order", () => {
    const src = "function g(n) { if (n < 0) throw new RangeError('neg'); return n * 2; }";
    const lists = [[1], [-1], [3], [0]];
    expect(callMany(loadFunction(src, "g"), lists)).toEqual(
      lists.map((args) => call(loadFunction(src, "g"), args)),
    );
  });

  it("times out on the example that loops, not on the others", () => {
    const f = loadFunction("function h(n) { while (n === 7) {} return n + 1; }", "h");
    const runs = callMany(f, [[1], [7], [2]]);
    expect(runs[0]?.ok).toBe(true);
    expect(runs[1]).toEqual({ ok: false, error: "timeout" });
    expect(runs[2]?.ok).toBe(true);
  });
});

describe("callEach: a candidate's adapter trials in one sandboxed run (#2347)", () => {
  it("gives each trial what callMany gives it, and runs a looping trial apart", () => {
    const f = loadFunction("function g(s) { return String(s).toUpperCase(); }", "g");
    const g = loadFunction("function g(s) { while (s === 'x') {} return s; }", "g");
    const trials = [f, adapt(f, { swap: true }), adapt(f, { out: "string" })];
    const lists = [["ab"], ["c"]];
    expect(callEach(trials, lists)).toEqual(trials.map((t) => callMany(t, lists)));
    const looping = [g, adapt(g, { swap: true })];
    const rows = callEach(looping, [["a"], ["x"]]);
    expect(rows.map((r) => r.map((x) => x.ok))).toEqual([
      [true, false],
      [true, false],
    ]);
  });
});

describe("example values the runner cannot read (#2347, the steward 12-29 18:45)", () => {
  it("refuses the byte forms set 5's sha1-digest sessions invented, naming $bytes", () => {
    for (const v of [
      { $type: "Uint8Array", "0": 97, "1": 98 },
      { $type: "Uint8Array", bytes: [97, 98] },
      { $type: "Uint8Array", data: [97, 98] },
      { $type: "Buffer", data: [97] },
    ]) {
      const why = unreadValue(v, "examples[0].args[0]");
      expect(why).toMatch(/^examples\[0\]\.args\[0\] is \{/);
      expect(why).toMatch(/bytes are written as \{ "\$bytes": \[\.\.\.\] \}/);
      expect(why).toMatch(/this is not a form the runner reads/);
    }
  });

  it("reads its own tagged forms as written", () => {
    for (const v of [
      { $bytes: [0, 97, 255] },
      { $bytes: [] },
      { $bigint: "-123" },
      { $date: "2024-01-31T00:00:00.000Z" },
      { $map: [["a", 1]] },
      { $set: [1, 2] },
      { $type: "undefined" },
      { $type: "NaN" },
      { $type: "Infinity" },
      { $type: "-Infinity" },
    ])
      expect(unreadValue(v, "x")).toBeNull();
  });

  it("refuses its own tags in a shape it cannot decode", () => {
    expect(unreadValue({ $bytes: [256] }, "x")).toMatch(/integers from 0 to 255/);
    expect(unreadValue({ $bytes: "abc" }, "x")).toMatch(/integers from 0 to 255/);
    expect(unreadValue({ $bigint: 12 }, "x")).toMatch(/string of digits/);
    expect(unreadValue({ $type: "NaN", extra: 1 }, "x")).toMatch(/beside other keys/);
    expect(unreadValue({ $map: [1] }, "x")).toMatch(/\[key, value\] pairs/);
  });

  it("runs other `$` keys and plain objects as the JSON they are", () => {
    expect(unreadValue({ $gt: 5 }, "x")).toBeNull();
    expect(unreadValue({ a: { b: [1, { c: "$type" }] } }, "x")).toBeNull();
    expect(unreadValue([1, "two", null, true], "x")).toBeNull();
  });

  it("finds one nested in arrays and objects, and says where", () => {
    expect(unreadValue([1, { a: [{ $type: "Int32Array" }] }], "examples[2].args")).toMatch(
      /^examples\[2\]\.args\[1\]\.a\[0\] is /,
    );
  });

  it("lets an expected result name what the runner writes for an output", () => {
    expect(unreadValue({ $type: "function" }, "r", true)).toBeNull();
    expect(unreadValue({ $type: "function" }, "a")).toMatch(/not a form the runner reads/);
  });

  it("checks each example's args and returns, and passes examples it reads", () => {
    expect(
      unreadExamples([
        { args: [{ $bytes: [1] }], returns: { $bytes: [1] } },
        { args: [1], returns: { $type: "Uint8Array", "0": 1 } },
      ]),
    ).toMatch(/^examples\[1\]\.returns is /);
    expect(unreadExamples([{ args: ["abc"], returns: 3 }])).toBeNull();
    expect(unreadExamples(undefined)).toBeNull();
    expect(unreadExamples([{ args: [{ $type: "Map" }] }], "heldOut")).toMatch(/^heldOut\[0\]/);
  });
});
