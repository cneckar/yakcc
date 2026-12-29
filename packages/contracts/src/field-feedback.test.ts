// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  EVENT_KINDS,
  type FunnelEvent,
  MAX_WIRE_STRING,
  funnelEventErrors,
  sessionTagsFromEnv,
  validateFunnelEnvelope,
  wireEvent,
} from "./field-feedback.js";

const fixture = JSON.parse(
  readFileSync(new URL("./__fixtures__/field-feedback-conformance.json", import.meta.url), "utf8"),
) as { cases: { name: string; ok: boolean; unknownKinds?: string[]; envelope: unknown }[] };

describe("field feedback (DEC-FIELD-FEEDBACK-001)", () => {
  for (const c of fixture.cases)
    it(`conformance: ${c.name}`, () => {
      const v = validateFunnelEnvelope(c.envelope);
      expect([v.ok, v.ok ? [] : v.errors.length > 0]).toEqual([c.ok, c.ok ? [] : true]);
      if (c.unknownKinds) expect(v.unknownKinds).toEqual(c.unknownKinds);
    });

  it("no kind has a field that could carry what a user wrote", () => {
    // Text-like names a later change might add by mistake.
    const texty = /^(source|code_text|need|text|path|file|args|returns|examples_values|prompt)$/;
    for (const [kind, fields] of Object.entries(EVENT_KINDS))
      for (const [name, rule] of Object.entries(fields as Record<string, { wire?: boolean }>))
        expect([kind, name, rule.wire !== false && texty.test(name)]).toEqual([kind, name, false]);
  });

  it("wireEvent keeps registered wire fields only, and drops what is local", () => {
    const said: FunnelEvent = {
      t: 5,
      kind: "said",
      request: "r9",
      about: "module",
      code: "behaviour-differs",
      detail: "returns local time for our UTC rows",
      scratch: "not a field",
    };
    expect(wireEvent(said)).toEqual({
      t: 5,
      kind: "said",
      request: "r9",
      about: "module",
      code: "behaviour-differs",
    });
  });

  it("wireEvent sends nothing for a kind it does not know, or an event that is not valid", () => {
    expect(wireEvent({ t: 1, kind: "from.the.future", anything: "x" })).toBeNull();
    expect(wireEvent({ t: 1, kind: "kept", verdict: "gone" })).toBeNull();
    expect(wireEvent({ t: 1, kind: "search", tool: "x".repeat(MAX_WIRE_STRING + 1) })).toBeNull();
  });

  it("names what is wrong with an event", () => {
    expect(
      funnelEventErrors({ t: 1, kind: "fetch", tool: "get_module", ok: "yes", ms: 3 }),
    ).toEqual(["fetch: ok is not a boolean"]);
    expect(funnelEventErrors({ t: 1, kind: "session.start" })).toEqual([]);
  });
});

describe("`check` (#2347 (ii), the steward 00:45 UTC 12-28)", () => {
  it("is a search decision, a fetch after one is marked, and session.end counts them", () => {
    expect(
      funnelEventErrors({
        t: 1,
        kind: "search",
        tool: "lookup",
        examples: 3,
        spec: false,
        decision: "check",
        ms: 10,
      }),
    ).toEqual([]);
    const fetch = { t: 1, kind: "fetch", tool: "get_module", ok: true, ms: 5, afterCheck: true };
    expect(funnelEventErrors(fetch)).toEqual([]);
    expect(wireEvent(fetch)).toMatchObject({ afterCheck: true });
    const end = {
      t: 1,
      kind: "session.end",
      checks: 2,
      fetchedAfterCheck: 1,
      fetchedAfterCheckKept: 1,
      fetchedAfterCheckRemoved: 0,
    };
    expect(funnelEventErrors(end)).toEqual([]);
    expect(wireEvent(end)).toMatchObject({ checks: 2, fetchedAfterCheckKept: 1 });
  });
});

describe("session tags (#2793 P4)", () => {
  const envelope = (context: Record<string, unknown>) => ({
    schemaVersion: 3,
    sessionId: "s",
    emittedAt: 1,
    source: { cliVersion: "0", platform: "linux", nodeVersion: "v22" },
    context,
    events: [],
  });

  it("a normal session's environment sets none of the three", () => {
    expect(sessionTagsFromEnv({})).toEqual({});
    expect(sessionTagsFromEnv({ HOME: "/home/u", YAKCC_ARM: "default", YAKCC_MODEL: "m" })).toEqual(
      {},
    );
    expect(
      sessionTagsFromEnv({ YAKCC_PROJECT_TYPE: "", YAKCC_AGENT: "", YAKCC_EXPERIMENT: "" }),
    ).toEqual({});
  });

  it("a runner's environment sets each, and a value that is not an id sets nothing", () => {
    expect(
      sessionTagsFromEnv({
        YAKCC_PROJECT_TYPE: "web-back-end.cli-07",
        YAKCC_AGENT: "claude-code",
        YAKCC_EXPERIMENT: "b31_wave-1",
      }),
    ).toEqual({
      projectType: "web-back-end.cli-07",
      agent: "claude-code",
      experiment: "b31_wave-1",
    });
    for (const bad of ["My Project", "-x", "x".repeat(65), "a/b", "Claude", "/home/u/repo"])
      expect([bad, sessionTagsFromEnv({ YAKCC_AGENT: bad })]).toEqual([bad, {}]);
  });

  it("a collector takes an envelope with tags that are ids, or with none, and refuses any other", () => {
    expect(validateFunnelEnvelope(envelope({})).ok).toBe(true);
    expect(
      validateFunnelEnvelope(envelope({ projectType: "cli", agent: "cursor", experiment: "b31" }))
        .ok,
    ).toBe(true);
    for (const context of [
      { agent: "My agent" },
      { projectType: 3 },
      { experiment: "x".repeat(65) },
    ])
      expect(validateFunnelEnvelope(envelope(context)).errors).toEqual([
        `context.${Object.keys(context)[0]} is not a tag`,
      ]);
  });
});
