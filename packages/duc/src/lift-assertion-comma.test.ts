// SPDX-License-Identifier: Apache-2.0
// `(0 as any, function () { … })`, as the strict emit writes the TypeScript printer's anonymous
// function `(0, function () { … })` for TS2695 (#2348): an assertion does nothing at run time, so
// it lifts to the same graph, and the strict text round-trips.
import { describe, expect, it } from "vitest";
import { graphIdentity } from "./canonical.js";
import { liftAtom } from "./lift.js";

const same = (a: string, b: string) => graphIdentity(liftAtom(a)) === graphIdentity(liftAtom(b));

describe("an assertion on the 0 of an anonymous function's comma (#2348)", () => {
  const plain = "function g(o) { return (0, function () { return o; })(); }";
  it("as, a cast, a non-null and satisfies all lift as the plain comma", () => {
    for (const zero of ["0 as any", "(0 as any)", "<any>0", "0!", "(0 satisfies number)"])
      expect(same(plain, plain.replace("(0,", `(${zero},`))).toBe(true);
  });
  it("an arrow and a class too", () => {
    const arrow = "function g(o) { const f = (0, () => o); return f(); }";
    expect(same(arrow, arrow.replace("(0,", "(0 as any,"))).toBe(true);
    const cls = "function g(o) { const C = (0, class { m() { return o; } }); return new C().m(); }";
    expect(same(cls, cls.replace("(0,", "(0 as any,"))).toBe(true);
  });
  it("a comma whose left is not 0 is unchanged", () => {
    expect(
      same("function g(o) { return (1, o); }", "function g(o) { return (1 as any, o); }"),
    ).toBe(true);
  });
});
