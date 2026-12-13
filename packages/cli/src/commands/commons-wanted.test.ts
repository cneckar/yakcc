// SPDX-License-Identifier: Apache-2.0
// #2033: `yakcc commons wanted` groups this machine's unmet needs by shape, most asked first.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FIELD_FEEDBACK_SCHEMA_VERSION } from "@yakcc/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { commonsWanted, wantedShapes } from "./commons-wanted.js";
import { commons } from "./commons.js";

const A = "a".repeat(64);
const B = "b".repeat(64);
const unmet = (t: number, shape: string, reason: string, types: string) => ({
  t,
  kind: "unmet",
  shape,
  arity: 2,
  reason,
  types,
  effects: [],
});
const envelope = (sessionId: string, events: unknown[]) =>
  JSON.stringify({ schemaVersion: FIELD_FEEDBACK_SCHEMA_VERSION, sessionId, context: {}, events });

describe("yakcc commons wanted (#2033)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "yakcc-wanted-"));
    mkdirSync(join(dir, "funnel"));
    writeFileSync(
      join(dir, "funnel", "s1.jsonl"),
      `${[
        envelope("s1", [unmet(10, A, "behaviour-differs", "(string, string) => number")]),
        envelope("s1", [{ t: 11, kind: "search", tool: "find_modules", decision: "none" }]),
        envelope("s1", [unmet(12, B, "nothing-recalled", "(Date) => string")]),
      ].join("\n")}\n`,
    );
    writeFileSync(
      join(dir, "funnel", "s2.jsonl"),
      `${envelope("s2", [unmet(20, A, "nothing-recalled", "(string, string) => number")])}\n`,
    );
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("groups by shape, most asked first, with reasons and sessions", async () => {
    const logger = new CollectingLogger();
    expect(await commonsWanted(["--json"], logger, { dir })).toBe(0);
    const out = JSON.parse(logger.logLines.join("\n"));
    expect(out.localTotal).toBe(2);
    expect(out.local[0]).toMatchObject({
      shape: A,
      count: 2,
      sessions: 2,
      types: "(string, string) => number",
      reasons: { "behaviour-differs": 1, "nothing-recalled": 1 },
      last: 20,
    });
    expect(out.local[1]).toMatchObject({ shape: B, count: 1, sessions: 1 });
    expect(out.commons).toMatch(/#2035/);
  });

  it("--since leaves out older needs; the text form names the types and the commons' state", async () => {
    const { readFunnelEnvelopes } = await import("@yakcc/hooks-base");
    expect(wantedShapes(readFunnelEnvelopes(dir).envelopes, 15).map((s) => s.shape)).toEqual([A]);
    // Through `yakcc commons`, reading YAKCC_TELEMETRY_DIR.
    const was = process.env.YAKCC_TELEMETRY_DIR;
    process.env.YAKCC_TELEMETRY_DIR = dir;
    const viaCommons = new CollectingLogger();
    try {
      expect(await commons(["wanted", "--top", "1"], viaCommons)).toBe(0);
    } finally {
      if (was === undefined) Reflect.deleteProperty(process.env, "YAKCC_TELEMETRY_DIR");
      else process.env.YAKCC_TELEMETRY_DIR = was;
    }
    expect(viaCommons.logLines.join("\n")).toContain("… and 1 more");
    const text = new CollectingLogger();
    expect(await commonsWanted([], text, { dir })).toBe(0);
    const lines = text.logLines.join("\n");
    expect(lines).toContain("2×  (string, string) => number");
    expect(lines).toContain("From the commons: not served yet");
  });

  it("says so when nothing was recorded, and refuses a bad --since", async () => {
    const empty = mkdtempSync(join(tmpdir(), "yakcc-wanted-empty-"));
    const logger = new CollectingLogger();
    expect(await commonsWanted([], logger, { dir: empty })).toBe(0);
    expect(logger.logLines.join("\n")).toMatch(/no module search has run/);
    expect(await commonsWanted(["--since", "nope"], new CollectingLogger(), { dir })).toBe(1);
    rmSync(empty, { recursive: true, force: true });
  });
});
