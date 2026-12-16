// SPDX-License-Identifier: Apache-2.0
import { REASON_CODES } from "@yakcc/contracts";
import { parseModuleIndex } from "@yakcc/discovery-search";
import { describe, expect, it } from "vitest";
import { eventForCall } from "../funnel-events.js";
import type { HttpClient } from "../http-client.js";
import { feedbackTool, makeFeedbackTool, parseClaim, parseFeedback } from "./feedback.js";

const http = {} as HttpClient;
const call = async (args: unknown) =>
  JSON.parse((await feedbackTool.handler(args, http))[0]?.text ?? "{}");

describe("yakcc_feedback (#2030)", () => {
  it("offers the closed codes and needs only about and code", () => {
    const props = feedbackTool.inputSchema.properties as Record<string, { enum?: string[] }>;
    expect(props.code?.enum).toEqual([...REASON_CODES]);
    expect(feedbackTool.inputSchema.required).toEqual(["about", "code"]);
  });

  it("answers recorded for a well-formed report", async () => {
    expect(await call({ about: "candidate", code: "wrong-shape", root: "a@1/b.js#c" })).toEqual({
      recorded: true,
      about: "candidate",
      code: "wrong-shape",
    });
  });

  it("refuses what it cannot record, saying why", async () => {
    expect((await call({ about: "x", code: "other" })).error).toBe("invalid_input");
    expect((await call({ about: "candidate", code: "Not A Code" })).message).toMatch(/code/);
    expect((await call({ about: "module", code: "other" })).message).toMatch(/root/);
    expect((await call({ about: "candidate", code: "other", outcome: "adapted" })).message).toMatch(
      /outcome/,
    );
  });

  it("keeps a code a newer prompt knows", () => {
    expect(parseFeedback({ about: "interface", code: "slow" })).toEqual({
      about: "interface",
      code: "slow",
    });
  });
});

describe("yakcc_feedback checks a behaviour-differs claim with the check-claims arm (#2129)", () => {
  const index = parseModuleIndex({
    version: 1,
    model: "test-model",
    entries: [
      {
        id: "v@1.0.0/coerce.js#coerce",
        pkg: "v",
        sourceFile: "coerce.js",
        name: "coerce",
        text: "v › coerce(text) [entry]\nRead a version from text.",
        closureTokens: 100,
        closure: ["v@1.0.0/coerce.js#coerce"],
      },
    ],
    vectors: [[1, 0]],
    sources: {
      // A leading zero is not a version component: null, as semver's coerce gives for "06.1".
      "v@1.0.0/coerce.js#coerce":
        "function coerce(t) { const m = /^(\\d+)\\.(\\d+)$/.exec(t); if (!m || /^0\\d/.test(m[1])) return null; return m[1] + '.' + m[2] + '.0'; }",
    },
  });
  const on = makeFeedbackTool({ checkClaims: true, deps: { loadIndex: async () => index } });
  const off = makeFeedbackTool({ checkClaims: false, deps: { loadIndex: async () => index } });
  const ask = async (tool: typeof on, args: unknown) =>
    JSON.parse((await tool.handler(args, http))[0]?.text ?? "{}");
  const claim = {
    about: "candidate",
    code: "behaviour-differs",
    root: "v@1.0.0/coerce.js#coerce",
    input: ["06.1"],
    expected: "6.1.0",
  };

  it("offers input and expected only with the arm on", () => {
    const props = (t: typeof on) => Object.keys(t.inputSchema.properties as object);
    expect(props(on)).toEqual(expect.arrayContaining(["input", "expected"]));
    expect(props(off)).not.toContain("input");
    expect(props(off)).not.toContain("expected");
  });

  it("runs the candidate on the input and says what it returns, in the same call", async () => {
    expect(await ask(on, claim)).toEqual({
      recorded: true,
      about: "candidate",
      code: "behaviour-differs",
      checked: { input: '["06.1"]', returns: "null", expected: '"6.1.0"', matches: false },
      note: "The candidate returns this on your input, not what you expect.",
    });
    const right = await ask(on, { ...claim, input: ["6.1"] });
    expect(right.checked.matches).toBe(true);
    expect(right.note).toMatch(/does not differ here/);
  });

  it("with the arm off, a claim is recorded as before and nothing is run", async () => {
    let loaded = 0;
    const counted = makeFeedbackTool({
      checkClaims: false,
      deps: {
        loadIndex: async () => {
          loaded++;
          return index;
        },
      },
    });
    expect(await ask(counted, claim)).toEqual({
      recorded: true,
      about: "candidate",
      code: "behaviour-differs",
    });
    expect(loaded).toBe(0);
  });

  it("says why a claim is not checked, and still records the report", async () => {
    expect(await ask(on, { ...claim, code: "too-large" })).toMatchObject({
      recorded: true,
      unchecked: expect.stringMatching(/behaviour-differs/),
    });
    expect(await ask(on, { ...claim, input: "06.1" })).toMatchObject({
      recorded: true,
      unchecked: expect.stringMatching(/array/),
    });
    expect(parseClaim({ about: "candidate", code: "other" })).toBeUndefined();
  });

  it("sends nothing more: the event from a checked claim is the event without input or expected", () => {
    const { input: _i, expected: _e, ...plain } = claim;
    const checked = eventForCall("yakcc_feedback", claim, {}, 5, false);
    expect(checked).toHaveLength(1);
    expect(checked).toEqual(eventForCall("yakcc_feedback", plain, {}, 5, false));
  });
});
