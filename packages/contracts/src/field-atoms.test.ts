// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { HOLDOUT_ARM } from "./arms.js";
import { atomUseReport } from "./field-atoms.js";
import {
  FIELD_FEEDBACK_SCHEMA_VERSION,
  type FunnelEnvelope,
  validateFunnelEnvelope,
} from "./field-feedback.js";

const BYTES = "bytes@3.1.2/index.js#format";
const ESCAPE = "rfc6902@6.0.0/pointer.js#escapeToken";

let n = 0;
function envelope(
  events: Record<string, unknown>[],
  context: Record<string, unknown> = {},
  id?: string,
): FunnelEnvelope {
  n += 1;
  const e = {
    schemaVersion: FIELD_FEEDBACK_SCHEMA_VERSION,
    sessionId: id ?? `a${n}`,
    emittedAt: 1_800_000_000_000 + n,
    source: { cliVersion: "0.9.0", platform: "linux", nodeVersion: "22.0.0" },
    context,
    events: events.map((ev, i) => ({ t: 1_800_000_000_000 + n * 100 + i, ...ev })),
  } as unknown as FunnelEnvelope;
  expect(validateFunnelEnvelope(e).ok).toBe(true);
  return e;
}
const search = (root: string, decision = "reuse") => ({
  kind: "search",
  tool: "yakcc_lookup",
  examples: 2,
  spec: false,
  decision,
  root,
  ms: 5,
});
const fetch = (root: string, ok = true) => ({
  kind: "fetch",
  tool: "yakcc_get_module",
  root,
  ok,
  ms: 5,
});
const kept = (root: string, verdict = "unchanged", called = true) => ({
  kind: "kept",
  root,
  verdict,
  called,
});

describe("atomUseReport (#2457, #2793)", () => {
  it("counts sessions, not events, and ranks by sessions that kept the root", () => {
    const report = atomUseReport([
      // One session fetches bytes three times and keeps it: one fetch, one keep.
      envelope([search(BYTES), fetch(BYTES), fetch(BYTES), fetch(BYTES), kept(BYTES)], {
        project: "p1",
      }),
      envelope([fetch(BYTES), kept(BYTES, "changed")], { project: "p2" }),
      envelope([fetch(ESCAPE), kept(ESCAPE)], { project: "p1" }),
      // Fetched and thrown away.
      envelope([fetch(ESCAPE), kept(ESCAPE, "gone", false)], { project: "p3" }),
    ]);
    expect(report.sessions).toBe(4);
    expect(report.atoms.map((a) => a.root)).toEqual([BYTES, ESCAPE]);
    expect(report.atoms[0]).toMatchObject({
      decided: 1,
      fetched: 2,
      kept: 2,
      keptUnchanged: 1,
      removed: 0,
      projects: 2,
    });
    expect(report.atoms[1]).toMatchObject({ fetched: 2, kept: 1, removed: 1, projects: 1 });
  });

  it("does not count a module left in the file but never called as kept", () => {
    const report = atomUseReport([envelope([fetch(BYTES), kept(BYTES, "unchanged", false)])]);
    expect(report.atoms[0]).toMatchObject({ fetched: 1, kept: 0, removed: 1 });
  });

  it("does not count a search that decided something else, or a fetch that failed", () => {
    const report = atomUseReport([
      envelope([search(BYTES, "check"), search(BYTES, "none"), fetch(BYTES, false)]),
    ]);
    expect(report.atoms).toEqual([]);
  });

  it("leaves the holdout out", () => {
    const report = atomUseReport([
      envelope([fetch(BYTES), kept(BYTES)], { arm: HOLDOUT_ARM }),
      envelope([fetch(BYTES), kept(BYTES)]),
    ]);
    expect(report.sessions).toBe(1);
    expect(report.atoms[0]?.kept).toBe(1);
  });

  it("counts a user's own shaved roots in one line and never by name", () => {
    const report = atomUseReport([
      envelope([
        { kind: "fetch", tool: "yakcc_get_module", own: true, ok: true, ms: 5 },
        { kind: "kept", own: true, verdict: "unchanged", called: true },
      ]),
    ]);
    expect(report.atoms).toEqual([]);
    expect(report.own).toEqual({ fetched: 1, kept: 1 });
  });

  it("gives the project types a root was kept in, from the experiment's tag", () => {
    const report = atomUseReport([
      envelope([fetch(BYTES), kept(BYTES)], { project: "p1", projectType: "cli-tool" }),
      envelope([fetch(BYTES), kept(BYTES)], { project: "p2", projectType: "web-dashboard" }),
      envelope([fetch(BYTES), kept(BYTES)], { project: "p3", projectType: "cli-tool" }),
    ]);
    expect(report.atoms[0]?.projectTypes).toEqual(["cli-tool", "web-dashboard"]);
    expect(report.atoms[0]?.projects).toBe(3);
  });

  it("joins one session's envelopes: fetched in one, kept in a later one", () => {
    const report = atomUseReport([
      envelope([fetch(BYTES)], { project: "p1" }, "same"),
      envelope([kept(BYTES)], { project: "p1" }, "same"),
    ]);
    expect(report.sessions).toBe(1);
    expect(report.atoms[0]).toMatchObject({ fetched: 1, kept: 1 });
  });
});
