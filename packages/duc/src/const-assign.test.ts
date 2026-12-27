// SPDX-License-Identifier: Apache-2.0
// The lift refuses an assignment to a `const` (it throws where it runs) rather than reading the
// binding as a cell (lane:native's report; the steward, #1667 12-27 09:45 item 2).
import { describe, expect, it } from "vitest";
import { DucLiftError, liftAtom } from "./lift.js";

describe("an assignment to a const is refused by the lift (#1667)", () => {
  it.each([
    ["const X = 1; X = 2;"],
    ["const X = 1; X += 2;"],
    ["const X = 1; X ||= 2;"],
    ["const X = 1; X++;"],
    ["const X = 1; --X;"],
    ["const X = 1; [X] = [2];"],
    ["const X = 1; ({ X } = { X: 2 });"],
    ["const X = 1; ({ a: X } = { a: 2 });"],
    ["const X = 1; for (X of [2]) {}"],
    ["const X = 1; function f() { X = 2; }"],
    ["const X = 1; const g = () => { if (true) { X = 3; } };"],
    ["for (const i of [1, 2]) { i = 3; }"],
    ['import { a } from "m"; a = 1;'],
  ])("%s", (source) => {
    expect(() => liftAtom(source)).toThrow(DucLiftError);
    expect(() => liftAtom(source)).toThrow(/assignment to the constant/);
  });

  it.each([
    // A `let`, a `var`, a parameter and a global are assigned as they were.
    ["let X = 1; X = 2;"],
    ["var X = 1; X = 2;"],
    ["function f(X) { X = 2; return X; }"],
    ["X = 2;"],
    // A name a nearer scope binds is not the const.
    ["const X = 1; function f() { let X = 2; X = 3; return X; }"],
    ["const X = 1; function f(X) { X = 3; return X; }"],
    ["const X = 1; function f() { var X; X = 3; return X; }"],
    ["const X = 1; { let X = 2; X++; }"],
    ["const X = 1; try {} catch (X) { X = 2; }"],
    ["const X = 1; for (let X = 0; X < 2; X++) {}"],
    // A member of a const is not the const.
    ["const O = {}; O.a = 1; O.b += 2;"],
    ["const A = []; A[0] = 1;"],
  ])("%s lifts", (source) => {
    expect(() => liftAtom(source)).not.toThrow();
  });
});
