// SPDX-License-Identifier: Apache-2.0
import { REASON_CODES } from "@yakcc/contracts";
import { describe, expect, it } from "vitest";
import type { HttpClient } from "../http-client.js";
import { feedbackTool, parseFeedback } from "./feedback.js";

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
