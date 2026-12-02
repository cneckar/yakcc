// SPDX-License-Identifier: Apache-2.0
// The cases of raise-turbofan-node.test.ts (#1366), run in a Node of their own: V8's built-ins,
// raised and loaded as an addon (argv[2]), against Node's own, on generated receivers and
// arguments. The test runs this with a young generation too large to fill (--min-semi-space-size),
// and a full collection before each call, so no collection moves an object while the raised C code
// holds its address; and a crash here fails the test with its message, not the test runner.
// It prints each method's result as JSON. Run with --experimental-strip-types --expose-gc.
import { createRequire } from "node:module";
import fc from "fast-check";

const call = (
  createRequire(import.meta.url)(process.argv[2] as string) as {
    call: (name: string, target: unknown, receiver: unknown, ...args: unknown[]) => unknown;
  }
).call;
const gc = (globalThis as { gc?: () => void }).gc as () => void;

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
      a.length === b.length && a.every((x, i) => i in b === i in a && same(x, (b as unknown[])[i]))
    );
  // Array buffers: their size, whether they resize, and their bytes.
  if (a instanceof ArrayBuffer && b instanceof ArrayBuffer)
    return (
      a.byteLength === b.byteLength &&
      a.resizable === b.resizable &&
      a.maxByteLength === b.maxByteLength &&
      same([...new Uint8Array(a)], [...new Uint8Array(b)])
    );
  // Weak collections: what each of the keys the cases use holds.
  if (a instanceof WeakMap && b instanceof WeakMap)
    return same(
      KEYS.map((k) => [a.has(k), a.get(k)]),
      KEYS.map((k) => [b.has(k), b.get(k)]),
    );
  if (a instanceof WeakSet && b instanceof WeakSet)
    return same(
      KEYS.map((k) => a.has(k)),
      KEYS.map((k) => b.has(k)),
    );
  // Data views: their bytes.
  if (a instanceof DataView && b instanceof DataView)
    return same(
      [...new Uint8Array(a.buffer, a.byteOffset, a.byteLength)],
      [...new Uint8Array(b.buffer, b.byteOffset, b.byteLength)],
    );
  // Typed arrays: their kind and elements.
  if (ArrayBuffer.isView(a) && ArrayBuffer.isView(b))
    return (
      a.constructor === b.constructor &&
      same([...(a as unknown as Iterable<unknown>)], [...(b as unknown as Iterable<unknown>)])
    );
  if ((a instanceof Map && b instanceof Map) || (a instanceof Set && b instanceof Set))
    return same([...a], [...b]);
  // Regular expressions: their pattern, flags and lastIndex (the state a call changes).
  if (a instanceof RegExp && b instanceof RegExp)
    return a.source === b.source && a.flags === b.flags && a.lastIndex === b.lastIndex;
  // Iterators: what they yield.
  const iterates = (x: unknown): x is Iterable<unknown> =>
    typeof x === "object" &&
    x !== null &&
    typeof (x as { next?: unknown }).next === "function" &&
    Symbol.iterator in x;
  if (iterates(a) && iterates(b)) return same([...a], [...b]);
  // Plain objects, and objects with no prototype: own entries, in order.
  if (
    typeof a === "object" &&
    a !== null &&
    typeof b === "object" &&
    b !== null &&
    Object.getPrototypeOf(a) === Object.getPrototypeOf(b) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(a))
  )
    return same(Object.entries(a), Object.entries(b));
  return Object.is(a, b);
};

/** A receiver a method changes: made afresh for Node's call and for the raised one. */
class Fresh {
  readonly make: () => unknown;
  constructor(make: () => unknown) {
    this.make = make;
  }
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
/** Regular expressions, made afresh for each side (lastIndex is state). */
const regexp = fc
  .tuple(
    fc.constantFrom("a", "a+", "(a)(b)?", "[a-c]", "^x", "\\d+", ".", "(?<n>b)", "", "a|ab", "\\s"),
    fc.constantFrom("", "g", "i", "y", "gi", "u", "s"),
  )
  .map(([source, flags]) => new Fresh(() => new RegExp(source, flags)));
const subject = fc.oneof(text, fc.constantFrom("aab", "xa1b2", "ab ab", "", "A b\n12"));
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
const record = fc.dictionary(fc.oneof(short, fc.integer({ min: 0, max: 9 }).map(String)), element, {
  maxKeys: 6,
});

type Method = readonly [
  string,
  (...args: never[]) => unknown,
  fc.Arbitrary<unknown>,
  ...fc.Arbitrary<unknown>[],
];
/** Typed arrays of each number kind, at least 4 elements long, made afresh for each side. */
const KINDS = [
  Int8Array,
  Uint8Array,
  Uint8ClampedArray,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  Float32Array,
  Float64Array,
] as const;
const typed = fresh(
  fc.tuple(fc.constantFrom(...KINDS), fc.array(number, { minLength: 4, maxLength: 10 })),
  ([K, xs]) => new K(xs),
);
const typedMapper = fc.constantFrom(
  (x: number) => x,
  (x: number) => x * 2 - 1,
  (_: number, i: number) => i,
  (_x: number, _i: number, a: ArrayLike<number>) => a.length,
);
const typedPredicate = fc.constantFrom(
  (x: number) => x > 0,
  (_: number, i: number) => i % 2 === 0,
  () => false,
  () => true,
);
const typedReducer = fc.constantFrom(
  (a: number, x: number) => a + x,
  (_a: number, _x: number, i: number) => i,
);
const typedComparator = fc.constantFrom(
  undefined,
  (a: number, b: number) => a - b,
  (a: number, b: number) => b - a,
);
const inRange = fc.integer({ min: -4, max: 3 });
/** Data views over 16 bytes, made afresh for each side; an offset any access of 8 bytes fits. */
const dataView = fresh(
  fc.uint8Array({ minLength: 16, maxLength: 16 }),
  (bytes) => new DataView(new Uint8Array(bytes).buffer),
);
const viewOffset = fc.integer({ min: 0, max: 8 });
const littleEndian = fc.constantFrom(undefined, true, false);

/** Dates: in range, at its ends, and invalid. */
const date = fc
  .oneof(
    fc.integer({ min: -8.64e15, max: 8.64e15 }),
    fc.integer({ min: -1e12, max: 4e12 }),
    fc.constantFrom(0, -1, 8.64e15, -8.64e15, Number.NaN),
  )
  .map((t) => new Date(t));
/** Global regular expressions, as matchAll requires. */
const globalRegexp = fc
  .tuple(
    fc.constantFrom("a", "a+", "(a)(b)?", "[a-c]", "\\d+", ".", "(?<n>b)", "", "a|ab"),
    fc.constantFrom("g", "gi", "gu", "gy"),
  )
  .map(([source, flags]) => new Fresh(() => new RegExp(source, flags)));
/** Keys of weak collections: the same objects on both sides. */
const KEYS = [{}, {}, {}, [], () => 0];
const weakKey = fc.constantFrom(...KEYS);
const weakMap = fresh(
  fc.array(fc.tuple(fc.nat(4), element), { maxLength: 4 }),
  (e) => new WeakMap(e.map(([k, v]) => [KEYS[k] as object, v])),
);
const weakSet = fresh(
  fc.array(fc.nat(4), { maxLength: 4 }),
  (e) => new WeakSet(e.map((k) => KEYS[k] as object)),
);
const int32s = fresh(
  fc.array(fc.integer({ min: -(2 ** 31), max: 2 ** 31 - 1 }), { minLength: 4, maxLength: 4 }),
  (xs) => new Int32Array(xs),
);
const atomicIndex = fc.integer({ min: 0, max: 3 });
const bigint64 = fc.oneof(
  fc.bigInt({ min: -(2n ** 63n), max: 2n ** 64n }),
  fc.constantFrom(0n, -1n, 2n ** 63n),
);
const key = fc.oneof(short, fc.constantFrom("a", "b", "0", "1", "length", "toString"));
const proto = fc.constantFrom(null, Object.prototype);
const grouper = fc.constantFrom(
  (x: unknown) => typeof x,
  (_: unknown, i: number) => i % 3,
  (x: unknown) => String(x).length,
);

const symbol = fc.constantFrom(Symbol("a"), Symbol(), Symbol.iterator, Symbol.for("k"), Symbol(""));
const anything = fc.oneof(
  element,
  array,
  record,
  symbol,
  fc.constantFrom(new Date(0), /x/g, new Map(), Promise.resolve(1), () => 0, new Error("e")),
);
const TYPED_ARRAY_PROTOTYPE = Object.getPrototypeOf(Int8Array.prototype) as Record<
  PropertyKey,
  unknown
> & {
  keys: unknown;
  values: unknown;
  entries: unknown;
};
const getter = (o: object, k: PropertyKey): unknown => Object.getOwnPropertyDescriptor(o, k)?.get;
/** Array buffers: fixed and resizable, empty to 16 bytes. */
const arrayBuffer = fresh(
  fc.tuple(fc.integer({ min: 0, max: 16 }), fc.boolean()),
  ([n, resizable]) => (resizable ? new ArrayBuffer(n, { maxByteLength: 32 }) : new ArrayBuffer(n)),
);
/** A typed array over part of a buffer: a non-zero offset, and a length or the rest. */
const typedView = fresh(
  fc.tuple(
    fc.constantFrom(Uint8Array, Int16Array, Float64Array),
    fc.integer({ min: 0, max: 2 }),
    fc.boolean(),
  ),
  ([K, i, rest]) => {
    const buffer = new ArrayBuffer(64);
    return rest ? new K(buffer, i * 8) : new K(buffer, i * 8, 3);
  },
);
const ITERATOR_PROTOTYPE = Object.getPrototypeOf(Object.getPrototypeOf([].values())) as Record<
  string,
  unknown
>;
/** Iterators: an array's, and a generator's, over a few elements. */
const iterator = fresh(fc.tuple(fc.array(element, { maxLength: 6 }), fc.boolean()), ([xs, gen]) =>
  gen
    ? (function* () {
        yield* xs;
      })()
    : xs.values(),
);
const iterMapper = fc.constantFrom(
  (x: unknown) => [x],
  (_x: unknown, i: number) => i,
  (x: unknown) => typeof x,
);
const iterPredicate = fc.constantFrom(
  (_x: unknown, i: number) => i % 2 === 0,
  (x: unknown) => typeof x === "number",
  () => false,
  () => true,
);
const smallSet = fresh(
  fc.array(fc.integer({ min: 0, max: 6 }), { maxLength: 6 }),
  (xs) => new Set(xs),
);
/** A set-like record: size, has and keys, as the Set methods read one. */
const setLike = fresh(fc.array(fc.integer({ min: 0, max: 6 }), { maxLength: 6 }), (xs) => {
  const s = new Set(xs);
  return { size: s.size, has: (x: unknown) => s.has(x as number), keys: () => s.keys() };
});
/** Strings with and without unpaired surrogates. */
const unpaired = fc.constantFrom(
  "a\uD800",
  "\uDC00b",
  "ok",
  "😀",
  "\uD800\uDC00",
  "",
  "x\uDBFFy\uDFFF",
);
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
  // The ieee754 functions: each reaches V8's C function of the same name.
  ...(
    [
      ["MathAcos", Math.acos],
      ["MathAcosh", Math.acosh],
      ["MathAsin", Math.asin],
      ["MathAsinh", Math.asinh],
      ["MathAtan", Math.atan],
      ["MathAtanh", Math.atanh],
      ["MathCbrt", Math.cbrt],
      ["MathCos", Math.cos],
      ["MathCosh", Math.cosh],
      ["MathExp", Math.exp],
      ["MathExpm1", Math.expm1],
      ["MathLog", Math.log],
      ["MathLog1p", Math.log1p],
      ["MathLog10", Math.log10],
      ["MathLog2", Math.log2],
      ["MathSin", Math.sin],
      ["MathSinh", Math.sinh],
      ["MathTan", Math.tan],
      ["MathTanh", Math.tanh],
    ] as const
  ).map(
    ([b, f]) =>
      [b, f, fc.constant(Math), fc.oneof(number, fc.double({ min: -1, max: 1 }), numeric)] as const,
  ),
  ["MathAtan2", Math.atan2, fc.constant(Math), number, number],
  ["DataViewPrototypeGetInt8", DataView.prototype.getInt8, dataView, viewOffset, littleEndian],
  [
    "DataViewPrototypeSetInt8",
    DataView.prototype.setInt8,
    dataView,
    viewOffset,
    number,
    littleEndian,
  ],
  ["DataViewPrototypeGetUint8", DataView.prototype.getUint8, dataView, viewOffset, littleEndian],
  [
    "DataViewPrototypeSetUint8",
    DataView.prototype.setUint8,
    dataView,
    viewOffset,
    number,
    littleEndian,
  ],
  ["DataViewPrototypeGetInt16", DataView.prototype.getInt16, dataView, viewOffset, littleEndian],
  [
    "DataViewPrototypeSetInt16",
    DataView.prototype.setInt16,
    dataView,
    viewOffset,
    number,
    littleEndian,
  ],
  ["DataViewPrototypeGetUint16", DataView.prototype.getUint16, dataView, viewOffset, littleEndian],
  [
    "DataViewPrototypeSetUint16",
    DataView.prototype.setUint16,
    dataView,
    viewOffset,
    number,
    littleEndian,
  ],
  ["DataViewPrototypeGetInt32", DataView.prototype.getInt32, dataView, viewOffset, littleEndian],
  [
    "DataViewPrototypeSetInt32",
    DataView.prototype.setInt32,
    dataView,
    viewOffset,
    number,
    littleEndian,
  ],
  ["DataViewPrototypeGetUint32", DataView.prototype.getUint32, dataView, viewOffset, littleEndian],
  [
    "DataViewPrototypeSetUint32",
    DataView.prototype.setUint32,
    dataView,
    viewOffset,
    number,
    littleEndian,
  ],
  [
    "DataViewPrototypeGetFloat32",
    DataView.prototype.getFloat32,
    dataView,
    viewOffset,
    littleEndian,
  ],
  [
    "DataViewPrototypeSetFloat32",
    DataView.prototype.setFloat32,
    dataView,
    viewOffset,
    number,
    littleEndian,
  ],
  [
    "DataViewPrototypeGetFloat64",
    DataView.prototype.getFloat64,
    dataView,
    viewOffset,
    littleEndian,
  ],
  [
    "DataViewPrototypeSetFloat64",
    DataView.prototype.setFloat64,
    dataView,
    viewOffset,
    number,
    littleEndian,
  ],
  ["DatePrototypeGetDate", Date.prototype.getDate, date],
  ["DatePrototypeGetDay", Date.prototype.getDay, date],
  ["DatePrototypeGetFullYear", Date.prototype.getFullYear, date],
  ["DatePrototypeGetHours", Date.prototype.getHours, date],
  ["DatePrototypeGetMilliseconds", Date.prototype.getMilliseconds, date],
  ["DatePrototypeGetMinutes", Date.prototype.getMinutes, date],
  ["DatePrototypeGetMonth", Date.prototype.getMonth, date],
  ["DatePrototypeGetSeconds", Date.prototype.getSeconds, date],
  ["DatePrototypeGetTime", Date.prototype.getTime, date],
  ["DatePrototypeGetTimezoneOffset", Date.prototype.getTimezoneOffset, date],
  ["DatePrototypeGetUTCDate", Date.prototype.getUTCDate, date],
  ["DatePrototypeGetUTCDay", Date.prototype.getUTCDay, date],
  ["DatePrototypeGetUTCFullYear", Date.prototype.getUTCFullYear, date],
  ["DatePrototypeGetUTCHours", Date.prototype.getUTCHours, date],
  ["DatePrototypeGetUTCMilliseconds", Date.prototype.getUTCMilliseconds, date],
  ["DatePrototypeGetUTCMinutes", Date.prototype.getUTCMinutes, date],
  ["DatePrototypeGetUTCMonth", Date.prototype.getUTCMonth, date],
  ["DatePrototypeGetUTCSeconds", Date.prototype.getUTCSeconds, date],
  ["DatePrototypeValueOf", Date.prototype.valueOf, date],
  ["AtomicsLoad", Atomics.load, fc.constant(Atomics), int32s, atomicIndex],
  ["AtomicsStore", Atomics.store, fc.constant(Atomics), int32s, atomicIndex, number],
  ["AtomicsAdd", Atomics.add, fc.constant(Atomics), int32s, atomicIndex, number],
  ["AtomicsSub", Atomics.sub, fc.constant(Atomics), int32s, atomicIndex, number],
  ["AtomicsAnd", Atomics.and, fc.constant(Atomics), int32s, atomicIndex, number],
  ["AtomicsOr", Atomics.or, fc.constant(Atomics), int32s, atomicIndex, number],
  ["AtomicsXor", Atomics.xor, fc.constant(Atomics), int32s, atomicIndex, number],
  ["AtomicsExchange", Atomics.exchange, fc.constant(Atomics), int32s, atomicIndex, number],
  [
    "AtomicsCompareExchange",
    Atomics.compareExchange,
    fc.constant(Atomics),
    int32s,
    atomicIndex,
    number,
    number,
  ],
  [
    "DataViewPrototypeGetBigInt64",
    DataView.prototype.getBigInt64,
    dataView,
    viewOffset,
    littleEndian,
  ],
  [
    "DataViewPrototypeGetBigUint64",
    DataView.prototype.getBigUint64,
    dataView,
    viewOffset,
    littleEndian,
  ],
  [
    "DataViewPrototypeSetBigInt64",
    DataView.prototype.setBigInt64,
    dataView,
    viewOffset,
    bigint64,
    littleEndian,
  ],
  [
    "DataViewPrototypeSetBigUint64",
    DataView.prototype.setBigUint64,
    dataView,
    viewOffset,
    bigint64,
    littleEndian,
  ],
  ["ReflectGet", Reflect.get, fc.constant(Reflect), record, key],
  ["ReflectHas", Reflect.has, fc.constant(Reflect), fc.oneof(record, array), key],
  ["ReflectGetPrototypeOf", Reflect.getPrototypeOf, fc.constant(Reflect), fc.oneof(record, array)],
  [
    "ReflectIsExtensible",
    Reflect.isExtensible,
    fc.constant(Reflect),
    fc.oneof(
      record,
      record.map((r) => Object.freeze(r)),
    ),
  ],
  [
    "ReflectGetOwnPropertyDescriptor",
    Reflect.getOwnPropertyDescriptor,
    fc.constant(Reflect),
    fc.oneof(record, array),
    key,
  ],
  [
    "ObjectGetOwnPropertyDescriptor",
    Object.getOwnPropertyDescriptor,
    fc.constant(Object),
    fc.oneof(record, array, text),
    key,
  ],
  [
    "ReflectDeleteProperty",
    Reflect.deleteProperty,
    fc.constant(Reflect),
    fresh(record, (r) => ({ ...r })),
    key,
  ],
  [
    "ReflectPreventExtensions",
    Reflect.preventExtensions,
    fc.constant(Reflect),
    fresh(record, (r) => ({ ...r })),
  ],
  [
    "ObjectPreventExtensions",
    Object.preventExtensions,
    fc.constant(Object),
    fresh(record, (r) => ({ ...r })),
  ],
  [
    "ReflectSetPrototypeOf",
    Reflect.setPrototypeOf,
    fc.constant(Reflect),
    fresh(record, (r) => ({ ...r })),
    proto,
  ],
  [
    "ObjectSetPrototypeOf",
    Object.setPrototypeOf,
    fc.constant(Object),
    fresh(record, (r) => ({ ...r })),
    proto,
  ],
  ["MapPrototypeForEach", Map.prototype.forEach, fresh(entries, (e) => new Map(e)), mapper],
  ["MapPrototypeKeys", Map.prototype.keys, fresh(entries, (e) => new Map(e))],
  ["MapPrototypeValues", Map.prototype.values, fresh(entries, (e) => new Map(e))],
  ["SetPrototypeEntries", Set.prototype.entries, fresh(entries, (e) => new Set(e.flat()))],
  ["SetPrototypeForEach", Set.prototype.forEach, fresh(entries, (e) => new Set(e.flat())), mapper],
  ["WeakMapGet", WeakMap.prototype.get, weakMap, fc.oneof(weakKey, element)],
  ["WeakMapPrototypeHas", WeakMap.prototype.has, weakMap, fc.oneof(weakKey, element)],
  ["WeakMapPrototypeSet", WeakMap.prototype.set, weakMap, weakKey, element],
  ["WeakMapPrototypeDelete", WeakMap.prototype.delete, weakMap, fc.oneof(weakKey, element)],
  ["WeakSetPrototypeAdd", WeakSet.prototype.add, weakSet, weakKey],
  ["WeakSetPrototypeHas", WeakSet.prototype.has, weakSet, fc.oneof(weakKey, element)],
  ["WeakSetPrototypeDelete", WeakSet.prototype.delete, weakSet, fc.oneof(weakKey, element)],
  ["WeakRefDeref", WeakRef.prototype.deref, weakKey.map((k) => new WeakRef(k))],
  ["ObjectGroupBy", Object.groupBy, fc.constant(Object), array, grouper],
  ["MapGroupBy", Map.groupBy, fc.constant(Map), array, grouper],
  ["StringPrototypeMatchAll", String.prototype.matchAll, subject, globalRegexp],
  ["ArrayPrototypeToString", Array.prototype.toString, array],
  ["TypedArrayFrom", Int8Array.from, fc.constantFrom(...KINDS), fc.array(number, { maxLength: 8 })],
  ["TypedArrayOf", Int8Array.of, fc.constantFrom(...KINDS), number, number, number],
  ["ObjectCreate", Object.create, fc.constant(Object), fc.constantFrom(null, Object.prototype)],
  [
    "ObjectIsExtensible",
    Object.isExtensible,
    fc.constant(Object),
    fc.oneof(
      record,
      record.map((r) => Object.freeze(r)),
      text,
      number,
    ),
  ],
  [
    "ObjectGetOwnPropertyNames",
    Object.getOwnPropertyNames,
    fc.constant(Object),
    fc.oneof(record, array, text),
  ],
  [
    "StringPrototypeAnchor",
    String.prototype.anchor,
    text,
    fc.oneof(text, fc.constantFrom('a"b', undefined, 3)),
  ],
  [
    "StringPrototypeBig",
    String.prototype.big,
    text,
    fc.oneof(text, fc.constantFrom('a"b', undefined, 3)),
  ],
  [
    "StringPrototypeBlink",
    String.prototype.blink,
    text,
    fc.oneof(text, fc.constantFrom('a"b', undefined, 3)),
  ],
  [
    "StringPrototypeBold",
    String.prototype.bold,
    text,
    fc.oneof(text, fc.constantFrom('a"b', undefined, 3)),
  ],
  [
    "StringPrototypeFixed",
    String.prototype.fixed,
    text,
    fc.oneof(text, fc.constantFrom('a"b', undefined, 3)),
  ],
  [
    "StringPrototypeFontcolor",
    String.prototype.fontcolor,
    text,
    fc.oneof(text, fc.constantFrom('a"b', undefined, 3)),
  ],
  [
    "StringPrototypeFontsize",
    String.prototype.fontsize,
    text,
    fc.oneof(text, fc.constantFrom('a"b', undefined, 3)),
  ],
  [
    "StringPrototypeItalics",
    String.prototype.italics,
    text,
    fc.oneof(text, fc.constantFrom('a"b', undefined, 3)),
  ],
  [
    "StringPrototypeLink",
    String.prototype.link,
    text,
    fc.oneof(text, fc.constantFrom('a"b', undefined, 3)),
  ],
  [
    "StringPrototypeSmall",
    String.prototype.small,
    text,
    fc.oneof(text, fc.constantFrom('a"b', undefined, 3)),
  ],
  [
    "StringPrototypeStrike",
    String.prototype.strike,
    text,
    fc.oneof(text, fc.constantFrom('a"b', undefined, 3)),
  ],
  [
    "StringPrototypeSub",
    String.prototype.sub,
    text,
    fc.oneof(text, fc.constantFrom('a"b', undefined, 3)),
  ],
  [
    "StringPrototypeSup",
    String.prototype.sup,
    text,
    fc.oneof(text, fc.constantFrom('a"b', undefined, 3)),
  ],
  ["TypedArrayPrototypeAt", Int8Array.prototype.at, typed, index],
  [
    "TypedArrayPrototypeJoin",
    Int8Array.prototype.join,
    typed,
    fc.constantFrom(undefined, ",", "", "--"),
  ],
  ["TypedArrayPrototypeSlice", Int8Array.prototype.slice, typed, index, index],
  ["TypedArrayPrototypeSubArray", Int8Array.prototype.subarray, typed, index, index],
  ["TypedArrayPrototypeEvery", Int8Array.prototype.every, typed, typedPredicate],
  ["TypedArrayPrototypeSome", Int8Array.prototype.some, typed, typedPredicate],
  ["TypedArrayPrototypeMap", Int8Array.prototype.map, typed, typedMapper],
  ["TypedArrayPrototypeFilter", Int8Array.prototype.filter, typed, typedPredicate],
  ["TypedArrayPrototypeForEach", Int8Array.prototype.forEach, typed, typedMapper],
  ["TypedArrayPrototypeFind", Int8Array.prototype.find, typed, typedPredicate],
  ["TypedArrayPrototypeFindIndex", Int8Array.prototype.findIndex, typed, typedPredicate],
  ["TypedArrayPrototypeFindLast", Int8Array.prototype.findLast, typed, typedPredicate],
  ["TypedArrayPrototypeFindLastIndex", Int8Array.prototype.findLastIndex, typed, typedPredicate],
  ["TypedArrayPrototypeReduce", Int8Array.prototype.reduce, typed, typedReducer, number],
  ["TypedArrayPrototypeReduceRight", Int8Array.prototype.reduceRight, typed, typedReducer, number],
  [
    "TypedArrayPrototypeSet",
    Int8Array.prototype.set,
    typed,
    fc.oneof(
      fc.array(number, { maxLength: 2 }),
      fresh(fc.array(number, { maxLength: 2 }), (xs) => new Float64Array(xs)),
    ),
    fc.integer({ min: 0, max: 2 }),
  ],
  ["TypedArrayPrototypeToReversed", Int8Array.prototype.toReversed, typed],
  ["TypedArrayPrototypeWith", Int8Array.prototype.with, typed, inRange, number],
  ["TypedArrayPrototypeToSorted", Int8Array.prototype.toSorted, typed, typedComparator],
  ["TypedArrayPrototypeSort", Int8Array.prototype.sort, typed, typedComparator],
  [
    "ObjectHasOwn",
    Object.hasOwn,
    fc.constant(Object),
    record,
    fc.oneof(short, fc.constantFrom("a", "b", 0, 1)),
  ],
  [
    "ObjectGetPrototypeOf",
    Object.getPrototypeOf,
    fc.constant(Object),
    fc.oneof(record, array, text, number, fc.constant(Object.create(null))),
  ],
  [
    "StringPrototypeValueOf",
    String.prototype.valueOf,
    fc.oneof(
      text,
      text.map((t) => new String(t)),
    ),
  ],
  [
    "StringPrototypeToString",
    String.prototype.toString,
    fc.oneof(
      text,
      text.map((t) => new String(t)),
    ),
  ],
  [
    "BooleanPrototypeValueOf",
    Boolean.prototype.valueOf,
    fc.oneof(
      fc.boolean(),
      fc.boolean().map((b) => new Boolean(b)),
    ),
  ],
  [
    "BooleanPrototypeToString",
    Boolean.prototype.toString,
    fc.oneof(
      fc.boolean(),
      fc.boolean().map((b) => new Boolean(b)),
    ),
  ],
  [
    "NumberPrototypeValueOf",
    Number.prototype.valueOf,
    fc.oneof(
      number,
      number.map((n) => new Number(n)),
    ),
  ],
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
  // RegExp, and String's methods over a regular expression.
  ["RegExpPrototypeExec", RegExp.prototype.exec, regexp, subject],
  ["RegExpPrototypeTest", RegExp.prototype.test, regexp, subject],
  ["StringPrototypeMatch", String.prototype.match, subject, regexp],
  ["StringPrototypeSearch", String.prototype.search, subject, regexp],
  [
    "RegExpPrototypeReplace",
    RegExp.prototype[Symbol.replace],
    regexp,
    subject,
    fc.constantFrom("", "x", "$&$&", "[$1]", "$<n>"),
  ],
  [
    "StringPrototypeReplaceAll",
    String.prototype.replaceAll,
    subject,
    fc.constantFrom("a", "", "ab"),
    short,
  ],
  // Iterators and the methods that make them.
  ["ArrayPrototypeValues", Array.prototype.values, array],
  ["ArrayPrototypeKeys", Array.prototype.keys, array],
  ["ArrayPrototypeEntries", Array.prototype.entries, array],
  [
    "ArrayIteratorPrototypeNext",
    Object.getPrototypeOf([][Symbol.iterator]()).next,
    fresh(array, (a) => a.values()),
  ],
  ["MapPrototypeEntries", Map.prototype.entries, fresh(entries, (e) => new Map(e))],
  [
    "MapIteratorPrototypeNext",
    Object.getPrototypeOf(new Map().entries()).next,
    fresh(entries, (e) => new Map(e).entries()),
  ],
  ["SetPrototypeValues", Set.prototype.values, fresh(entries, (e) => new Set(e.flat()))],
  [
    "SetIteratorPrototypeNext",
    Object.getPrototypeOf(new Set().values()).next,
    fresh(entries, (e) => new Set(e.flat()).values()),
  ],
  ["StringPrototypeIterator", String.prototype[Symbol.iterator], text],
  [
    "StringIteratorPrototypeNext",
    Object.getPrototypeOf(""[Symbol.iterator]()).next,
    fresh(text, (t) => t[Symbol.iterator]()),
  ],
  ["ObjectAssign", Object.assign, fc.constant(Object), fresh(record, (r) => ({ ...r })), record],
  ["ObjectPrototypeToString", Object.prototype.toString, anything],
  ["ObjectPrototypeValueOf", Object.prototype.valueOf, fc.oneof(array, record)],
  [
    "ObjectPrototypeIsPrototypeOf",
    Object.prototype.isPrototypeOf,
    fc.constantFrom(Object.prototype, Array.prototype, Map.prototype, Function.prototype),
    anything,
  ],
  [
    "FunctionPrototypeHasInstance",
    Function.prototype[Symbol.hasInstance],
    fc.constantFrom(Array, Object, Map, Date, Function, Error),
    anything,
  ],
  ["SymbolPrototypeToString", Symbol.prototype.toString, symbol],
  ["SymbolPrototypeValueOf", Symbol.prototype.valueOf, symbol],
  [
    "SymbolPrototypeDescriptionGetter",
    Object.getOwnPropertyDescriptor(Symbol.prototype, "description")?.get,
    symbol,
  ],
  ...(["length", "byteLength", "byteOffset"] as const).map(
    (k): Method => [
      `TypedArrayPrototype${k[0]?.toUpperCase()}${k.slice(1)}`,
      getter(TYPED_ARRAY_PROTOTYPE, k),
      fc.oneof(typed, typedView),
    ],
  ),
  [
    "TypedArrayPrototypeToStringTag",
    getter(TYPED_ARRAY_PROTOTYPE, Symbol.toStringTag),
    fc.oneof(typed, typedView, anything),
  ],
  ["TypedArrayPrototypeKeys", TYPED_ARRAY_PROTOTYPE.keys, typed],
  ["TypedArrayPrototypeValues", TYPED_ARRAY_PROTOTYPE.values, typed],
  ["TypedArrayPrototypeEntries", TYPED_ARRAY_PROTOTYPE.entries, typed],
  ["ArrayBufferPrototypeGetByteLength", getter(ArrayBuffer.prototype, "byteLength"), arrayBuffer],
  [
    "ArrayBufferPrototypeGetMaxByteLength",
    getter(ArrayBuffer.prototype, "maxByteLength"),
    arrayBuffer,
  ],
  ["ArrayBufferPrototypeGetResizable", getter(ArrayBuffer.prototype, "resizable"), arrayBuffer],
  [
    "ArrayBufferIsView",
    ArrayBuffer.isView,
    fc.constant(ArrayBuffer),
    fc.oneof(typed, dataView, arrayBuffer, anything),
  ],
  ["DataViewPrototypeGetBuffer", getter(DataView.prototype, "buffer"), dataView],
  ["DataViewPrototypeGetByteLength", getter(DataView.prototype, "byteLength"), dataView],
  ["DataViewPrototypeGetByteOffset", getter(DataView.prototype, "byteOffset"), dataView],
  // Iterator helpers, on array iterators and generators; a lazy result compared by what it yields.
  ["IteratorPrototypeMap", ITERATOR_PROTOTYPE.map, iterator, iterMapper],
  ["IteratorPrototypeFilter", ITERATOR_PROTOTYPE.filter, iterator, iterPredicate],
  ["IteratorPrototypeTake", ITERATOR_PROTOTYPE.take, iterator, fc.integer({ min: 0, max: 7 })],
  ["IteratorPrototypeDrop", ITERATOR_PROTOTYPE.drop, iterator, fc.integer({ min: 0, max: 7 })],
  [
    "IteratorPrototypeFlatMap",
    ITERATOR_PROTOTYPE.flatMap,
    iterator,
    fc.constantFrom(
      (x: unknown) => [x, x],
      () => [],
      (x: unknown, i: number) => [i].values(),
    ),
  ],
  [
    "IteratorPrototypeReduce",
    ITERATOR_PROTOTYPE.reduce,
    iterator,
    fc.constantFrom(
      (a: unknown, x: unknown) => [a, x],
      (a: unknown, _x: unknown, i: number) => `${String(a)}${i}`,
    ),
    element,
  ],
  ["IteratorPrototypeToArray", ITERATOR_PROTOTYPE.toArray, iterator],
  ["IteratorPrototypeForEach", ITERATOR_PROTOTYPE.forEach, iterator, iterMapper],
  ["IteratorPrototypeSome", ITERATOR_PROTOTYPE.some, iterator, iterPredicate],
  ["IteratorPrototypeEvery", ITERATOR_PROTOTYPE.every, iterator, iterPredicate],
  ["IteratorPrototypeFind", ITERATOR_PROTOTYPE.find, iterator, iterPredicate],
  [
    "IteratorFrom",
    (globalThis as unknown as { Iterator: { from: unknown } }).Iterator.from,
    fc.constant((globalThis as unknown as { Iterator: unknown }).Iterator),
    fc.oneof(
      iterator,
      fresh(fc.array(element, { maxLength: 5 }), (xs) => xs),
      short,
    ),
  ],
  // Set methods, on a set and another set or a set-like record.
  ...(
    [
      "union",
      "intersection",
      "difference",
      "symmetricDifference",
      "isSubsetOf",
      "isSupersetOf",
      "isDisjointFrom",
    ] as const
  ).map(
    (m): Method => [
      `SetPrototype${m[0]?.toUpperCase()}${m.slice(1)}`,
      (Set.prototype as unknown as Record<string, unknown>)[m],
      smallSet,
      fc.oneof(smallSet, setLike),
    ],
  ),
  ["SetPrototypeGetSize", getter(Set.prototype, "size"), smallSet],
  [
    "MapPrototypeGetSize",
    getter(Map.prototype, "size"),
    fresh(fc.array(fc.tuple(element, element), { maxLength: 6 }), (es) => new Map(es)),
  ],
  ["StringPrototypeIsWellFormed", String.prototype.isWellFormed, unpaired],
  ["StringPrototypeToWellFormed", String.prototype.toWellFormed, unpaired],
  // RegExp's accessors and its symbol methods, on fresh regular expressions.
  ...(
    [
      ["Flags", "flags"],
      ["Global", "global"],
      ["IgnoreCase", "ignoreCase"],
      ["Multiline", "multiline"],
      ["DotAll", "dotAll"],
      ["Unicode", "unicode"],
      ["UnicodeSets", "unicodeSets"],
      ["Sticky", "sticky"],
      ["HasIndices", "hasIndices"],
      ["Source", "source"],
    ] as const
  ).map(
    ([n, k]): Method => [
      `RegExpPrototype${n}Getter`,
      getter(RegExp.prototype, k),
      fc.oneof(regexp, fc.constant(RegExp.prototype)),
    ],
  ),
  ["RegExpPrototypeMatch", RegExp.prototype[Symbol.match], regexp, subject],
  ["RegExpPrototypeMatchAll", RegExp.prototype[Symbol.matchAll], regexp, subject],
  ["RegExpPrototypeSearch", RegExp.prototype[Symbol.search], regexp, subject],
  [
    "RegExpPrototypeSplit",
    RegExp.prototype[Symbol.split],
    regexp,
    subject,
    fc.constantFrom(undefined, 0, 1, 2, 10),
  ],
  [
    "RegExpStringIteratorPrototypeNext",
    Object.getPrototypeOf("".matchAll(/x/g)).next,
    fresh(fc.tuple(fc.constantFrom("a", "a+", "(a)(b)?", "\\d", ""), subject), ([p, t]) =>
      t.matchAll(new RegExp(p, "g")),
    ),
  ],
  // biome-ignore lint/suspicious/noGlobalIsFinite: the global one, which converts, is the built-in.
  ["GlobalIsFinite", isFinite, fc.constant(globalThis), fc.oneof(element, number)],
  // biome-ignore lint/suspicious/noGlobalIsNan: the global one, which converts, is the built-in.
  ["GlobalIsNaN", isNaN, fc.constant(globalThis), fc.oneof(element, number)],
  [
    "SymbolPrototypeToPrimitive",
    Symbol.prototype[Symbol.toPrimitive],
    symbol,
    fc.constantFrom("default", "string", "number"),
  ],
  [
    "DatePrototypeToPrimitive",
    Date.prototype[Symbol.toPrimitive],
    date,
    fc.constantFrom("default", "string", "number"),
  ],
  [
    "IteratorPrototypeGetToStringTag",
    getter(ITERATOR_PROTOTYPE, Symbol.toStringTag),
    fc.oneof(iterator, anything),
  ],
  [
    "IteratorPrototypeGetConstructor",
    getter(ITERATOR_PROTOTYPE, "constructor"),
    fc.oneof(iterator, anything),
  ],
  ["ArrayBufferPrototypeGetDetached", getter(ArrayBuffer.prototype, "detached"), arrayBuffer],
  [
    "ObjectPrototypeToLocaleString",
    Object.prototype.toLocaleString,
    fc.oneof(
      element.filter((x) => x != null),
      array,
      fresh(record, (r) => ({ ...r })),
      symbol,
    ),
  ],
  ["ArrayPrototypeToLocaleString", Array.prototype.toLocaleString, array],
];

// Each method's cases, generated, run as a property: its result, or why it failed.
const results: { builtin: string; ok: boolean; error?: string }[] = [];
// TURBOFAN_ONLY (a regular expression) runs only the methods it matches, for a closer look.
const only = process.env.TURBOFAN_ONLY;
// One seed for the run, written first, so a failing run can be repeated (TURBOFAN_SEED).
const seed = Number(process.env.TURBOFAN_SEED ?? Math.floor(Math.random() * 2 ** 31));
fc.configureGlobal({ seed });
process.stderr.write(`seed ${seed}\n`);
for (const [builtin, fn, receiver, ...params] of METHODS) {
  if (only !== undefined && !new RegExp(only).test(builtin)) continue;
  // Each method as it starts, so a crash says where.
  process.stderr.write(`${builtin}\n`);
  try {
    fc.assert(
      fc.property(receiver, fc.tuple(...params), (self, args) => {
        // A changed receiver: each call on its own copy, and the copies compared after.
        const [mine, theirs] = self instanceof Fresh ? [self.make(), self.make()] : [self, self];
        const own = (xs: unknown[]): unknown[] =>
          xs.map((x) => (x instanceof Fresh ? x.make() : x));
        const theirArgs = own(args);
        const myArgs = own(args);
        const expected = (fn as (...a: unknown[]) => unknown).apply(theirs, theirArgs);
        gc();
        const got = call(builtin, fn, mine, ...myArgs);
        const ok = (expected === theirs ? got === mine : same(got, expected)) && same(mine, theirs);
        if (!ok) throw new Error(`${builtin}: got ${String(got)}, expected ${String(expected)}`);
      }),
      { numRuns: 200 },
    );
    results.push({ builtin, ok: true });
  } catch (e) {
    // fast-check's message names the counterexample; its cause says what differed.
    const cause = (e as { cause?: unknown }).cause;
    const why = cause instanceof Error ? `\n${cause.message}` : "";
    results.push({
      builtin,
      ok: false,
      error: `${String((e as Error).message)}${why}`.slice(0, 2000),
    });
  }
}
// Promise's built-ins (#1366, #1332): each returns a promise (or, withResolvers, a record holding one),
// compared by how it settles once the microtasks have run. The inputs are made anew for each side, so
// the two calls share no promise.
process.on("unhandledRejection", () => {});
const settledValue = fc.oneof(
  fc.integer({ min: -5, max: 5 }),
  fc.constantFrom("a", "", undefined, null, true),
);
type Input = { k: "v" | "resolved" | "rejected" | "thenable"; v: unknown };
const input: fc.Arbitrary<Input> = fc.record({
  k: fc.constantFrom("v", "resolved", "rejected", "thenable"),
  v: settledValue,
}) as fc.Arbitrary<Input>;
const make = (i: Input): unknown =>
  i.k === "v"
    ? i.v
    : i.k === "resolved"
      ? Promise.resolve(i.v)
      : i.k === "rejected"
        ? Promise.reject(i.v)
        : // biome-ignore lint/suspicious/noThenProperty: a thenable, which Promise's built-ins adopt.
          { then: (res: (x: unknown) => void) => res(i.v) };
const promised = fc.record({
  k: fc.constantFrom("resolved", "rejected"),
  v: settledValue,
}) as fc.Arbitrary<Input>;
const HANDLERS: Readonly<Record<string, unknown>> = {
  none: undefined,
  notCallable: 3,
  double: (x: unknown) => (typeof x === "number" ? x * 2 : [x]),
  throws: (x: unknown) => {
    throw [x];
  },
  promise: (x: unknown) => Promise.resolve({ x }),
  rejects: (x: unknown) => Promise.reject(`r${String(x)}`),
};
const handler = fc.constantFrom(...Object.keys(HANDLERS));
const EXECUTORS: Readonly<Record<string, (v: unknown) => unknown>> = {
  resolves: (v) => (res: (x: unknown) => void) => res(v),
  rejects: (v) => (_: unknown, rej: (x: unknown) => void) => rej(v),
  throws: (v) => () => {
    throw v;
  },
  both: (v) => (res: (x: unknown) => void, rej: (x: unknown) => void) => {
    res(v);
    rej("late");
  },
  thenable: (v) => (res: (x: unknown) => void) =>
    // biome-ignore lint/suspicious/noThenProperty: a thenable, which the constructor's resolve adopts.
    res({ then: (r: (x: unknown) => void) => r(v) }),
};
// How a promise settled, with an error as its kind, message and inner errors (AggregateError's).
const settle = async (p: unknown): Promise<unknown> => {
  // A promise still pending once the timers run is "pending" (a loop with no work would end the run).
  const pending = Symbol("pending");
  const [r] = await Promise.race([
    Promise.allSettled([p]),
    new Promise<typeof pending>((res) => setTimeout(() => res(pending), 50)),
  ]).then((x) => (x === pending ? [{ status: "pending" as const }] : x));
  if (r?.status === "pending") return { pending: true };
  const plain = (x: unknown): unknown =>
    x instanceof Error
      ? {
          error: x.constructor.name,
          message: x.message,
          ...("errors" in x ? { errors: (x as AggregateError).errors.map(plain) } : {}),
        }
      : x;
  return r?.status === "fulfilled" ? { ok: plain(r.value) } : { no: plain(r?.reason) };
};
type Invoke = (builtin: string, fn: unknown, receiver: unknown, ...args: unknown[]) => unknown;
const native: Invoke = (builtin, fn, receiver, ...args) =>
  builtin.startsWith("new ")
    ? Reflect.construct(fn as new (...a: unknown[]) => unknown, args)
    : (fn as (...a: unknown[]) => unknown).apply(receiver, args);
const raised: Invoke = (builtin, fn, receiver, ...args) => {
  gc();
  return call(builtin, fn, receiver, ...args);
};
const PROMISE_CASES: readonly [
  string,
  fc.Arbitrary<unknown[]>,
  (run: Invoke, xs: unknown[]) => unknown,
][] = [
  [
    "PromisePrototypeThen",
    fc.tuple(promised, handler, handler),
    (run, [p, f, r]) =>
      run(
        "PromisePrototypeThen",
        Promise.prototype.then,
        make(p as Input),
        HANDLERS[f as string],
        HANDLERS[r as string],
      ),
  ],
  [
    "PromisePrototypeCatch",
    fc.tuple(promised, handler),
    (run, [p, r]) =>
      run(
        "PromisePrototypeCatch",
        Promise.prototype.catch,
        make(p as Input),
        HANDLERS[r as string],
      ),
  ],
  [
    "PromisePrototypeFinally",
    fc.tuple(promised, handler),
    (run, [p, f]) =>
      run(
        "PromisePrototypeFinally",
        Promise.prototype.finally,
        make(p as Input),
        HANDLERS[f as string],
      ),
  ],
  [
    "PromiseResolveTrampoline",
    fc.tuple(input),
    (run, [i]) => run("PromiseResolveTrampoline", Promise.resolve, Promise, make(i as Input)),
  ],
  [
    "PromiseReject",
    fc.tuple(settledValue),
    (run, [v]) => run("PromiseReject", Promise.reject, Promise, v),
  ],
  ...(["All", "AllSettled", "Any", "Race"] as const).map(
    (m): [string, fc.Arbitrary<unknown[]>, (run: Invoke, xs: unknown[]) => unknown] => [
      `Promise${m}`,
      fc.tuple(fc.array(input, { maxLength: 4 })),
      (run, [is]) =>
        run(
          `Promise${m}`,
          Promise[((m[0] as string).toLowerCase() + m.slice(1)) as "all"],
          Promise,
          (is as Input[]).map(make),
        ),
    ],
  ),
  [
    "PromiseWithResolvers",
    fc.tuple(fc.boolean(), input),
    (run, [ok, i]) => {
      const r = run(
        "PromiseWithResolvers",
        (Promise as unknown as { withResolvers: unknown }).withResolvers,
        Promise,
      ) as {
        promise: Promise<unknown>;
        resolve: (x: unknown) => void;
        reject: (x: unknown) => void;
      };
      if (ok) r.resolve(make(i as Input));
      else r.reject((i as Input).v);
      return r.promise;
    },
  ],
  // Constructors and built-ins whose result is a function or a proxy: compared by what it does.
  ...(
    [
      ["Map", Map],
      ["Set", Set],
    ] as const
  ).map(([n, C]): [string, fc.Arbitrary<unknown[]>, (run: Invoke, xs: unknown[]) => unknown] => [
    `${n}Constructor`,
    fc.tuple(
      fc.oneof(fc.constant(undefined), fc.array(fc.tuple(element, element), { maxLength: 6 })),
    ),
    (run, [entries]) => run(`new ${n}Constructor`, C, undefined, entries),
  ]),
  ...(
    [
      ["WeakMap", WeakMap, true],
      ["WeakSet", WeakSet, false],
    ] as const
  ).map(
    ([n, C, pairs]): [string, fc.Arbitrary<unknown[]>, (run: Invoke, xs: unknown[]) => unknown] => [
      `${n}Constructor`,
      fc.tuple(fc.array(fc.tuple(fc.nat({ max: KEYS.length - 1 }), element), { maxLength: 6 })),
      (run, [es]) =>
        run(
          `new ${n}Constructor`,
          C,
          undefined,
          (es as [number, unknown][]).map(([k, v]) => (pairs ? [KEYS[k], v] : KEYS[k])),
        ),
    ],
  ),
  // A typed array's constructor (each kind's is this one built-in), on each kind of argument.
  [
    "TypedArrayConstructor",
    fc.tuple(
      fc.constantFrom(
        Uint8Array,
        Int16Array,
        Uint8ClampedArray,
        Float64Array,
        Float32Array,
        Int32Array,
      ),
      fc.constantFrom(
        "none",
        "length",
        "array",
        "typed",
        "buffer",
        "bufferOffset",
        "iterable",
        "object",
      ),
      fc.array(fc.integer({ min: -300, max: 300 }), { maxLength: 6 }),
    ),
    (run, [K, how, xs]) => {
      const ns = xs as number[];
      const args: Record<string, () => unknown[]> = {
        none: () => [],
        length: () => [ns.length],
        array: () => [ns],
        typed: () => [new Int16Array(ns)],
        // Whole elements of every kind: 8 bytes per number.
        buffer: () => [new Uint8Array(ns.flatMap((x) => [x & 255, 0, 0, 0, 0, 0, 0, 0])).buffer],
        bufferOffset: () => [new ArrayBuffer(32), 8, 2],
        iterable: () => [new Set(ns)],
        object: () => [{ length: ns.length, ...ns }],
      };
      const t = run(
        "new TypedArrayConstructor",
        K,
        undefined,
        ...(args[how as string] as () => unknown[])(),
      ) as ArrayLike<number>;
      return [t.constructor.name, Array.from(t)];
    },
  ],
  // The wrapper constructors, called and constructed: a primitive, or a wrapper by its value.
  ...(
    [
      ["Number", Number],
      ["String", String],
      ["Boolean", Boolean],
      ["Object", Object],
    ] as const
  ).map(([n, C]): [string, fc.Arbitrary<unknown[]>, (run: Invoke, xs: unknown[]) => unknown] => [
    `${n}Constructor`,
    fc.tuple(
      fc.boolean(),
      fc.oneof(
        element,
        symbol,
        fc.constantFrom("12", "0x1f", " 3 ", "1e3", "-0", "abc", 5n, [], [7], {}, new Date(0)),
      ),
      fc.boolean(),
    ),
    (run, [construct, v, none]) => {
      const args = none ? [] : [v];
      const r = run(construct ? `new ${n}Constructor` : `${n}Constructor`, C, undefined, ...args);
      return typeof r === "object" && r !== null
        ? [
            "object",
            r === v,
            Object.prototype.toString.call(r),
            (r as object).valueOf() === r ? "self" : (r as object).valueOf(),
          ]
        : [typeof r, r];
    },
  ]),
  [
    "ArrayConstructor",
    fc.tuple(
      fc.boolean(),
      fc.oneof(
        fc.array(element, { maxLength: 4 }),
        fc.constantFrom([0], [3], [-1], [1.5], [2 ** 32], ["3"], [100]).map((x) => [...x]),
      ),
    ),
    (run, [construct, args]) =>
      run(
        construct ? "new ArrayConstructor" : "ArrayConstructor",
        Array,
        undefined,
        ...(args as unknown[]),
      ),
  ],
  [
    "RegExpConstructor",
    fc.tuple(
      fc.boolean(),
      fc.constantFrom("a", "a+", "(a)(b)?", "[", "x/y", "", "\\d"),
      fc.constantFrom(undefined, "g", "iu", "q", "gg"),
      fc.boolean(),
    ),
    (run, [construct, p, flags, fromRegExp]) => {
      const pattern = fromRegExp ? new RegExp((p as string) === "[" ? "a" : (p as string), "m") : p;
      const r = run(
        construct ? "new RegExpConstructor" : "RegExpConstructor",
        RegExp,
        undefined,
        pattern,
        flags,
      ) as RegExp;
      return [r === pattern, r.source, r.flags, r.lastIndex, r.test("xaab1")];
    },
  ],
  [
    "RegExpPrototypeCompile",
    fc.tuple(
      fc.constantFrom("a", "b+", "", "(x)"),
      fc.constantFrom(undefined, "g", "i", "z"),
      fc.boolean(),
    ),
    (run, [p, flags, fromRegExp]) => {
      const re = /old/y;
      re.lastIndex = 3;
      const r = run(
        "RegExpPrototypeCompile",
        RegExp.prototype.compile,
        re,
        fromRegExp ? new RegExp(p as string) : p,
        fromRegExp ? undefined : flags,
      ) as RegExp;
      return [r === re, re.source, re.flags, re.lastIndex];
    },
  ],
  [
    "AggregateErrorConstructor",
    fc.tuple(fc.boolean(), fc.array(element, { maxLength: 3 }), fc.constantFrom(undefined, "m", 3)),
    (run, [construct, errors, message]) => {
      const e = run(
        construct ? "new AggregateErrorConstructor" : "AggregateErrorConstructor",
        AggregateError,
        undefined,
        new Set(errors as unknown[]),
        message,
      ) as AggregateError;
      return [
        e instanceof AggregateError,
        e.name,
        e.message,
        e.errors,
        Object.hasOwn(e, "message"),
      ];
    },
  ],
  [
    "WeakRefConstructor",
    fc.tuple(fc.constantFrom(...KEYS)),
    (run, [target]) => {
      const r = run("new WeakRefConstructor", WeakRef, undefined, target) as WeakRef<object>;
      return [r instanceof WeakRef, r.deref() === target];
    },
  ],
  [
    "IteratorConstructor",
    fc.tuple(fc.boolean()),
    (run, [construct]) =>
      run(
        construct ? "new IteratorConstructor" : "IteratorConstructor",
        (globalThis as unknown as { Iterator: unknown }).Iterator,
        undefined,
      ),
  ],
  [
    "FastFunctionPrototypeBind",
    fc.tuple(
      fc.constantFrom("sum", "self", "args"),
      element,
      fc.array(element, { maxLength: 3 }),
      fc.array(element, { maxLength: 3 }),
    ),
    (run, [which, self, bound, more]) => {
      const targets: Record<string, (...a: unknown[]) => unknown> = {
        sum: (...a) => a.map(String).join("+"),
        self: function (this: unknown) {
          return this;
        },
        args: function (this: unknown, ...a) {
          return [this, a, a.length];
        },
      };
      const target = targets[which as string] as (...a: unknown[]) => unknown;
      const f = run(
        "FastFunctionPrototypeBind",
        Function.prototype.bind,
        target,
        self,
        ...(bound as unknown[]),
      ) as (...a: unknown[]) => unknown;
      return [f.name, f.length, f(...(more as unknown[]))];
    },
  ],
  [
    "ProxyConstructor",
    fc.tuple(
      record,
      fc.constantFrom("plain", "get", "has", "throws"),
      fc.array(fc.oneof(short, fc.constant("k")), { maxLength: 4 }),
    ),
    (run, [target, h, keys]) => {
      const handlers: Record<string, object> = {
        plain: {},
        get: { get: (t: Record<string, unknown>, k: string) => (k in t ? [t[k]] : "missing") },
        has: { has: (_: unknown, k: string) => k.length % 2 === 0 },
        throws: {
          get: () => {
            throw new RangeError("trap");
          },
        },
      };
      const p = run(
        "new ProxyConstructor",
        Proxy,
        undefined,
        { ...(target as object) },
        handlers[h as string],
      ) as Record<string, unknown>;
      return (keys as string[]).map((k) => {
        try {
          return [p[k], k in p];
        } catch (e) {
          return (e as Error).message;
        }
      });
    },
  ],
  [
    "ProxyRevocable",
    fc.tuple(record, fc.boolean()),
    (run, [target, revoke]) => {
      const r = run("ProxyRevocable", Proxy.revocable, Proxy, { ...(target as object) }, {}) as {
        proxy: object;
        revoke: () => void;
      };
      if (revoke) r.revoke();
      try {
        return Object.keys(r.proxy);
      } catch (e) {
        return (e as Error).constructor.name;
      }
    },
  ],
  [
    "PromiseConstructor",
    fc.tuple(fc.constantFrom(...Object.keys(EXECUTORS)), settledValue),
    (run, [e, v]) =>
      run(
        "new PromiseConstructor",
        Promise,
        undefined,
        (EXECUTORS[e as string] as (v: unknown) => unknown)(v),
      ),
  ],
];
for (const [builtin, inputs, run] of PROMISE_CASES) {
  if (only !== undefined && !new RegExp(only).test(builtin)) continue;
  process.stderr.write(`${builtin}\n`);
  try {
    await fc.assert(
      fc.asyncProperty(inputs, async (xs) => {
        // A call that throws: the addon reports only that the built-in threw, so a throw is a throw.
        const outcome = (invoke: Invoke): Promise<unknown> => {
          try {
            return settle(run(invoke, xs));
          } catch {
            return Promise.resolve({ threw: true });
          }
        };
        const expected = await outcome(native);
        const got = await outcome(raised);
        if (!same(got, expected))
          throw new Error(
            `${builtin}: got ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`,
          );
      }),
      { numRuns: 200 },
    );
    results.push({ builtin, ok: true });
  } catch (e) {
    const cause = (e as { cause?: unknown }).cause;
    const why = cause instanceof Error ? `\n${cause.message}` : "";
    results.push({
      builtin,
      ok: false,
      error: `${String((e as Error).message)}${why}`.slice(0, 2000),
    });
  }
}
// Code stubs: BigInt's operators and String's comparisons and conversion, with their descriptor's
// parameters (stub(name, ...args)), against the operator each is. A throw is a throw.
const stub = (
  createRequire(import.meta.url)(process.argv[2] as string) as {
    stub: (name: string, ...args: unknown[]) => unknown;
  }
).stub;
const big = fc.oneof(
  fc.bigInt({ min: -(2n ** 130n), max: 2n ** 130n }),
  fc.bigInt({ min: -9n, max: 9n }),
  fc.constantFrom(0n, -1n, 2n ** 63n, -(2n ** 64n), 2n ** 64n - 1n),
);
const shift = fc.bigInt({ min: -200n, max: 200n });
const STUBS: readonly [string, fc.Arbitrary<unknown[]>, (...xs: never[]) => unknown][] = [
  ["BigIntAdd", fc.tuple(big, big), (a: bigint, b: bigint) => a + b],
  ["BigIntSubtract", fc.tuple(big, big), (a: bigint, b: bigint) => a - b],
  ["BigIntMultiply", fc.tuple(big, big), (a: bigint, b: bigint) => a * b],
  ["BigIntDivide", fc.tuple(big, big), (a: bigint, b: bigint) => a / b],
  ["BigIntModulus", fc.tuple(big, big), (a: bigint, b: bigint) => a % b],
  ["BigIntBitwiseAnd", fc.tuple(big, big), (a: bigint, b: bigint) => a & b],
  ["BigIntBitwiseOr", fc.tuple(big, big), (a: bigint, b: bigint) => a | b],
  ["BigIntBitwiseXor", fc.tuple(big, big), (a: bigint, b: bigint) => a ^ b],
  ["BigIntShiftLeft", fc.tuple(big, shift), (a: bigint, b: bigint) => a << b],
  ["BigIntShiftRight", fc.tuple(big, shift), (a: bigint, b: bigint) => a >> b],
  ["BigIntUnaryMinus", fc.tuple(big), (a: bigint) => -a],
  ["BigIntLessThan", fc.tuple(big, big), (a: bigint, b: bigint) => a < b],
  ["BigIntLessThanOrEqual", fc.tuple(big, big), (a: bigint, b: bigint) => a <= b],
  ["BigIntGreaterThan", fc.tuple(big, big), (a: bigint, b: bigint) => a > b],
  ["BigIntGreaterThanOrEqual", fc.tuple(big, big), (a: bigint, b: bigint) => a >= b],
  ["StringLessThan", fc.tuple(text, text), (a: string, b: string) => a < b],
  ["StringLessThanOrEqual", fc.tuple(text, text), (a: string, b: string) => a <= b],
  ["StringGreaterThan", fc.tuple(text, text), (a: string, b: string) => a > b],
  ["StringGreaterThanOrEqual", fc.tuple(text, text), (a: string, b: string) => a >= b],
  [
    "StringToNumber",
    fc.tuple(
      fc.oneof(
        text,
        fc.constantFrom("12", " 0x1F ", "1e3", "-0", "Infinity", "0b101", "1_0", "", "  "),
      ),
    ),
    (s: string) => Number(s),
  ],
];
const outcomeOf = (f: () => unknown): unknown => {
  try {
    return { ok: f() };
  } catch {
    return { threw: true };
  }
};
for (const [builtin, inputs, op] of STUBS) {
  if (only !== undefined && !new RegExp(only).test(builtin)) continue;
  process.stderr.write(`${builtin}\n`);
  try {
    fc.assert(
      fc.property(inputs, (xs) => {
        const expected = outcomeOf(() => (op as (...a: unknown[]) => unknown)(...xs));
        gc();
        const got = outcomeOf(() => stub(builtin, ...xs));
        if (!same(got, expected))
          throw new Error(
            `${builtin}: got ${String(Object.values(got as object)[0])}, expected ${String(Object.values(expected as object)[0])}`,
          );
      }),
      { numRuns: 200 },
    );
    results.push({ builtin, ok: true });
  } catch (e) {
    const cause = (e as { cause?: unknown }).cause;
    const why = cause instanceof Error ? `\n${cause.message}` : "";
    results.push({
      builtin,
      ok: false,
      error: `${String((e as Error).message)}${why}`.slice(0, 2000),
    });
  }
}
process.stdout.write(`${JSON.stringify(results)}\n`);
