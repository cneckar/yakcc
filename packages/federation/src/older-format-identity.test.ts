// SPDX-License-Identifier: Apache-2.0
/**
 * older-format-identity.test.ts — a graph stored at an earlier format is checked by that format's
 * rules (DEC-DUC-FORMAT-001, #2896).
 *
 * Format 9's canonical form has the exit rules R1 and R2 (a test of a negation is one of the negated
 * value with its sides swapped; `x && true` read for its truth is `x`). A graph stored before it was
 * identified without them: recomputed with them, its identity is not the one it was stored and
 * shared under, and a receiver refused it on integrity (the steward, #1667 01-02 01:05: 8 of 100
 * graphs from the commons; 167 of the format-8 seed's 1,806).
 *
 * `__fixtures__/older-formats.json` holds real implementations, as the wire carries them, whose
 * identity format 9's rules move: format 4 and 7 from the live commons, format 8 from the last
 * format-8 seed (`starter-pack-2026-12-31-c78ddb0ab248`), each admitted by a format-8 receiver with
 * the contracts its links name held.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalizeGraph, graphIdentity, unpackGraph } from "@yakcc/duc";
import { describe, expect, it } from "vitest";
import { checkSharedSubmission } from "./duc-submission.js";
import { deserializeDucImplementation } from "./duc-wire.js";

const impls = (
  JSON.parse(
    readFileSync(join(__dirname, "__fixtures__", "older-formats.json"), "utf8"),
  ) as unknown[]
).map(deserializeDucImplementation);

describe("a graph stored at an earlier format, received at format 9", () => {
  it("the fixtures are formats 4, 7 and 8, each moved by format 9's rules", () => {
    expect(new Set(impls.map((i) => i.formatVersion))).toEqual(new Set([4, 7, 8]));
    for (const impl of impls) {
      const g = unpackGraph(impl);
      // Under the current rules its identity is another: the case the receiver refused.
      expect(graphIdentity(canonicalizeGraph(g.nodes, g.obs, g.branches ?? []))).not.toBe(
        impl.identity,
      );
    }
  });

  it("its identity, recomputed from what it stores, is the one it was stored under", () => {
    for (const impl of impls) expect(graphIdentity(unpackGraph(impl))).toBe(impl.identity);
  });

  it("the receiver admits every one a format-8 receiver admits", async () => {
    const contracts = new Set(impls.flatMap((i) => [i.specHash, ...i.links.map((l) => l.spec)]));
    const verdict = await checkSharedSubmission(impls, {
      contracts,
      implementationsOf: () => [],
    });
    expect(verdict.implementations.map((v) => v.refused)).toEqual(impls.map(() => undefined));
  });
});
