// SPDX-License-Identifier: Apache-2.0
/**
 * A raised function whose C body cannot reach its end (each path returns, jumps or stops) ends in
 * an unreachable trap, so that its result is its type and not that or undefined (#1652). Gotos
 * are raised as a dispatch loop, which the raised text's own control flow can leave at its end,
 * and a receiver's type check (7) refuses `T | undefined` where the contract says `T`. A C
 * function that can fall off its end keeps doing so: there, the end is reached, and C allows it
 * when the caller does not read the result.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { C_LIBRARY, linkRaised, raise } from "./index.js";
import { inferTypes, parseType } from "./infer-types.js";
import { liftAtom } from "./lift.js";

const hasClang = (() => {
  try {
    execFileSync("clang", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-unreachable-end-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const TRAP = 'throw new Error("unreachable");';

const SOURCE = `
/* As llvmToC writes Rust's gcd (rustc -O): blocks, each ending in a goto or a return, the last
   an if whose branches both jump. */
unsigned long long gcd(unsigned long long v0, unsigned long long v1) {
  unsigned long long done_in, a_in, b_in, a, b, t, done;
  unsigned char z;
  goto L_start;
L_start:;
  z = (unsigned char)(v1 == 0ull);
  if (z) { done_in = v0; goto L_bb4; } else { a_in = v0; b_in = v1; goto L_bb3; }
L_bb4:;
  done = done_in;
  return done;
L_bb3:;
  a = a_in;
  b = b_in;
  t = a % b;
  z = (unsigned char)(t == 0ull);
  if (z) { done_in = b; goto L_bb4; } else { a_in = b; b_in = t; goto L_bb3; }
}
/* For ever, left only by its return. */
int first_set(unsigned x) {
  int n = 0;
  for (;;) {
    if (x & 1u) return n;
    x >>= 1; n++;
  }
}
/* Both branches return; then a call that does not return. */
int sign(int x) {
  if (x < 0) return -1; else if (x > 0) return 1; else return 0;
}
int checked(int x) {
  if (x >= 0) return x * 2;
  __builtin_unreachable();
}
/* Its end is reached (C allows it when the result is not read): no trap. */
int maybe(int x) {
  if (x) return 7;
}
/* A loop for ever that a break leaves: after it, a return (trap); or the end (none). */
int until_zero(int x) {
  while (1) { if (x == 0) break; x /= 2; }
  return 5;
}
int falls(int x) {
  while (1) { if (x == 0) break; x /= 2; }
}
/* A switch whose cases each return, fall through to one that returns, or stop (llhttp_finish). */
#include <stdlib.h>
int finish(int state, int err) {
  switch (state) {
    case 0:
      if (err != 0) return err;
    case 1:
      return 0;
    case 2:
      return 14;
    default:
      abort();
  }
}
/* A switch with no default, or one a break leaves: its end is reached (no trap). */
int no_default(int s) {
  switch (s) { case 0: return 1; case 1: return 2; }
}
int breaks(int s) {
  switch (s) { case 0: return 1; default: break; }
}
`;

describe.skipIf(!hasClang)("raise-c: a body whose end C cannot reach", () => {
  const file = join(work, "ends.c");
  writeFileSync(file, SOURCE);
  const r = raise({ kind: "c", files: [file] });
  const text = (name: string): string => {
    const f = r.functions.find((x) => x.name === name);
    if (f === undefined) throw new Error(`${name} not raised`);
    return f.typescript;
  };

  it("raises every function", () => {
    expect(r.refused).toEqual([]);
  });

  it("ends in a trap where every path returns, jumps or stops, and only there", () => {
    for (const name of ["gcd", "first_set", "sign", "checked", "until_zero", "finish"])
      expect(text(name)).toContain(TRAP);
    for (const name of ["maybe", "falls", "no_default", "breaks"])
      expect(text(name)).not.toContain(TRAP);
  });

  it("types the goto dispatch's result as the contract's (no undefined)", () => {
    const gcd = inferTypes(liftAtom(text("gcd")), {
      inputs: [parseType("bigint"), parseType("bigint")],
      output: parseType("bigint"),
    });
    expect(gcd.mismatches).toEqual([]);
    // A return inside a loop, `first_set`'s: the value the loop returned, where it returned.
    const firstSet = inferTypes(liftAtom(text("first_set")), {
      inputs: [parseType("integer")],
      output: parseType("integer"),
    });
    expect(firstSet.mismatches).toEqual([]);
    // A switch whose every case returns or stops: llhttp_finish's (#1652).
    const finish = inferTypes(liftAtom(text("finish")), {
      inputs: [parseType("integer"), parseType("integer")],
      output: parseType("integer"),
    });
    expect(finish.mismatches).toEqual([]);
  });

  it("computes what it computed", () => {
    const linked = linkRaised(r, C_LIBRARY);
    expect(linked.call("gcd", 1071n, 462n)).toBe(21n);
    expect(linked.call("gcd", 17n, 0n)).toBe(17n);
    expect(linked.call("first_set", 40)).toBe(3);
    expect([-9, 0, 4].map((x) => linked.call("sign", x))).toEqual([-1, 0, 1]);
    expect(linked.call("checked", 21)).toBe(42);
    expect(linked.call("maybe", 1)).toBe(7);
    expect(linked.call("until_zero", 9)).toBe(5);
    expect(
      [
        [0, 0],
        [0, 3],
        [1, 3],
        [2, 0],
      ].map(([s, e]) => linked.call("finish", s, e)),
    ).toEqual([0, 3, 0, 14]);
  });
});
