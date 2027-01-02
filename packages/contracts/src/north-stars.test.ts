// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { FunnelEnvelope, FunnelEvent } from "./field-feedback.js";
import {
  DEFAULT_FLOORS,
  LAB_FLOORS,
  METRICS,
  compareArms,
  drift,
  floorOf,
  funnelReport,
  funnelReportBy,
  segmentOf,
  sessionsFromEnvelopes,
  withinWindow,
} from "./north-stars.js";

const envelope = (
  sessionId: string,
  events: FunnelEvent[],
  context: FunnelEnvelope["context"] = {},
): FunnelEnvelope => ({
  schemaVersion: 3,
  sessionId,
  emittedAt: 0,
  source: { cliVersion: "0", platform: "linux", nodeVersion: "v22" },
  context,
  events,
});

const search = (t: number, decision: string, more: Record<string, unknown> = {}): FunnelEvent => ({
  t,
  kind: "search",
  tool: "yakcc_find_modules",
  examples: 2,
  spec: false,
  decision,
  ms: 10,
  ...more,
});

describe("north stars over funnel events (#2032)", () => {
  it("every metric is defined once, with a north star of #2027's table", () => {
    const ids = METRICS.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    const r = funnelReport([]);
    expect(Object.keys(r.metrics).sort()).toEqual([...ids].sort());
    for (const m of METRICS) expect(m.id.startsWith(`${m.star}.`)).toBe(true);
  });

  it("an empty set counts nothing, and says null rather than zero", () => {
    const r = funnelReport([]);
    expect(r.sessions).toBe(0);
    expect(r.metrics["reuse.decided-per-search"]).toEqual({ num: 0, den: 0, value: null });
  });

  it("groups envelopes into sessions, one event per line as the recorder writes them", () => {
    const s = sessionsFromEnvelopes([
      envelope("a", [search(2, "none")], { arm: "default" }),
      envelope("a", [{ t: 1, kind: "session.start" }], { model: "m1" }),
      envelope("b", [search(3, "reuse")]),
    ]);
    expect(s.map((x) => x.sessionId)).toEqual(["a", "b"]);
    expect(s[0]?.events.map((e) => e.t)).toEqual([1, 2]);
    expect(s[0]?.context).toEqual({ arm: "default", model: "m1" });
  });

  it("computes each ratio from its events; a search opens a request where none is given", () => {
    const sessions = sessionsFromEnvelopes([
      envelope("a", [
        { t: 1, kind: "session.start" },
        search(2, "reuse", { closure: 40, root: "ms@2.1.3/index.js#parse" }),
        { t: 3, kind: "fetch", tool: "yakcc_get_module", ok: true, ms: 5 },
        search(4, "none", { examples: 0 }),
        { t: 5, kind: "none", lines: 30, reason: "nothing-recalled" },
        search(6, "ambiguous", { spec: true }),
        search(7, "reuse", { closure: 60 }),
        { t: 8, kind: "fetch", tool: "yakcc_get_module", ok: false, ms: 5 },
        { t: 9, kind: "tool.error", tool: "yakcc_get_module", code: "not-found" },
        { t: 10, kind: "gate.held", why: "not-searched" },
        { t: 11, kind: "said", about: "candidate", code: "too-large" },
      ]),
      envelope("b", [search(1, "none"), { t: 2, kind: "none", reason: "too-large" }]),
    ]);
    const r = funnelReport(sessions);
    const v = (id: string) => r.metrics[id];
    expect(r.sessions).toBe(2);
    expect(v("reuse.decided-per-search")).toEqual({ num: 2, den: 5, value: 0.4 });
    expect(v("cheaper.none-per-search")).toEqual({ num: 2, den: 5, value: 0.4 });
    expect(v("less-code.ambiguous-per-search")?.value).toBe(0.2);
    expect(v("less-code.closure-decided")).toEqual({ num: 100, den: 2, value: 50 });
    expect(v("less-code.lines-under-none")).toEqual({ num: 30, den: 1, value: 30 });
    // Requests: a's four searches open four; b's one. One of the five had a successful fetch.
    expect(v("cheaper.fetched-per-request")).toEqual({ num: 1, den: 5, value: 0.2 });
    expect(v("statement.searches-per-request")?.value).toBe(1);
    expect(v("statement.examples-per-search")?.value).toBe(0.8);
    expect(v("statement.refused-per-spec")).toEqual({ num: 1, den: 1, value: 1 });
    // a called tools and had an error; b called tools and had none.
    expect(v("adopt.error-sessions")).toEqual({ num: 1, den: 2, value: 0.5 });
    expect(v("adopt.error-calls")).toEqual({ num: 1, den: 7, value: 1 / 7 });
    expect(v("reuse.fetched-per-session")).toEqual({ num: 1, den: 2, value: 0.5 });
    expect(r.codes.noneReasons).toEqual({ "nothing-recalled": 1, "too-large": 1 });
    expect(r.codes.said).toEqual({ "candidate:too-large": 1 });
    expect(r.codes.gateHeld).toEqual({ "not-searched": 1 });
    expect(r.codes.decisions).toEqual({ reuse: 2, none: 2, ambiguous: 1 });
    expect(r.codes.toolErrors).toEqual({ "not-found": 1 });
  });

  it("reads what yakcc cost each session: holds, searches answered none, and their seconds (#2957)", () => {
    // The owner's chess build in miniature: two holds, each followed by a lookup that answered
    // none; one session with nothing of yakcc's.
    const sessions = sessionsFromEnvelopes([
      envelope("chess", [
        { t: 1_000, kind: "gate.held", why: "not-searched" },
        { ...search(9_000, "none"), ms: 2_000 },
        { t: 20_000, kind: "gate.held", why: "not-searched" },
        { ...search(24_000, "none"), ms: 1_500 },
      ]),
      envelope("quiet", [{ t: 1, kind: "said", about: "candidate", code: "too-large" }]),
    ]);
    const r = funnelReport(sessions);
    expect(r.metrics["cheaper.holds-per-session"]).toEqual({ num: 2, den: 2, value: 1 });
    expect(r.metrics["cheaper.none-lookups-per-session"]).toEqual({ num: 2, den: 2, value: 1 });
    // 8 s and 4 s from the holds to the next event, and 2 s and 1.5 s of the two searches.
    expect(r.metrics["cheaper.overhead-seconds-per-session"]).toEqual({
      num: 15.5,
      den: 2,
      value: 7.75,
    });
  });

  it("a metric over kept events is null, with the missing kind, until a client records one", () => {
    const without = funnelReport(sessionsFromEnvelopes([envelope("a", [search(1, "reuse")])]));
    expect(without.metrics["cheaper.kept-per-fetch"]).toMatchObject({
      value: null,
      missing: "kept",
    });
    const withKept = funnelReport(
      sessionsFromEnvelopes([
        envelope("a", [
          search(1, "reuse", { request: "r1" }),
          { t: 2, kind: "kept", request: "r1", verdict: "changed", called: 1 },
          search(3, "reuse", { request: "r2" }),
          { t: 4, kind: "kept", request: "r2", verdict: "gone", called: 0 },
        ]),
      ]),
    );
    expect(withKept.metrics["cheaper.kept-per-fetch"]).toEqual({ num: 1, den: 2, value: 0.5 });
    expect(withKept.metrics["reuse.kept-per-session"]).toEqual({ num: 1, den: 1, value: 1 });
    // Effects of kept modules are on no event yet: never computed as a zero.
    expect(withKept.metrics["attack-surface.effects-over-allowed"]?.value).toBeNull();
  });

  it("the project's own roots are in no reuse rate, and are reported beside (#1667 14:40 ruling 3)", () => {
    const r = funnelReport(
      sessionsFromEnvelopes([
        envelope("a", [
          search(1, "reuse", { request: "r1", root: "bytes@3.1.2/index.js#format" }),
          { t: 2, kind: "fetch", request: "r1", tool: "yakcc_get_module", ok: true, ms: 1 },
          {
            t: 3,
            kind: "kept",
            verdict: "unchanged",
            called: true,
            root: "bytes@3.1.2/index.js#format",
          },
          search(4, "reuse", { request: "r2", own: true }),
          {
            t: 5,
            kind: "fetch",
            request: "r2",
            tool: "yakcc_get_module",
            ok: true,
            ms: 1,
            own: true,
          },
          { t: 6, kind: "kept", verdict: "unchanged", called: true, own: true },
        ]),
      ]),
    );
    expect(r.metrics["cheaper.kept-per-fetch"]).toEqual({ num: 1, den: 1, value: 1 });
    expect(r.metrics["reuse.kept-per-session"]).toEqual({ num: 1, den: 1, value: 1 });
    expect(r.metrics["reuse.fetched-per-session"]).toEqual({ num: 1, den: 1, value: 1 });
    expect(r.metrics["reuse.decided-per-search"]).toEqual({ num: 1, den: 2, value: 0.5 });
    expect(r.metrics["cheaper.fetched-per-request"]).toEqual({ num: 1, den: 2, value: 0.5 });
    expect(r.own).toEqual({ decided: 1, fetched: 1, kept: 1 });
  });

  it("counts kept per settled fetch, also when the hook records it under its own session", () => {
    const fetch = (t: number) => ({ t, kind: "fetch", tool: "yakcc_get_module", ok: true, ms: 1 });
    const r = funnelReport(
      sessionsFromEnvelopes([
        // The MCP server's session: three searches, two fetches.
        envelope("mcp", [
          search(1, "reuse"),
          fetch(2),
          search(3, "reuse"),
          fetch(4),
          search(5, "none"),
        ]),
        // The SessionEnd hook's, with an id of its own: what became of each fetch.
        envelope("hook", [
          // A public root: the project's own are in no reuse rate since 12-23 (ruling 3, #1667).
          {
            t: 9,
            kind: "kept",
            root: "bytes@3.1.2/index.js#format",
            verdict: "unchanged",
            called: true,
          },
          { t: 9, kind: "kept", root: "ms@2.1.3/index.js#parse", verdict: "gone", called: false },
          { t: 9, kind: "session.end", writes: 2 },
        ]),
      ]),
    );
    expect(r.metrics["cheaper.kept-per-fetch"]).toEqual({ num: 1, den: 2, value: 0.5 });
    expect(r.metrics["cheaper.fetched-per-request"]).toEqual({ num: 2, den: 3, value: 2 / 3 });
  });

  it("reads a north star per model, client, prompt revision and arm", () => {
    const sessions = sessionsFromEnvelopes([
      envelope("a", [search(1, "reuse")], { model: "m1", client: { name: "c", version: "1" } }),
      envelope("b", [search(1, "none")], { model: "m1" }),
      envelope("c", [search(1, "reuse")], { model: "m2", arm: "asks-on", promptRevision: "9" }),
    ]);
    const byModel = funnelReportBy(sessions, "model");
    expect(byModel.map((g) => [g.segment, g.report.sessions])).toEqual([
      ["m1", 2],
      ["m2", 1],
    ]);
    expect(byModel[0]?.report.metrics["reuse.decided-per-search"]?.value).toBe(0.5);
    expect(segmentOf(sessions[0]?.context ?? {}, "client")).toBe("c@1");
    expect(segmentOf(sessions[1]?.context ?? {}, "arm")).toBe("none");
    expect(segmentOf(sessions[2]?.context ?? {}, "prompt")).toBe("9");
  });

  it("keeps a window's events, and drops sessions with none in it", () => {
    const sessions = sessionsFromEnvelopes([
      envelope("a", [search(10, "reuse"), search(20, "none")]),
      envelope("b", [search(30, "none")]),
    ]);
    const w = withinWindow(sessions, 15, 30);
    expect(w.map((s) => [s.sessionId, s.events.length])).toEqual([["a", 1]]);
  });

  it("calls drift only past the floor, two standard errors, and enough counted", () => {
    const r = (num: number, den: number) => ({ num, den, value: num / den });
    expect(drift(r(50, 100), r(70, 100), "share", 0.05).verdict).toBe("drift");
    // 0.50 → 0.56 on 100 each: past the floor but inside two standard errors (≈ 0.14).
    expect(drift(r(50, 100), r(56, 100), "share", 0.05).verdict).toBe("within");
    // A large lab spread is the floor even when the counts are large.
    expect(drift(r(5000, 10000), r(5600, 10000), "share", 0.1).verdict).toBe("within");
    expect(drift(r(5000, 10000), r(5600, 10000), "share", 0.05).verdict).toBe("drift");
    expect(drift(r(5, 10), r(9, 10), "share", 0.05).verdict).toBe("too-few");
    expect(drift({ num: 0, den: 0, value: null }, r(1, 40), "share", 0.05).verdict).toBe(
      "no-value",
    );
    // A mean's floor is a fraction of the earlier mean.
    expect(drift(r(4000, 100), r(4500, 100), "mean", 0.1).verdict).toBe("drift");
    expect(drift(r(4000, 100), r(4300, 100), "mean", 0.1).verdict).toBe("within");
  });

  it("computes the registry's conformance fixture without error", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const fixture = JSON.parse(
      readFileSync(join(here, "__fixtures__", "field-feedback-conformance.json"), "utf8"),
    ) as { cases: { ok: boolean; envelope: FunnelEnvelope }[] };
    const envelopes = fixture.cases.filter((c) => c.ok).map((c) => c.envelope);
    expect(envelopes.length).toBeGreaterThan(0);
    const r = funnelReport(sessionsFromEnvelopes(envelopes));
    expect(r.events).toBeGreaterThan(0);
  });

  describe("arms against the baseline over the same sessions (#2034)", () => {
    /** n sessions of one search each in an arm, the first `reuse` of them deciding reuse. */
    const arm = (name: string | undefined, reuse: number, n: number) =>
      Array.from({ length: n }, (_, i) =>
        envelope(
          `${name ?? "none"}-${i}`,
          [search(i, i < reuse ? "reuse" : "none")],
          name === undefined ? {} : { arm: name },
        ),
      );

    it("calls a difference past the floor and two standard errors `differs`", () => {
      const r = compareArms(
        sessionsFromEnvelopes([...arm("default", 10, 40), ...arm("asks-on", 30, 40)]),
      );
      expect(r.baseline).toBe("default");
      expect(r.baselineReport.sessions).toBe(40);
      expect(r.arms.map((a) => [a.arm, a.report.sessions])).toEqual([["asks-on", 40]]);
      const m = r.arms[0]?.metrics["reuse.decided-per-search"];
      expect(m?.verdict).toBe("differs");
      expect(m?.delta).toBeCloseTo(0.5);
      expect(m?.floorMeasured).toBe(true);
      // Every metric has a row, and one over a kind nobody recorded says so.
      expect(Object.keys(r.arms[0]?.metrics ?? {}).sort()).toEqual(METRICS.map((x) => x.id).sort());
      expect(r.arms[0]?.metrics["cheaper.kept-per-fetch"]?.verdict).toBe("no-value");
    });

    it("says `within` inside two standard errors and `too-few` under 30 counted", () => {
      const close = compareArms(
        sessionsFromEnvelopes([...arm("default", 20, 40), ...arm("asks-on", 23, 40)]),
      );
      expect(close.arms[0]?.metrics["reuse.decided-per-search"]?.verdict).toBe("within");
      const few = compareArms(
        sessionsFromEnvelopes([...arm("default", 2, 10), ...arm("asks-on", 9, 10)]),
      );
      expect(few.arms[0]?.metrics["reuse.decided-per-search"]?.verdict).toBe("too-few");
    });

    it("leaves sessions in no arm out, and says no-value with no baseline", () => {
      const r = compareArms(
        sessionsFromEnvelopes([...arm(undefined, 5, 5), ...arm("asks-on", 1, 3)]),
      );
      expect(r.unassigned).toBe(5);
      expect(r.baselineReport.sessions).toBe(0);
      expect(r.arms[0]?.metrics["reuse.decided-per-search"]?.verdict).toBe("no-value");
    });
  });
});

describe("lab floors (#2034)", () => {
  it("are measured for the metrics B18 spreads, with the runs they came from", () => {
    const f = floorOf("reuse.decided-per-search");
    expect(f.measured).toBe(true);
    expect(f.source).toMatch(/B18 r2030ctla-c/);
    expect(f.floor).toBeGreaterThan(0);
    for (const [id, lab] of Object.entries(LAB_FLOORS)) {
      expect(METRICS.some((m) => m.id === id)).toBe(true);
      expect(lab.floor).toBeGreaterThan(0);
    }
  });

  it("leave a metric with no measured spread on its kind's default", () => {
    const f = floorOf("statement.examples-per-search");
    expect(f).toEqual({
      floor: DEFAULT_FLOORS.share,
      measured: false,
      source: "default for a share",
    });
  });
});
