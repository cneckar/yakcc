// SPDX-License-Identifier: Apache-2.0
// The one seeded generator for the benchmarks' bootstraps and simulations (#2347, 12-23).
//
// The scripts had each carried `seed = (seed * 1103515245 + 12345) % 2 ** 31`. The product passes
// 2 ** 53, so a double drops its low bits and the draws are not uniform (a chi-square over 20 bins
// is about 500 where 44 is the 0.01% line). This is mulberry32: 32-bit integer arithmetic, so it is
// exact in JavaScript. scripts/rng.test.mjs checks its uniformity and that the old form fails.
"use strict";

/** A generator of floats in [0, 1) from a 32-bit seed; the same seed gives the same draws. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

module.exports = { mulberry32 };
