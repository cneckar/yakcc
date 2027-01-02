// SPDX-License-Identifier: Apache-2.0
// Stored findings (#1693): added once and never changed, found by id or a prefix naming one, and
// by the graph root of their subject (not of their probe).
import { describe, expect, it } from "vitest";
import { openRegistry } from "./storage.js";

const embeddings = {
  dimension: 384,
  modelId: "test/zero",
  embed: async () => new Float32Array(384),
};
const hex = (c: string): string => c.repeat(64);

describe("findings in the registry (#1693)", () => {
  it("stores once, finds by id, prefix and subject root", async () => {
    const r = await openRegistry(":memory:", { embeddings });
    try {
      const row = {
        id: hex("a"),
        record: '{"x":1}',
        status: "reproduced" as const,
        checkedBy: "test",
        subjects: [
          { specHash: hex("1"), graphRoot: hex("2"), role: "subject" as const },
          { specHash: hex("3"), graphRoot: hex("4"), role: "probe" as const },
        ],
      };
      await r.storeFinding(row);
      // (A second store of the id keeps the first.)
      await r.storeFinding({ ...row, record: '{"x":2}', status: "claimed" });
      await r.storeFinding({ ...row, id: `ab${hex("0").slice(2)}`, subjects: [] });
      const got = await r.getFinding(hex("a"));
      expect(got).toMatchObject({ record: '{"x":1}', status: "reproduced", checkedBy: "test" });
      expect(got?.subjects).toEqual(row.subjects);
      expect((await r.getFinding("aaaa"))?.id).toBe(hex("a"));
      // (A prefix naming two is none.)
      expect(await r.getFinding("a")).toBeNull();
      expect(await r.getFinding("zz")).toBeNull();
      expect((await r.findingsAbout([hex("2"), hex("9")])).map((f) => f.id)).toEqual([hex("a")]);
      expect(await r.findingsAbout([hex("4")])).toEqual([]);
      // The subjects, not the probes (#2882).
      expect(await r.findingSubjects()).toEqual([{ specHash: hex("1"), graphRoot: hex("2") }]);
    } finally {
      await r.close();
    }
  });
});
