// SPDX-License-Identifier: Apache-2.0
// The event each tool call makes (DEC-FIELD-FEEDBACK-001, #2029).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { funnelEventErrors, wireEvent } from "@yakcc/contracts";
import { describe, expect, it } from "vitest";
import { eventForCall, rootFields, unmetFields, whyCode } from "./funnel-events.js";
import { decideByExamples } from "./tools/modules.js";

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

  it("a versioned root of a package the project names is own, with no id (#1667 14:40 ruling 3)", () => {
    // calcom: the monorepo root shaved as `calcom-monorepo@0.0.0/…`, a workspace as `@calcom/lib@…`.
    const project = mkdtempSync(join(tmpdir(), "yakcc-own-"));
    try {
      writeFileSync(join(project, "package.json"), JSON.stringify({ name: "calcom-monorepo" }));
      mkdirSync(join(project, "packages", "lib"), { recursive: true });
      writeFileSync(
        join(project, "packages", "lib", "package.json"),
        JSON.stringify({ name: "@calcom/lib" }),
      );
      // A dependency's manifest names its package too, and is not the project's.
      mkdirSync(join(project, "node_modules", "bytes"), { recursive: true });
      writeFileSync(
        join(project, "node_modules", "bytes", "package.json"),
        JSON.stringify({ name: "bytes" }),
      );
      expect(rootFields("calcom-monorepo@0.0.0/packages/lib/a.ts#f", project)).toEqual({
        own: true,
      });
      expect(rootFields("@calcom/lib@1.0.0/date.ts#g", project)).toEqual({ own: true });
      expect(rootFields("bytes@3.1.2/index.js#format", project)).toEqual({
        root: "bytes@3.1.2/index.js#format",
      });
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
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

describe("an unmet need is recorded by its shape (#2033)", () => {
  const spec = {
    need: NEED,
    inputs: [
      { name: "a", type: "string" },
      { name: "b", type: "string" },
    ],
    output: "number",
    effects: ["node:crypto", "io", "io"],
    examples: [{ args: ["1.2.3", "1.10.0"], returns: -1 }],
  };

  it("a find_modules search that decides none adds an unmet event after the search", () => {
    const events = eventForCall(
      "yakcc_find_modules",
      { spec },
      {
        decision: "none",
        why: "no candidate reproduces every example",
        candidates: [{ id: "x@1.0.0/a.js#f", examples: { executable: true, passed: 0, total: 1 } }],
      },
      12,
      false,
    );
    expect(events.map((e) => e.kind)).toEqual(["search", "unmet"]);
    const unmet = events[1]?.fields ?? {};
    expect(unmet).toMatchObject({
      arity: 2,
      effects: ["io", "node:crypto"],
      reason: "behaviour-differs",
      types: "(string, string) => number",
    });
    expect(unmet.shape).toMatch(/^[0-9a-f]{64}$/);
    // Valid against the registry; what leaves the machine is the shape, never the readable types,
    // the need's words or an example's values.
    expect(funnelEventErrors(as("unmet", unmet))).toEqual([]);
    const wire = JSON.stringify(wireEvent(as("unmet", unmet)));
    expect(wire).not.toContain("string");
    expect(wire).not.toContain("1.2.3");
    expect(wire).not.toContain("version");
  });

  it("the same shape in another wording is the same hash; another type is another", () => {
    const a = unmetFields({ spec }, { candidates: [] });
    const b = unmetFields(
      { spec: { ...spec, need: "compare two semver strings" } },
      { candidates: [] },
    );
    const c = unmetFields({ spec: { ...spec, output: "boolean" } }, { candidates: [] });
    expect(a?.shape).toBe(b?.shape);
    expect(a?.shape).not.toBe(c?.shape);
    expect(a?.reason).toBe("nothing-recalled");
  });

  it("without declared types, the kinds of the first example's values", () => {
    const u = unmetFields(
      { need: NEED, examples: [{ args: ["x", 3, [1], { a: 1 }, null], throws: true }] },
      { candidates: [] },
    );
    expect(u).toMatchObject({ arity: 5, types: "(string, number, array, object, null) => throws" });
    expect(u?.effects).toBeUndefined();
  });

  it("a search that recalled nothing, as find_modules reports it, is unmet: nothing-recalled", () => {
    // The tool's own answer for no hits: unverified, because no candidate could be run.
    const decided = decideByExamples([], new Map(), 3);
    expect(decided.decision).toBe("unverified");
    const events = eventForCall(
      "yakcc_find_modules",
      { spec },
      { ...decided, candidates: [] },
      5,
      false,
    );
    expect(events.map((e) => e.kind)).toEqual(["search", "unmet"]);
    expect(events[1]?.fields).toMatchObject({ reason: "nothing-recalled", arity: 2 });
  });

  it("candidates recalled that none could run is unmet: not-runnable", () => {
    const events = eventForCall(
      "yakcc_find_modules",
      { spec },
      {
        decision: "unverified",
        why: "no candidate could be run on the examples",
        candidates: [{ id: "x@1.0.0/a.js#f", examples: { executable: false } }],
      },
      5,
      false,
    );
    expect(events[1]?.fields).toMatchObject({ reason: "not-runnable" });
  });

  it("too few examples is not an unmet need", () => {
    const events = eventForCall(
      "yakcc_find_modules",
      { spec },
      {
        decision: "unverified",
        why: "give at least 3 examples to decide",
        candidates: [{ id: "x@1.0.0/a.js#f" }],
      },
      5,
      false,
    );
    expect(events.map((e) => e.kind)).toEqual(["search"]);
  });

  it("nothing unmet for a decided search, another tool, or a call with no shape to take", () => {
    const decided = eventForCall(
      "yakcc_find_modules",
      { spec },
      { decision: "reuse", id: "semver@7.8.0/functions/compare.js#compare", candidates: [{}] },
      1,
      false,
    );
    expect(decided.map((e) => e.kind)).toEqual(["search"]);
    expect(
      eventForCall("yakcc_resolve", { spec }, { candidates: [] }, 1, false).map((e) => e.kind),
    ).toEqual(["search"]);
    expect(
      eventForCall("yakcc_find_modules", { need: NEED }, { candidates: [] }, 1, false).map(
        (e) => e.kind,
      ),
    ).toEqual(["search"]);
  });
});

describe("what the model says, as a code (#2030)", () => {
  it("records a said event from yakcc_feedback, its words kept off the wire", () => {
    const args = {
      about: "module",
      code: "behaviour-differs",
      root: "validator@13.15.35/lib/isURL.js#isURL",
      outcome: "adapted",
      detail: "it accepts ftp",
    };
    const events = eventForCall("yakcc_feedback", args, { recorded: true }, 1, false);
    expect(events).toEqual([
      {
        kind: "said",
        fields: {
          about: "module",
          code: "behaviour-differs",
          root: "validator@13.15.35/lib/isURL.js#isURL",
          outcome: "adapted",
          detail: "it accepts ftp",
        },
      },
    ]);
    const e = { t: 1, kind: "said", ...events[0]?.fields };
    expect(funnelEventErrors(e)).toEqual([]);
    expect(wireEvent(e)).not.toHaveProperty("detail");
    expect(wireEvent(e)).toMatchObject({ code: "behaviour-differs", outcome: "adapted" });
  });

  it("sends a root shaved from the project as own, without its id", () => {
    const [e] = eventForCall(
      "yakcc_feedback",
      { about: "candidate", code: "too-large", root: "src/util.ts#slugify" },
      { recorded: true },
      1,
      false,
    );
    expect(e?.fields).toEqual({ about: "candidate", code: "too-large", own: true });
  });

  it("keeps a code this version does not know, and records nothing for a bad call", () => {
    const [e] = eventForCall(
      "yakcc_feedback",
      { about: "interface", code: "a-code-from-the-future" },
      { recorded: true },
      1,
      false,
    );
    expect(e?.fields).toEqual({ about: "interface", code: "a-code-from-the-future" });
    expect(
      eventForCall("yakcc_feedback", { about: "module", code: "other" }, {}, 1, false),
    ).toEqual([]);
    expect(
      eventForCall(
        "yakcc_feedback",
        { about: "everything", code: "other" },
        { error: "invalid_input" },
        1,
        true,
      ),
    ).toEqual([]);
  });
});
