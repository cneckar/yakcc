// SPDX-License-Identifier: Apache-2.0
import { openRegistry } from "@yakcc/registry";
import { describe, expect, it } from "vitest";
import { storeSentLinks } from "./serve.js";

describe("a submitted atom's written_instead_of links (the steward, #1667 14:50 UTC 12-31)", () => {
  it("are stored unverified whatever the sender said, and only the atom's own", async () => {
    const reg = await openRegistry(":memory:");
    try {
      const stored = await storeSentLinks(reg, "r1", [
        {
          newRoot: "r1",
          declinedRoot: "a@1/x.js#f",
          reason: "behaviour-differs",
          status: "verified",
          observedBy: "x",
          example: [1],
        },
        { newRoot: "other", declinedRoot: "b@1/x.js#g", reason: "too-large" },
        { newRoot: "r1", reason: "too-large" },
        "junk",
      ]);
      expect(stored).toBe(1);
      const links = (await reg.listWrittenInsteadOf?.("r1")) ?? [];
      expect(
        links.map((l) => [
          l.declinedRoot,
          l.status,
          (l.detail as { sender?: { status?: string } })?.sender?.status,
        ]),
      ).toEqual([["a@1/x.js#f", "unverified", "verified"]]);
      expect(await storeSentLinks(reg, "r1", undefined)).toBe(0);
    } finally {
      await reg.close();
    }
  });
});
