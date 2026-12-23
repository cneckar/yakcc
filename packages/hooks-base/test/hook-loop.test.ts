// SPDX-License-Identifier: Apache-2.0
/**
 * The hook's loop (#1654): it advises on code over the route-by-size threshold, hands candidates
 * over for a PICK or NONE, advises to search once per session, and keeps Layers 4 and 5 across
 * processes.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  exportDescentState,
  getDescentRecord,
  importDescentState,
  recordMiss,
  resetSession,
} from "../src/descent-tracker.js";
import {
  exportDriftState,
  recordTelemetryEvent,
  resetDriftSession,
} from "../src/drift-detector.js";
import {
  SEARCH_FIRST_LINES,
  adviseForEmission,
  transcriptShowsSearch,
} from "../src/hook-advice.js";
import { loadSessionState, saveSessionState } from "../src/session-state.js";

const big = (name: string, lines = 20): string =>
  [
    `export function ${name}(input: string): number[] {`,
    ...Array.from({ length: lines }, (_, i) => `  const v${i} = ${i};`),
    "  return [];",
    "}",
  ].join("\n");

describe("adviseForEmission (#1654)", () => {
  const candidates = [
    {
      blockMerkleRoot: "7fcc1303aaaa",
      name: "comma-separated-integers",
      behavior: "Parse comma separated integers",
    },
  ];

  it("says nothing on code of 15 lines or fewer: it is written, not looked up", async () => {
    let asked = false;
    const advice = await adviseForEmission({
      code: big("parseCommaSeparatedIntegers", 5),
      lookup: async () => {
        asked = true;
        return candidates;
      },
      searched: false,
      advisedUnsearched: false,
    });
    expect(advice).toBeUndefined();
    expect(asked).toBe(false);
  });

  it("the no-route arm's routeLines 0 shows candidates on small code too (#2347)", async () => {
    const advice = await adviseForEmission({
      code: big("parseCommaSeparatedIntegers", 5),
      lookup: async () => candidates,
      searched: false,
      advisedUnsearched: false,
      routeLines: 0,
    });
    expect(advice?.kind).toBe("candidates");
  });

  it("hands candidates over by the code's description, for a PICK or NONE", async () => {
    let query = "";
    const advice = await adviseForEmission({
      code: big("parseCommaSeparatedIntegers"),
      lookup: async (q) => {
        query = q;
        return candidates;
      },
      searched: true,
      advisedUnsearched: true,
    });
    expect(query).toMatch(/^parse comma separated integers from input /);
    expect(advice?.kind).toBe("candidates");
    expect(advice?.message).toMatch(/1\. atom 7fcc1303 comma-separated-integers: Parse comma/);
    expect(advice?.message).toMatch(/Answer PICK <n> or NONE/);
    expect(advice?.message).toMatch(/yakcc_reference\(\{ atom_id, project_root \}\)/);
  });

  it("hands a corroborated candidate over before a peer's claimed-only one, and labels both (#1570)", async () => {
    const advice = await adviseForEmission({
      code: big("parseCommaSeparatedIntegers"),
      lookup: async () => [
        {
          blockMerkleRoot: "aaaa0000planted",
          name: "parse-comma-separated-integers",
          behavior: "Parse comma separated integers exactly",
          trust: "claimed" as const,
        },
        {
          blockMerkleRoot: "bbbb1111good",
          name: "comma-separated-integers",
          behavior: "Parse comma separated integers",
          trust: "corroborated" as const,
        },
      ],
      searched: true,
      advisedUnsearched: true,
    });
    const lines = advice?.message.split("\n") ?? [];
    expect(lines[1]).toMatch(/^1\. atom bbbb1111 comma-separated-integers: .* \[corroborated\]$/);
    expect(lines[2]).toMatch(
      /^2\. atom aaaa0000 .* \[claimed by a peer only: not checked by running/,
    );
  });

  it("shows no candidate that shares only parameter words with the code", async () => {
    const advice = await adviseForEmission({
      code: big("zqxvBespokeFrobnicator"),
      lookup: async () => [
        { blockMerkleRoot: "aaaaaaaa", name: "string-input-number", behavior: "Read input string" },
      ],
      searched: true,
      advisedUnsearched: true,
    });
    expect(advice).toBeUndefined();
  });

  it("advises to search first once per session, when nothing matched and nothing was searched", async () => {
    const input = { code: big("bespokeWidgetLayout", 50), lookup: async () => [], searched: false };
    expect((await adviseForEmission({ ...input, advisedUnsearched: false }))?.kind).toBe(
      "search-first",
    );
    expect(await adviseForEmission({ ...input, advisedUnsearched: true })).toBeUndefined();
    expect(
      await adviseForEmission({ ...input, searched: true, advisedUnsearched: false }),
    ).toBeUndefined();
  });

  it("gives no search-first advice for code a model may write from memory (up to 3x the route size)", async () => {
    // D4 revision 3 (#1569): an algorithm known from memory is written, even at 2-3x 15 lines.
    expect(SEARCH_FIRST_LINES).toBe(45);
    const input = { lookup: async () => [], searched: false, advisedUnsearched: false };
    expect(await adviseForEmission({ ...input, code: big("topoSortNodes", 30) })).toBeUndefined();
    expect((await adviseForEmission({ ...input, code: big("topoSortNodes", 50) }))?.kind).toBe(
      "search-first",
    );
  });

  it("reads a search from the transcript", () => {
    expect(
      transcriptShowsSearch('{"type":"tool_use","name":"mcp__yakcc__yakcc_find_modules"}'),
    ).toBe(true);
    expect(transcriptShowsSearch('{"type":"tool_use","name":"mcp__yakcc__yakcc_resolve"}')).toBe(
      true,
    );
    expect(transcriptShowsSearch('{"type":"tool_use","name":"Write"}')).toBe(false);
  });
});

describe("session state across hook processes (#1654)", () => {
  it("keeps Layer 4's descent records and Layer 5's window between loads", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-sessions-"));
    resetSession();
    resetDriftSession("s1");
    // Process 1: a miss and an event, then save.
    loadSessionState("s1", dir);
    recordMiss("validator", "isEmail");
    recordTelemetryEvent("s1", { outcome: "passthrough", candidateCount: 0 }, 20);
    saveSessionState("s1", { advisedUnsearched: true, advisories: 1 }, dir);
    // Process 2: memory is empty until the session is loaded.
    resetSession();
    resetDriftSession("s1");
    expect(getDescentRecord("validator", "isEmail")).toBeNull();
    const state = loadSessionState("s1", dir);
    expect(getDescentRecord("validator", "isEmail")).toEqual({ misses: 1, hits: 0 });
    expect(exportDriftState("s1")).toEqual([{ outcome: "passthrough", candidateCount: 0 }]);
    expect(state.advisedUnsearched).toBe(true);
    expect(state.advisories).toBe(1);
  });

  it("an unreadable session file is an empty session", () => {
    resetSession();
    importDescentState({ "a::a": { misses: 2, hits: 0 } });
    const state = loadSessionState(
      "no-such-session",
      mkdtempSync(join(tmpdir(), "yakcc-sessions-")),
    );
    expect(state.advisories).toBe(0);
    expect(exportDescentState()).toEqual({});
  });
});
