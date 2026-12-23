// SPDX-License-Identifier: Apache-2.0
// The hooks' run record, and the count `yakcc stats` gives from it (steward 12-23 17:45, ruling 1).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunRecord, hookHealth, hookHealthLine, readRuns, recordRun } from "./runs.js";

const H = 60 * 60 * 1000;
const rec = (t: number, what: RunRecord["what"], failed?: string): RunRecord => ({
  t,
  what,
  project: "/p",
  ...(failed !== undefined ? { failed } : {}),
});

describe("hookHealth", () => {
  it("counts the sessions, by MCP start, in which no hook ran", () => {
    const runs = [
      rec(0, "mcp"),
      rec(1 * H, "hook-prompt"),
      rec(2 * H, "mcp"), // no hook before the next start
      rec(3 * H, "mcp"),
      rec(3 * H + 5, "hook-intercept", "exited 1"), // a failed run is not a run
      rec(4 * H, "mcp"),
      rec(4 * H + 1, "hook-end"),
      { t: 2 * H + 1, what: "hook-prompt", project: "/elsewhere" } as RunRecord,
    ];
    const h = hookHealth(runs, "/p");
    expect(h).toEqual({ sessions: 4, withoutHooks: 2, failures: 1, lastFailure: "exited 1" });
    expect(hookHealthLine(h)).toContain("the hooks did not run in 2 of your last 4 sessions");
    expect(hookHealthLine(h)).toContain("1 hook run failed; the last: exited 1.");
  });

  it("a hook a day after the start is not that session's; only the last N sessions count", () => {
    expect(hookHealth([rec(0, "mcp"), rec(25 * H, "hook-prompt")], "/p").withoutHooks).toBe(1);
    const many = Array.from({ length: 30 }, (_, i) => rec(i * H, "mcp"));
    expect(hookHealth(many, "/p", 20).sessions).toBe(20);
    expect(hookHealthLine(hookHealth([], "/p"))).toBeNull();
    expect(hookHealthLine(hookHealth([rec(0, "mcp"), rec(1, "hook-prompt")], "/p"))).toBe(
      "Hooks: they ran in each of your last 1 session in this project.",
    );
  });
});

describe("recordRun", () => {
  let dir: string;
  const saved = process.env.YAKCC_TELEMETRY_DISABLED;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "yakcc-runs-"));
    process.env.YAKCC_TELEMETRY_DISABLED = "";
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    process.env.YAKCC_TELEMETRY_DISABLED = saved ?? "";
  });

  it("appends lines readRuns reads back in time order, with telemetry off too (nothing is sent)", () => {
    const f = join(dir, "sub", "runs.log");
    recordRun(rec(5, "hook-prompt"), f);
    recordRun(rec(1, "mcp"), f);
    expect(readRuns(f).map((r) => r.t)).toEqual([1, 5]);
    process.env.YAKCC_TELEMETRY_DISABLED = "1";
    recordRun(rec(9, "mcp"), f);
    expect(readFileSync(f, "utf8").trim().split("\n")).toHaveLength(3);
  });

  it("keeps the newer half past 1 MB", () => {
    const f = join(dir, "runs.log");
    const big = "x".repeat(1000);
    for (let i = 0; i < 1100; i++) recordRun({ ...rec(i, "hook-prompt"), failed: big }, f);
    const kept = readRuns(f);
    expect(kept.length).toBeGreaterThan(400);
    expect(kept.length).toBeLessThan(1100);
    expect(kept.at(-1)?.t).toBe(1099);
  });
});
