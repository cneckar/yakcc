// SPDX-License-Identifier: Apache-2.0
// The benchmarks' shared generator (scripts/rng.cjs): uniform, in [0, 1), and repeatable.
//   node --test scripts/rng.test.mjs
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mulberry32 } from "./rng.cjs";

const BINS = 20;
const N = 200_000;
// Chi-square with 19 degrees of freedom: 43.8 is exceeded with probability 0.001 by a uniform source.
const CRITICAL = 43.8;
const chiSquare = (draw) => {
  const counts = new Array(BINS).fill(0);
  for (let i = 0; i < N; i++) counts[Math.floor(draw() * BINS)]++;
  const expected = N / BINS;
  return counts.reduce((sum, o) => sum + (o - expected) ** 2 / expected, 0);
};
// The benchmarks' seeds (B3 v2 sizing 1, B16/B18 paired 7, B3 v2 cost split 2089, B23 2284).
const SEEDS = [1, 7, 2089, 2284];

describe("mulberry32", () => {
  it("draws in [0, 1)", () => {
    const r = mulberry32(7);
    for (let i = 0; i < 100_000; i++) {
      const x = r();
      assert.ok(x >= 0 && x < 1, `draw ${i} is ${x}`);
    }
  });
  it("is uniform over 20 bins for each seed the benchmarks use", () => {
    for (const s of SEEDS) assert.ok(chiSquare(mulberry32(s)) < CRITICAL, `seed ${s}`);
  });
  it("has uncorrelated neighbours (lag-1 correlation near 0)", () => {
    const r = mulberry32(2089);
    let a = r();
    let sxy = 0;
    let sx = 0;
    let sxx = 0;
    for (let i = 0; i < N; i++) {
      const b = r();
      sxy += a * b;
      sx += a;
      sxx += a * a;
      a = b;
    }
    const mean = sx / N;
    const corr = (sxy / N - mean * mean) / (sxx / N - mean * mean);
    assert.ok(Math.abs(corr) < 0.01, `lag-1 correlation ${corr}`);
  });
  it("repeats for a seed and differs between seeds", () => {
    const a = mulberry32(7);
    const b = mulberry32(7);
    const c = mulberry32(8);
    const xs = Array.from({ length: 5 }, () => a());
    assert.deepEqual(
      xs,
      Array.from({ length: 5 }, () => b()),
    );
    assert.notDeepEqual(
      xs,
      Array.from({ length: 5 }, () => c()),
    );
  });
  it("the form it replaced fails the same test (why it was replaced)", () => {
    let s = 7;
    const old = () => {
      s = (s * 1103515245 + 12345) % 2 ** 31;
      return s / 2 ** 31;
    };
    assert.ok(chiSquare(old) > CRITICAL);
  });
});
