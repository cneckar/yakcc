// SPDX-License-Identifier: Apache-2.0
// #1366's acceptance for V8's Torque and CSA built-ins (DEC-DUC-V8-BUILTIN-GRAPHS-001): V8's own
// Array.prototype.lastIndexOf (Torque) and Array.prototype.indexOf (CSA), raised from the graphs
// V8's compiler builds and written as C++ by raise-turbofan.ts, run inside Node on Node's own heap
// (its arrays, strings and numbers, its roots and its runtime functions), equal Node's on generated
// arrays, search values and start indices.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { type TfGraph, turbofanToCpp } from "./raise-turbofan.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
// The graphs are V8 12.4.254.21's, as Node 22 builds it: no pointer compression, no sandbox.
const config = (process.config as { variables?: Record<string, unknown> }).variables ?? {};
const sameV8 =
  process.versions.v8.startsWith("12.4.254.21") &&
  config.v8_enable_pointer_compression === 0 &&
  config.v8_enable_sandbox === 0 &&
  process.platform === "linux" &&
  process.arch === "x64";

const VENDOR = fileURLToPath(new URL("../vendor/", import.meta.url));
const GRAPHS = join(VENDOR, "v8/torque/graphs");
const ADDON = fileURLToPath(new URL("./__fixtures__/turbofan-node-addon.cc", import.meta.url));

/** C functions V8's code calls directly, by external reference: Node's exported symbol for each. */
const V8_C_FUNCTIONS: Readonly<Record<string, string>> = {
  search_string_raw_one_one: "_ZN2v88internal15SearchStringRawIKhS2_EElPNS0_7IsolateEPKT_iPKT0_ii",
  search_string_raw_one_two: "_ZN2v88internal15SearchStringRawIKhKtEElPNS0_7IsolateEPKT_iPKT0_ii",
  search_string_raw_two_one: "_ZN2v88internal15SearchStringRawIKtKhEElPNS0_7IsolateEPKT_iPKT0_ii",
  search_string_raw_two_two: "_ZN2v88internal15SearchStringRawIKtS2_EElPNS0_7IsolateEPKT_iPKT0_ii",
  jsarray_array_join_concat_to_sequential_string:
    "_ZN2v88internal7JSArray33ArrayJoinConcatToSequentialStringEPNS0_7IsolateEmlmm",
  smi_lexicographic_compare_function:
    "_ZN2v88internal3Smi20LexicographicCompareEPNS0_7IsolateENS0_6TaggedIS1_EES5_",
  orderedhashmap_gethash_raw: "_ZN2v88internal14OrderedHashMap7GetHashEPNS0_7IsolateEm",
};

/** The leaves the raised built-ins name, over Node's own isolate (see the addon's comment). */
function leaves(r: ReturnType<typeof turbofanToCpp>): string {
  const proto = (fn: string): string => {
    const m = new RegExp(`^extern "C" uint64_t ${fn}\\(([^)]*)\\);$`, "m").exec(r.source);
    if (m === null) throw new Error(`no prototype for ${fn}`);
    return (m[1] as string)
      .split(",")
      .map((p) => p.trim().split(" ")[0])
      .join(", ");
  };
  const lines = [
    ...r.roots.map((x) => `extern "C" uint64_t yk_v8_root_${x} = 0;`),
    `static const char* const ROOT_NAMES[] = {${r.roots.map((x) => JSON.stringify(x)).join(", ")}};`,
    `static uint64_t* const ROOT_SLOTS[] = {${r.roots.map((x) => `&yk_v8_root_${x}`).join(", ")}};`,
    ...r.externals.map((x) => `extern "C" uint64_t yk_v8_ext_${x} = 0;`),
    `static const struct { uint64_t* slot; const char* name; } EXTERNALS[] = {${r.externals
      .map((x) => `{&yk_v8_ext_${x}, ${JSON.stringify(x)}}`)
      .join(", ")}, {nullptr, nullptr}};`,
    ...r.heap.map((x) => `extern "C" uint64_t yk_v8_heap_${x} = 0;`),
    // Each is an internalized string (V8 prints `<String[n]: #text>`): the same object as the one
    // Node interns from its text.
    `static const struct { uint64_t* slot; const char* text; } HEAP_STRINGS[] = {${r.heap
      .map((x) => {
        const m = /^<String\[(\d+)\]: #([\s\S]*)>$/.exec(r.heapLabels[x] as string);
        if (m === null) throw new Error(`a heap constant that is not a string: ${r.heapLabels[x]}`);
        return `{&yk_v8_heap_${x}, ${JSON.stringify(m[2])}}`;
      })
      .join(", ")}, {nullptr, nullptr}};`,
    ...r.runtime.map((f) => {
      const symbol = `_ZN2v88internal${`Runtime_${f}`.length}Runtime_${f}EiPmPNS0_7IsolateE`;
      return `namespace v8 { namespace internal { uint64_t Runtime_${f}(int n, uint64_t* a, void* i) { static auto fn = (uint64_t (*)(int, uint64_t*, void*))sym("${symbol}"); return fn(n, a, i); } } }`;
    }),
    ...r.calls.map((c) =>
      // V8's JavaScript call, through Node's (see js_call).
      /^Call_ReceiverIs(Any|NotNullOrUndefined|NullOrUndefined)$/.test(c)
        ? `extern "C" uint64_t V8B_${c}(uint64_t fp, uint64_t function, uint64_t argc, uint64_t context) { return js_call(fp, function, argc, context); }`
        : c === "Construct"
          ? `extern "C" uint64_t V8B_Construct(uint64_t fp, uint64_t target, uint64_t new_target, uint64_t argc, uint64_t context) { return js_construct(fp, target, new_target, argc, context); }`
          : `extern "C" uint64_t V8B_${c}(${proto(`V8B_${c}`)}) { uncovered("built-in ${c}"); }`,
    ),
    ...r.cfunctions.map((c) => {
      const libc = /^libc_(memset|memcpy|memmove|memchr)$/.exec(c)?.[1];
      const ps = proto(`yk_v8_cfn_${c}`);
      if (libc !== undefined)
        return `extern "C" uint64_t yk_v8_cfn_${c}(uint64_t a, uint64_t b, uint64_t n) { return (uint64_t)${libc}((void*)a, ${libc === "memset" || libc === "memchr" ? "(int)b" : "(void*)b"}, (size_t)n); }`;
      // V8's own C++ that its code calls directly (lane:c raises it), Node's exported copy here.
      const v8 = V8_C_FUNCTIONS[c];
      if (v8 !== undefined) {
        const k = ps.split(",").length;
        const as = Array.from({ length: k }, (_, i) => `uint64_t a${i}`).join(", ");
        const args = Array.from({ length: k }, (_, i) => `a${i}`).join(", ");
        return `extern "C" uint64_t yk_v8_cfn_${c}(${as}) { static auto fn = (uint64_t (*)(${ps}))sym("${v8}"); return fn(${args}); }`;
      }
      return `extern "C" uint64_t yk_v8_cfn_${c}(${ps}) { uncovered("C function ${c}"); }`;
    }),
  ];
  return `${lines.join("\n")}\n`;
}

// A full collection before each call, so none is due while the C code holds raw pointers.
setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

const scratch = mkdtempSync(join(tmpdir(), "yakcc-turbofan-node-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe.skipIf(!hasClang || !sameV8)("V8's built-ins, raised, run on Node's own heap", () => {
  let call: (name: string, target: unknown, receiver: unknown, ...args: unknown[]) => unknown;

  it("builds the raised built-ins as an addon over Node's isolate", () => {
    const graphs = readdirSync(GRAPHS)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .map((f) => JSON.parse(readFileSync(join(GRAPHS, f), "utf8")) as TfGraph);
    const r = turbofanToCpp(graphs);
    writeFileSync(join(scratch, "builtins.cc"), r.source);
    writeFileSync(join(scratch, "leaves.inc"), leaves(r));
    // The dispatch leaves the set names (a call through a computed target), over dispatch().
    const dispatch = [...r.source.matchAll(/^extern "C" uint64_t yk_v8_call_code_(\d+)\(/gm)].map(
      (m) => Number(m[1]),
    );
    writeFileSync(
      join(scratch, "dispatch.inc"),
      dispatch
        .map((n) => {
          const ps = Array.from({ length: n }, (_, i) => `uint64_t a${i}`);
          return `extern "C" uint64_t yk_v8_call_code_${n}(uint64_t target, uint64_t fp${ps.map((p) => `, ${p}`).join("")}) { uint64_t a[] = {${Array.from({ length: n }, (_, i) => `a${i}`).join(", ") || "0"}}; return dispatch(target, fp, a, ${n}); }`;
        })
        .join("\n"),
    );
    writeFileSync(
      join(scratch, "table.inc"),
      `static const Entry BUILTINS[] = {\n${graphs.map((g) => `  {"${g.builtin}", ${g.params}, (void*)V8B_${g.builtin}},`).join("\n")}\n};\n`,
    );
    copyFileSync(ADDON, join(scratch, "addon.cc"));
    const out = join(scratch, "addon.node");
    execFileSync("clang++", [
      "-std=c++20",
      "-O1",
      "-w",
      "-shared",
      "-fPIC",
      `-I${join(VENDOR, "node/src")}`,
      `-I${join(VENDOR, "v8/include")}`,
      "-DNAPI_VERSION=8",
      "-o",
      out,
      join(scratch, "addon.cc"),
    ]);
    call = (createRequire(import.meta.url)(out) as { call: typeof call }).call;
  }, 120_000);

  /** Elements: Smis, doubles (NaN and -0 among them), strings, holes, objects, undefined, null. */
  const element = fc.oneof(
    fc.integer({ min: -5, max: 5 }),
    fc.constantFrom(0.5, -0, Number.NaN, 2 ** 40, 1e300),
    fc.constantFrom("a", "b", "ab", ""),
    fc.constantFrom(undefined, null, true),
  );
  const array = fc.oneof(
    fc.array(fc.integer({ min: -5, max: 5 }), { maxLength: 12 }),
    fc.array(fc.double({ noDefaultInfinity: true }), { maxLength: 8 }),
    fc.array(element, { maxLength: 12 }),
    // Holey arrays.
    fc
      .array(element, { maxLength: 8 })
      .map((xs) => {
        // Index 1 a hole, and two more at the end.
        const a: unknown[] = new Array(xs.length + 2);
        xs.forEach((x, k) => {
          if (k !== 1) a[k] = x;
        });
        return a;
      }),
  );
  const index = fc.oneof(
    fc.integer({ min: -15, max: 15 }),
    fc.constantFrom(Number.NaN, 2.7, -0.5, 2 ** 40, Number.NEGATIVE_INFINITY, "1", "x", undefined),
  );
  const number = fc.oneof(
    fc.integer({ min: -(2 ** 31), max: 2 ** 31 - 1 }),
    fc.double(),
    fc.constantFrom(0, -0, 0.5, -0.5, 2.5, -2.5, 2 ** 53, Number.NaN, Number.POSITIVE_INFINITY),
  );
  const text = fc.oneof(
    fc.string({ maxLength: 10 }),
    fc.constantFrom("", "a", "abcabc", "  pad  ", "\u00e9t\u00e9", "😀x", "\t\n x \u00a0"),
  );
  const short = fc.oneof(fc.string({ maxLength: 3 }), fc.constantFrom("", "a", "bc", "😀"));
  const count = fc.oneof(fc.integer({ min: 0, max: 5 }), fc.constantFrom(0.5, "2", undefined));
  const radix = fc.constantFrom(undefined, 2, 8, 10, 16, 36, 0, 1, 37);
  const numeric = fc.oneof(
    text,
    fc.constantFrom("12", " -3.5e2 ", "0x1F", "  42abc", "Infinity", "-0", "1e1000", ".5"),
  );

  /**
   * Two results are the same: Object.is; element by element for arrays (holes as holes); entry by
   * entry for maps and sets.
   */
  const same = (a: unknown, b: unknown): boolean => {
    if (Array.isArray(a) && Array.isArray(b))
      return (
        a.length === b.length &&
        a.every((x, i) => i in b === i in a && same(x, (b as unknown[])[i]))
      );
    if ((a instanceof Map && b instanceof Map) || (a instanceof Set && b instanceof Set))
      return same([...a], [...b]);
    // Plain objects: own entries, in order.
    if (
      typeof a === "object" &&
      a !== null &&
      typeof b === "object" &&
      b !== null &&
      Object.getPrototypeOf(a) === Object.prototype &&
      Object.getPrototypeOf(b) === Object.prototype
    )
      return same(Object.entries(a), Object.entries(b));
    return Object.is(a, b);
  };

  /** A receiver a method changes: made afresh for Node's call and for the raised one. */
  class Fresh {
    constructor(readonly make: () => unknown) {}
    toString(): string {
      return String(this.make());
    }
  }
  const fresh = <T>(a: fc.Arbitrary<T>, make: (x: T) => unknown): fc.Arbitrary<Fresh> =>
    a.map((x) => new Fresh(() => make(x)));

  // Callbacks: plain functions, so the raised built-ins call back into JavaScript through Node's
  // own call (js_call in the addon).
  const mapper = fc.constantFrom(
    (x: unknown) => x,
    (x: unknown) => (typeof x === "number" ? x * 2 : x),
    (_: unknown, i: number) => i,
    (x: unknown) => String(x),
    (_x: unknown, _i: number, a: unknown[]) => a.length,
  );
  const predicate = fc.constantFrom(
    (x: unknown) => typeof x === "number" && x > 0,
    (x: unknown) => typeof x === "string",
    (_: unknown, i: number) => i % 2 === 0,
    () => false,
    () => true,
  );
  const reducer = fc.constantFrom(
    (a: unknown, x: unknown) =>
      typeof a === "number" && typeof x === "number" ? a + x : String(a) + String(x),
    (_a: unknown, _x: unknown, i: number) => i,
  );
  const comparator = fc.constantFrom(
    undefined,
    (a: number, b: number) => a - b,
    (a: number, b: number) => b - a,
    (a: unknown, b: unknown) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0),
  );
  const entries = fc.array(fc.tuple(element, element), { maxLength: 8 });
  /** Packed arrays (no holes) of Smis or of strings: the fast paths of push, pop, shift, unshift. */
  const packed = fc.oneof(
    fc.array(fc.integer({ min: -5, max: 5 }), { maxLength: 10 }),
    fc.array(short, { maxLength: 6 }),
  );
  /** Arrays with arrays in them, for flat. */
  const nested = fc.array(
    fc.oneof(
      element,
      fc.array(fc.oneof(element, fc.array(element, { maxLength: 3 })), { maxLength: 3 }),
    ),
    { maxLength: 6 },
  );
  /** Plain objects: string keys, and index keys (which order first). */
  const record = fc.dictionary(
    fc.oneof(short, fc.integer({ min: 0, max: 9 }).map(String)),
    element,
    { maxKeys: 6 },
  );

  type Method = readonly [
    string,
    (...args: never[]) => unknown,
    fc.Arbitrary<unknown>,
    ...fc.Arbitrary<unknown>[],
  ];
  const METHODS: readonly Method[] = [
    ["ArrayPrototypeLastIndexOf", Array.prototype.lastIndexOf, array, element, index],
    ["ArrayIndexOf", Array.prototype.indexOf, array, element, index],
    ["ArrayIncludes", Array.prototype.includes, array, element, index],
    ["ArrayPrototypeAt", Array.prototype.at, array, index],
    ["ArrayPrototypeSlice", Array.prototype.slice, array, index, index],
    [
      "ArrayPrototypeJoin",
      Array.prototype.join,
      fc.array(fc.oneof(fc.integer(), short), { maxLength: 6 }),
      fc.constantFrom(undefined, ",", "", "--"),
    ],
    ["StringPrototypeAt", String.prototype.at, text, index],
    ["StringPrototypeCharAt", String.prototype.charAt, text, index],
    ["StringPrototypeCharCodeAt", String.prototype.charCodeAt, text, index],
    ["StringPrototypeCodePointAt", String.prototype.codePointAt, text, index],
    ["StringPrototypeIndexOf", String.prototype.indexOf, text, short, index],
    ["StringPrototypeIncludes", String.prototype.includes, text, short, index],
    ["StringPrototypeStartsWith", String.prototype.startsWith, text, short, index],
    ["StringPrototypeEndsWith", String.prototype.endsWith, text, short, index],
    ["StringPrototypeSlice", String.prototype.slice, text, index, index],
    ["StringPrototypeSubstring", String.prototype.substring, text, index, index],
    ["StringPrototypeSubstr", String.prototype.substr, text, index, index],
    ["StringPrototypeRepeat", String.prototype.repeat, short, count],
    [
      "StringPrototypePadStart",
      String.prototype.padStart,
      text,
      fc.integer({ min: 0, max: 14 }),
      fc.constantFrom(undefined, "", "ab", "😀"),
    ],
    [
      "StringPrototypePadEnd",
      String.prototype.padEnd,
      text,
      fc.integer({ min: 0, max: 14 }),
      fc.constantFrom(undefined, "", "ab", "😀"),
    ],
    ["StringPrototypeTrim", String.prototype.trim, text],
    ["StringPrototypeConcat", String.prototype.concat, text, short, short],
    ["MathAbs", Math.abs, fc.constant(Math), number],
    ["MathFloor", Math.floor, fc.constant(Math), number],
    ["MathCeil", Math.ceil, fc.constant(Math), number],
    ["MathRound", Math.round, fc.constant(Math), number],
    ["MathTrunc", Math.trunc, fc.constant(Math), number],
    ["MathSign", Math.sign, fc.constant(Math), number],
    ["MathFround", Math.fround, fc.constant(Math), number],
    ["MathClz32", Math.clz32, fc.constant(Math), number],
    ["MathImul", Math.imul, fc.constant(Math), number, number],
    ["MathSqrt", Math.sqrt, fc.constant(Math), number],
    ["MathPow", Math.pow, fc.constant(Math), number, number],
    ["MathMax", Math.max, fc.constant(Math), number, number, number],
    ["MathMin", Math.min, fc.constant(Math), number, number, number],
    ["MathHypot", Math.hypot, fc.constant(Math), number, number],
    ["NumberIsInteger", Number.isInteger, fc.constant(Number), fc.oneof(number, text)],
    ["NumberIsSafeInteger", Number.isSafeInteger, fc.constant(Number), fc.oneof(number, text)],
    ["NumberIsFinite", Number.isFinite, fc.constant(Number), fc.oneof(number, text)],
    ["NumberIsNaN", Number.isNaN, fc.constant(Number), fc.oneof(number, text)],
    ["NumberParseFloat", Number.parseFloat, fc.constant(Number), numeric],
    ["NumberParseInt", Number.parseInt, fc.constant(Number), numeric, radix],
    ["ArrayMap", Array.prototype.map, array, mapper],
    ["ArrayFilter", Array.prototype.filter, array, predicate],
    ["ArrayForEach", Array.prototype.forEach, array, mapper],
    ["ArrayEvery", Array.prototype.every, array, predicate],
    ["ArraySome", Array.prototype.some, array, predicate],
    ["ArrayPrototypeFind", Array.prototype.find, array, predicate],
    ["ArrayPrototypeFindIndex", Array.prototype.findIndex, array, predicate],
    ["ArrayPrototypeFindLast", Array.prototype.findLast, array, predicate],
    ["ArrayReduce", Array.prototype.reduce, array, reducer, element],
    ["ArrayReduceRight", Array.prototype.reduceRight, array, reducer, element],
    ["ArrayPrototypeSort", Array.prototype.sort, fresh(array, (a) => [...a]), comparator],
    ["MapPrototypeGet", Map.prototype.get, fresh(entries, (e) => new Map(e)), element],
    ["MapPrototypeHas", Map.prototype.has, fresh(entries, (e) => new Map(e)), element],
    ["MapPrototypeSet", Map.prototype.set, fresh(entries, (e) => new Map(e)), element, element],
    ["MapPrototypeDelete", Map.prototype.delete, fresh(entries, (e) => new Map(e)), element],
    ["SetPrototypeAdd", Set.prototype.add, fresh(entries, (e) => new Set(e.flat())), element],
    ["SetPrototypeHas", Set.prototype.has, fresh(entries, (e) => new Set(e.flat())), element],
    ["SetPrototypeDelete", Set.prototype.delete, fresh(entries, (e) => new Set(e.flat())), element],
    // Array methods that change their receiver, on packed arrays (their slow paths are C++).
    ["ArrayPrototypePush", Array.prototype.push, fresh(packed, (a) => [...a]), element, element],
    ["ArrayPrototypePop", Array.prototype.pop, fresh(packed, (a) => [...a])],
    ["ArrayPrototypeShift", Array.prototype.shift, fresh(packed, (a) => [...a])],
    [
      "ArrayPrototypeSplice",
      Array.prototype.splice,
      fresh(array, (a) => [...a]),
      index,
      index,
      element,
    ],
    ["ArrayPrototypeReverse", Array.prototype.reverse, fresh(array, (a) => [...a])],
    [
      "ArrayPrototypeCopyWithin",
      Array.prototype.copyWithin,
      fresh(array, (a) => [...a]),
      index,
      index,
      index,
    ],
    // Array methods that make a copy.
    ["ArrayPrototypeToReversed", Array.prototype.toReversed, array],
    ["ArrayPrototypeToSorted", Array.prototype.toSorted, array, comparator],
    ["ArrayPrototypeToSpliced", Array.prototype.toSpliced, array, index, index, element],
    [
      "ArrayPrototypeWith",
      Array.prototype.with,
      fc.array(element, { minLength: 1, maxLength: 8 }),
      fc.integer({ min: -1, max: 0 }),
      element,
    ],
    [
      "ArrayPrototypeFlat",
      Array.prototype.flat,
      nested,
      fc.constantFrom(undefined, 0, 1, 2, Number.POSITIVE_INFINITY),
    ],
    [
      "ArrayPrototypeFlatMap",
      Array.prototype.flatMap,
      array,
      fc.constantFrom(
        (x: unknown) => [x, x],
        (x: unknown) => x,
        () => [],
      ),
    ],
    ["ArrayPrototypeFindLastIndex", Array.prototype.findLastIndex, array, predicate],
    ["ArrayFrom", Array.from, fc.constant(Array), array],
    ["ArrayOf", Array.of, fc.constant(Array), element, element],
    ["ArrayIsArray", Array.isArray, fc.constant(Array), fc.oneof(array, element)],
    // String.
    [
      "StringPrototypeSplit",
      String.prototype.split,
      text,
      fc.oneof(short, fc.constant(undefined)),
      fc.option(fc.integer({ min: 0, max: 5 }), { nil: undefined }),
    ],
    ["StringPrototypeReplace", String.prototype.replace, text, short, short],
    ["StringPrototypeTrimStart", String.prototype.trimStart, text],
    ["StringPrototypeTrimEnd", String.prototype.trimEnd, text],
    ["StringPrototypeToLowerCaseIntl", String.prototype.toLowerCase, text],
    [
      "StringFromCharCode",
      String.fromCharCode,
      fc.constant(String),
      fc.integer({ min: 0, max: 0x10ffff }),
      fc.integer({ min: 0, max: 0xffff }),
    ],
    // Object and Number.
    ["ObjectKeys", Object.keys, fc.constant(Object), record],
    ["ObjectValues", Object.values, fc.constant(Object), record],
    ["ObjectEntries", Object.entries, fc.constant(Object), record],
    [
      "ObjectFromEntries",
      Object.fromEntries,
      fc.constant(Object),
      fc.array(fc.tuple(short, element), { maxLength: 6 }),
    ],
    ["ObjectIs", Object.is, fc.constant(Object), element, element],
    [
      "NumberPrototypeToString",
      Number.prototype.toString,
      number,
      fc.constantFrom(undefined, 2, 10, 16, 36),
    ],
  ];

  for (const [builtin, fn, receiver, ...params] of METHODS)
    it(`${builtin} equals Node's, generated`, () => {
      fc.assert(
        fc.property(receiver, fc.tuple(...params), (self, args) => {
          // A changed receiver: each call on its own copy, and the copies compared after.
          const [mine, theirs] = self instanceof Fresh ? [self.make(), self.make()] : [self, self];
          const expected = (fn as (...a: unknown[]) => unknown).apply(theirs, args);
          gc();
          const got = call(builtin, fn, mine, ...args);
          const ok =
            (expected === theirs ? got === mine : same(got, expected)) && same(mine, theirs);
          if (!ok) throw new Error(`${builtin}: got ${String(got)}, expected ${String(expected)}`);
        }),
        { numRuns: 200 },
      );
    });
});
