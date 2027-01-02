/**
 * Behavior: run a newly written function on fixed inputs and compare its outputs with the outputs
 * stored definitions recorded on the same inputs, to find code that already behaves the same.
 *
 * @decision DEC-MCP-BEHAVIOR-001
 * @title Dedup by observed behavior, against recorded outputs, running only the new code
 * @status decided (lane:reuse; evidence in bench/B15-upsert-dedup)
 * @rationale
 *   B15 found the stored twin of a newly written function 97% of the time by combining text
 *   search with a behavioral fingerprint (outputs on fixed probe inputs and on examples), and
 *   its "near" verdict names the input where two plausible implementations disagree. Here the
 *   stored side is not run: scripts/build-behavior-index.mjs records each stored definition's
 *   outputs once (on probeArgs(arity) and on its own examples), and the check runs only the new
 *   code. The probe values, the tagged-value codec and the verdict rules are the same as B15's;
 *   a test pins the codec and probes against the bench's.
 *
 *   The new code runs in a node:vm context with no host globals and a per-call timeout. vm is
 *   not a security boundary: this is the caller's own code, checked on the caller's machine.
 *   TypeScript is stripped with node:module stripTypeScriptTypes (no typescript dependency).
 *   "Equivalent" is observed on finitely many inputs: evidence, not proof. Probes alone gave
 *   9.7% false equivalence in B15, so the result says how many informative inputs agreed.
 */

import { createHash } from "node:crypto";
import * as nodeModule from "node:module";
import vm from "node:vm";

/** Per-call time limit for the new code, in milliseconds. */
export const CALL_TIMEOUT_MS = 200;
/** Informative agreements needed before a verdict other than inconclusive. */
export const MIN_INFORMATIVE = 3;
/** Agreement a "near" verdict needs. */
export const NEAR_AGREEMENT = 0.8;
/** Output keys longer than this are stored as a hash. */
export const MAX_KEY_CHARS = 120;

// The tagged-value codec (identical to bench/B12-need-to-code/harness/sandbox.mjs).
export const CODEC = `
var __enc = function enc(v, depth) {
  depth = depth || 0;
  if (depth > 20) return { $type: "deep" };
  if (v === undefined) return { $type: "undefined" };
  if (typeof v === "number") {
    if (Number.isNaN(v)) return { $type: "NaN" };
    if (v === Infinity) return { $type: "Infinity" };
    if (v === -Infinity) return { $type: "-Infinity" };
    if (Object.is(v, -0)) return { $type: "-0" };
    return v;
  }
  if (typeof v === "bigint") return { $bigint: String(v) };
  if (typeof v === "function") return { $type: "function" };
  if (typeof v === "symbol") return { $type: "symbol" };
  if (v === null || typeof v !== "object") return v;
  if (typeof v.then === "function") {
    try { v.then(null, function () {}); } catch (e) {}
    return { $type: "promise" };
  }
  if (v instanceof Date) return { $date: Number.isNaN(v.getTime()) ? "Invalid" : v.toISOString() };
  if (v instanceof Uint8Array) return { $bytes: Array.from(v) };
  if (ArrayBuffer.isView(v) || v instanceof ArrayBuffer) {
    var kind = v instanceof ArrayBuffer ? "ArrayBuffer" : v instanceof DataView ? "DataView" : Object.prototype.toString.call(v).slice(8, -1);
    var items = v instanceof ArrayBuffer ? new Uint8Array(v) : v instanceof DataView ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength) : v;
    return { $typed: [kind, Array.from(items, function (e) { return enc(e, depth + 1); })] };
  }
  if (v instanceof Map) return { $map: Array.from(v, function (e) { return [enc(e[0], depth + 1), enc(e[1], depth + 1)]; }) };
  if (v instanceof Set) return { $set: Array.from(v, function (e) { return enc(e, depth + 1); }) };
  if (v instanceof RegExp) return { $regexp: String(v) };
  if (v instanceof Error) return { $error: v.message ? v.name + ": " + v.message : v.name };
  if (Array.isArray(v)) {
    var list = [];
    for (var i = 0; i < v.length; i++) list.push(i in v ? enc(v[i], depth + 1) : { $type: "hole" });
    return list;
  }
  var out = {};
  Object.keys(v).sort().forEach(function (k) { out[k] = enc(v[k], depth + 1); });
  var proto = Object.getPrototypeOf(v);
  if (proto !== null && proto !== Object.prototype) {
    var name = proto.constructor && typeof proto.constructor.name === "string" ? proto.constructor.name : "";
    return { $class: [name, out] };
  }
  return out;
};
var __dec = function dec(v) {
  if (Array.isArray(v)) return v.map(dec);
  if (v === null || typeof v !== "object") return v;
  if (v.$type === "undefined") return undefined;
  if (v.$type === "NaN") return NaN;
  if (v.$type === "Infinity") return Infinity;
  if (v.$type === "-Infinity") return -Infinity;
  if (v.$type === "-0") return -0;
  if ("$date" in v) return new Date(v.$date);
  if ("$bytes" in v) return Uint8Array.from(v.$bytes);
  if ("$map" in v) return new Map(v.$map.map(function (e) { return [dec(e[0]), dec(e[1])]; }));
  if ("$set" in v) return new Set(v.$set.map(dec));
  if ("$bigint" in v) return BigInt(v.$bigint);
  var out = {};
  Object.keys(v).forEach(function (k) { out[k] = dec(v[k]); });
  return out;
};
`;

/** The `$type` values `__dec` reads in an argument. */
const READ_TYPES = new Set(["undefined", "NaN", "Infinity", "-Infinity", "-0"]);
/** And those an expected result may also name, since `__enc` writes them for an output. */
const OUTPUT_TYPES = new Set([...READ_TYPES, "deep", "function", "symbol", "promise", "hole"]);

/** The tagged forms the runner reads, as the refusal names them. */
export const TAGGED_FORMS =
  'bytes (a Uint8Array or Buffer) as { "$bytes": [97, 98, 99] }, a BigInt as { "$bigint": "123" }, a Date as { "$date": "2024-01-31T00:00:00.000Z" }, a Map as { "$map": [[key, value], ...] } and a Set as { "$set": [...] } (entries in insertion order, which is part of the value), and undefined, NaN, Infinity, -Infinity or -0 as { "$type": "undefined" } and so on';

const isByte = (x: unknown): boolean =>
  typeof x === "number" && Number.isInteger(x) && x >= 0 && x <= 255;

/**
 * Where an example's value is a tagged form the runner does not read, what is wrong with it; null
 * when every value is read as written (the steward, #2347 12-29 18:45: 47 of 60 `sha1-digest`
 * sessions wrote bytes as `{ "$type": "Uint8Array", "0": 97, ... }`, which `__dec` passes on as a
 * plain object, so the right module "failed" their examples). Refused by name, not guessed at: a
 * `$type` the codec does not read, or one of its own tags in a shape it cannot decode. Other `$` keys
 * (`{ "$gt": 5 }`) are plain JSON objects and are run as such.
 */
export function unreadValue(v: unknown, at: string, output = false): string | null {
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      const why = unreadValue(v[i], `${at}[${i}]`, output);
      if (why !== null) return why;
    }
    return null;
  }
  if (v === null || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const shown = JSON.stringify(o).slice(0, 80);
  const refuse = (what: string): string =>
    `${at} is ${shown}, ${what}: this is not a form the runner reads. Write ${TAGGED_FORMS}.`;
  if ("$type" in o) {
    const known = (output ? OUTPUT_TYPES : READ_TYPES).has(String(o.$type));
    if (!known)
      return refuse(
        /array|buffer|byte/i.test(String(o.$type))
          ? `a "$type" of ${JSON.stringify(o.$type)}; bytes are written as { "$bytes": [...] }`
          : `a "$type" of ${JSON.stringify(o.$type)}`,
      );
    if (Object.keys(o).length > 1) return refuse(`"$type" beside other keys`);
    return null;
  }
  if ("$bytes" in o && !(Array.isArray(o.$bytes) && o.$bytes.every(isByte)))
    return refuse(`"$bytes" not a list of integers from 0 to 255`);
  if ("$bigint" in o && !(typeof o.$bigint === "string" && /^-?\d+$/.test(o.$bigint)))
    return refuse(`"$bigint" not a string of digits`);
  if ("$date" in o && typeof o.$date !== "string") return refuse(`"$date" not a string`);
  if (
    "$date" in o &&
    Number.isNaN(Date.parse(o.$date as string)) &&
    !(output && o.$date === "Invalid")
  )
    return refuse(`"$date" not a date the runner can read; write an ISO time`);
  // Forms the runner writes for a result but cannot rebuild as an argument (the steward, #1667
  // 12-30 20:25): refused by name, not passed on as a plain object.
  if (!output)
    for (const k of ["$regexp", "$error", "$typed", "$class"])
      if (k in o)
        return refuse(
          `"${k}" in an argument: the runner writes it for a result and cannot pass one in`,
        );
  if (
    "$map" in o &&
    !(Array.isArray(o.$map) && o.$map.every((e) => Array.isArray(e) && e.length === 2))
  )
    return refuse(`"$map" not a list of [key, value] pairs`);
  if ("$set" in o && !Array.isArray(o.$set)) return refuse(`"$set" not a list`);
  for (const [k, x] of Object.entries(o)) {
    const why = unreadValue(x, `${at}.${k}`, output);
    if (why !== null) return why;
  }
  return null;
}

/** The first example whose arguments or expected result the runner cannot read, or null. */
export function unreadExamples(
  examples: readonly { args?: unknown; returns?: unknown }[] | undefined,
  name = "examples",
): string | null {
  for (const [i, e] of (examples ?? []).entries()) {
    const why =
      unreadValue(e?.args, `${name}[${i}].args`) ??
      ("returns" in (e ?? {}) ? unreadValue(e.returns, `${name}[${i}].returns`, true) : null);
    if (why !== null) return why;
  }
  return null;
}

/**
 * Deterministic web globals the sandbox offers (the steward, #1667 12-29 20:25): TextEncoder (with
 * encodeInto), TextDecoder (UTF-8, fatal and ignoreBOM), atob and btoa. Written in JS and run in the
 * sandbox's own realm, so no host object crosses in (a host constructor would hand the code the
 * outer realm's Function). Checked against Node's own in behavior.test.ts. 13 of set 5's pinned
 * roots did not load without TextEncoder, so a lookup could not decide on them by running them.
 */
export const SHIMS = String.raw`
// Deterministic web globals, written in JS so they live in the sandbox's own realm.
(function (g) {
  "use strict";
  // Code points of a string, with an unpaired surrogate as U+FFFD (as TextEncoder does).
  function codePoint(s, i) {
    var c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      var d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) return [0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00), 2];
    }
    if (c >= 0xd800 && c <= 0xdfff) return [0xfffd, 1];
    return [c, 1];
  }
  function utf8(cp, out) {
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    else
      out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
  }
  function TextEncoder() {
    if (!(this instanceof TextEncoder)) throw new TypeError("Constructor TextEncoder requires 'new'");
  }
  Object.defineProperty(TextEncoder.prototype, "encoding", { get: function () { return "utf-8"; } });
  TextEncoder.prototype.encode = function (input) {
    var s = input === undefined ? "" : String(input);
    var out = [];
    for (var i = 0; i < s.length; ) {
      var r = codePoint(s, i);
      utf8(r[0], out);
      i += r[1];
    }
    return new Uint8Array(out);
  };
  TextEncoder.prototype.encodeInto = function (input, dest) {
    if (!(dest instanceof Uint8Array)) throw new TypeError("The \"dest\" argument must be an instance of Uint8Array.");
    var s = String(input);
    var read = 0;
    var written = 0;
    for (var i = 0; i < s.length; ) {
      var r = codePoint(s, i);
      var bytes = [];
      utf8(r[0], bytes);
      if (written + bytes.length > dest.length) break;
      for (var j = 0; j < bytes.length; j++) dest[written++] = bytes[j];
      i += r[1];
      read += r[1];
    }
    return { read: read, written: written };
  };

  function TextDecoder(label, options) {
    if (!(this instanceof TextDecoder)) throw new TypeError("Constructor TextDecoder requires 'new'");
    var l = label === undefined ? "utf-8" : String(label).trim().toLowerCase();
    if (l !== "utf-8" && l !== "utf8" && l !== "unicode-1-1-utf-8")
      throw new RangeError('The "' + label + '" encoding is not supported');
    this._fatal = !!(options && options.fatal);
    this._ignoreBOM = !!(options && options.ignoreBOM);
  }
  Object.defineProperty(TextDecoder.prototype, "encoding", { get: function () { return "utf-8"; } });
  Object.defineProperty(TextDecoder.prototype, "fatal", { get: function () { return this._fatal; } });
  Object.defineProperty(TextDecoder.prototype, "ignoreBOM", { get: function () { return this._ignoreBOM; } });
  TextDecoder.prototype.decode = function (input) {
    var b;
    if (input === undefined) b = new Uint8Array(0);
    else if (input instanceof ArrayBuffer) b = new Uint8Array(input);
    else if (ArrayBuffer.isView(input)) b = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    else throw new TypeError('The "input" argument must be an instance of ArrayBuffer or ArrayBufferView.');
    var fatal = this._fatal;
    var out = "";
    var cps = [];
    var flush = function () {
      out += String.fromCodePoint.apply(null, cps);
      cps = [];
    };
    var bad = function () {
      if (fatal) throw new TypeError("The encoded data was not valid for encoding utf-8");
      cps.push(0xfffd);
    };
    // The WHATWG UTF-8 decoder: each maximal ill-formed subpart becomes one U+FFFD.
    var i = 0;
    var n = b.length;
    while (i < n) {
      var x = b[i];
      if (x < 0x80) {
        cps.push(x);
        i++;
      } else {
        var need;
        var lower = 0x80;
        var upper = 0xbf;
        var cp;
        if (x >= 0xc2 && x <= 0xdf) { need = 1; cp = x & 0x1f; }
        else if (x >= 0xe0 && x <= 0xef) {
          need = 2; cp = x & 0xf;
          if (x === 0xe0) lower = 0xa0;
          if (x === 0xed) upper = 0x9f;
        } else if (x >= 0xf0 && x <= 0xf4) {
          need = 3; cp = x & 0x7;
          if (x === 0xf0) lower = 0x90;
          if (x === 0xf4) upper = 0x8f;
        } else { bad(); i++; continue; }
        var j = 1;
        var ok = true;
        for (; j <= need; j++) {
          var y = b[i + j];
          if (i + j >= n || y < lower || y > upper) { ok = false; break; }
          lower = 0x80;
          upper = 0xbf;
          cp = (cp << 6) | (y & 0x3f);
        }
        if (ok) { cps.push(cp); i += need + 1; }
        else { bad(); i += j; }
      }
      if (cps.length > 4096) flush();
    }
    flush();
    if (!this._ignoreBOM && out.charCodeAt(0) === 0xfeff) out = out.slice(1);
    return out;
  };

  var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  function invalid(msg) {
    var e = new Error(msg);
    e.name = "InvalidCharacterError";
    return e;
  }
  function btoa(input) {
    if (arguments.length === 0) throw new TypeError('The "data" argument must be specified');
    var s = String(input);
    var out = "";
    for (var i = 0; i < s.length; i += 3) {
      var a = s.charCodeAt(i);
      var b2 = i + 1 < s.length ? s.charCodeAt(i + 1) : -1;
      var c = i + 2 < s.length ? s.charCodeAt(i + 2) : -1;
      if (a > 255 || b2 > 255 || c > 255) throw invalid("Invalid character");
      out += B64[a >> 2];
      out += B64[((a & 3) << 4) | (b2 < 0 ? 0 : b2 >> 4)];
      out += b2 < 0 ? "=" : B64[((b2 & 15) << 2) | (c < 0 ? 0 : c >> 6)];
      out += c < 0 ? "=" : B64[c & 63];
    }
    return out;
  }
  function atob(input) {
    if (arguments.length === 0) throw new TypeError('The "data" argument must be specified');
    var s = String(input).replace(/[\t\n\f\r ]/g, "");
    if (s.length % 4 === 0) s = s.replace(/==?$/, "");
    if (s.length % 4 === 1 || /[^A-Za-z0-9+/]/.test(s)) throw invalid("The string to be decoded is not correctly encoded.");
    var out = "";
    var buf = 0;
    var bits = 0;
    for (var i = 0; i < s.length; i++) {
      buf = (buf << 6) | B64.indexOf(s[i]);
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out += String.fromCharCode((buf >> bits) & 255);
      }
    }
    return out;
  }
  var define = function (name, value) {
    Object.defineProperty(g, name, { value: value, writable: true, configurable: true, enumerable: false });
  };
  define("TextEncoder", TextEncoder);
  define("TextDecoder", TextDecoder);
  define("btoa", btoa);
  define("atob", atob);
})(globalThis);
`;

// Probe values and argument patterns (identical to bench/B12-need-to-code/harness/cards.mjs).
type Tagged = unknown;
const P: Record<string, readonly Tagged[]> = {
  s: [
    "abc",
    "",
    "Hello World",
    "kitten",
    "2024-01-31",
    "1.5h",
    "a/b~c",
    "109156be-c4fb-41ea-b1b4-efe1671c5836",
  ],
  n: [3, 0, -2, 2.5, 1000, 255],
  a: [
    [1, 2, 3],
    [],
    ["b", "a", "c"],
    [
      ["a", "b"],
      ["b", "c"],
    ],
  ],
  o: [{ a: 1, b: { c: 2 } }, {}],
  d: [{ $date: "2024-01-31T12:00:00.000Z" }],
  b: [true],
};
const PATTERNS: Record<number, readonly (readonly string[])[]> = {
  0: [[]],
  1: [["s"], ["n"], ["a"], ["o"], ["d"], ["b"]],
  2: [
    ["s", "s"],
    ["n", "n"],
    ["a", "n"],
    ["s", "n"],
    ["o", "s"],
    ["a", "a"],
    ["d", "n"],
    ["d", "d"],
    ["a", "s"],
  ],
  3: [
    ["n", "n", "n"],
    ["s", "n", "n"],
    ["a", "n", "n"],
    ["s", "s", "s"],
    ["o", "s", "s"],
    ["d", "n", "n"],
  ],
};
const MAX_CALLS = 64;
const ROUNDS_BY_ARITY = [1, 8, 5, 4];

/** Probe argument lists for an arity (tagged JSON), the same for every caller. */
export function probeArgs(arity: number): Tagged[][] {
  const pats = PATTERNS[Math.min(arity, 3)] ?? PATTERNS[3] ?? [];
  const rounds = ROUNDS_BY_ARITY[Math.min(arity, 3)] ?? 4;
  const out: Tagged[][] = [];
  for (let i = 0; i < rounds; i++)
    for (const pat of pats)
      out.push(
        pat.map((k, j) => {
          const pool = P[k] ?? [];
          return pool[(i + j) % pool.length];
        }),
      );
  return out.slice(0, MAX_CALLS);
}

/** Whether a tagged output says the call did not really work (as B12's cards define it). */
export function degenerate(v: Tagged): boolean {
  if (Array.isArray(v)) return v.some(degenerate);
  if (v !== null && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if ("$map" in o) return (o.$map as Tagged[][]).some((e) => e.some(degenerate));
    if ("$set" in o) return (o.$set as Tagged[]).some(degenerate);
    if (o.$type !== undefined)
      return ["undefined", "promise", "function", "symbol", "deep", "NaN"].includes(
        String(o.$type),
      );
    if ("$date" in o) return o.$date === "Invalid";
    if (["$bytes", "$bigint", "$regexp", "$error"].some((k) => k in o)) return false;
    if ("$typed" in o) return ((o.$typed as Tagged[])[1] as Tagged[]).some(degenerate);
    if ("$class" in o) return degenerate((o.$class as Tagged[])[1] as Tagged);
    return Object.values(o).some(degenerate);
  }
  return typeof v === "string" && /NaN|undefined|\[object /.test(v);
}

const kindOf = (v: Tagged): string =>
  Array.isArray(v)
    ? "array"
    : v !== null && typeof v === "object"
      ? "$date" in (v as object)
        ? "date"
        : "$bytes" in (v as object)
          ? "bytes"
          : "object"
      : typeof v;

/** A declared type that holds bytes: a typed byte array, a Buffer, or a list of numbers read as one. */
const BYTES_TYPE =
  /^(?:readonly\s+)?(?:Uint8Array|Uint8ClampedArray|Buffer|ArrayBuffer)(?:<[^>]*>)?$/;
const BYTE_LIST_TYPE = /^ArrayLike<number>$/;

/** The kinds a declared parameter type admits, or null for any. */
export function kindsOf(type: string | undefined): Set<string> | null {
  const t = String(type ?? "").trim();
  if (!t || /\bany\b|\bunknown\b|^[A-Z]$|^T\b/.test(t)) return null;
  // Bytes (#2793 P3): a byte array is passed as { "$bytes": [...] }; `ArrayLike<number>` takes a list too.
  if (BYTES_TYPE.test(t)) return new Set(["bytes"]);
  if (BYTE_LIST_TYPE.test(t)) return new Set(["bytes", "array"]);
  if (!/\|/.test(t) && /(\[\]|^Array<.*>|^readonly .*|^\[.*\])$/.test(t)) return new Set(["array"]);
  const kinds = new Set<string>();
  if (/\bstring\b|["'`]/.test(t)) kinds.add("string");
  if (/\bnumber\b|\bbigint\b/.test(t)) kinds.add("number");
  if (/\bboolean\b/.test(t)) kinds.add("boolean");
  if (/\[\]|\bArray\b|^\[|\breadonly\b/.test(t)) kinds.add("array");
  if (/\bDate\b/.test(t)) kinds.add("date");
  if (/^\{|\bRecord\b|\bobject\b|\bMap\b|\bSet\b/.test(t)) kinds.add("object");
  return kinds.size === 0 ? null : kinds;
}

/** Whether a value fits a declared type; for `T[]`, each element must fit T. */
export function fitsType(v: Tagged, type: string | undefined): boolean {
  const kinds = kindsOf(type);
  if (!kinds) return true;
  if (!kinds.has(kindOf(v))) return false;
  const t = String(type).trim();
  const elem = /^(?:readonly\s+)?(.+)\[\]$/.exec(t)?.[1] ?? /^Array<(.+)>$/.exec(t)?.[1];
  if (Array.isArray(v) && elem && !/\|/.test(t))
    return v.every((x) => fitsType(x, elem.replace(/^\((.*)\)$/, "$1")));
  return true;
}

/** Whether an argument list fits the declared parameter types. */
export function fitsTypes(args: readonly Tagged[], paramTypes: readonly string[] = []): boolean {
  return args.every((v, i) => fitsType(v, paramTypes[i]));
}

/** The comparison key of a tagged output: its JSON, or a hash of it when long. */
export function outputKey(v: Tagged): string {
  const json = JSON.stringify(v) ?? "undefined";
  return json.length <= MAX_KEY_CHARS
    ? json
    : `#${createHash("sha256").update(json).digest("hex").slice(0, 16)}`;
}

let codecContext: vm.Context | undefined;

let rejectionGuard = false;

/**
 * A fresh context for sandboxed code. A promise the code makes and drops can reject after `call`
 * has returned: the job runs in the host's microtask queue, and a `vm` context shares the
 * isolate's rejection tracking, so Node would end the process for it. core-js@2's Promise
 * internals do this, probed by the shave's fingerprints, after the shave has stored everything
 * (#1667, 07:00 UTC 01-02). `microtaskMode: "afterEvaluate"` does not prevent it.
 *
 * So the first sandbox installs one listener. It drops a rejection of a promise made in another
 * realm: only a sandbox makes one. It rethrows the host's own rejections, which is what Node does
 * by default, unless another listener is installed and handles them.
 */
function sandboxContext(): vm.Context {
  if (!rejectionGuard) {
    rejectionGuard = true;
    process.on("unhandledRejection", (reason, promise) => {
      if (Object.getPrototypeOf(promise) !== Promise.prototype) return;
      if (process.listenerCount("unhandledRejection") === 1) throw reason;
    });
  }
  return vm.createContext({});
}

/**
 * The comparison key of a plain JSON value, encoded as a call's output is (#1569): an example's
 * expected result, compared with what a candidate returns.
 */
export function valueKey(value: unknown): string {
  return outputKey(valueTagged(value));
}

/** A plain JSON value encoded as a call's output is: what valueKey keys. */
export function valueTagged(value: unknown): Tagged {
  if (value === undefined) return { $type: "undefined" } as Tagged;
  if (codecContext === undefined) {
    codecContext = sandboxContext();
    vm.runInContext(CODEC, codecContext);
  }
  const json = JSON.stringify(value);
  // An example's value is compared with every candidate's result: encode it once, not once a
  // candidate (each encoding is a run in the codec's context, and a lookup has a time budget).
  const seen = taggedByJson.get(json);
  if (seen !== undefined) return JSON.parse(seen) as Tagged;
  const ctx = codecContext as { __valueJson?: string };
  ctx.__valueJson = json;
  const out = vm.runInContext(
    "JSON.stringify(__enc(JSON.parse(__valueJson)))",
    codecContext,
  ) as string;
  if (taggedByJson.size >= 1000) taggedByJson.clear();
  taggedByJson.set(json, out);
  return JSON.parse(out) as Tagged;
}
const taggedByJson = new Map<string, string>();

/**
 * Whether an encoded value holds `undefined` or a function anywhere: only then can a left-out key
 * matter.
 */
function holdsUndefined(v: unknown): boolean {
  if (Array.isArray(v)) return v.some(holdsUndefined);
  if (v === null || typeof v !== "object") return false;
  if (isUndefinedTag(v) || isFunctionTag(v)) return true;
  return Object.values(v).some(holdsUndefined);
}

/** The codec's own tagged forms: one key, one of these. */
const TAG_KEYS = new Set([
  "$type",
  "$bigint",
  "$date",
  "$bytes",
  "$map",
  "$set",
  "$regexp",
  "$error",
  "$typed",
  "$class",
]);

/** A plain object as the codec writes one: not an array, not one of its tagged forms. */
function plainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const keys = Object.keys(v);
  return !(keys.length === 1 && TAG_KEYS.has(keys[0] as string));
}

const isUndefinedTag = (v: unknown): boolean =>
  v !== null &&
  typeof v === "object" &&
  !Array.isArray(v) &&
  Object.keys(v).length === 1 &&
  (v as { $type?: unknown }).$type === "undefined";

const isFunctionTag = (v: unknown): boolean =>
  v !== null &&
  typeof v === "object" &&
  !Array.isArray(v) &&
  Object.keys(v).length === 1 &&
  (v as { $type?: unknown }).$type === "function";

/**
 * `actual` without the object keys that hold `undefined` and that `expected` leaves out, at any
 * depth (#1667, the steward 12-30 19:26): an example written as JSON cannot keep a key whose value
 * is `undefined` unless it is written as { "$type": "undefined" }, and on set 6's `patch-reverse`
 * 28 of 29 sessions left such keys out (or wrote null), so the right module "failed" every example.
 * Only those keys go: a key the example leaves out that holds a value stays, and still differs.
 * A key holding a function goes on the same terms (set 7's `parse-text-patch-hunks`, #1667 01-01):
 * JSON cannot write a function either, and `diff-match-patch-es` sets a `toString` on each hunk it
 * returns, so the right module "failed" the task's own example by that one key.
 */
export function withoutUnstatedUndefined(actual: Tagged, expected: Tagged): Tagged {
  if (Array.isArray(actual) && Array.isArray(expected) && actual.length === expected.length)
    return actual.map((x, i) => withoutUnstatedUndefined(x, expected[i]));
  if (!plainObject(actual) || !plainObject(expected)) return actual;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(actual)) {
    if (!Object.hasOwn(expected, k)) {
      if (!isUndefinedTag(actual[k]) && !isFunctionTag(actual[k])) out[k] = actual[k];
      continue;
    }
    out[k] = withoutUnstatedUndefined(actual[k], expected[k]);
  }
  return out;
}

/**
 * Whether a call's result is what an example states: the same key, or the same once the result's
 * object keys that hold `undefined` or a function and that the example leaves out are set aside
 * (withoutUnstatedUndefined). `null` is not `undefined`: see undefinedWrittenAsNull.
 */
export function matchesReturns(
  run:
    | { readonly ok: true; readonly key: string; readonly value?: unknown }
    | { readonly ok: false },
  expected: unknown,
): boolean {
  if (!run.ok) return false;
  const want = valueKey(expected);
  if (run.key === want) return true;
  if (run.value === undefined || !holdsUndefined(run.value)) return false;
  return outputKey(withoutUnstatedUndefined(run.value, valueTagged(expected))) === want;
}

/**
 * Where the only difference between a result and an example is that the example writes `null` for
 * an object key the result holds as `undefined`: those keys' paths (`isCreate`, `hunks[0].x`), so
 * the answer can say so and name them. Null when anything else differs too, or nothing does.
 */
export function undefinedWrittenAsNull(actual: Tagged, expected: Tagged): string[] | null {
  const paths: string[] = [];
  const fix = (a: unknown, e: unknown, at: string): unknown => {
    if (Array.isArray(a) && Array.isArray(e) && a.length === e.length)
      return e.map((x, i) => fix(a[i], x, `${at}[${i}]`));
    if (!plainObject(a) || !plainObject(e)) return e;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(e)) {
      const path = at === "" ? k : `${at}.${k}`;
      if (e[k] === null && Object.hasOwn(a, k) && isUndefinedTag(a[k])) {
        paths.push(path);
        out[k] = a[k];
      } else out[k] = Object.hasOwn(a, k) ? fix(a[k], e[k], path) : e[k];
    }
    return out;
  };
  const fixed = fix(actual, expected, "") as Tagged;
  if (paths.length === 0) return null;
  return outputKey(withoutUnstatedUndefined(actual, fixed)) === outputKey(fixed) ? paths : null;
}

/** A recorded call: the output's key and whether it is informative, or the error name. */
export type Run =
  | {
      ok: true;
      key: string;
      informative: boolean;
      /** The tagged output itself, for comparisons a key alone cannot make (matchesReturns). */
      value?: Tagged;
    }
  | { ok: false; error: string };

/** A function loaded in a sandbox. */
export interface Loaded {
  readonly context: vm.Context;
  readonly fn: unknown;
  readonly arity: number;
  /** The name it was loaded by, when loaded from source (loadFunction). */
  readonly name?: string;
  /**
   * Which of its parameters are declared `bigint` (a raised C function's 64-bit integers, #2130),
   * where the source declares the function with types; the C adapter passes those as BigInt.
   */
  readonly bigints?: readonly boolean[];
}

export const stripTypes = (code: string): string => {
  const strip = (nodeModule as unknown as { stripTypeScriptTypes?: (s: string) => string })
    .stripTypeScriptTypes;
  if (typeof strip !== "function")
    throw new Error("this Node has no stripTypeScriptTypes; pass JavaScript");
  // The API warns that it is experimental; the warning is not the caller's concern.
  const emit = process.emitWarning;
  process.emitWarning = () => {};
  try {
    return strip(code);
  } finally {
    process.emitWarning = emit;
  }
};

/**
 * Why code cannot be judged by running it on examples, when it reaches asynchronous work: an
 * `async` function, an `await`, or a dynamic `import()` (#2024). An example states a value, never
 * a promise, and a promise the code creates and drops rejects after the call returns, outside the
 * sandbox's reach, where it ends the host process. Read from the source text, so a string literal
 * that looks like one can only over-refuse.
 */
export function asynchronousReason(source: string): string | null {
  if (/\bimport\s*\(/.test(source))
    return "it loads code with import(), which the sandbox does not run";
  if (/\basync\s+(?:function\b|\(|[A-Za-z_$][\w$]*\s*(?:=>|\())|\bawait\s/.test(source))
    return "it is asynchronous: an example states a value, not a promise";
  return null;
}

/**
 * Load one function from source (TypeScript or JavaScript; `export` keywords allowed, imports
 * refused) into a fresh context with no host globals. Picks `name`, else the first declared
 * function.
 */
export function loadFunction(
  code: string,
  name?: string,
  options: {
    /**
     * The code defines the `require` it calls (an emitted closure: its CommonJS modules call the
     * closure's own `require` over its table, #2022), so a `require(` reaches nothing outside it.
     */
    readonly ownRequire?: boolean;
  } = {},
): Loaded {
  const requires =
    /\brequire\s*\(/.test(code) &&
    !(options.ownRequire === true && /\bfunction __yk_require\(/.test(code));
  if (/^\s*import\s/m.test(code) || requires)
    throw new Error("the code must be self-contained: no imports");
  // A dynamic import() reaches outside the sandbox. An async function is loaded: `call` reports
  // its promise as the failure `async` and catches its rejection (#2023). A promise dropped inside
  // the code is not caught there. Its rejection is dropped by `sandboxContext`'s listener, so it
  // cannot end the host, and find_modules does not run code that reaches one (#2024).
  if (/\bimport\s*\(/.test(code))
    throw new Error("it loads code with import(), which the sandbox does not run");
  const typed = /:\s*\w|<\w|\binterface\b|\btype\s+\w+\s*=/.test(code);
  let js = typed ? stripTypes(code) : code;
  js = js.replace(/^(\s*)export\s+(default\s+)?/gm, "$1");
  const declared =
    /\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)|\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/.exec(js);
  const pick = name ?? declared?.[1] ?? declared?.[2];
  if (!pick || !/^[A-Za-z_$][\w$]*$/.test(pick)) throw new Error("no function found in the code");
  const context = sandboxContext();
  vm.runInContext(CODEC, context);
  vm.runInContext(SHIMS, context);
  // A C closure's memory helpers, for the C adapter (#2130): bytes in, bytes out.
  vm.runInContext(
    `globalThis.__fn = (function(){ ${js}\n; if (typeof ykBytes === "function" && typeof ykRead === "function") globalThis.__ykC = { put: ykBytes, read: ykRead }; return typeof ${pick} === "function" ? ${pick} : undefined; })();`,
    context,
    { timeout: 2000 },
  );
  const fn = (context as { __fn?: unknown }).__fn;
  if (typeof fn !== "function") throw new Error(`${pick} is not a function`);
  const bigints = typed ? declaredBigints(code, pick) : undefined;
  return { context, fn, arity: fn.length, name: pick, ...(bigints ? { bigints } : {}) };
}

/** Which parameters of `function name(...)` in TypeScript source are declared `bigint`. */
export function declaredBigints(code: string, name: string): boolean[] | undefined {
  const m = new RegExp(`\\bfunction\\s+${name.replace(/\$/g, "\\$")}\\s*\\(([^)]*)\\)`).exec(code);
  if (m === null || (m[1] as string).trim() === "") return undefined;
  const flags = (m[1] as string).split(",").map((p) => /:\s*bigint\s*$/.test(p.trim()));
  return flags.some((f) => f) ? flags : undefined;
}

/**
 * The sandbox a finding's counterexample runs in (#1693; `FindingSandbox` in @yakcc/compile):
 * `name` loaded from `code` in a fresh context with no host globals, the closure's own `require`
 * allowed, called on tagged arguments; the result as JSON, or the failure.
 */
export function findingSandbox(
  code: string,
  name: string,
  args: readonly unknown[],
): { ok: true; value: unknown; key: string } | { ok: false; error: string } {
  let loaded: Loaded;
  try {
    loaded = loadFunction(code, name, { ownRequire: true });
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  const run = call(loaded, args);
  if (!run.ok) return run;
  // (A long result's key is its hash: comparable, not readable.)
  let value: unknown;
  try {
    value = run.key.startsWith("#") ? undefined : (JSON.parse(run.key) as unknown);
  } catch {
    value = undefined;
  }
  return { ok: true, value, key: run.key };
}

/**
 * Call the loaded function on tagged arguments. The sandbox is synchronous: a promise result is
 * the failure `async`, and its rejection is caught, so a candidate that rejects later (an async
 * module reading a global the sandbox lacks) cannot end the host process.
 */
export function call(f: Loaded, args: readonly Tagged[]): Run {
  const ctx = f.context as { __argsJson?: string; __fn?: unknown };
  ctx.__fn = f.fn;
  ctx.__argsJson = JSON.stringify(args);
  try {
    const out = JSON.parse(
      vm.runInContext(
        `JSON.stringify((function(){ try { var out = __fn.apply(undefined, __dec(JSON.parse(__argsJson))); if (out !== null && (typeof out === "object" || typeof out === "function") && typeof out.then === "function") { try { out.then(undefined, function () {}); } catch (e) {} return { ok: false, error: "async" }; } return { ok: true, value: __enc(out) }; } catch (e) { return { ok: false, error: (e && e.name) || "Error" }; } })())`,
        f.context,
        { timeout: CALL_TIMEOUT_MS },
      ) as string,
    ) as { ok: true; value: Tagged } | { ok: false; error: string };
    return out.ok
      ? {
          ok: true,
          key: outputKey(out.value),
          informative: !degenerate(out.value),
          value: out.value,
        }
      : out;
  } catch (err) {
    return {
      ok: false,
      error: /timed out/i.test(String((err as Error)?.message)) ? "timeout" : "host",
    };
  }
}

/**
 * Call the loaded function on several argument lists in one sandboxed run (#2347): each run under
 * a timeout starts a watchdog thread, and on a loaded 4-core machine (8 busy loops) starting one
 * per example was most of a lookup's time. Each result is what `call` gives for that list, in
 * order, in the same context; a run that times out as a whole is made again one call at a time, so
 * a candidate that loops on one example times out on that example alone.
 */
export function callMany(f: Loaded, argsList: readonly (readonly Tagged[])[]): Run[] {
  if (argsList.length <= 1) return argsList.map((args) => call(f, args));
  const ctx = f.context as { __fn?: unknown; __argsListJson?: string };
  ctx.__fn = f.fn;
  ctx.__argsListJson = JSON.stringify(argsList);
  let outs: ({ ok: true; value: Tagged } | { ok: false; error: string })[];
  try {
    outs = JSON.parse(
      vm.runInContext(
        `JSON.stringify(JSON.parse(__argsListJson).map(function (args) { try { var out = __fn.apply(undefined, __dec(args)); if (out !== null && (typeof out === "object" || typeof out === "function") && typeof out.then === "function") { try { out.then(undefined, function () {}); } catch (e) {} return { ok: false, error: "async" }; } return { ok: true, value: __enc(out) }; } catch (e) { return { ok: false, error: (e && e.name) || "Error" }; } }))`,
        f.context,
        { timeout: CALL_TIMEOUT_MS * argsList.length },
      ) as string,
    ) as typeof outs;
  } catch {
    // A timeout, or a result that could not be read back: one call at a time, as before.
    return argsList.map((args) => call(f, args));
  }
  if (!Array.isArray(outs) || outs.length !== argsList.length)
    return argsList.map((args) => call(f, args));
  return outs.map((out) =>
    out.ok
      ? {
          ok: true,
          key: outputKey(out.value),
          informative: !degenerate(out.value),
          value: out.value,
        }
      : { ok: false, error: out.error },
  );
}

/**
 * Several functions of one context, each called on every argument list, in one sandboxed run
 * (#2347): a candidate's adapter trials (adapt keeps its context). Each row is what callMany gives
 * for that function; a run that times out as a whole, or functions of different contexts, are run
 * one function at a time.
 */
export function callEach(fs: readonly Loaded[], argsList: readonly (readonly Tagged[])[]): Run[][] {
  const first = fs[0];
  if (first === undefined) return [];
  const apart = (): Run[][] => fs.map((f) => callMany(f, argsList));
  if (fs.length === 1 || fs.some((f) => f.context !== first.context)) return apart();
  const ctx = first.context as { __fns?: unknown; __argsListJson?: string };
  ctx.__fns = fs.map((f) => f.fn);
  ctx.__argsListJson = JSON.stringify(argsList);
  let rows: ({ ok: true; value: Tagged } | { ok: false; error: string })[][];
  try {
    rows = JSON.parse(
      vm.runInContext(
        `JSON.stringify(__fns.map(function (fn) { return JSON.parse(__argsListJson).map(function (args) { try { var out = fn.apply(undefined, __dec(args)); if (out !== null && (typeof out === "object" || typeof out === "function") && typeof out.then === "function") { try { out.then(undefined, function () {}); } catch (e) {} return { ok: false, error: "async" }; } return { ok: true, value: __enc(out) }; } catch (e) { return { ok: false, error: (e && e.name) || "Error" }; } }); }))`,
        first.context,
        { timeout: CALL_TIMEOUT_MS * fs.length * Math.max(1, argsList.length) },
      ) as string,
    ) as typeof rows;
  } catch {
    return apart();
  }
  if (!Array.isArray(rows) || rows.length !== fs.length) return apart();
  return rows.map((row) =>
    row.map((out) =>
      out.ok
        ? {
            ok: true,
            key: outputKey(out.value),
            informative: !degenerate(out.value),
            value: out.value,
          }
        : { ok: false, error: out.error },
    ),
  );
}

/** A call checked against postconditions: the result, and whether each postcondition held. */
export type CheckedRun =
  | { ok: true; key: string; holds: boolean[]; value?: Tagged }
  | { ok: false; error: string };

const compiled = new WeakMap<object, Map<string, unknown>>();

/**
 * Whether a postcondition is a function expression (#1854). Compiled in an empty context: a
 * syntax error, or anything that is not a function, is refused before any candidate runs.
 */
/**
 * A postcondition as sessions write it: a function expression as it stands, or a bare expression
 * over `out` and `args`, read as `(out, ...args) => (expr)` (held-out set 2, 12-25: 9 of 360
 * default sessions' lookups came back `invalid_input` on `typeof out === 'boolean'`,
 * `out.every(...)`, `out.length === args[0].length`, and each cost the session a turn to retry).
 * Undefined when neither form is a function, so the caller still refuses it.
 */
export function asPostcondition(source: string): string | undefined {
  if (isPostcondition(source)) return source;
  const wrapped = `(out, ...args) => (${source})`;
  return isPostcondition(wrapped) ? wrapped : undefined;
}

export function isPostcondition(source: string): boolean {
  try {
    return (
      vm.runInNewContext(`typeof (${source})`, {}, { timeout: CALL_TIMEOUT_MS }) === "function"
    );
  } catch {
    return false;
  }
}

/**
 * Call the loaded function and check postconditions `(out, ...args) => boolean` on the result,
 * in the function's own sandbox, so identity checks see the very objects passed and returned
 * (#1854). A postcondition holds only when it returns `true`; throwing counts as not holding.
 */
export function callChecked(
  f: Loaded,
  args: readonly Tagged[],
  postconditions: readonly string[],
): CheckedRun {
  const ctx = f.context as {
    __argsJson?: string;
    __fn?: unknown;
    __posts?: unknown;
  };
  let byKey = compiled.get(f.context);
  if (byKey === undefined) {
    byKey = new Map();
    compiled.set(f.context, byKey);
  }
  const key = JSON.stringify(postconditions);
  let posts = byKey.get(key);
  try {
    if (posts === undefined) {
      posts = vm.runInContext(`[${postconditions.map((p) => `(${p})`).join(",")}]`, f.context, {
        timeout: CALL_TIMEOUT_MS,
      });
      byKey.set(key, posts);
    }
    ctx.__fn = f.fn;
    ctx.__posts = posts;
    ctx.__argsJson = JSON.stringify(args);
    const out = JSON.parse(
      vm.runInContext(
        `JSON.stringify((function(){ var a = __dec(JSON.parse(__argsJson)), out; try { out = __fn.apply(undefined, a); } catch (e) { return { ok: false, error: (e && e.name) || "Error" }; } if (out !== null && (typeof out === "object" || typeof out === "function") && typeof out.then === "function") { try { out.then(undefined, function () {}); } catch (e) {} return { ok: false, error: "async" }; } var holds = __posts.map(function (p) { try { return p.apply(undefined, [out].concat(a)) === true; } catch (e) { return false; } }); return { ok: true, value: __enc(out), holds: holds }; })())`,
        f.context,
        { timeout: CALL_TIMEOUT_MS },
      ) as string,
    ) as { ok: true; value: Tagged; holds: boolean[] } | { ok: false; error: string };
    return out.ok
      ? { ok: true, key: outputKey(out.value), holds: out.holds, value: out.value }
      : out;
  } catch (err) {
    return {
      ok: false,
      error: /timed out/i.test(String((err as Error)?.message)) ? "timeout" : "host",
    };
  }
}

/**
 * Boundary adapters (#1854): the usual ways a module's arguments or result differ in shape, not in
 * behavior, from a need stated in plain JavaScript values. A module that takes bytes where the
 * need gives a string (md5), or returns a Uint8Array where the need says number[] (base64), does
 * the job behind a one-line adapter; the caller writes that line. Each is a JavaScript function
 * expression run in the candidate's sandbox.
 */
export const ADAPTERS = {
  /** String arguments as their UTF-8 bytes (a Uint8Array). */
  utf8: `function (v) { if (typeof v !== "string") return v; var b = []; for (var i = 0; i < v.length; i++) { var c = v.codePointAt(i); if (c > 0xffff) i++; if (c < 0x80) b.push(c); else if (c < 0x800) b.push(0xc0 | (c >> 6), 0x80 | (c & 63)); else if (c < 0x10000) b.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); else b.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); } return Uint8Array.from(b); }`,
  /** A typed array result as a plain array of its numbers. */
  array: "function (v) { return ArrayBuffer.isView(v) ? Array.from(v) : v; }",
  /** A Date result as its epoch milliseconds. */
  ms: "function (v) { return v instanceof Date ? v.getTime() : v; }",
  /**
   * An object with a toString of its own class (semver's SemVer, a URL) as that string (B20:
   * `coerce` returns a SemVer where the need asks for "1.2.3").
   */
  string:
    'function (v) { if (v === null || typeof v !== "object" || Array.isArray(v) || v instanceof Date) return v; var p = Object.getPrototypeOf(v); return p && p !== Object.prototype && typeof v.toString === "function" && v.toString !== Object.prototype.toString ? String(v) : v; }',
  /** A byte result (typed array or array of numbers) as lowercase hex. */
  hex: 'function (v) { return ArrayBuffer.isView(v) || (Array.isArray(v) && v.every(function (x) { return typeof x === "number"; })) ? Array.from(v, function (x) { return (x & 255).toString(16).padStart(2, "0"); }).join("") : v; }',
  /**
   * An integer argument as a BigInt (#2130 ask 5): a raised C function takes and returns its 64-bit
   * integers (`uint64_t`, `long`) as bigint, where a need's examples write numbers.
   */
  bigint: 'function (v) { return typeof v === "number" && Number.isInteger(v) ? BigInt(v) : v; }',
  /**
   * A C function's pointer result as the NUL-terminated UTF-8 string it points to, read through the
   * closure's `ykRead` (#2130: zlib's `zError(-2)` gives the address of "stream error").
   */
  cstring:
    'function (v) { var C = globalThis.__ykC; if (!C || typeof v !== "number" || !Number.isInteger(v) || v <= 0) return v; var s = ""; for (var i = 0; i < 65536; i++) { var b = C.read(v + i, 1)[0]; if (b === 0) return decodeURIComponent(s); s += "%" + (b < 16 ? "0" : "") + b.toString(16); } return v; }',
  /** A bigint result as a number, when it is one exactly. */
  number:
    'function (v) { return typeof v === "bigint" && v >= -9007199254740991n && v <= 9007199254740991n ? Number(v) : v; }',
} as const;

/** An adapter pair: how arguments go in, how the result comes out. */
export interface Adapter {
  readonly in?: "utf8" | "bigint";
  /**
   * The first two arguments in the other order (`v5(name, namespace)` for a need of (namespace,
   * name); lodash `set(object, path, value)` for a need of (path, object, value)).
   */
  readonly swap?: true;
  readonly out?: "array" | "hex" | "ms" | "string" | "number" | "cstring";
  /**
   * A raised C function's boundary (#2130): each string or byte argument is copied into the C
   * memory (`ykBytes`, NUL-terminated) and passed as its address, followed by its length (`len`) or
   * not (`nolen`); each integer goes in as BigInt where its parameter is declared `bigint`.
   */
  readonly c?: "len" | "nolen";
  /**
   * The need takes a list where the module takes one item (B18 S3: specs of "keep the valid URLs",
   * "canonicalize the emails" for isURL and normalizeEmail): call it on each element and keep the
   * elements it returns true for (filter), the results (map), or the first of each result (distinct).
   */
  readonly each?: "map" | "filter" | "distinct";
}

/** The adapters tried, in order, when a candidate does not do the need as it is. */
export const ADAPTER_TRIALS: readonly Adapter[] = [
  { out: "array" },
  { out: "hex" },
  { in: "utf8" },
  { in: "utf8", out: "array" },
  { in: "utf8", out: "hex" },
  { out: "ms" },
  { out: "string" },
  { swap: true },
  { each: "map" },
  { each: "filter" },
  { each: "distinct" },
  { in: "bigint", out: "number" },
  // A C function's string result, its arguments as they are (zlib's zError).
  { out: "cstring" },
  // Without the length first: a function that reads to the NUL would pass with it as well, the
  // length an argument it ignores, and the note would tell the caller to pass it.
  { c: "nolen" },
  { c: "nolen", out: "number" },
  { c: "nolen", out: "cstring" },
  { c: "len" },
  { c: "len", out: "number" },
  { c: "len", out: "cstring" },
];

/** The C adapter's arguments, in the function's context (#2130). */
const C_ARGS = `(function (C, LEN, BIG) {
  return function (args) {
    var out = [];
    for (var k = 0; k < args.length; k++) {
      var v = args[k];
      var bytes = typeof v === "string" ? Array.from(UTF8(v))
        : v instanceof Uint8Array ? Array.from(v)
        : Array.isArray(v) && v.length > 0 && v.every(function (x) { return Number.isInteger(x) && x >= 0 && x < 256; }) ? v
        : null;
      if (bytes === null) { out.push(v); continue; }
      out.push(C.put(bytes.concat([0])));
      if (LEN) out.push(bytes.length);
    }
    return out.map(function (x, i) { return BIG[i] && typeof x === "number" && Number.isInteger(x) ? BigInt(x) : x; });
  };
})`;

/** The loaded function behind an adapter, in its own sandbox. */
export function adapt(f: Loaded, adapter: Adapter): Loaded {
  const id = "function (v) { return v; }";
  const cHelpers = (f.context as { __ykC?: unknown }).__ykC;
  if (adapter.c !== undefined && cHelpers === undefined)
    throw new Error("not a C closure: it defines no ykBytes");
  const cArgs =
    adapter.c === undefined
      ? null
      : vm.runInContext(`var UTF8 = (${ADAPTERS.utf8}); ${C_ARGS}`, f.context)(
          cHelpers,
          adapter.c === "len",
          f.bigints ?? [],
        );
  const fn = vm.runInContext(
    `(function (f, IN, OUT, SWAP, EACH, CARGS) {
      // A promise the candidate returns is the failure async, here as at the top level: an
      // adapter's OUT or an each-mode would otherwise drop it, and its rejection reached the host.
      function SYNC(y) {
        if (y !== null && (typeof y === "object" || typeof y === "function") && typeof y.then === "function") {
          try { y.then(undefined, function () {}); } catch (e) {}
          var err = new Error("async"); err.name = "async"; throw err;
        }
        return y;
      }
      return function () {
        var a = Array.prototype.map.call(arguments, function (x) { return IN(x); });
        if (CARGS) a = CARGS(a);
        if (SWAP && a.length >= 2) { var t = a[0]; a[0] = a[1]; a[1] = t; }
        if (!EACH) return OUT(SYNC(f.apply(undefined, a)));
        if (a.length !== 1 || !Array.isArray(a[0])) throw new TypeError("not one list");
        if (EACH === "filter") return a[0].filter(function (x) { return SYNC(f(x)) === true; });
        var ys = a[0].map(function (x) { return OUT(SYNC(f(x))); });
        return EACH === "distinct" ? Array.from(new Set(ys)) : ys;
      };
    })`,
    f.context,
  )(
    f.fn,
    vm.runInContext(`(${adapter.in ? ADAPTERS[adapter.in] : id})`, f.context),
    vm.runInContext(`(${adapter.out ? ADAPTERS[adapter.out] : id})`, f.context),
    adapter.swap === true,
    adapter.each ?? null,
    cArgs,
  );
  return { context: f.context, fn, arity: f.arity };
}

/** How an adapter reads, for the caller who writes it. */
/**
 * A loaded function with one more argument fixed at `position` (#2022 step 3): the caller's
 * arguments go around it. `valueJson` is the fixed value as JSON, decoded in the function's own
 * context so it is one of that context's objects.
 */
export function withArgument(f: Loaded, position: number, valueJson: string): Loaded {
  const fn = vm.runInContext(
    `(function (f, i, V) {
      return function () {
        var a = Array.prototype.slice.call(arguments, 0, i);
        while (a.length < i) a.push(undefined);
        a.push(JSON.parse(V));
        return f.apply(undefined, a);
      };
    })`,
    f.context,
  )(f.fn, position, valueJson);
  return { context: f.context, fn, arity: f.arity };
}

export function adapterNote(adapter: Adapter): string {
  const parts: string[] = [];
  if (adapter.in === "utf8")
    parts.push("pass string arguments as their UTF-8 bytes (new TextEncoder().encode(s))");
  if (adapter.in === "bigint") parts.push("pass integer arguments as BigInt (BigInt(n))");
  if (adapter.c !== undefined)
    parts.push(
      adapter.c === "len"
        ? "pass each string or byte argument as its address and length: ykBytes(bytes), bytes.length (the module defines ykBytes; a string's UTF-8 bytes)"
        : "pass each string or byte argument as its address: ykBytes(bytes) (the module defines ykBytes; a string's UTF-8 bytes)",
      "pass integers as BigInt where the function declares a bigint parameter",
    );
  if (adapter.swap) parts.push("pass the first two arguments in the other order");
  if (adapter.each === "map")
    parts.push("call it on each element of the list (list.map((x) => f(x)))");
  if (adapter.each === "filter")
    parts.push("keep the elements it returns true for (list.filter((x) => f(x) === true))");
  if (adapter.each === "distinct")
    parts.push(
      "call it on each element and keep the first of each result ([...new Set(list.map((x) => f(x)))])",
    );
  if (adapter.out === "number") parts.push("turn the bigint result into a number (Number(result))");
  if (adapter.out === "cstring")
    parts.push(
      "read the result as the NUL-terminated UTF-8 string at that address (bytes from ykRead(result + i, 1) up to the first 0)",
    );
  if (adapter.out === "ms")
    parts.push("turn the Date result into epoch milliseconds (result.getTime())");
  if (adapter.out === "string")
    parts.push("turn the object result into its string form (String(result); null stays null)");
  if (adapter.out === "array")
    parts.push("turn the result into a plain array (Array.from(result))");
  if (adapter.out === "hex")
    parts.push(
      'turn the byte result into lowercase hex (Array.from(result, (b) => b.toString(16).padStart(2, "0")).join(""))',
    );
  return parts.join("; ");
}

/** A comparison of two runs over the same inputs. */
export interface Comparison {
  comparable: number;
  agree: number;
  informative: number;
  distinct: number;
  counterexamples: { args: Tagged[]; new: string; stored: string }[];
}

const unusable = (r: Run | undefined): boolean =>
  !r || (!r.ok && (r.error === "timeout" || r.error === "host"));
const shown = (r: Run): string => (r.ok ? r.key : `throws ${r.error}`);

/** Compare two runs (B15's rules: both throwing agrees; one throwing differs; timeouts skip). */
export function compareRuns(
  inputs: readonly Tagged[][],
  a: readonly Run[],
  b: readonly Run[],
): Comparison {
  const c: Comparison = {
    comparable: 0,
    agree: 0,
    informative: 0,
    distinct: 0,
    counterexamples: [],
  };
  const outputs = new Set<string>();
  inputs.forEach((args, i) => {
    const x = a[i];
    const y = b[i];
    if (!x || !y || unusable(x) || unusable(y)) return;
    c.comparable++;
    if (!x.ok && !y.ok) {
      c.agree++;
      return;
    }
    if (x.ok && y.ok && x.key === y.key) {
      c.agree++;
      if (x.informative && y.informative) {
        c.informative++;
        outputs.add(x.key);
      }
      return;
    }
    if (c.counterexamples.length < 3)
      c.counterexamples.push({ args: [...args], new: shown(x), stored: shown(y) });
  });
  c.distinct = outputs.size;
  return c;
}

export type Verdict = "equivalent" | "near" | "different" | "inconclusive";

/** The verdict for a comparison (B15's rules). */
export function verdict(all: Comparison): Verdict {
  const weak = all.informative < MIN_INFORMATIVE || all.distinct < 2;
  if (all.agree === all.comparable) return weak ? "inconclusive" : "equivalent";
  if (!weak && all.agree / all.comparable >= NEAR_AGREEMENT) return "near";
  return "different";
}

// ---------------------------------------------------------------------------
// The behavior index (built by scripts/build-behavior-index.mjs)
// ---------------------------------------------------------------------------

/** One stored definition's recorded behavior. */
export interface BehaviorEntry {
  readonly id: string;
  readonly pkg: string;
  readonly name: string;
  readonly sourceFile: string;
  readonly arity: number;
  /** Its description (JSDoc or a generated one), for text search. */
  readonly text: string;
  /** Outputs on probeArgs(arity), in order. */
  readonly probes: readonly Run[];
  /** Its own examples, with recorded outputs. */
  readonly examples: readonly { readonly args: readonly Tagged[]; readonly run: Run }[];
  /**
   * The root it is stored under, when it is a block of its own (an atom from `emit-atom`, #1342).
   * Absent for a shaved package's definitions, whose root is their catalog row's.
   */
  readonly root?: string;
}

/**
 * A stored module file, ready to evaluate: CommonJS (transpiled at build time) ending with
 * `module.__picked = {...}`, which picks its top-level bindings by name; and where each of its
 * relative requires resolves to, among the index's files.
 */
export interface StoredFile {
  readonly js: string;
  readonly deps: Readonly<Record<string, string>>;
  /**
   * A raised C unit's file (#2130): which parameters of each definition are 64-bit integers,
   * passed as BigInt (the C adapter's; the stored code has no types to read them from).
   */
  readonly bigints?: Readonly<Record<string, readonly boolean[]>>;
}

export interface BehaviorIndex {
  readonly version: 1;
  readonly entries: readonly BehaviorEntry[];
  /**
   * The stored code, by source file, when the index carries it: then stored definitions can
   * also be run on the caller's examples, which are the most discriminating inputs (B15).
   */
  readonly files?: Readonly<Record<string, StoredFile>>;
}

const storedModules = new WeakMap<BehaviorIndex, Map<string, Record<string, unknown> | null>>();

/**
 * A stored definition, loaded from the index's files into a context of its own module (cached
 * per index and file), or null when the index carries no code for it or it does not load.
 * Stored code runs under the same rules as new code: no host globals, requires only among the
 * index's files, a timeout on every call.
 */
/**
 * Whether `name` is the catalog's name for a file's anonymous export (`module.exports = function
 * (…) {…}`): the shave names it after the file (toposort's and ms's `index`). Such a definition is
 * not among the file's top-level bindings, so it is taken from `module.exports` (B22, #2008).
 */
export function isFileExportName(sourceFile: string, name: string): boolean {
  const stem = (sourceFile.split("/").pop() ?? "").replace(/\.[cm]?[jt]sx?$/, "");
  return stem === name;
}

export function loadStored(index: BehaviorIndex, sourceFile: string, name: string): Loaded | null {
  const files = index.files;
  if (!files?.[sourceFile]) return null;
  let cache = storedModules.get(index);
  if (!cache) {
    cache = new Map();
    storedModules.set(index, cache);
  }
  if (!cache.has(sourceFile)) {
    let picked: Record<string, unknown> | null = null;
    try {
      const context = sandboxContext();
      vm.runInContext(CODEC, context);
      vm.runInContext(SHIMS, context);
      const loaded = new Map<string, { exports: unknown; __picked?: Record<string, unknown> }>();
      const load = (path: string): { exports: unknown; __picked?: Record<string, unknown> } => {
        const hit = loaded.get(path);
        if (hit) return hit;
        const file = files[path];
        if (!file) throw new Error(`not in the index: ${path}`);
        const module: { exports: unknown; __picked?: Record<string, unknown> } = { exports: {} };
        loaded.set(path, module);
        const fn = vm.runInContext(
          `(function (exports, require, module) {\n${file.js}\n})`,
          context,
          { filename: path, timeout: 2000 },
        ) as (e: unknown, r: (s: string) => unknown, m: unknown) => void;
        const req = (spec: string): unknown => {
          const target = file.deps[spec];
          if (!target) throw new Error(`require("${spec}") is not available`);
          return load(target).exports;
        };
        fn(module.exports, req, module);
        return module;
      };
      const m = load(sourceFile);
      picked = { ...(m.__picked ?? {}), __exports: m.exports, __context: context };
      // A C unit's file (#2130): its memory helpers, for the C adapter.
      const p = m.__picked ?? {};
      if (typeof p.ykBytes === "function" && typeof p.ykRead === "function")
        (context as { __ykC?: unknown }).__ykC = { put: p.ykBytes, read: p.ykRead };
    } catch {
      picked = null;
    }
    cache.set(sourceFile, picked);
  }
  const picked = cache.get(sourceFile);
  // Own bindings only: a root named as an Object.prototype member (`toString`, `valueOf`) that is
  // not a top-level binding would otherwise pick the prototype's method (#1667, 12-30 01:25).
  const fn =
    (picked && Object.hasOwn(picked, name) ? picked[name] : undefined) ??
    (isFileExportName(sourceFile, name) && typeof picked?.__exports === "function"
      ? picked.__exports
      : undefined);
  if (!picked || typeof fn !== "function") return null;
  const declared = files[sourceFile]?.bigints;
  const bigints = declared && Object.hasOwn(declared, name) ? declared[name] : undefined;
  return {
    context: picked.__context as vm.Context,
    fn,
    arity: (fn as () => void).length,
    ...(bigints !== undefined ? { bigints } : {}),
  };
}

/**
 * A stored definition as one self-contained script (#1822, DEC-HOOK-REUSE-GATE-001): its module
 * file and every file it requires, each wrapped as a CommonJS module, and `const <name>` bound to
 * the definition. It imports nothing, so it can be pasted into a file that may not import, and it
 * carries the module-level values the definition reads (semver's constants, validator's default
 * options), which a closure of definitions alone does not. Null when the index has no code for it
 * or the definition is not among the file's top-level bindings. `lang: "js"` leaves out the
 * wrapper's type annotations, for a JavaScript file (the package's files are JavaScript already).
 */
export function bundleStored(
  index: BehaviorIndex,
  sourceFile: string,
  name: string,
  lang: "ts" | "js" = "ts",
): string | null {
  const t = (typed: string, plain: string): string => (lang === "ts" ? typed : plain);
  const files = index.files;
  if (!files?.[sourceFile]) return null;
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) return null;
  const order: string[] = [];
  const seen = new Set<string>();
  const visit = (path: string): boolean => {
    if (seen.has(path)) return true;
    seen.add(path);
    const file = files[path];
    if (!file) return false;
    order.push(path);
    return Object.values(file.deps).every(visit);
  };
  if (!visit(sourceFile)) return null;
  const fileExport = isFileExportName(sourceFile, name);
  if (!fileExport && !(files[sourceFile]?.js ?? "").includes(`${JSON.stringify(name)}:`))
    return null;
  const modules = order
    .map(
      (path) =>
        `    ${JSON.stringify(path)}: [function (exports, require, module) {\n${files[path]?.js}\n    }, ${JSON.stringify(files[path]?.deps ?? {})}],`,
    )
    .join("\n");
  const bundle = [
    `// ${name}, from ${sourceFile}: the published package's own code, bundled by yakcc with every`,
    "// file it requires. It imports nothing: each `require(...)` below is this bundle's own loader over",
    "// the files it carries, so the file runs as it is, with no install.",
    `const ${name}${t(": (...args: any[]) => any", "")} = (() => {`,
    `  const files${t(": Record<string, [Function, Record<string, string>]>", "")} = {`,
    modules,
    "  };",
    `  const cache${t(": Record<string, any>", "")} = {};`,
    `  const load = (path${t(": string): any", ")")} => {`,
    "    if (cache[path]) return cache[path];",
    `    const module${t(": any", "")} = { exports: {} };`,
    "    cache[path] = module;",
    `    const [fn, deps] = files[path]${t(" as [Function, Record<string, string>]", "")};`,
    `    fn(module.exports, (spec${t(": string", "")}) => {`,
    "      const target = deps[spec];",
    "      if (target === undefined) throw new Error(`not bundled: ${spec}`);",
    "      return load(target).exports;",
    "    }, module);",
    "    return module;",
    "  };",
    fileExport
      ? `  const m = load(${JSON.stringify(sourceFile)});\n  return m.__picked && Object.prototype.hasOwnProperty.call(m.__picked, ${JSON.stringify(name)}) ? m.__picked[${JSON.stringify(name)}] : m.exports;`
      : `  return load(${JSON.stringify(sourceFile)}).__picked[${JSON.stringify(name)}];`,
    "})();",
  ].join("\n");
  // A raised C unit's file (#2130): the root and the unit's memory helpers, from one load, so
  // the bytes ykBytes copies in are in the memory the root reads.
  const c =
    !fileExport &&
    name !== "ykBytes" &&
    name !== "ykRead" &&
    /"ykBytes":/.test(files[sourceFile]?.js ?? "") &&
    /"ykRead":/.test(files[sourceFile]?.js ?? "");
  if (!c) return bundle;
  return bundle
    .replace(
      `const ${name}${t(": (...args: any[]) => any", "")} = (() => {`,
      `const __ykUnit${t(": Record<string, any>", "")} = (() => {`,
    )
    .replace(
      `  return load(${JSON.stringify(sourceFile)}).__picked[${JSON.stringify(name)}];\n})();`,
      [
        `  return load(${JSON.stringify(sourceFile)}).__picked;`,
        "})();",
        `const ${name}${t(": (...args: any[]) => any", "")} = __ykUnit[${JSON.stringify(name)}];`,
        "/** Bytes copied into the C memory: their address, for a pointer parameter. */",
        `const ykBytes${t(": (bytes: Uint8Array | readonly number[]) => number", "")} = __ykUnit.ykBytes;`,
        "/** The bytes at an address in the C memory, copied out. */",
        `const ykRead${t(": (address: number, length: number) => Uint8Array", "")} = __ykUnit.ykRead;`,
      ].join("\n"),
    );
}

/** Validate a parsed behavior index (shape only). */
export function parseBehaviorIndex(raw: unknown): BehaviorIndex {
  const r = raw as Partial<BehaviorIndex> | null;
  if (!r || r.version !== 1 || !Array.isArray(r.entries))
    throw new Error("not a behavior index (version 1)");
  return r as BehaviorIndex;
}

/** One neighbor of the new function. */
export interface Neighbor {
  readonly id: string;
  readonly pkg: string;
  readonly sourceFile: string;
  readonly name: string;
  readonly text: string;
  readonly verdict: Verdict;
  readonly agree: number;
  readonly comparable: number;
  readonly informative: number;
  readonly counterexamples: Comparison["counterexamples"];
  readonly from: readonly ("behavior" | "text")[];
  /** Whether the stored code ran on the caller's examples (the index carries code for it). */
  readonly ranOnExamples: boolean;
  /** The inputs both sides ran on, in order: the evidence an equivalence link records (#1342). */
  readonly inputs: readonly (readonly Tagged[])[];
  /** Its stored root, when the entry carries one (an atom). */
  readonly root?: string;
}

const ORDER: Record<Verdict, number> = { equivalent: 0, near: 1, inconclusive: 2, different: 3 };

/**
 * Find stored definitions that behave like the new function. Candidates: the k best by
 * agreement on the probe inputs (same arity), and the k best text matches given by the caller
 * (indexes into entries). Each is verified on the probes and its own examples, kept to the
 * declared parameter types.
 */
export function findNeighbors(
  index: BehaviorIndex,
  f: Loaded,
  opts: {
    arity: number;
    paramTypes?: readonly string[];
    textRanked?: readonly number[];
    /** The caller's example argument lists: run on both sides when the stored code is in the index. */
    exampleArgs?: readonly (readonly Tagged[])[];
    k?: number;
  },
): { neighbors: Neighbor[]; probesRun: number } {
  const { arity, paramTypes = [], textRanked = [], exampleArgs = [], k = 5 } = opts;
  const newEx = exampleArgs.map((args) => call(f, args));
  const probes = probeArgs(arity);
  const keep = probes.map((args) => fitsTypes(args, paramTypes));
  const typed = probes.filter((_, i) => keep[i]);
  const newRuns = probes.map((args, i) => (keep[i] ? call(f, args) : undefined));
  const typedNew = newRuns.filter((_, i) => keep[i]) as Run[];

  const scored: { i: number; s: number }[] = [];
  index.entries.forEach((e, i) => {
    if (e.arity !== arity) return;
    const c = compareRuns(
      typed,
      typedNew,
      e.probes.filter((_, j) => keep[j]),
    );
    // The stored definition's own examples, run on the new function (#2793 P3): where no probe
    // fits the declared types (bytes, say), they are the only inputs that can find it.
    const own = e.examples.filter((x) => fitsTypes(x.args, paramTypes));
    if (own.length > 0) {
      const x = compareRuns(
        own.map((o) => [...o.args]),
        own.map((o) => call(f, o.args)),
        own.map((o) => o.run),
      );
      c.comparable += x.comparable;
      c.agree += x.agree;
      c.informative += x.informative;
    }
    // The caller's examples, run on the stored side too, when its code is in the index.
    if (exampleArgs.length > 0) {
      const s = loadStored(index, e.sourceFile, e.name);
      if (s) {
        const x = compareRuns(
          exampleArgs.map((a) => [...a]),
          newEx,
          exampleArgs.map((a) => call(s, a)),
        );
        c.comparable += x.comparable;
        c.agree += x.agree;
        c.informative += x.informative;
      }
    }
    if (c.informative === 0) return;
    scored.push({ i, s: c.informative * (c.agree / Math.max(1, c.comparable)) ** 4 });
  });
  scored.sort((x, y) => y.s - x.s || x.i - y.i);
  const fromBehavior = new Set(scored.slice(0, k).map((x) => x.i));
  const fromText = new Set(textRanked.filter((i) => index.entries[i]?.arity === arity).slice(0, k));

  const neighbors = [...new Set([...fromBehavior, ...fromText])].map((i): Neighbor => {
    const e = index.entries[i] as BehaviorEntry;
    const ex = e.examples.filter((x) => fitsTypes(x.args, paramTypes));
    const s = exampleArgs.length > 0 ? loadStored(index, e.sourceFile, e.name) : null;
    const inputs = [
      ...typed,
      ...ex.map((x) => [...x.args]),
      ...(s ? exampleArgs.map((a) => [...a]) : []),
    ];
    const stored = [
      ...e.probes.filter((_, j) => keep[j]),
      ...ex.map((x) => x.run),
      ...(s ? exampleArgs.map((a) => call(s, a)) : []),
    ];
    const c = compareRuns(
      inputs,
      [...typedNew, ...ex.map((x) => call(f, x.args)), ...(s ? newEx : [])],
      stored,
    );
    return {
      id: e.id,
      pkg: e.pkg,
      sourceFile: e.sourceFile,
      name: e.name,
      text: e.text,
      verdict: verdict(c),
      agree: c.agree,
      comparable: c.comparable,
      informative: c.informative,
      counterexamples: c.counterexamples,
      from: [
        ...(fromBehavior.has(i) ? (["behavior"] as const) : []),
        ...(fromText.has(i) ? (["text"] as const) : []),
      ],
      ranOnExamples: s !== null,
      inputs,
      ...(e.root !== undefined ? { root: e.root } : {}),
    };
  });
  neighbors.sort(
    (x, y) =>
      ORDER[x.verdict] - ORDER[y.verdict] ||
      y.agree / Math.max(1, y.comparable) - x.agree / Math.max(1, x.comparable),
  );
  return { neighbors, probesRun: typed.length };
}

/** Whether the function returns each example's value (or throws where `throws` is true). */
export function passesExamples(
  f: Loaded,
  examples: readonly { args?: unknown; returns?: unknown; throws?: unknown }[],
): boolean {
  return examples.every((e) => {
    const r = call(f, e.args as Tagged[]);
    if (e.throws === true) return !r.ok;
    return (
      r.ok && r.key === outputKey(e.returns === undefined ? { $type: "undefined" } : e.returns)
    );
  });
}

/** Two functions timed on the same inputs (#1342: speed, measured only over shared inputs, B15). */
export interface Timing {
  /** Inputs both ran on without a timeout. */
  readonly inputs: number;
  /** Median of the rounds, milliseconds for all the inputs once. */
  readonly newMs: number;
  readonly storedMs: number;
  /** storedMs / newMs: above 1, the new function is faster on these inputs. */
  readonly ratio: number;
}

/**
 * Time the new and the stored function on the same inputs, in alternating rounds, and take each
 * side's median. Both run in their own sandbox context, through the same call path, so the
 * sandbox's overhead is the same on both sides. Null when no input runs on both.
 */
export function timeBoth(
  f: Loaded,
  s: Loaded,
  inputs: readonly (readonly Tagged[])[],
  rounds = 5,
): Timing | null {
  const usable = inputs.filter((args) => !unusable(call(f, args)) && !unusable(call(s, args)));
  if (usable.length === 0) return null;
  const once = (g: Loaded): number => {
    const t0 = performance.now();
    for (const args of usable) call(g, args);
    return performance.now() - t0;
  };
  const a: number[] = [];
  const b: number[] = [];
  for (let i = 0; i < rounds; i++) {
    a.push(once(f));
    b.push(once(s));
  }
  const median = (xs: number[]) =>
    [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)] as number;
  const newMs = median(a);
  const storedMs = median(b);
  const round = (x: number) => Math.round(x * 1000) / 1000;
  return {
    inputs: usable.length,
    newMs: round(newMs),
    storedMs: round(storedMs),
    ratio: round(storedMs / Math.max(newMs, 1e-6)),
  };
}
