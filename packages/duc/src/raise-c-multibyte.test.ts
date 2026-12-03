// SPDX-License-Identifier: Apache-2.0
// musl's multibyte conversions, shaved down to the leaves (#1365, #1562): mbrtowc, mbsrtowcs,
// mbsnrtowcs, mbstowcs, wcrtomb, wcsrtombs, wcsnrtombs, wcstombs, mblen, mbtowc, mbrlen, wctomb,
// btowc, wctob, mbsinit, mbrtoc16/c16rtomb and mbrtoc32/c32rtomb. Each case runs in the C locale
// (bytes) and in C.UTF-8, set with uselocale on a locale whose LC_CTYPE is set; the inputs are
// pieces of UTF-8 both valid (one to four bytes, the largest code point) and not (stray
// continuations, overlong forms, surrogates, past U+10FFFF, cut short), fed whole and a few bytes
// at a time. The oracle is the same musl sources compiled natively; each case's printed result
// (every return, every character, every byte written, how far the source moved) must be the same.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { type Fn, link } from "./__fixtures__/c-link.js";
import { buildMuslNative, shaveMusl, withMuslInit } from "./__fixtures__/c-musl.js";
import { createCMemory, createCSystem } from "./raise-c.js";

const hasClang = (() => {
  try {
    execFileSync("clang", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-raise-c-multibyte-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const ROOTS = [
  "mbrtowc",
  "mbsrtowcs",
  "mbsnrtowcs",
  "mbstowcs",
  "wcrtomb",
  "wcsrtombs",
  "wcsnrtombs",
  "wcstombs",
  "mblen",
  "mbtowc",
  "mbrlen",
  "wctomb",
  "btowc",
  "wctob",
  "mbsinit",
  "mbrtoc16",
  "c16rtomb",
  "mbrtoc32",
  "c32rtomb",
  "uselocale",
];

/** Pieces of UTF-8: valid, then not. */
const PIECES: readonly (readonly number[])[] = [
  [0x41],
  [0x7f],
  [0x31],
  [0xc3, 0xa9],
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
  [0xf4, 0x90, 0x80, 0x80],
  [0xf5],
  [0xff],
  [0xc3],
  [0xe2, 0x82],
  [0xf0, 0x9f, 0x98],
];
/** Wide characters: ASCII, each length's bounds, surrogates, past the largest, C's byte range. */
const WIDE = [
  0x41, 0x7f, 0x80, 0xe9, 0xff, 0x100, 0x7ff, 0x800, 0xd7ff, 0xd800, 0xdfff, 0xe000, 0xfffd, 0xffff,
  0x10000, 0x1f600, 0x10ffff, 0x110000, 0xdf80, 0xdfe9, -1, 0x7fffffff,
];

type Case =
  | { op: "mbr" | "c16" | "c32" | "misc"; utf8: boolean; k: number; bytes: number[] }
  | { op: "mbs" | "mbsn" | "mbstowcs"; utf8: boolean; k: number; n: number; bytes: number[] }
  | { op: "wcr"; utf8: boolean; wide: number[] }
  | { op: "wcs" | "wcsn" | "wcstombs"; utf8: boolean; k: number; n: number; wide: number[] };

const cases = (seed: number): Case[] => {
  const out: Case[] = [];
  const bytesOf = (s: number): number[] =>
    (
      fc.sample(fc.array(fc.constantFrom(...PIECES), { maxLength: 6 }), {
        numRuns: 1,
        seed: s,
      })[0] as number[][]
    ).flat();
  const wideOf = (s: number): number[] =>
    (
      fc.sample(fc.array(fc.constantFrom(...WIDE), { maxLength: 8 }), {
        numRuns: 1,
        seed: s,
      })[0] as number[]
    ).filter((w) => w > 0);
  let s = seed;
  for (const utf8 of [false, true])
    for (let i = 0; i < 24; i++) {
      const bytes = i < PIECES.length ? [...(PIECES[i] as number[]), 0x42] : bytesOf(s++);
      const k = [1, 2, 3, 4, 8][i % 5] as number;
      for (const op of ["mbr", "c16", "c32", "misc"] as const) out.push({ op, utf8, k, bytes });
      const n = (i * 3) % 12;
      for (const op of ["mbs", "mbsn", "mbstowcs"] as const)
        out.push({ op, utf8, k: (i * 5) % 30, n, bytes });
      const wide = i < 3 ? WIDE.filter((w) => w > 0) : wideOf(s++);
      out.push({ op: "wcr", utf8, wide: i === 0 ? WIDE : wide });
      for (const op of ["wcs", "wcsn", "wcstombs"] as const)
        out.push({ op, utf8, k: (i * 7) % 30, n: i % 2 === 0 ? 0 : (i * 5) % 40, wide });
    }
  return out;
};

/** A case as a call of the driver's helper. */
const cCall = (c: Case): string => {
  const arr = (xs: readonly number[], t: string): string =>
    `(const ${t}[]){ ${[...xs, 0].join(", ")} }`;
  const head = `loc(${c.utf8 ? 1 : 0}); `;
  switch (c.op) {
    case "mbr":
    case "c16":
    case "c32":
    case "misc":
      return `${head}${c.op}(${c.k}, ${arr(c.bytes, "unsigned char")}, ${c.bytes.length});`;
    case "mbs":
    case "mbsn":
    case "mbstowcs":
      return `${head}${c.op}(${c.k}, ${c.n}, ${arr(c.bytes, "unsigned char")}, ${c.bytes.length});`;
    case "wcr":
      return `${head}wcr(${arr(c.wide, "int")}, ${c.wide.length});`;
    default:
      return `${head}${c.op}(${c.k}, ${c.n}, ${arr(c.wide, "int")}, ${c.wide.length});`;
  }
};

const DRIVER_HELPERS = `#include <stddef.h>
#include <string.h>
#include <unistd.h>
typedef struct { unsigned a, b; } mbstate_t;
typedef unsigned short char16_t;
typedef unsigned int char32_t;
typedef int wchar_t;
size_t mbrtowc(wchar_t *, const char *, size_t, mbstate_t *);
size_t mbsrtowcs(wchar_t *, const char **, size_t, mbstate_t *);
size_t mbsnrtowcs(wchar_t *, const char **, size_t, size_t, mbstate_t *);
size_t mbstowcs(wchar_t *, const char *, size_t);
size_t wcrtomb(char *, wchar_t, mbstate_t *);
size_t wcsrtombs(char *, const wchar_t **, size_t, mbstate_t *);
size_t wcsnrtombs(char *, const wchar_t **, size_t, size_t, mbstate_t *);
size_t wcstombs(char *, const wchar_t *, size_t);
int mblen(const char *, size_t);
int mbtowc(wchar_t *, const char *, size_t);
size_t mbrlen(const char *, size_t, mbstate_t *);
int wctomb(char *, wchar_t);
unsigned btowc(int);
int wctob(unsigned);
int mbsinit(const mbstate_t *);
size_t mbrtoc16(char16_t *, const char *, size_t, mbstate_t *);
size_t c16rtomb(char *, char16_t, mbstate_t *);
size_t mbrtoc32(char32_t *, const char *, size_t, mbstate_t *);
size_t c32rtomb(char *, char32_t, mbstate_t *);
void *uselocale(void *);
void yk_musl_init(void);
static void put(const char *s) { write(1, s, strlen(s)); }
static void dec(long long v) { char b[24]; int i = 24; unsigned long long u = v < 0 ? -(unsigned long long)v : (unsigned long long)v; do b[--i] = '0' + u % 10; while (u /= 10); if (v < 0) b[--i] = '-'; write(1, b + i, 24 - i); }
static void hexb(const unsigned char *p, size_t n) { static const char d[] = "0123456789abcdef"; char b[2]; for (size_t i = 0; i < n; i++) { b[0] = d[p[i] >> 4]; b[1] = d[p[i] & 15]; write(1, b, 2); } }
static void *cloc[6], *uloc[6];
static void loc(int utf8) { cloc[0] = 0; uloc[0] = uloc; uselocale(utf8 ? (void *)uloc : (void *)cloc); }
static unsigned char src[64];
static void in(const unsigned char *b, int len) { memset(src, 0, sizeof src); for (int i = 0; i < len; i++) src[i] = b[i]; }
static void mbr(int k, const unsigned char *b, int len) {
  in(b, len); mbstate_t st = {0, 0}; size_t pos = 0;
  for (int it = 0; it < 80 && pos <= (size_t)len; it++) {
    size_t avail = len + 1 - pos, n = avail < (size_t)k ? avail : (size_t)k; wchar_t wc = -7;
    size_t r = mbrtowc(&wc, (char *)src + pos, n, &st);
    dec((long)r); put(":"); dec(wc); put(" ");
    if (r == (size_t)-1 || r == 0) break;
    pos += r == (size_t)-2 ? n : r;
  }
  dec(mbsinit(&st));
}
static void c16(int k, const unsigned char *b, int len) {
  in(b, len); mbstate_t st = {0, 0}; size_t pos = 0; char16_t got[80]; int m = 0;
  for (int it = 0; it < 80 && pos <= (size_t)len; it++) {
    size_t avail = len + 1 - pos, n = avail < (size_t)k ? avail : (size_t)k; char16_t c = 0x7777;
    size_t r = mbrtoc16(&c, (char *)src + pos, n, &st);
    dec((long)r); put(":"); dec(c); put(" ");
    if (r == (size_t)-1 || r == 0) break;
    if (r != (size_t)-2) got[m++] = c;
    if (r != (size_t)-3) pos += r == (size_t)-2 ? n : r;
  }
  put("|"); mbstate_t o = {0, 0}; unsigned char d[8];
  for (int i = 0; i < m; i++) { memset(d, 0, 8); size_t r = c16rtomb((char *)d, got[i], &o); dec((long)r); put(":"); hexb(d, r <= 4 ? r : 0); put(" "); }
}
static void c32(int k, const unsigned char *b, int len) {
  in(b, len); mbstate_t st = {0, 0}; size_t pos = 0;
  for (int it = 0; it < 80 && pos <= (size_t)len; it++) {
    size_t avail = len + 1 - pos, n = avail < (size_t)k ? avail : (size_t)k; char32_t c = 0x7777;
    size_t r = mbrtoc32(&c, (char *)src + pos, n, &st);
    dec((long)r); put(":"); dec(c); put(" ");
    if (r == (size_t)-1 || r == 0) break;
    if (r != (size_t)-2) { unsigned char d[8] = {0}; mbstate_t o = {0, 0}; size_t w = c32rtomb((char *)d, c, &o); dec((long)w); put(":"); hexb(d, w <= 4 ? w : 0); put(" "); }
    pos += r == (size_t)-2 ? n : r;
  }
}
static void misc(int k, const unsigned char *b, int len) {
  in(b, len); wchar_t wc = -7; mbstate_t st = {0, 0};
  dec(mblen((char *)src, k)); put(" ");
  dec(mbtowc(&wc, (char *)src, k)); put(":"); dec(wc); put(" ");
  dec((long)mbrlen((char *)src, k, &st)); put(" ");
  dec((int)btowc(src[0])); put(" "); dec((int)btowc(-1)); put(" "); dec(mbtowc(0, (char *)src, k));
}
static void mbs(int k, int n, const unsigned char *b, int len) {
  in(b, len); mbstate_t st = {0, 0}; wchar_t d[40]; for (int i = 0; i < 40; i++) d[i] = -7;
  const char *s = (char *)src; size_t r = mbsrtowcs(k & 1 ? 0 : d, &s, n, &st);
  dec((long)r); put(" "); dec(s ? s - (char *)src : -1); put(" ");
  for (int i = 0; i < n; i++) { dec(d[i]); put(","); }
}
static void mbsn(int k, int n, const unsigned char *b, int len) {
  in(b, len); mbstate_t st = {0, 0}; wchar_t d[40]; for (int i = 0; i < 40; i++) d[i] = -7;
  const char *s = (char *)src; size_t r = mbsnrtowcs(k & 1 ? 0 : d, &s, k / 2, n, &st);
  dec((long)r); put(" "); dec(s ? s - (char *)src : -1); put(" ");
  for (int i = 0; i < n; i++) { dec(d[i]); put(","); }
}
static void mbstowcs_(int k, int n, const unsigned char *b, int len) {
  in(b, len); wchar_t d[40]; for (int i = 0; i < 40; i++) d[i] = -7;
  size_t r = mbstowcs(k & 1 ? 0 : d, (char *)src, n);
  dec((long)r); put(" ");
  for (int i = 0; i < n; i++) { dec(d[i]); put(","); }
}
#define mbstowcs mbstowcs_
static void wcr(const int *w, int len) {
  for (int i = 0; i < len; i++) {
    unsigned char d[8] = {0}; mbstate_t st = {0, 0};
    size_t r = wcrtomb((char *)d, w[i], &st); dec((long)r); put(":"); hexb(d, r <= 4 ? r : 0); put(":");
    memset(d, 0, 8); int t = wctomb((char *)d, w[i]); dec(t); put(":"); hexb(d, t >= 0 && t <= 4 ? t : 0); put(":");
    dec(wctob(w[i])); put(" ");
  }
  dec(wctomb(0, 0x41)); put(" "); { unsigned char d[8] = {0}; dec((long)wcrtomb((char *)d, 0, 0)); }
}
static wchar_t wsrc[48];
static unsigned char dst[100];
static void win(const int *w, int len) { for (int i = 0; i < 48; i++) wsrc[i] = 0; for (int i = 0; i < len; i++) wsrc[i] = w[i]; memset(dst, 0x77, sizeof dst); }
static void wcs(int k, int n, const int *w, int len) {
  win(w, len); mbstate_t st = {0, 0}; const wchar_t *p = wsrc;
  size_t r = wcsrtombs(k & 1 ? 0 : (char *)dst, &p, n, &st);
  dec((long)r); put(" "); dec(p ? p - wsrc : -1); put(" "); hexb(dst, n);
}
static void wcsn(int k, int n, const int *w, int len) {
  win(w, len); mbstate_t st = {0, 0}; const wchar_t *p = wsrc;
  size_t r = wcsnrtombs(k & 1 ? 0 : (char *)dst, &p, k / 2, n, &st);
  dec((long)r); put(" "); dec(p ? p - wsrc : -1); put(" "); hexb(dst, n);
}
static void wcstombs_(int k, int n, const int *w, int len) {
  win(w, len); size_t r = wcstombs(k & 1 ? 0 : (char *)dst, wsrc, n);
  dec((long)r); put(" "); hexb(dst, n);
}
#define wcstombs wcstombs_
`;

describe.skipIf(!hasClang)("musl's multibyte conversions, shaved down to the leaves", () => {
  const closure = withMuslInit(shaveMusl(ROOTS));

  it("the closure shaves with no refusal, and stops only at the leaves", () => {
    expect(closure.refused).toEqual([]);
    expect(closure.missing).toEqual([]);
    for (const r of ROOTS) expect(closure.atoms.has(r), r).toBe(true);
  });

  const native = (cs: readonly Case[]): string[] => {
    const exe = buildMuslNative(
      closure.units,
      work,
      `multibyte${cs.length}`,
      `${DRIVER_HELPERS}
int main(void) {
  yk_musl_init();
${cs.map((c) => `  ${cCall(c)} put("\\n");`).join("\n")}
  return 0;
}
`,
    );
    return execFileSync(exe, { encoding: "utf8", maxBuffer: 1 << 26 })
      .replace(/\n$/, "")
      .split("\n");
  };

  const shaved = (lowered: boolean, cs: readonly Case[]): string[] => {
    const memory = createCMemory();
    const system = createCSystem(memory);
    const env = link(
      closure.atoms,
      lowered,
      memory,
      closure.units,
      system.leaves as unknown as Record<string, Fn>,
    );
    const L = memory.leaves;
    env.yk_musl_init?.();
    const call = (name: string, ...args: unknown[]): unknown => (env[name] as Fn)(...args);
    const size = (r: unknown): bigint => BigInt.asIntN(64, BigInt(r as bigint));
    const i32 = (r: unknown): number => Number(r) | 0;
    const hexb = (a: number, n: number): string =>
      Array.from({ length: n }, (_, i) =>
        L.__ykLoad8(a + i)
          .toString(16)
          .padStart(2, "0"),
      ).join("");
    const cloc = L.__ykAlloc(48, 8);
    const uloc = L.__ykAlloc(48, 8);
    for (let i = 0; i < 48; i++) {
      L.__ykStore8(cloc + i, 0);
      L.__ykStore8(uloc + i, 0);
    }
    L.__ykStore64(uloc, BigInt(uloc));
    const src = L.__ykAlloc(64, 16);
    const st = L.__ykAlloc(8, 8);
    const st2 = L.__ykAlloc(8, 8);
    const wc = L.__ykAlloc(4, 4);
    const sp = L.__ykAlloc(8, 8);
    const d = L.__ykAlloc(160, 16);
    const wsrc = L.__ykAlloc(4 * 48, 16);
    const dst = L.__ykAlloc(100, 16);
    const zero = (a: number, n: number): void => {
      for (let i = 0; i < n; i++) L.__ykStore8(a + i, 0);
    };
    const input = (b: readonly number[]): void => {
      zero(src, 64);
      b.forEach((x, i) => L.__ykStore8(src + i, x));
    };
    const wides = (n: number): number => {
      for (let i = 0; i < 40; i++) L.__ykStore32(d + 4 * i, -7);
      return n;
    };
    const winput = (w: readonly number[]): void => {
      zero(wsrc, 4 * 48);
      w.forEach((x, i) => L.__ykStore32(wsrc + 4 * i, x));
      for (let i = 0; i < 100; i++) L.__ykStore8(dst + i, 0x77);
    };
    const run = (c: Case): string => {
      call("uselocale", c.utf8 ? uloc : cloc);
      const out: string[] = [];
      const p = (s: string | number | bigint): void => {
        out.push(String(s));
      };
      switch (c.op) {
        case "mbr":
        case "c16":
        case "c32": {
          input(c.bytes);
          zero(st, 8);
          let pos = 0;
          const got: number[] = [];
          const len = c.bytes.length;
          const fn = c.op === "mbr" ? "mbrtowc" : c.op === "c16" ? "mbrtoc16" : "mbrtoc32";
          for (let it = 0; it < 80 && pos <= len; it++) {
            const avail = len + 1 - pos;
            const n = avail < c.k ? avail : c.k;
            if (c.op === "c16") L.__ykStore16(wc, 0x7777);
            else L.__ykStore32(wc, c.op === "mbr" ? -7 : 0x7777);
            const r = size(call(fn, wc, src + pos, BigInt(n), st));
            const ch =
              c.op === "c16"
                ? L.__ykLoad16(wc) & 0xffff
                : c.op === "mbr"
                  ? L.__ykLoad32(wc) | 0
                  : L.__ykLoad32(wc) >>> 0;
            p(`${r}:${ch} `);
            if (r === -1n || r === 0n) break;
            if (c.op === "c16" && r !== -2n) got.push(ch);
            if (c.op === "c32" && r !== -2n) {
              zero(d, 8);
              zero(st2, 8);
              const w = size(call("c32rtomb", d, ch, st2));
              p(`${w}:${hexb(d, w >= 0n && w <= 4n ? Number(w) : 0)} `);
            }
            if (!(c.op === "c16" && r === -3n)) pos += r === -2n ? n : Number(r);
          }
          if (c.op === "mbr") p(i32(call("mbsinit", st)));
          if (c.op === "c16") {
            p("|");
            zero(st2, 8);
            for (const ch of got) {
              zero(d, 8);
              const r = size(call("c16rtomb", d, ch, st2));
              p(`${r}:${hexb(d, r >= 0n && r <= 4n ? Number(r) : 0)} `);
            }
          }
          break;
        }
        case "misc": {
          input(c.bytes);
          zero(st, 8);
          L.__ykStore32(wc, -7);
          const k = BigInt(c.k);
          p(`${i32(call("mblen", src, k))} `);
          p(`${i32(call("mbtowc", wc, src, k))}:${L.__ykLoad32(wc) | 0} `);
          p(`${size(call("mbrlen", src, k, st))} `);
          p(`${i32(call("btowc", c.bytes[0] ?? 0))} ${i32(call("btowc", -1))} `);
          p(i32(call("mbtowc", 0, src, k)));
          break;
        }
        case "mbs":
        case "mbsn":
        case "mbstowcs": {
          input(c.bytes);
          zero(st, 8);
          wides(c.n);
          const to = c.k & 1 ? 0 : d;
          let r: bigint;
          if (c.op === "mbstowcs") r = size(call("mbstowcs", to, src, BigInt(c.n)));
          else {
            L.__ykStore64(sp, BigInt(src));
            r =
              c.op === "mbs"
                ? size(call("mbsrtowcs", to, sp, BigInt(c.n), st))
                : size(call("mbsnrtowcs", to, sp, BigInt(c.k >> 1), BigInt(c.n), st));
          }
          p(`${r} `);
          if (c.op !== "mbstowcs") {
            const s = Number(L.__ykLoad64(sp));
            p(`${s === 0 ? -1 : s - src} `);
          }
          for (let i = 0; i < c.n; i++) p(`${L.__ykLoad32(d + 4 * i) | 0},`);
          break;
        }
        case "wcr": {
          for (const w of c.wide) {
            zero(d, 8);
            zero(st, 8);
            const r = size(call("wcrtomb", d, w, st));
            p(`${r}:${hexb(d, r >= 0n && r <= 4n ? Number(r) : 0)}:`);
            zero(d, 8);
            const t = i32(call("wctomb", d, w));
            p(`${t}:${hexb(d, t >= 0 && t <= 4 ? t : 0)}:`);
            p(`${i32(call("wctob", w >>> 0))} `);
          }
          p(`${i32(call("wctomb", 0, 0x41))} `);
          zero(d, 8);
          p(size(call("wcrtomb", d, 0, 0)));
          break;
        }
        default: {
          winput(c.wide);
          zero(st, 8);
          const to = c.k & 1 ? 0 : dst;
          let r: bigint;
          if (c.op === "wcstombs") r = size(call("wcstombs", to, wsrc, BigInt(c.n)));
          else {
            L.__ykStore64(sp, BigInt(wsrc));
            r =
              c.op === "wcs"
                ? size(call("wcsrtombs", to, sp, BigInt(c.n), st))
                : size(call("wcsnrtombs", to, sp, BigInt(c.k >> 1), BigInt(c.n), st));
          }
          p(`${r} `);
          if (c.op !== "wcstombs") {
            const s = Number(L.__ykLoad64(sp));
            p(`${s === 0 ? -1 : (s - wsrc) / 4} `);
          }
          p(hexb(dst, c.n));
        }
      }
      return out.join("");
    };
    return cs.map(run);
  };

  for (const lowered of [false, true]) {
    it(`each case equals musl compiled natively (${lowered ? "lifted to a graph and lowered" : "as raised"})`, () => {
      const cs = cases(lowered ? 1365 : 13650);
      const want = native(cs);
      const got = shaved(lowered, cs);
      const bad = got.flatMap((g, i) =>
        g === want[i] ? [] : [`${cCall(cs[i] as Case).slice(0, 90)}: shaved ${g} / C ${want[i]}`],
      );
      expect(bad.slice(0, 8)).toEqual([]);
      expect(got.length).toBe(want.length);
    }, 900_000);
  }
});
