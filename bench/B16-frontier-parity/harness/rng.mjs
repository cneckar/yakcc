// SPDX-License-Identifier: Apache-2.0
// A small seeded generator (mulberry32) so generated inputs are the same on every build.
import { createHash } from "node:crypto";
import { mulberry32 } from "../../../scripts/rng.cjs";

export function rngFor(seedText) {
  const a = createHash("sha256").update(seedText).digest().readUInt32LE(0);
  const next = mulberry32(a);
  return { next, int: (n) => Math.floor(next() * n) };
}
