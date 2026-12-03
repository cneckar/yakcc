// SPDX-License-Identifier: Apache-2.0
// V8's BigInt operations on BigInt objects, shaved from V8's own C++ (#1564): the C functions of
// src/objects/bigint.cc that V8's built-ins call through external references (`yk_v8_cfn_
// MutableBigInt_*` in the Torque atoms, #1646): the absolute compare, add and subtract, the
// bitwise operations by their operands' signs, and the shifts, each over V8's own src/bigint and
// canonicalizing its result as V8 does. The BigInts are in V8's layout (x64, no pointer
// compression: map, bitfield of sign and length, padding, 64-bit digits), tagged. What they call
// of the heap (MemoryChunk::GetHeap, Heap::IsLargeObject, Heap::NotifyObjectSizeChange) is the
// heap's, given here as leaves. The oracle is JavaScript's BigInt. As raised and as lowered.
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
const FILES = [here("../vendor/v8/src/objects/bigint.cc"), here("./atoms/v8/bigint.cc")];

/** The external references, by V8's name (as the Torque atoms call them), and their symbols. */
export const V8_BIGINT_OBJECT_FUNCTIONS = {
  MutableBigInt_AbsoluteCompare: "_ZN2v88internal29MutableBigInt_AbsoluteCompareEmm",
  MutableBigInt_AbsoluteAddAndCanonicalize:
    "_ZN2v88internal40MutableBigInt_AbsoluteAddAndCanonicalizeEmmm",
  MutableBigInt_AbsoluteSubAndCanonicalize:
    "_ZN2v88internal40MutableBigInt_AbsoluteSubAndCanonicalizeEmmm",
  MutableBigInt_BitwiseAndPosPosAndCanonicalize:
    "_ZN2v88internal45MutableBigInt_BitwiseAndPosPosAndCanonicalizeEmmm",
  MutableBigInt_BitwiseAndNegNegAndCanonicalize:
    "_ZN2v88internal45MutableBigInt_BitwiseAndNegNegAndCanonicalizeEmmm",
  MutableBigInt_BitwiseAndPosNegAndCanonicalize:
    "_ZN2v88internal45MutableBigInt_BitwiseAndPosNegAndCanonicalizeEmmm",
  MutableBigInt_BitwiseOrPosPosAndCanonicalize:
    "_ZN2v88internal44MutableBigInt_BitwiseOrPosPosAndCanonicalizeEmmm",
  MutableBigInt_BitwiseOrNegNegAndCanonicalize:
    "_ZN2v88internal44MutableBigInt_BitwiseOrNegNegAndCanonicalizeEmmm",
  MutableBigInt_BitwiseOrPosNegAndCanonicalize:
    "_ZN2v88internal44MutableBigInt_BitwiseOrPosNegAndCanonicalizeEmmm",
  MutableBigInt_BitwiseXorPosPosAndCanonicalize:
    "_ZN2v88internal45MutableBigInt_BitwiseXorPosPosAndCanonicalizeEmmm",
  MutableBigInt_BitwiseXorNegNegAndCanonicalize:
    "_ZN2v88internal45MutableBigInt_BitwiseXorNegNegAndCanonicalizeEmmm",
  MutableBigInt_BitwiseXorPosNegAndCanonicalize:
    "_ZN2v88internal45MutableBigInt_BitwiseXorPosNegAndCanonicalizeEmmm",
  MutableBigInt_LeftShiftAndCanonicalize:
    "_ZN2v88internal38MutableBigInt_LeftShiftAndCanonicalizeEmml",
  RightShiftResultLength: "_ZN2v88internal22RightShiftResultLengthEmjl",
  MutableBigInt_RightShiftAndCanonicalize:
    "_ZN2v88internal39MutableBigInt_RightShiftAndCanonicalizeEmmlj",
} as const;
const F = V8_BIGINT_OBJECT_FUNCTIONS;

/** What the heap gives (no large objects; a size change is the heap's bookkeeping alone). */
const HEAP_LEAVES = {
  getHeap: "_ZN2v88internal11MemoryChunk7GetHeapEv",
};

const mag = (v: bigint): bigint => (v < 0n ? -v : v);
const digitsOf = (v: bigint): bigint[] => {
  const out: bigint[] = [];
  for (let m = mag(v); m > 0n; m >>= 64n) out.push(m & 0xffffffffffffffffn);
  return out;
};

describe.skipIf(!hasClang)("V8's BigInt operations on BigInt objects, shaved from V8's C++", () => {
  const v8 = shaveCFiles(
    FILES,
    Object.values(F),
    [...v8Args(), "-DV8_ADVANCED_BIGINT_ALGORITHMS"],
    "clang++",
  );
  const heap = v8.externals.filter((x) => x.startsWith("_Z"));
  const libc = v8.externals.filter((x) => !x.startsWith("_Z"));
  const musl = libc.length > 0 ? withMuslInit(shaveMusl(libc)) : shaveMusl([]);

  it("they shave with no refusal; they call of the heap only what the heap gives", () => {
    expect(v8.refused).toEqual([]);
    expect(musl.refused).toEqual([]);
    expect(musl.missing).toEqual([]);
    for (const s of Object.values(F)) expect(v8.atoms.has(s), s).toBe(true);
    expect(heap.sort()).toEqual(
      [
        HEAP_LEAVES.getHeap,
        ...heap.filter((x) => /Heap13IsLargeObject|Heap22NotifyObjectSizeChange/.test(x)),
      ].sort(),
    );
  });

  const big = fc.oneof(
    fc.bigInt({ min: -(2n ** 64n), max: 2n ** 64n }),
    fc.bigInt({ min: -(2n ** 400n), max: 2n ** 400n }),
    fc.constantFrom(0n, 1n, -1n, 2n ** 64n - 1n, -(2n ** 64n), 2n ** 128n, -(2n ** 63n)),
  );

  for (const lowered of [false, true])
    it(`each equals JavaScript's BigInt (${lowered ? "lifted to a graph and lowered" : "as raised"})`, () => {
      const memory = createCMemory();
      const system = createCSystem(memory);
      const L = memory.leaves;
      const heapLeaves: Record<string, Fn> = {
        [HEAP_LEAVES.getHeap]: () => 8,
      };
      for (const x of heap)
        if (/Heap13IsLargeObject/.test(x)) heapLeaves[x] = () => 0;
        else if (/Heap22NotifyObjectSizeChange/.test(x)) heapLeaves[x] = () => undefined;
      const env = link(
        new Map([...musl.atoms, ...v8.atoms]),
        lowered,
        memory,
        [...musl.units, ...v8.units],
        { ...(system.leaves as unknown as Record<string, Fn>), ...heapLeaves },
      );
      env.yk_musl_init?.();
      const call = (sym: string, ...args: unknown[]): unknown => (env[sym] as Fn)(...args);

      /** A BigInt in V8's layout, `length` digits (the value's, zero-extended), tagged. */
      const make = (v: bigint, length = digitsOf(v).length): bigint => {
        const a = L.__ykAlloc(16 + 8 * Math.max(1, length), 8);
        const ds = digitsOf(v);
        L.__ykStore64(a, 0n);
        L.__ykStore32(a + 8, ((length << 1) | (v < 0n ? 1 : 0)) >>> 0);
        L.__ykStore32(a + 12, 0);
        for (let i = 0; i < length; i++) L.__ykStore64(a + 16 + 8 * i, ds[i] ?? 0n);
        return BigInt(a + 1);
      };
      /** A BigInt object's value (sign and digits), and its length as a check. */
      const read = (t: bigint): string => {
        const a = Number(t) - 1;
        const bits = L.__ykLoad32(a + 8) >>> 0;
        const length = bits >>> 1;
        let m = 0n;
        for (let i = length - 1; i >= 0; i--) m = (m << 64n) | L.__ykLoad64(a + 16 + 8 * i);
        const top = length > 0 ? L.__ykLoad64(a + 16 + 8 * (length - 1)) : 1n;
        return `${bits & 1 ? "-" : ""}${m}${top === 0n ? " (not canonical)" : ""}`;
      };
      const want = (v: bigint): string => `${v}`;

      const bad: string[] = [];
      const pairs = fc.sample(fc.tuple(big, big), { numRuns: 300, seed: lowered ? 1564 : 15640 });
      const len = (v: bigint): number => digitsOf(v).length;
      for (const [x, y] of pairs) {
        const check = (what: string, got: string, w: string): void => {
          if (got !== w) bad.push(`${what}(${x}, ${y}): shaved ${got}, BigInt ${w}`);
        };
        // The absolute compare.
        const c = Number(call(F.MutableBigInt_AbsoluteCompare, make(x), make(y)));
        check(
          "AbsoluteCompare",
          String(Math.sign(c)),
          String(mag(x) > mag(y) ? 1 : mag(x) < mag(y) ? -1 : 0),
        );
        // Add and subtract, on magnitudes (the larger first for a subtraction).
        let r = make(0n, Math.max(len(x), len(y)) + 1);
        call(F.MutableBigInt_AbsoluteAddAndCanonicalize, r, make(x), make(y));
        check("AbsoluteAdd", read(r), want(mag(x) + mag(y)));
        const [hi, lo] = mag(x) >= mag(y) ? [x, y] : [y, x];
        r = make(0n, len(hi));
        call(F.MutableBigInt_AbsoluteSubAndCanonicalize, r, make(hi), make(lo));
        check("AbsoluteSub", read(r), want(mag(hi) - mag(lo)));
        // The bitwise operations, by the operands' signs: the result's magnitude.
        const p = mag(x);
        const q = mag(y);
        const n = -mag(x) - (x === 0n ? 1n : 0n);
        const m = -mag(y) - (y === 0n ? 1n : 0n);
        const lp = len(p);
        const lq = len(q);
        const ln = len(n);
        const lm = len(m);
        const ops: [keyof typeof F, bigint, bigint, number, bigint][] = [
          ["MutableBigInt_BitwiseAndPosPosAndCanonicalize", p, q, Math.min(lp, lq), p & q],
          ["MutableBigInt_BitwiseAndNegNegAndCanonicalize", n, m, Math.max(ln, lm) + 1, mag(n & m)],
          ["MutableBigInt_BitwiseAndPosNegAndCanonicalize", p, m, lp, p & m],
          ["MutableBigInt_BitwiseOrPosPosAndCanonicalize", p, q, Math.max(lp, lq), p | q],
          ["MutableBigInt_BitwiseOrNegNegAndCanonicalize", n, m, Math.max(ln, lm), mag(n | m)],
          ["MutableBigInt_BitwiseOrPosNegAndCanonicalize", p, m, Math.max(lp, lm), mag(p | m)],
          ["MutableBigInt_BitwiseXorPosPosAndCanonicalize", p, q, Math.max(lp, lq), p ^ q],
          ["MutableBigInt_BitwiseXorNegNegAndCanonicalize", n, m, Math.max(ln, lm), n ^ m],
          ["MutableBigInt_BitwiseXorPosNegAndCanonicalize", p, m, Math.max(lp, lm) + 1, mag(p ^ m)],
        ];
        for (const [op, a, b, rl, w] of ops) {
          r = make(0n, rl);
          call(F[op], r, make(a), make(b));
          check(op, read(r), want(w));
        }
        // The shifts, by a shift from y.
        const s = Number(mag(y) % 200n);
        if (x !== 0n) {
          r = make(0n, len(x) + Math.floor(s / 64) + 1);
          call(F.MutableBigInt_LeftShiftAndCanonicalize, r, make(x), BigInt(s));
          check(`LeftShift ${s}`, read(r), want(mag(x) << BigInt(s)));
          const state =
            Number(call(F.RightShiftResultLength, make(x), x < 0n ? 1 : 0, BigInt(s))) >>> 0;
          const rlen = state & ((1 << 30) - 1);
          r = make(0n, rlen);
          if (rlen > 0) {
            call(F.MutableBigInt_RightShiftAndCanonicalize, r, make(x), BigInt(s), state >>> 30);
            check(`RightShift ${s}`, read(r), want(mag(x >> BigInt(s))));
          } // (No digits left: the built-in answers -1n or 0n itself.)
          else
            check(
              `RightShiftResultLength ${s}`,
              "0",
              String(len(x) <= Math.floor(s / 64) ? 0 : -1),
            );
        }
      }
      expect(bad.slice(0, 8)).toEqual([]);
    }, 900_000);
});
