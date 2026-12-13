// SPDX-License-Identifier: Apache-2.0
// `yakcc stats --funnel` (#2032): the north stars of this machine's funnel events.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CollectingLogger, runCli } from "../index.js";
import { statsFunnel } from "./stats-funnel.js";

let tmpDir: string;
let telemetryDir: string;
let origEnv: string | undefined;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), "yakcc-stats-funnel-"));
  telemetryDir = join(tmpDir, "telemetry");
  origEnv = process.env.YAKCC_TELEMETRY_DIR;
  process.env.YAKCC_TELEMETRY_DIR = telemetryDir;
});

afterEach(() => {
  if (origEnv === undefined) Reflect.deleteProperty(process.env, "YAKCC_TELEMETRY_DIR");
  else process.env.YAKCC_TELEMETRY_DIR = origEnv;
  rmSync(tmpDir, { recursive: true, force: true });
});

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-13T00:00:00Z");

/** A session's file, one version-3 envelope per event, as the recorder writes it. */
function session(id: string, context: Record<string, unknown>, events: Record<string, unknown>[]) {
  mkdirSync(join(telemetryDir, "funnel"), { recursive: true });
  const lines = events.map((e) =>
    JSON.stringify({
      schemaVersion: 3,
      sessionId: id,
      emittedAt: e.t,
      source: { cliVersion: "0", platform: "linux", nodeVersion: "v22" },
      context,
      events: [e],
    }),
  );
  writeFileSync(join(telemetryDir, "funnel", `${id}.jsonl`), `${lines.join("\n")}\n`);
}

const search = (t: number, decision: string) => ({
  t,
  kind: "search",
  tool: "yakcc_find_modules",
  examples: 2,
  spec: false,
  decision,
  ms: 5,
});

describe("yakcc stats --funnel (#2032)", () => {
  it("says so when nothing was recorded", async () => {
    const logger = new CollectingLogger();
    expect(await runCli(["stats", "--funnel"], logger)).toBe(0);
    expect(logger.logLines.join("\n")).toContain("No funnel events yet.");
  });

  it("prints each north star from the events, per model with --by", async () => {
    session("a", { model: "m1" }, [
      search(NOW - DAY, "reuse"),
      { t: NOW - DAY + 1, kind: "fetch", tool: "yakcc_get_module", ok: true, ms: 3 },
    ]);
    session("b", { model: "m2" }, [search(NOW - DAY, "none")]);
    const logger = new CollectingLogger();
    expect(await runCli(["stats", "--funnel", "--by", "model"], logger)).toBe(0);
    const out = logger.logLines.join("\n");
    expect(out).toContain("yakcc funnel: 2 session(s)");
    expect(out).toContain("model: m1");
    expect(out).toContain("model: m2");
    expect(out).toMatch(/reuse\.decided-per-search\s+100\.0% \(1\/1\)/);
    expect(out).toMatch(/cheaper\.kept-per-request\s+— \(no kept events\)/);
  });

  it("gives JSON with the same numbers, and keeps to --since", async () => {
    session("a", { arm: "default" }, [search(NOW - 10 * DAY, "reuse"), search(NOW - DAY, "none")]);
    const logger = new CollectingLogger();
    const since = new Date(NOW - 2 * DAY).toISOString();
    expect(await runCli(["stats", "--funnel", "--since", since, "--json"], logger)).toBe(0);
    const j = JSON.parse(logger.logLines.join("\n"));
    expect(j.kind).toBe("funnel");
    expect(j.groups[0].report.metrics["reuse.decided-per-search"]).toEqual({
      num: 0,
      den: 1,
      value: 0,
    });
  });

  it("compares the last week with the one before and calls drift by the rule", () => {
    const many = (base: number, reuse: number, n: number) =>
      Array.from({ length: n }, (_, i) => search(base + i, i < reuse ? "reuse" : "none"));
    session("old", { model: "m1" }, many(NOW - 10 * DAY, 10, 40));
    session("new", { model: "m1" }, many(NOW - 2 * DAY, 30, 40));
    const logger = new CollectingLogger();
    expect(
      statsFunnel(
        { since: null, until: null, by: "model", weekly: true, json: true, now: NOW },
        logger,
      ),
    ).toBe(0);
    const j = JSON.parse(logger.logLines.join("\n"));
    expect(j.kind).toBe("funnel-weekly");
    const g = j.groups[0];
    expect(g.segment).toBe("m1");
    expect(g.previous.metrics["reuse.decided-per-search"].value).toBe(0.25);
    expect(g.current.metrics["reuse.decided-per-search"].value).toBe(0.75);
    expect(g.drift["reuse.decided-per-search"].verdict).toBe("drift");
    expect(g.drift["reuse.decided-per-search"].floorMeasured).toBe(false);
    // No errors in either week: no change. No NONE gave its lines: nothing to say.
    expect(g.drift["adopt.error-calls"].verdict).toBe("within");
    expect(g.drift["less-code.lines-under-none"].verdict).toBe("no-value");
  });

  it("refuses --by outside the segments, and funnel flags without --funnel", async () => {
    const a = new CollectingLogger();
    expect(await runCli(["stats", "--funnel", "--by", "colour"], a)).toBe(1);
    const b = new CollectingLogger();
    expect(await runCli(["stats", "--weekly"], b)).toBe(1);
  });
});
