// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { EVENT_KINDS, funnelEventErrors } from "./field-feedback.js";
import {
  LONG_CONTEXT_TOKENS,
  MODEL_PRICES,
  codeLines,
  modelUsageDollars,
  sessionDollars,
  spendRatio,
  transcriptSpend,
  usageSpend,
} from "./session-spend.js";

const usage = (i: number, cr: number, cw: number, cw1h: number, o: number) => ({
  input_tokens: i,
  cache_read_input_tokens: cr,
  cache_creation_input_tokens: cw,
  cache_creation: { ephemeral_1h_input_tokens: cw1h, ephemeral_5m_input_tokens: cw - cw1h },
  output_tokens: o,
});
const line = (o: Record<string, unknown>) => JSON.stringify(o);

// Claude Code writes one line per content block: message m1 spans three lines with one usage.
const transcript = [
  line({ type: "user", timestamp: "2026-12-23T01:00:00.000Z", message: { content: "do it" } }),
  line({
    type: "assistant",
    timestamp: "2026-12-23T01:00:02.000Z",
    message: {
      id: "m1",
      model: "claude-haiku-5-5",
      usage: usage(2, 1000, 500, 500, 100),
      content: [{ type: "text", text: "ok" }],
    },
  }),
  line({
    type: "assistant",
    timestamp: "2026-12-23T01:00:03.000Z",
    message: {
      id: "m1",
      model: "claude-haiku-5-5",
      usage: usage(2, 1000, 500, 500, 100),
      content: [
        {
          type: "tool_use",
          id: "t1",
          name: "Write",
          input: { file_path: "/p/a.ts", content: "// c\nconst a = 1;\n\nexport const b = a;\n" },
        },
      ],
    },
  }),
  line({
    type: "assistant",
    timestamp: "2026-12-23T01:00:04.000Z",
    message: {
      id: "m1",
      model: "claude-haiku-5-5",
      usage: usage(2, 1000, 500, 500, 100),
      content: [{ type: "tool_use", id: "t2", name: "Bash", input: { command: "node a.ts" } }],
    },
  }),
  line({ type: "user", timestamp: "2026-12-23T01:00:05.000Z", message: { content: [] } }),
  line({
    type: "assistant",
    timestamp: "2026-12-23T01:00:30.000Z",
    message: {
      id: "m2",
      model: "claude-haiku-5-5",
      usage: usage(3, 2000, 100, 0, 50),
      content: [
        {
          type: "tool_use",
          id: "t3",
          name: "Edit",
          input: { file_path: "/p/a.ts", old_string: "1", new_string: "if (x) {\n  y();\n}" },
        },
        {
          type: "tool_use",
          id: "t4",
          name: "MultiEdit",
          input: { file_path: "/p/b.ts", edits: [{ new_string: "z();" }] },
        },
      ],
    },
  }),
  "not json",
].join("\n");

describe("transcriptSpend (#2457)", () => {
  it("sums usage once per message id, and counts the work", () => {
    expect(transcriptSpend(transcript)).toEqual({
      usageKnown: true,
      inputTokens: 5,
      cacheReadTokens: 3000,
      cacheWriteTokens: 600,
      cacheWrite1hTokens: 500,
      outputTokens: 150,
      model: "claude-haiku-5-5",
      models: 1,
      requests: 2,
      toolCalls: 4,
      seconds: 30,
      linesWritten: 2 + 3 + 1,
      filesTouched: 2,
    });
  });

  it("takes Claude Code's own running total over the messages when the record has one", () => {
    const withTotal = `${transcript}\n${line({
      type: "cost-state",
      totalCostUSD: 1,
      modelUsage: {
        "claude-haiku-5-5": {
          inputTokens: 9,
          outputTokens: 900,
          cacheReadInputTokens: 9000,
          cacheCreationInputTokens: 700,
          cacheCreationEphemeral1hInputTokens: 600,
          costUSD: 1,
        },
      },
    })}`;
    expect(transcriptSpend(withTotal)).toMatchObject({
      usageKnown: true,
      inputTokens: 9,
      cacheReadTokens: 9000,
      cacheWriteTokens: 700,
      cacheWrite1hTokens: 600,
      outputTokens: 900,
      model: "claude-haiku-5-5",
      requests: 2,
      toolCalls: 4,
      clientCost: 1,
    });
    expect(transcriptSpend(transcript)).not.toHaveProperty("clientCost");
  });

  it("names the model with the most output tokens", () => {
    const t = [
      line({ type: "assistant", message: { id: "a", model: "x", usage: usage(0, 0, 0, 0, 10) } }),
      line({ type: "assistant", message: { id: "b", model: "y", usage: usage(0, 0, 0, 0, 90) } }),
    ].join("\n");
    expect(transcriptSpend(t)).toMatchObject({ model: "y", models: 2, outputTokens: 100 });
  });

  it("says usage is unknown, and sends no token field, when the record has none", () => {
    const s = transcriptSpend(
      line({
        type: "assistant",
        message: { content: [{ type: "tool_use", id: "t", name: "Bash" }] },
      }),
    );
    expect(s.usageKnown).toBe(false);
    expect(s).not.toHaveProperty("inputTokens");
    expect(s).not.toHaveProperty("model");
    expect(s.toolCalls).toBe(1);
  });

  it("is a valid session.end, every field a wire field", () => {
    const s = transcriptSpend(transcript);
    expect(funnelEventErrors({ t: 1, kind: "session.end", ...s, partial: false })).toEqual([]);
    const rules = EVENT_KINDS["session.end"] as Record<string, { wire?: boolean }>;
    for (const k of Object.keys(s)) expect(rules[k]?.wire, k).not.toBe(false);
  });

  it("codeLines skips blanks and comments", () => {
    expect(codeLines("// a\n\n/* b\n c */\nx;\n  y;")).toBe(2);
  });
});

describe("sessionDollars (#2457)", () => {
  it("reproduces Claude Code's total_cost_usd for a B18 session", () => {
    // B18, 12-23: Claude Code reported $0.00717632 for this usage on claude-haiku-5-5.
    const d = sessionDollars({
      usageKnown: true,
      model: "claude-haiku-5-5",
      inputTokens: 18,
      cacheReadTokens: 241552,
      cacheWriteTokens: 12680,
      cacheWrite1hTokens: 12680,
      outputTokens: 4446,
    });
    expect(d).toBeCloseTo(0.00717632, 8);
  });

  it("prices a row's result usage the same way (usageSpend)", () => {
    const u = usage(18, 241552, 12680, 12680, 4446);
    expect(sessionDollars(usageSpend(u, "claude-haiku-5-5"))).toBeCloseTo(0.00717632, 8);
    expect(usageSpend(undefined, "claude-haiku-5-5")).toEqual({ usageKnown: false });
  });

  it("prices Claude Code's per-model usage, summed over models (modelUsageDollars)", () => {
    const mu = {
      "claude-haiku-5-5": {
        inputTokens: 44,
        outputTokens: 15763,
        cacheReadInputTokens: 964911,
        cacheCreationInputTokens: 42513,
        cacheCreationEphemeral1hInputTokens: 42513,
        costUSD: 0.02603761,
      },
    };
    // B3 v2 cost run, 12-21: Claude Code reported $0.02603761.
    expect(modelUsageDollars(mu)).toBeCloseTo(0.02603761, 7);
    expect(modelUsageDollars({ ...mu, other: { outputTokens: 1 } })).toBeUndefined();
    expect(modelUsageDollars(undefined)).toBeUndefined();
  });

  it("prices five-minute cache writes at 1.25x and hour-long ones at 2x input", () => {
    const base = { usageKnown: true, model: "m", cacheWriteTokens: 1e6 };
    const prices = { m: { input: 1, output: 0 } };
    expect(sessionDollars({ ...base, cacheWrite1hTokens: 0 }, prices)).toBeCloseTo(1.25);
    expect(sessionDollars({ ...base, cacheWrite1hTokens: 1e6 }, prices)).toBeCloseTo(2);
  });

  it("has no dollars without usage or for a model it has no price for", () => {
    expect(sessionDollars({ usageKnown: false })).toBeUndefined();
    expect(
      sessionDollars({ usageKnown: true, model: "unknown-model", outputTokens: 1 }),
    ).toBeUndefined();
  });
});

describe("spendRatio (#2457)", () => {
  it("is total over total scaled by session counts", () => {
    const r = spendRatio(
      [{ dollars: 1 }, { dollars: 3 }],
      [{ dollars: 2 }, { dollars: 2 }, { dollars: 2 }, { dollars: 2 }],
      { resamples: 200 },
    );
    expect(r.ratio).toBeCloseTo(2 / 2);
    expect(r.sessions).toEqual([2, 4]);
    expect(r.dollars).toEqual([4, 8]);
    expect(r.resampled).toBe("sessions");
  });

  it("resamples whole groups when every point has one, and the interval holds the estimate", () => {
    const a = ["t1", "t2", "t3", "t4"].flatMap((g, i) => [
      { dollars: 1 + i, group: g },
      { dollars: 1.2 + i, group: g },
    ]);
    const b = ["t1", "t2", "t3", "t4"].flatMap((g, i) => [{ dollars: 2 + 2 * i, group: g }]);
    const r = spendRatio(a, b, { resamples: 2000 });
    expect(r.resampled).toBe("groups");
    expect(r.ci95).not.toBeNull();
    const [lo, hi] = r.ci95 as [number, number];
    expect(lo).toBeLessThanOrEqual(r.ratio as number);
    expect(hi).toBeGreaterThanOrEqual(r.ratio as number);
    expect(spendRatio(a, b, { resamples: 2000 }).ci95).toEqual(r.ci95);
  });

  it("is null with nothing to compare", () => {
    expect(spendRatio([], [{ dollars: 1 }]).ratio).toBeNull();
    expect(spendRatio([{ dollars: 1 }], [{ dollars: 0 }]).ci95).toBeNull();
  });
});

describe("the long-context rate (#2457, 12-23)", () => {
  // B3 v2 cost run A, excalidraw#12882, yakcc arm: 38 requests, 3 over 100k context. Claude Code
  // reported $0.08403516; at the base rate alone it prices at $0.0622. Each row is one request's
  // [input, cache read, cache write, of which 1h, output].
  const requests: number[][] = [
    [2, 18219, 7578, 7578, 338],
    [2, 25797, 1451, 1451, 234],
    [2, 27248, 1263, 1263, 114],
    [2, 28511, 15297, 15297, 1637],
    [2, 43808, 2100, 2100, 303],
    [2, 45908, 1590, 1590, 194],
    [2, 47498, 5017, 5017, 489],
    [2, 52515, 888, 888, 264],
    [2, 53403, 1041, 1041, 5830],
    [2, 54444, 7684, 7684, 1294],
    [2, 62128, 1816, 1816, 779],
    [2, 63944, 1277, 1277, 717],
    [2, 65221, 840, 840, 450],
    [2, 66061, 573, 573, 1069],
    [2, 66634, 1337, 1337, 1594],
    [2, 67971, 1862, 1862, 997],
    [2, 69833, 1120, 1120, 1231],
    [2, 70953, 1354, 1354, 841],
    [2, 72307, 964, 964, 767],
    [2, 73271, 890, 890, 493],
    [2, 74161, 679, 679, 148],
    [2, 74840, 288, 288, 201],
    [2, 75128, 455, 455, 362],
    [2, 75583, 485, 485, 1277],
    [2, 76068, 1755, 1755, 4891],
    [2, 77823, 5371, 5371, 584],
    [2, 83194, 1402, 1402, 575],
    [2, 84596, 2454, 2454, 731],
    [2, 87050, 1127, 1127, 523],
    [2, 88177, 1864, 1864, 2091],
    [2, 90041, 2398, 2398, 1206],
    [2, 92439, 1850, 1850, 1278],
    [2, 94289, 1672, 1672, 557],
    [2, 95961, 781, 781, 513],
    [2, 96742, 1270, 1270, 235],
    [2, 98012, 4626, 4626, 1093],
    [2, 102638, 1420, 1420, 356],
    [2, 104058, 594, 594, 699],
  ];
  const transcript = requests
    .map(([i, r, w, h, o], n) =>
      JSON.stringify({
        type: "assistant",
        message: {
          id: `m${n}`,
          model: "claude-haiku-5-5",
          usage: {
            input_tokens: i,
            cache_read_input_tokens: r,
            cache_creation_input_tokens: w,
            cache_creation: { ephemeral_1h_input_tokens: h },
            output_tokens: o,
          },
        },
      }),
    )
    .join("\n");

  it("counts the tokens of requests over 100k context, and prices them at 5x and 5x", () => {
    const s = transcriptSpend(transcript);
    expect(LONG_CONTEXT_TOKENS).toBe(100_000);
    expect(s.longOutputTokens).toBeGreaterThan(0);
    expect(s.longOutputTokens).toBeLessThan(s.outputTokens ?? 0);
    expect(sessionDollars(s)).toBeCloseTo(0.08403516, 6);
    // Without the rate, the base price: what the 24 under-priced sessions showed.
    expect(sessionDollars(s, MODEL_PRICES, {})).toBeCloseTo(0.0622, 4);
    // The rate was observed for this model, so its long requests are priced, not flagged.
    expect(s.longContextUnpriced).toBeUndefined();
  });

  it("flags a long request from a model with no observed rate, priced at the normal rate (steward 12-23 08:45)", () => {
    const s = transcriptSpend(
      JSON.stringify({
        type: "assistant",
        message: {
          id: "a",
          model: "claude-opus-5-6",
          usage: { input_tokens: 10, cache_read_input_tokens: 120_000, output_tokens: 10 },
        },
      }),
    );
    expect(s.longCacheReadTokens).toBe(120_000);
    expect(s.longContextUnpriced).toBe(true);
    const short = transcriptSpend(
      JSON.stringify({
        type: "assistant",
        message: {
          id: "a",
          model: "claude-opus-5-6",
          usage: { input_tokens: 10, output_tokens: 10 },
        },
      }),
    );
    expect(short.longContextUnpriced).toBeUndefined();
  });

  it("leaves a session with no request over 100k as it was", () => {
    const s = transcriptSpend(
      JSON.stringify({
        type: "assistant",
        message: {
          id: "a",
          model: "claude-haiku-5-5",
          usage: { input_tokens: 99_000, output_tokens: 10 },
        },
      }),
    );
    expect(s.longInputTokens).toBeUndefined();
    expect(sessionDollars(s)).toBeCloseTo((0.1 * 99_000 + 0.5 * 10) / 1e6, 12);
  });
});
