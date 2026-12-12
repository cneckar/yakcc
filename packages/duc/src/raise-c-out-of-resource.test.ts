// SPDX-License-Identifier: Apache-2.0
/**
 * A function whose raising failed because the machine ran out of a resource (a full disk while a
 * layout is dumped) is not refused: the unit fails, so YAKCC_UNIT_CACHE does not keep a refusal
 * that every later run, with the disk freed, gave back (#1983).
 */
import { describe, expect, it } from "vitest";
import { outOfResource, RaiseCError } from "./raise-c.js";

const sys = (code: string): Error => Object.assign(new Error(`${code}: mkdtemp`), { code });

describe("raise-c: out of a resource", () => {
  it("is the machine's errors only", () => {
    for (const code of ["ENOSPC", "EDQUOT", "ENOMEM", "EMFILE", "ENFILE"])
      expect(outOfResource(sys(code))).toBe(true);
    expect(outOfResource(sys("ENOENT"))).toBe(false);
    expect(outOfResource(new RaiseCError('the C type "T" is not raised yet'))).toBe(false);
    expect(outOfResource(undefined)).toBe(false);
    expect(outOfResource("ENOSPC")).toBe(false);
  });
});
