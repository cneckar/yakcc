// SPDX-License-Identifier: Apache-2.0
/**
 * String.prototype.toUpperCase and toLowerCase, ICU's code as V8 calls it (#1564): `atoms/icu-case.ts`
 * is what shaving ICU's root-locale case mapping with musl gives now, and its atoms map every code
 * point, and strings whose mapping depends on their context (a final sigma, a dot above), as Node
 * does: as committed, and lifted to a graph and lowered. Shaving needs clang; the mapping does not.
 */
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { type Fn, link } from "./__fixtures__/c-link.js";
import { shaveIcuCaseLibrary } from "./__fixtures__/icu-case-library.js";
import { ICU_CASE_ATOM_SOURCES, ICU_CASE_STATICS } from "./atoms/icu-case.js";
import { createCMemory, createCSystem } from "./raise-c.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

/** Strings whose mapping depends on what is around a character, or that grow. */
const CONTEXTS = [
  "",
  "ΟΔΥΣΣΕΥΣ Σίσυφος ΑΣ. Σ ΑΣa ΑΣ1",
  "İstanbul ıi İ i̇ J̇",
  "Straße ß ẞ ﬁ ﬀ ﬃ ŉ ǰ",
  "ΐ ΰ և ﬓ ᾳ ᾼ ῳ ῼ",
  "Ǆ ǅ ǆ ǈ ǋ ǲ",
  "ȧ́ Ω Å K",
  "𐐀 𐐨 𞤀 𞤢 𖹀 𑢠",
  "\ud800 \udc00 a\ud801",
  "abc\u0000def",
];

/** The mapping as the atoms compute it: one memory, its strings UTF-16. */
function mapper(lowered: boolean): (upper: boolean, s: string) => string {
  const memory = createCMemory();
  const system = createCSystem(memory);
  const env = link(
    new Map(Object.entries(ICU_CASE_ATOM_SOURCES)),
    lowered,
    memory,
    [{ statics: new Map(Object.entries(ICU_CASE_STATICS)) }],
    system.leaves as unknown as Record<string, Fn>,
  );
  const CAP = 1 << 12;
  const src = memory.leaves.__ykAlloc(CAP * 2, 16);
  const out = memory.leaves.__ykAlloc(CAP * 2 * 3, 16);
  const err = memory.leaves.__ykAlloc(4, 4);
  return (upper, s) => {
    for (let i = 0; i < s.length; i++) memory.leaves.__ykStore16(src + i * 2, s.charCodeAt(i));
    const n = Number(
      (env[upper ? "yk_icu_to_upper" : "yk_icu_to_lower"] as Fn)(out, CAP * 3, src, s.length, err),
    );
    const e = memory.leaves.__ykLoad32(err) | 0;
    if (e > 0) return `error ${e}`;
    let t = "";
    for (let i = 0; i < n; i++) t += String.fromCharCode(memory.leaves.__ykLoad16(out + i * 2));
    return t;
  };
}

/** Each code point's string, from..to (surrogates alone, as UTF-16 units, too). */
const codePoints = (from: number, to: number, step = 1): string[] => {
  const all: string[] = [];
  for (let c = from; c <= to; c += step) all.push(String.fromCodePoint(c));
  return all;
};

const differences = (map: (upper: boolean, s: string) => string, strings: string[]): string[] => {
  const bad: string[] = [];
  for (const s of strings)
    for (const upper of [true, false]) {
      const want = upper ? s.toUpperCase() : s.toLowerCase();
      const got = map(upper, s);
      if (got !== want)
        bad.push(
          `${upper ? "upper" : "lower"} ${JSON.stringify(s)}: ${JSON.stringify(got)}, Node ${JSON.stringify(want)}`,
        );
      if (bad.length >= 20) return bad;
    }
  return bad;
};

describe("String.prototype.toUpperCase and toLowerCase, ICU's code shaved (#1564)", () => {
  it.skipIf(!hasClang)(
    "atoms/icu-case.ts equals shaving ICU's case mapping and musl now",
    () => {
      const lib = shaveIcuCaseLibrary();
      expect(lib.refused).toEqual([]);
      expect(lib.externals).toEqual([]);
      expect(Object.fromEntries(lib.atoms)).toEqual(ICU_CASE_ATOM_SOURCES);
      expect(Object.fromEntries(lib.statics)).toEqual(ICU_CASE_STATICS);
    },
    900_000,
  );

  it("maps every code point, and each context, as Node does (as committed)", () => {
    const map = mapper(false);
    expect(differences(map, [...CONTEXTS, ...codePoints(0, 0x10ffff)])).toEqual([]);
  }, 900_000);

  it("maps code points and each context as Node does (lifted to a graph and lowered)", () => {
    const map = mapper(true);
    // (Every code point that changes, and a stride of those that do not.)
    const changing = codePoints(0, 0x10ffff).filter(
      (s) => s.toUpperCase() !== s || s.toLowerCase() !== s,
    );
    expect(differences(map, [...CONTEXTS, ...changing, ...codePoints(0, 0x10ffff, 97)])).toEqual(
      [],
    );
  }, 900_000);
});
