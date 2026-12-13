// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { FunnelEnvelope, FunnelEvent } from "./field-feedback.js";
import {
  METRICS,
  drift,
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

  it("a metric over kept events is null, with the missing kind, until a client records one", () => {
    const without = funnelReport(sessionsFromEnvelopes([envelope("a", [search(1, "reuse")])]));
    expect(without.metrics["cheaper.kept-per-request"]).toMatchObject({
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
    expect(withKept.metrics["cheaper.kept-per-request"]).toEqual({ num: 1, den: 2, value: 0.5 });
    expect(withKept.metrics["reuse.kept-per-session"]).toEqual({ num: 1, den: 1, value: 1 });
    // Effects of kept modules are on no event yet: never computed as a zero.
    expect(withKept.metrics["attack-surface.effects-over-allowed"]?.value).toBeNull();
  });

  it("gives each kept event, settled at the session's end, to the request that fetched its root", () => {
    const fetch = (t: number, root?: string) => ({
      t,
      kind: "fetch",
      tool: "yakcc_get_module",
      ok: true,
      ms: 1,
      ...(root !== undefined ? { root } : { own: true }),
    });
    const r = funnelReport(
      sessionsFromEnvelopes([
        envelope("a", [
          search(1, "reuse"),
          fetch(2, "ms@2.1.3/index.js#parse"),
          search(3, "reuse"),
          fetch(4),
          search(5, "none"),
          { t: 9, kind: "kept", own: true, verdict: "unchanged", called: true },
          { t: 9, kind: "kept", root: "ms@2.1.3/index.js#parse", verdict: "changed", called: true },
        ]),
      ]),
    );
    // Three requests: the first two kept their modules (not both put on the last search), the
    // third fetched nothing.
    expect(r.metrics["cheaper.kept-per-request"]).toEqual({ num: 2, den: 3, value: 2 / 3 });
    expect(r.metrics["reuse.kept-per-session"]).toEqual({ num: 2, den: 1, value: 2 });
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
});
