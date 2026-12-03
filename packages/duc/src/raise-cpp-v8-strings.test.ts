// SPDX-License-Identifier: Apache-2.0
// V8's object-free string pieces, shaved from V8's own C++ (#1564, strings): the UTF-8 decoders a
// string is made from (src/strings/unicode-decoder.cc: invalid sequences replaced, strict, WTF-8),
// UTF-8 values and validation, unpaired surrogates replaced, Uppercase and Letter through ICU
// (src/strings/unicode.cc, ICU's uchar.cpp) and the ASCII case conversion (src/strings/
// string-case.cc). The oracle is Node: TextDecoder (replacing, and fatal), String's toWellFormed,
// the regular expressions \p{Lu} and \p{L}, toLowerCase and toUpperCase. As raised and as lifted
// and lowered.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { shaveCFiles } from "./__fixtures__/c-files.js";
import { type Fn, link } from "./__fixtures__/c-link.js";
import { shaveMusl, withMuslInit } from "./__fixtures__/c-musl.js";
import { v8Args } from "./__fixtures__/v8-numbers-library.js";
import { createCMemory, createCSystem } from "./raise-c.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const here = (p: string): string => fileURLToPath(new URL(p, import.meta.url));
const V8 = here("../vendor/v8/src/");
const ICU = here("../vendor/node/deps/icu-small/source/");
const FILES = [
  here("./__fixtures__/c/v8-strings.cpp"),
  `${V8}strings/unicode-decoder.cc`,
  `${V8}strings/unicode.cc`,
  `${V8}strings/string-case.cc`,
  `${ICU}common/uchar.cpp`,
];
const ROOTS = [
  "yk_v8_decode",
  "yk_v8_utf8_values",
  "yk_v8_utf8_valid",
  "yk_v8_wtf8_valid",
  "yk_v8_well_formed",
  "yk_v8_is_upper",
  "yk_v8_is_letter",
  "yk_v8_ascii_case",
];

/** Pieces of UTF-8, valid and not (as raise-c-multibyte's), and encoded surrogates (WTF-8's). */
const PIECES: readonly (readonly number[])[] = [
  [0x41],
  [0x7a],
  [0x00],
  [0x7f],
  [0xc3, 0xa9],
  [0xc3, 0xbf],
  [0xc4, 0x80],
  [0xdf, 0xbf],
  [0xe2, 0x82, 0xac],
  [0xef, 0xbf, 0xbf],
  [0xf0, 0x9f, 0x98, 0x80],
  [0xf4, 0x8f, 0xbf, 0xbf],
  [0x80],
  [0xbf],
  [0xc0, 0x80],
  [0xc1, 0xbf],
  [0xe0, 0x80, 0x80],
  [0xed, 0xa0, 0x80],
  [0xed, 0xb0, 0x80],
  [0xf4, 0x90, 0x80, 0x80],
  [0xf5],
  [0xff],
  [0xc3],
  [0xe2, 0x82],
  [0xf0, 0x9f, 0x98],
];

const inputs = (seed: number): number[][] => [
  [],
  ...PIECES.map((p) => [...p]),
  [0xed, 0xa0, 0x80, 0xed, 0xb0, 0x80], // a pair, encoded apart: not WTF-8
  ...fc
    .sample(fc.array(fc.constantFrom(...PIECES), { maxLength: 12 }), { numRuns: 300, seed })
    .map((ps) => ps.flat()),
  // Long ASCII runs, with one piece somewhere (the decoders' word-at-a-time ASCII path).
  ...fc
    .sample(
      fc.tuple(
        fc.integer({ min: 0, max: 40 }),
        fc.constantFrom(...PIECES),
        fc.integer({ min: 0, max: 40 }),
      ),
      { numRuns: 60, seed: seed + 1 },
    )
    .map(([a, p, b]) => [...Array(a).fill(0x61), ...p, ...Array(b).fill(0x42)]),
];

/** WTF-8 (generalized UTF-8 with no surrogate pair encoded apart), by its definition. */
const isWtf8 = (bytes: readonly number[]): boolean => {
  let lead = false;
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i] as number;
    const n =
      b < 0x80
        ? 1
        : b >= 0xc2 && b < 0xe0
          ? 2
          : b >= 0xe0 && b < 0xf0
            ? 3
            : b >= 0xf0 && b < 0xf5
              ? 4
              : 0;
    if (n === 0 || i + n > bytes.length) return false;
    let c = n === 1 ? b : b & (0xff >> (n + 1));
    for (let k = 1; k < n; k++) {
      const x = bytes[i + k] as number;
      if ((x & 0xc0) !== 0x80) return false;
      c = (c << 6) | (x & 0x3f);
    }
    if ((n === 3 && c < 0x800) || (n === 4 && (c < 0x10000 || c > 0x10ffff))) return false;
    const isLead = c >= 0xd800 && c < 0xdc00;
    if (lead && c >= 0xdc00 && c < 0xe000) return false;
    lead = isLead;
    i += n;
  }
  return true;
};

/** What Node gives for each input, in the shape the shaved side prints. */
const nodeOf = (bytes: readonly number[]): string => {
  const u8 = Uint8Array.from(bytes);
  const units = (s: string): string =>
    Array.from({ length: s.length }, (_, i) => s.charCodeAt(i)).join(",");
  const enc = (s: string): number =>
    [...s].every((c) => (c.codePointAt(0) as number) < 0x80)
      ? 0
      : Array.from({ length: s.length }, (_, i) => s.charCodeAt(i)).every((c) => c < 0x100)
        ? 1
        : 2;
  const replaced = new TextDecoder("utf-8", { ignoreBOM: true }).decode(u8);
  let strict: string | undefined;
  try {
    strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(u8);
  } catch {
    strict = undefined;
  }
  const values = [...replaced].map((c) => c.codePointAt(0)).join(",");
  return [
    `${replaced.length}/${enc(replaced)}:${units(replaced)}`,
    strict === undefined ? "-1" : `${strict.length}/${enc(strict)}:${units(strict)}`,
    isWtf8(bytes) ? "wtf8" : "-1",
    values,
    strict === undefined ? 0 : 1,
  ].join(" | ");
};

describe.skipIf(!hasClang)(
  "V8's string pieces (decoders, unicode, ASCII case), shaved from V8's C++",
  () => {
    const v8 = shaveCFiles(FILES, ROOTS, [...v8Args(), "-DU_COMMON_IMPLEMENTATION"], "clang++");
    const libc = v8.externals.filter((x) => !x.startsWith("_Z") && !/^V8_/.test(x));
    // (Only if they call the C library: musl's startup and the statics it sets.)
    const musl = libc.length > 0 ? withMuslInit(shaveMusl(libc)) : shaveMusl([]);

    it("they shave with no refusal, the C library down to the leaves", () => {
      expect(v8.refused).toEqual([]);
      expect(musl.refused).toEqual([]);
      expect(musl.missing).toEqual([]);
      for (const r of ROOTS) expect(v8.atoms.has(r), r).toBe(true);
    });

    for (const lowered of [false, true]) {
      it(`each equals Node (${lowered ? "lifted to a graph and lowered" : "as raised"})`, () => {
        const memory = createCMemory();
        const system = createCSystem(memory);
        const env = link(
          new Map([...musl.atoms, ...v8.atoms]),
          lowered,
          memory,
          [...musl.units, ...v8.units],
          system.leaves as unknown as Record<string, Fn>,
        );
        env.yk_musl_init?.();
        const L = memory.leaves;
        const call = (name: string, ...args: unknown[]): number =>
          Number((env[name] as Fn)(...args));
        const src = L.__ykAlloc(256, 16);
        const out = L.__ykAlloc(1024, 16);
        const enc = L.__ykAlloc(4, 4);
        const bad: string[] = [];
        // (Known answers first, so nothing below passes for want of a call.)
        expect([0x41, 0x61, 0x3a3, 0x5d0, 0x31].map((c) => call("yk_v8_is_upper", c))).toEqual([
          1, 0, 1, 0, 0,
        ]);
        expect([0x41, 0x61, 0x3a3, 0x5d0, 0x31].map((c) => call("yk_v8_is_letter", c))).toEqual([
          1, 1, 1, 1, 0,
        ]);
        [0xe2, 0x82, 0xac, 0x41].forEach((b, i) => L.__ykStore8(src + i, b));
        expect(call("yk_v8_decode", 0, src, 4, out, enc)).toBe(2);
        expect([L.__ykLoad16(out) & 0xffff, L.__ykLoad16(out + 2) & 0xffff]).toEqual([
          0x20ac, 0x41,
        ]);

        // The decoders, values and validation.
        for (const bytes of inputs(lowered ? 1564 : 15640)) {
          bytes.forEach((b, i) => L.__ykStore8(src + i, b));
          const n = bytes.length;
          const decoded = (kind: number): string => {
            const len = call("yk_v8_decode", kind, src, n, out, enc);
            if (len < 0) return "-1";
            if (kind === 2) return "wtf8";
            const us = Array.from({ length: len }, (_, i) => L.__ykLoad16(out + 2 * i) & 0xffff);
            return `${len}/${L.__ykLoad32(enc)}:${us.join(",")}`;
          };
          const values = (): string => {
            const k = call("yk_v8_utf8_values", src, n, out);
            return Array.from({ length: k }, (_, i) => L.__ykLoad32(out + 4 * i) >>> 0).join(",");
          };
          const got = [
            decoded(0),
            decoded(1),
            decoded(2),
            values(),
            call("yk_v8_utf8_valid", src, n),
          ].join(" | ");
          const want = nodeOf(bytes);
          if (got !== want) bad.push(`[${bytes.join(",")}]: shaved ${got} / Node ${want}`);
          const wtf = call("yk_v8_wtf8_valid", src, n) === 1;
          if (wtf !== isWtf8(bytes))
            bad.push(`[${bytes.join(",")}]: Wtf8::ValidateEncoding ${wtf}`);
        }

        // Unpaired surrogates replaced: String's toWellFormed.
        const unitsOf = fc.sample(
          fc.array(
            fc.oneof(
              fc.integer({ min: 0, max: 0xffff }),
              fc.integer({ min: 0xd800, max: 0xdfff }),
              fc.constantFrom(0x41, 0xd83d, 0xde00),
            ),
            { maxLength: 40 },
          ),
          { numRuns: 300, seed: lowered ? 1 : 2 },
        );
        for (const us of unitsOf) {
          us.forEach((u, i) => L.__ykStore16(src + 2 * i, u));
          call("yk_v8_well_formed", src, out, us.length);
          const got = Array.from(
            { length: us.length },
            (_, i) => L.__ykLoad16(out + 2 * i) & 0xffff,
          );
          const s = String.fromCharCode(...us) as string & { toWellFormed(): string };
          const want = s.toWellFormed();
          const w = Array.from({ length: want.length }, (_, i) => want.charCodeAt(i));
          if (got.join(",") !== w.join(","))
            bad.push(`toWellFormed [${us.join(",")}]: ${got.join(",")}`);
        }

        // Uppercase and Letter (ICU's u_isupper, u_isalpha): \p{Lu} and \p{L}, over a sample of every
        // plane and every code point of the first two blocks.
        const points = [
          ...Array.from({ length: 0x800 }, (_, i) => i),
          ...fc.sample(fc.integer({ min: 0, max: 0x10ffff }), { numRuns: 3000, seed: 1564 }),
        ];
        for (const c of points) {
          const ch = String.fromCodePoint(c);
          const up = call("yk_v8_is_upper", c) === 1;
          const letter = call("yk_v8_is_letter", c) === 1;
          if (up !== /\p{Lu}/u.test(ch)) bad.push(`Uppercase::Is(${c.toString(16)}) ${up}`);
          if (letter !== /\p{L}/u.test(ch)) bad.push(`Letter::Is(${c.toString(16)}) ${letter}`);
        }

        // The ASCII case conversion: whatever it converts is toLowerCase's or toUpperCase's, all of
        // an ASCII string, and it stops no later than the first character that is not ASCII.
        const strings = fc.sample(
          fc.oneof(
            fc.string({ unit: "binary-ascii", maxLength: 70 }),
            fc
              .tuple(fc.string({ maxLength: 30 }), fc.constantFrom("é", "\u0080", "ÿ"))
              .map(([a, b]) => a + b),
          ),
          { numRuns: 400, seed: lowered ? 3 : 4 },
        );
        for (const s of strings)
          for (const lower of [1, 0]) {
            const bytes = [...s].map((c) => (c.codePointAt(0) as number) & 0xff);
            bytes.forEach((b, i) => L.__ykStore8(src + i, b));
            for (let i = 0; i < 256; i++) L.__ykStore8(out + i, 0);
            const r = call("yk_v8_ascii_case", lower, out, src, bytes.length, enc);
            const changed = L.__ykLoad32(enc);
            const firstWide = bytes.findIndex((b) => b >= 0x80);
            const done = String.fromCharCode(
              ...Array.from({ length: r }, (_, i) => L.__ykLoad8(out + i)),
            );
            const head = s.slice(0, r);
            const want = lower ? head.toLowerCase() : head.toUpperCase();
            const ok =
              done === want &&
              (firstWide < 0
                ? r === bytes.length && changed === (want !== head ? 1 : 0)
                : r <= firstWide);
            if (!ok)
              bad.push(
                `FastAsciiConvert<${lower === 1}>(${JSON.stringify(s)}): ${r} ${JSON.stringify(done)} ${changed}`,
              );
          }
        expect(bad.slice(0, 8)).toEqual([]);
      }, 900_000);
    }
  },
);
