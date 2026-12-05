// SPDX-License-Identifier: Apache-2.0
// c-unit (#1652, DEC-DUC-C-UNIT-RECORD-001): a raised unit's statics survive JSON, bigints included.
import type { StaticDef } from "@yakcc/duc";
import { describe, expect, it } from "vitest";
import { isCUnitRecord, staticsFromJson, staticsToJson } from "./c-unit.js";

describe("c-unit statics", () => {
  it("round-trip through JSON with their 64-bit values, in name order", () => {
    const statics = new Map<string, StaticDef>([
      ["z", { size: 8, align: 8, init: [{ offset: 0, kind: "i64", value: 2n ** 63n - 1n }] }],
      [
        "a",
        {
          size: 16,
          align: 4,
          init: [
            { offset: 0, data: { kind: "u32", values: [1, 2] } },
            { offset: 8, static: "z", addend: 0 },
          ],
        },
      ],
    ]);
    const json = JSON.parse(JSON.stringify(staticsToJson(statics)));
    expect(Object.keys(json)).toEqual(["a", "z"]);
    expect(json.z.init[0].value).toEqual({ big: "9223372036854775807" });
    expect(staticsFromJson(json)).toEqual(new Map([...statics].reverse()));
  });

  it("tells a raised unit's record from a JavaScript module's", () => {
    expect(isCUnitRecord({ kind: "c-unit" })).toBe(true);
    expect(isCUnitRecord({})).toBe(false);
  });
});
