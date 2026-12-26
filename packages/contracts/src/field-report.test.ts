// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { HOLDOUT_ARM, HOLDOUT_SHARE } from "./arms.js";
import {
  FIELD_FEEDBACK_SCHEMA_VERSION,
  type FunnelEnvelope,
  validateFunnelEnvelope,
} from "./field-feedback.js";
import { fieldSessions, fieldSpendReport } from "./field-report.js";
import { sessionDollars } from "./session-spend.js";

let n = 0;
/** One session's envelope ending in a `session.end` with `input` uncached input tokens. */
function session(
  o: {
    arm?: string;
    project?: string;
    model?: string;
    input?: number;
    usageKnown?: boolean;
    cli?: string;
    rev?: string;
    extra?: Record<string, unknown>;
    id?: string;
    t?: number;
  } = {},
): FunnelEnvelope {
  n += 1;
  const usageKnown = o.usageKnown ?? true;
  const envelope = {
    schemaVersion: FIELD_FEEDBACK_SCHEMA_VERSION,
    sessionId: o.id ?? `s${n}`,
    emittedAt: 1_800_000_000_000 + n,
    source: { cliVersion: o.cli ?? "0.9.0", platform: "linux", nodeVersion: "22.0.0" },
    context: {
      ...(o.arm !== undefined ? { arm: o.arm } : {}),
      ...(o.project !== undefined ? { project: o.project } : {}),
      ...(o.rev !== undefined ? { promptRevision: o.rev } : {}),
    },
    events: [
      {
        t: o.t ?? 1_800_000_000_000 + n,
        kind: "session.end",
        usageKnown,
        ...(usageKnown
          ? { model: o.model ?? "claude-sonnet-5-6", inputTokens: o.input ?? 0, outputTokens: 0 }
          : {}),
        ...(o.extra ?? {}),
      },
    ],
  } as unknown as FunnelEnvelope;
  expect(validateFunnelEnvelope(envelope).ok).toBe(true);
  return envelope;
}

describe("fieldSpendReport (#2457, #2035)", () => {
  it("is the ratio of totals, not of per-size rates: the owner's example of 2026-12-23", () => {
    // Without yakcc: a large task of 1,000,000 tokens, a medium of 1,000 and a small of 100.
    // With yakcc the large costs 0.47x, the medium 1.68x and the small 1.36x.
    const plain = [1_000_000, 1_000, 100];
    const withYakcc = [470_000, 1_680, 136];
    const report = fieldSpendReport([
      ...plain.map((input) => session({ arm: HOLDOUT_ARM, input })),
      ...withYakcc.map((input) => session({ input })),
    ]);
    // 471,816 over 1,001,100 tokens: 0.4713. The mean of the three rates would say 1.17.
    expect(report.ratio.ratio).toBeCloseTo(471_816 / 1_001_100, 10);
    expect(report.ratio.ratio).toBeLessThan(0.48);
    expect(report.yakcc.dollars).toBeCloseTo((471_816 * 2) / 1e6, 10);
    expect(report.holdout.dollars).toBeCloseTo((1_001_100 * 2) / 1e6, 10);
  });

  it("scales by session counts, so a one-in-ten holdout compares like with like", () => {
    // Every session spends the same: nine with yakcc, one without. The ratio is 1, not 9.
    const report = fieldSpendReport([
      ...Array.from({ length: 9 }, () => session({ input: 1000 })),
      session({ arm: HOLDOUT_ARM, input: 1000 }),
    ]);
    expect(report.ratio.ratio).toBeCloseTo(1, 10);
    expect(report.ratio.sessions).toEqual([9, 1]);
    expect(report.holdoutShare).toEqual({ observed: 0.1, configured: HOLDOUT_SHARE });
  });

  it("prices a session exactly as sessionDollars does, long-context rate included", () => {
    const extra = { cacheReadTokens: 50_000, longInputTokens: 150_000, outputTokens: 2_000 };
    const [s] = fieldSessions([session({ model: "claude-haiku-5-5", input: 200_000, extra })]);
    expect(s?.dollars).toBe(
      sessionDollars({
        usageKnown: true,
        model: "claude-haiku-5-5",
        inputTokens: 200_000,
        ...extra,
      } as never),
    );
  });

  it("counts a session once, by its last session.end", () => {
    const report = fieldSpendReport([
      session({ id: "same", input: 100, t: 10 }),
      session({ id: "same", input: 900, t: 20 }),
      session({ id: "same", input: 500, t: 15 }),
      session({ arm: HOLDOUT_ARM, input: 900 }),
    ]);
    expect(report.sessions).toBe(2);
    expect(report.yakcc.sessions).toBe(1);
    expect(report.ratio.ratio).toBeCloseTo(1, 10);
  });

  it("counts what it cannot price and leaves it out of the ratio, never guessing", () => {
    const report = fieldSpendReport([
      session({ input: 1000 }),
      session({ usageKnown: false }),
      session({ model: "some-model-with-no-price", input: 5_000_000 }),
      session({ arm: HOLDOUT_ARM, input: 1000 }),
      session({ arm: HOLDOUT_ARM, usageKnown: false }),
    ]);
    expect(report.yakcc).toMatchObject({ sessions: 3, priced: 1, noUsage: 1, unpricedModel: 1 });
    expect(report.holdout).toMatchObject({ sessions: 2, priced: 1, noUsage: 1, unpricedModel: 0 });
    expect(report.ratio.sessions).toEqual([1, 1]);
    expect(report.ratio.ratio).toBeCloseTo(1, 10);
  });

  it("has no ratio without both sides", () => {
    expect(fieldSpendReport([session({ input: 1000 })]).ratio.ratio).toBeNull();
    expect(fieldSpendReport([]).ratio.ratio).toBeNull();
    expect(fieldSpendReport([]).holdoutShare.observed).toBeNull();
  });

  it("takes the interval over projects when every session names one, else over sessions", () => {
    const withProjects = fieldSpendReport(
      ["p1", "p2", "p3", "p4"].flatMap((project, i) => [
        session({ project, input: 400 + 100 * i }),
        session({ project, arm: HOLDOUT_ARM, input: 1000 }),
      ]),
      { resamples: 500 },
    );
    expect(withProjects.ratio.resampled).toBe("groups");
    const [lo, hi] = withProjects.ratio.ci95 as [number, number];
    expect(lo).toBeLessThanOrEqual(withProjects.ratio.ratio as number);
    expect(hi).toBeGreaterThanOrEqual(withProjects.ratio.ratio as number);
    const mixed = fieldSpendReport(
      [session({ project: "p1", input: 500 }), session({ arm: HOLDOUT_ARM, input: 1000 })],
      { resamples: 100 },
    );
    expect(mixed.ratio.resampled).toBe("sessions");
  });

  it("gives the same ratio per model, CLI version and rules revision, each from its own sessions", () => {
    const report = fieldSpendReport(
      [
        session({ model: "claude-sonnet-5-6", cli: "0.9.0", rev: "r11", input: 500 }),
        session({
          model: "claude-sonnet-5-6",
          cli: "0.9.0",
          rev: "r11",
          arm: HOLDOUT_ARM,
          input: 1000,
        }),
        session({ model: "claude-haiku-5-5", cli: "0.9.1", rev: "r12", input: 3000 }),
        session({
          model: "claude-haiku-5-5",
          cli: "0.9.1",
          rev: "r12",
          arm: HOLDOUT_ARM,
          input: 1000,
        }),
        session({ model: "claude-opus-5-6", cli: "0.9.1", input: 1000 }),
      ],
      { resamples: 50 },
    );
    const ratio = (slices: typeof report.byModel, key: string) =>
      slices.find((s) => s.key === key)?.ratio.ratio;
    expect(ratio(report.byModel, "claude-sonnet-5-6")).toBeCloseTo(0.5, 10);
    expect(ratio(report.byModel, "claude-haiku-5-5")).toBeCloseTo(3, 10);
    expect(ratio(report.byModel, "claude-opus-5-6")).toBeNull();
    expect(ratio(report.byCliVersion, "0.9.0")).toBeCloseTo(0.5, 10);
    expect(ratio(report.byPromptRevision, "r12")).toBeCloseTo(3, 10);
    expect(report.byPromptRevision.map((s) => s.key)).toContain("(not stated)");
  });

  it("sets the collector's dollars beside the client's own total", () => {
    // 1,000,000 input tokens of the mid model are $2 by the table; the client says $2.50 and $2.
    const report = fieldSpendReport([
      session({ input: 1_000_000, extra: { clientCost: 2.5 } }),
      session({ arm: HOLDOUT_ARM, input: 1_000_000, extra: { clientCost: 2 } }),
      session({ input: 1_000_000 }),
    ]);
    expect(report.clientCostCheck.sessions).toBe(2);
    expect(report.clientCostCheck.collector).toBeCloseTo(4, 10);
    expect(report.clientCostCheck.client).toBeCloseTo(4.5, 10);
    expect(report.clientCostCheck.ratio).toBeCloseTo(4 / 4.5, 10);
  });

  it("counts reuse from fetches still in the file, on the yakcc side only", () => {
    const report = fieldSpendReport([
      session({ input: 1, extra: { fetchedKept: 2, fetchedRemoved: 1 } }),
      session({ input: 1, extra: { fetchedRemoved: 1 } }),
      session({ input: 1 }),
      session({ arm: HOLDOUT_ARM, input: 1, extra: { fetchedKept: 5 } }),
    ]);
    expect(report.reuse).toEqual({ sessionsKeeping: 1, fetchedKept: 2, fetchedRemoved: 2 });
  });

  it("says how many sessions had a long request it could only price at the base rate", () => {
    const report = fieldSpendReport([
      session({ input: 1, extra: { longContextUnpriced: true } }),
      session({ input: 1 }),
    ]);
    expect(report.longContextUnpriced).toBe(1);
  });
});
