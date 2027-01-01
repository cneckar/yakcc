// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  adapt,
  asPostcondition,
  bundleStored,
  call,
  callEach,
  callMany,
  loadFunction,
  loadStored,
  matchesReturns,
  undefinedWrittenAsNull,
  unreadExamples,
  unreadValue,
  valueKey,
  valueTagged,
} from "./behavior.js";
import type { BehaviorIndex } from "./behavior.js";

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

describe("the sandbox's deterministic web globals (the steward, #1667 12-29 20:25)", () => {
  const inSandbox = <T>(body: string, args: unknown[] = []): T => {
    const f = loadFunction(`function f(a, b) { ${body} }`, "f");
    return (f.fn as (...a: unknown[]) => T)(...args);
  };
  const rnd = (n: number, max: number, seed: number): number[] => {
    let x = seed;
    return Array.from({ length: n }, () => {
      x = (x * 1103515245 + 12345) & 0x7fffffff;
      return x % max;
    });
  };

  it("offers TextEncoder, TextDecoder, atob and btoa, and nothing of the host", () => {
    expect(
      inSandbox<string>(
        "return [typeof TextEncoder, typeof TextDecoder, typeof atob, typeof btoa, typeof process, typeof require, typeof URL, typeof setTimeout].join()",
      ),
    ).toBe("function,function,function,function,undefined,undefined,undefined,undefined");
    // Written in the sandbox's realm: its Function reaches no host global.
    expect(inSandbox<string>('return TextEncoder.constructor("return typeof process")()')).toBe(
      "undefined",
    );
  });

  it("encodes as Node's TextEncoder does, lone surrogates and encodeInto included", () => {
    const strings = ["", "abc", "Grüße", "€𝄞", "\ud800", "a\udc00b", "\ud83d\ude00x"];
    for (let k = 0; k < 300; k++)
      strings.push(String.fromCharCode(...rnd(1 + (k % 15), k % 3 ? 0x800 : 0x10000, k + 1)));
    const te = new TextEncoder();
    for (const s of strings) {
      expect(inSandbox<number[]>("return Array.from(new TextEncoder().encode(a))", [s])).toEqual(
        Array.from(te.encode(s)),
      );
      for (const len of [0, 1, 3, 5]) {
        const d = new Uint8Array(len);
        const r = te.encodeInto(s, d);
        expect(
          inSandbox<unknown>(
            "const d = new Uint8Array(b); const r = new TextEncoder().encodeInto(a, d); return [r.read, r.written, Array.from(d)]",
            [s, len],
          ),
        ).toEqual([r.read, r.written, Array.from(d)]);
      }
    }
  });

  it("decodes UTF-8 as Node's TextDecoder does, ill-formed bytes, fatal and the BOM included", () => {
    const cases = [
      [0xef, 0xbb, 0xbf, 97],
      [0xed, 0xa0, 0x80],
      [0xf4, 0x90, 0x80, 0x80],
      [0xc0, 0xaf],
    ];
    for (let k = 0; k < 600; k++) cases.push(rnd(1 + (k % 10), 256, k + 7));
    for (const bytes of cases) {
      const b = Uint8Array.from(bytes);
      for (const ignoreBOM of [false, true])
        expect(
          inSandbox<string>(
            "return new TextDecoder('utf-8', { ignoreBOM: b }).decode(new Uint8Array(a))",
            [bytes, ignoreBOM],
          ),
        ).toBe(new TextDecoder("utf-8", { ignoreBOM }).decode(b));
      let want: string;
      try {
        want = new TextDecoder("utf-8", { fatal: true }).decode(b);
      } catch {
        want = "throws";
      }
      expect(
        inSandbox<string>(
          "try { return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(a)); } catch { return 'throws'; }",
          [bytes],
        ),
      ).toBe(want);
    }
  });

  it("does base64 as Node's atob and btoa do, and refuses what they refuse", () => {
    for (let k = 0; k < 300; k++) {
      const s = String.fromCharCode(...rnd(k % 9, 256, k + 3));
      expect(inSandbox<string>("return btoa(a)", [s])).toBe(btoa(s));
      expect(inSandbox<string>("return atob(a)", [btoa(s)])).toBe(s);
    }
    for (const s of ["YQ", " Y Q = = ", "Y", "YQ===", "!!", "YWJj\n", "=YQ"]) {
      let want: string;
      try {
        want = atob(s);
      } catch {
        want = "throws";
      }
      expect(inSandbox<string>("try { return atob(a); } catch { return 'throws'; }", [s])).toBe(
        want,
      );
    }
    expect(inSandbox<string>("try { return btoa(a); } catch (e) { return e.name; }", ["€"])).toBe(
      "InvalidCharacterError",
    );
  });
});

describe("a key the example leaves out matches one the result holds as undefined (#1667, the steward 12-30 19:26)", () => {
  // set 6's patch-reverse: the module sets oldMode, newMode, isCreate and isDelete, often to
  // undefined; sessions write the example as JSON, which drops those keys or writes null.
  const reverse = loadFunction(
    "function reverse(p) { return { oldFileName: p.newFileName, newFileName: p.oldFileName, oldMode: p.newMode, newMode: p.oldMode, isCreate: p.isDelete, isDelete: p.isCreate, hunks: p.hunks.map(function (h) { return { oldLines: h.newLines, oldStart: h.newStart }; }) }; }",
    "reverse",
  );
  const arg = {
    oldFileName: "a",
    newFileName: "b",
    hunks: [{ oldStart: 1, oldLines: 2, newStart: 3, newLines: 4 }],
  };
  const run = call(reverse, [arg]);
  const stated = { oldFileName: "b", newFileName: "a", hunks: [{ oldStart: 3, oldLines: 4 }] };

  it("passes when the example leaves the undefined keys out, at any depth", () => {
    expect(run.ok && run.key === valueKey(stated)).toBe(false);
    expect(matchesReturns(run, stated)).toBe(true);
  });

  it("still passes when the example writes them as { $type: undefined }", () => {
    expect(matchesReturns(run, { ...stated, isCreate: { $type: "undefined" } })).toBe(true);
  });

  it("fails when a key the example leaves out holds a value (set 6 seed 8: isGit dropped)", () => {
    const git = call(
      loadFunction("function g(p) { return { name: p, isGit: true, mode: undefined }; }", "g"),
      ["x"],
    );
    expect(matchesReturns(git, { name: "x" })).toBe(false);
    expect(matchesReturns(git, { name: "x", isGit: true })).toBe(true);
  });

  it("fails on a different value, and an example key the result does not have", () => {
    expect(matchesReturns(run, { ...stated, oldFileName: "c" })).toBe(false);
    expect(matchesReturns(run, { ...stated, extra: 1 })).toBe(false);
    expect(matchesReturns(run, { ...stated, isCreate: null })).toBe(false);
  });

  it("applies inside arrays of objects, and only to objects", () => {
    const many = call(
      loadFunction("function m() { return [{ a: 1, b: undefined }, { a: 2 }]; }", "m"),
      [],
    );
    expect(matchesReturns(many, [{ a: 1 }, { a: 2 }])).toBe(true);
    expect(matchesReturns(many, [{ a: 1 }])).toBe(false);
    const arr = call(loadFunction("function u() { return [1, undefined]; }", "u"), []);
    expect(matchesReturns(arr, [1])).toBe(false);
    expect(matchesReturns(arr, [1, null])).toBe(false);
  });

  it("names the keys when null written for undefined is the only difference", () => {
    if (!run.ok || run.value === undefined) throw new Error("no value");
    expect(
      undefinedWrittenAsNull(run.value, valueTagged({ ...stated, isCreate: null, isDelete: null })),
    ).toEqual(["isCreate", "isDelete"]);
    expect(
      undefinedWrittenAsNull(
        run.value,
        valueTagged({ ...stated, isCreate: null, oldFileName: "z" }),
      ),
    ).toBeNull();
    expect(undefinedWrittenAsNull(run.value, valueTagged(stated))).toBeNull();
  });
});

describe("two different values never compare equal (#1667, the steward 12-30 20:25)", () => {
  const key = (expr: string): string => {
    const r = call(loadFunction(`function g() { return ${expr}; }`, "g"), []);
    if (!r.ok) throw new Error(r.error);
    return r.key;
  };
  it.each([
    ["-0", "0"],
    ["new Int16Array([1])", "new Uint8Array([1])"],
    ["new Uint8Array([1]).buffer", "new Uint8Array([9, 9]).buffer"],
    ["new Uint8Array([1]).buffer", "({})"],
    ["new DataView(new Uint8Array([1]).buffer)", "new DataView(new Uint8Array([2]).buffer)"],
    ["new TypeError('a')", "new TypeError('b')"],
    [
      "new (class A { constructor() { this.x = 1; } })()",
      "new (class B { constructor() { this.x = 1; } })()",
    ],
    ["new (class A { constructor() { this.x = 1; } })()", "({ x: 1 })"],
    ["[1, , 3]", "[1, null, 3]"],
  ])("%s differs from %s", (a, b) => {
    expect(key(a)).not.toBe(key(b));
  });
  it("keeps what was already equal equal, and bytes and errors without a message as they were written", () => {
    expect(key("({ a: 1, b: 2 })")).toBe(key("({ b: 2, a: 1 })"));
    expect(key("new Uint8Array([1, 2])")).toBe(valueKey({ $bytes: [1, 2] }));
    expect(key("new TypeError()")).toBe(valueKey({ $error: "TypeError" }));
    expect(key("Object.create(null)")).toBe(key("({})"));
    expect(key("-0")).toBe(valueKey({ $type: "-0" }));
  });
  it("passes -0 in as written", () => {
    const r = call(loadFunction("function g(x) { return Object.is(x, -0); }", "g"), [
      { $type: "-0" },
    ]);
    expect(r.ok && r.key).toBe("true");
  });
  it("refuses by name a form it cannot read as an argument, and a date it cannot read", () => {
    for (const v of [
      { $regexp: "/a/" },
      { $error: "TypeError" },
      { $typed: ["Int16Array", [1]] },
      { $date: "x" },
    ])
      expect(unreadValue(v, "args[0]")).toMatch(/not a form the runner reads/);
    expect(unreadValue({ $regexp: "/a/" }, "returns", true)).toBeNull();
    expect(unreadValue({ $date: "Invalid" }, "returns", true)).toBeNull();
    expect(unreadValue({ $date: "2024-01-31T00:00:00.000Z" }, "args[0]")).toBeNull();
  });
});

describe("a root named as an Object.prototype member (#1667, the steward 12-30 01:25)", () => {
  // A file's export that is not a top-level binding, under a prototype member's name: before,
  // `picked[name]` found the prototype's method and ran it as the candidate.
  const js = 'module.exports = function (v) { return "S:" + v; };\n;module.__picked = {};';
  const index: BehaviorIndex = {
    version: 1,
    entries: [],
    files: { "p@1/toString.js": { js, deps: {} } },
  };

  it("loads the file's own export, not Object.prototype.toString", () => {
    const l = loadStored(index, "p@1/toString.js", "toString");
    expect(l).not.toBeNull();
    expect(call(l as NonNullable<typeof l>, [5])).toMatchObject({ ok: true, key: '"S:5"' });
  });

  it("bundles the file's own export, not the prototype's", () => {
    const code = bundleStored(index, "p@1/toString.js", "toString", "js") as string;
    expect(code).toContain("hasOwnProperty.call(m.__picked");
    const own = new Function(`${code.replace(/^const toString =/m, "return")}`)();
    expect(own(5)).toBe("S:5");
  });

  it("reads no prototype member as a root's bigint flags", () => {
    const js2 = "function valueOf(x) { return x + 1; }\n;module.__picked = {valueOf};";
    const l = loadStored(
      { version: 1, entries: [], files: { "q@1/v.js": { js: js2, deps: {}, bigints: {} } } },
      "q@1/v.js",
      "valueOf",
    );
    expect(l?.bigints).toBeUndefined();
  });
});

describe("a key the example leaves out matches one the result holds as a function (#1667 01-01, set 7's parse-text-patch-hunks)", () => {
  // diff-match-patch-es's patchFromText sets toString on each hunk it returns; JSON cannot write a
  // function, so a session's example leaves the key out.
  const hunks = loadFunction(
    "function h(s) { var p = { diffs: [[0, s]], start1: 0, length1: 1 }; p.toString = function () { return s; }; return [p]; }",
    "h",
  );
  const run = call(hunks, ["a"]);
  const stated = [{ diffs: [[0, "a"]], start1: 0, length1: 1 }];

  it("passes when the example leaves the function-valued key out, inside an array", () => {
    expect(run.ok && run.key === valueKey(stated)).toBe(false);
    expect(matchesReturns(run, stated)).toBe(true);
  });

  it("still fails on a different value beside the function", () => {
    expect(matchesReturns(run, [{ ...stated[0], start1: 1 }])).toBe(false);
    expect(matchesReturns(run, [{ ...stated[0], extra: 1 }])).toBe(false);
  });

  it("fails when the example names the key with a value", () => {
    expect(matchesReturns(run, [{ ...stated[0], toString: "a" }])).toBe(false);
  });

  it("does not touch a function that is the result or an array element", () => {
    const fn = call(loadFunction("function f() { return function () {}; }", "f"), []);
    expect(matchesReturns(fn, {})).toBe(false);
    const arr = call(loadFunction("function g() { return [1, function () {}]; }", "g"), []);
    expect(matchesReturns(arr, [1])).toBe(false);
  });
});
