// SPDX-License-Identifier: Apache-2.0
// `yakcc query --roots` (#1657): the catalog's exported roots ranked by their rendered names.
import type { RootNameRow } from "@yakcc/registry";
import { describe, expect, it } from "vitest";
import { rankRoots } from "./query.js";

const row = (id: string, rendered: string, exported = true): RootNameRow => ({
  pkg: "p",
  id,
  name: id.split("#")[1] ?? id,
  file: id.split("#")[0] ?? id,
  exported,
  graphRoot: null,
  closureSize: 1,
  closureChars: 10,
  version: 2,
  record: "{}",
  rendered,
  source: "",
});

// Letter counts: texts sharing letters are near.
const embed = async (t: string): Promise<Float32Array> => {
  const v = new Float32Array(26);
  for (const c of t.toLowerCase()) {
    const i = c.charCodeAt(0) - 97;
    if (i >= 0 && i < 26) v[i] = (v[i] ?? 0) + 1;
  }
  return v;
};

describe("rankRoots (#1657)", () => {
  it("ranks exported roots nearest first, leaves unexported ones out, and keeps k", async () => {
    const rows = [
      row("a.ts#zzz", "zzz"),
      row("a.ts#parse", "parse csv"),
      row("a.ts#hidden", "parse csv", false),
      row("b.ts#spare", "spare"),
    ];
    const ranked = await rankRoots(rows, "parse csv", embed, 2);
    expect(ranked.map((r) => r.row.id)).toEqual(["a.ts#parse", "b.ts#spare"]);
    expect(ranked[0]?.similarity).toBeCloseTo(1, 6);
  });
});
