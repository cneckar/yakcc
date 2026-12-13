// SPDX-License-Identifier: Apache-2.0
// The event each tool call makes (DEC-FIELD-FEEDBACK-001, #2029).
import { funnelEventErrors, wireEvent } from "@yakcc/contracts";
import { describe, expect, it } from "vitest";
import { eventForCall, rootFields, whyCode } from "./funnel-events.js";

const NEED = "parse a version string and compare it to another one";
const as = (kind: string, fields: Record<string, unknown>) => ({ t: 1, kind, ...fields });

describe("funnel events from tool calls (#2029)", () => {
  it("a find_modules call that decided a public root", () => {
    const [e, ...rest] = eventForCall(
      "yakcc_find_modules",
      { spec: { need: NEED, examples: [{}, {}, {}], postconditions: ["(o) => true"] } },
      {
        candidates: [
          {
            id: "semver@7.8.0/functions/compare.js#compare",
            closureTokens: 900,
            examples: { executable: true, passed: 3, total: 3 },
          },
          {
            id: "x@1.0.0/a.js#b",
            closureTokens: 50,
            examples: { executable: true, passed: 1, total: 3 },
          },
        ],
        decision: "reuse",
        id: "semver@7.8.0/functions/compare.js#compare",
        why: "the only candidate that reproduces every example",
      },
      812.4,
      false,
    );
    expect(rest).toEqual([]);
    expect(e).toEqual({
      kind: "search",
      fields: {
        tool: "find_modules",
        examples: 3,
        spec: true,
        postconditions: 1,
        recalled: 2,
        ran: 2,
        passed: 1,
        decision: "reuse",
        why: "only-one-passes",
        root: "semver@7.8.0/functions/compare.js#compare",
        closure: 900,
        adapter: undefined,
        ms: 812,
      },
    });
    const ev = as(
      e?.kind ?? "",
      Object.fromEntries(Object.entries(e?.fields ?? {}).filter(([, v]) => v !== undefined)),
    );
    expect(funnelEventErrors(ev)).toEqual([]);
    expect(JSON.stringify(wireEvent(ev))).not.toContain("parse a version");
  });

  it("a root shaved from the user's own code is own, with no id", () => {
    expect(rootFields("parsers/read-number.ts#readDigitsOnly")).toEqual({ own: true });
    expect(rootFields("@scope/pkg@1.2.3/lib/a.js#a")).toEqual({
      root: "@scope/pkg@1.2.3/lib/a.js#a",
    });
    const [e] = eventForCall(
      "yakcc_find_modules",
      { examples: [{}, {}] },
      {
        candidates: [{ id: "src/a.ts#f", examples: { executable: true, passed: 2, total: 2 } }],
        decision: "reuse",
        id: "src/a.ts#f",
        why: "the only candidate that reproduces every example",
      },
      5,
      false,
    );
    expect(e?.fields.own).toBe(true);
    expect(e?.fields.root).toBeUndefined();
  });

  it("a search with no candidates decides none", () => {
    const [e] = eventForCall("yakcc_find_modules", { need: NEED }, { candidates: [] }, 1, false);
    expect(e?.fields).toMatchObject({ decision: "none", recalled: 0, examples: 0, spec: false });
  });

  it("a fetch writes the decided root", () => {
    const [e] = eventForCall(
      "yakcc_get_module",
      { id: "semver@7.8.0/functions/compare.js#compare", into: "src/v.ts" },
      { id: "semver@7.8.0/functions/compare.js#compare", wrote: "src/v.ts", lines: 40 },
      40,
      false,
    );
    expect(e).toEqual({
      kind: "fetch",
      fields: {
        tool: "get_module",
        root: "semver@7.8.0/functions/compare.js#compare",
        chars: undefined,
        ok: true,
        ms: 40,
      },
    });
    expect(JSON.stringify(e)).not.toContain("src/v.ts");
  });

  it("an error is a tool.error with its code, after a failed fetch for a tool that writes", () => {
    expect(
      eventForCall("yakcc_get_module", { id: "a@1/b.js#c" }, { error: "not_found" }, 3, true).map(
        (e) => e.kind,
      ),
    ).toEqual(["fetch", "tool.error"]);
    expect(eventForCall("yakcc_find_modules", {}, { error: "search_failed" }, 3, false)).toEqual([
      { kind: "tool.error", fields: { tool: "find_modules", code: "search_failed" } },
    ]);
  });

  it("tools the funnel does not follow make no event", () => {
    expect(eventForCall("yakcc_get_atom", {}, {}, 1, false)).toEqual([]);
  });

  it("decideByExamples' reasons become codes", () => {
    expect(
      whyCode("2 candidates reproduce every example: give an example that tells them apart"),
    ).toBe("several-pass");
    expect(whyCode("no candidate reproduces every example: write it yourself")).toBe("none-passes");
    expect(whyCode(undefined)).toBeUndefined();
  });
});
