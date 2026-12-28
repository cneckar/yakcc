// SPDX-License-Identifier: Apache-2.0
// Examples that all expect one result decide nothing (#2347, the steward 01:45 UTC 12-28): on set 1's
// iban-valid, four valid IBANs expecting true decided reuse of semver-parser's isString.
import { parseModuleIndex } from "@yakcc/discovery-search";
import { describe, expect, it } from "vitest";
import { whyCode } from "../funnel-events.js";
import type { HttpClient } from "../http-client.js";
import { makeFindModulesTool } from "./modules.js";

const http = {} as HttpClient;
const json = async (p: Promise<{ text?: string }[]>) => JSON.parse((await p)[0]?.text ?? "{}");

const entry = (name: string, text: string) => ({
  id: `lib/${name}`,
  pkg: "lib",
  sourceFile: `lib/${name}.js`,
  name,
  text: `lib › ${name}(s: string) → boolean [entry]\n${text}`,
  closureTokens: 50,
  closure: [`lib/${name}`],
});
const index = parseModuleIndex({
  version: 1,
  model: "test-model",
  entries: [
    entry("isString", "Whether a value is a string."),
    entry("isIban", "Whether text is an IBAN."),
  ],
  vectors: [
    [1, 0],
    [0.9, 0.1],
  ],
  sources: {
    "lib/isString": "function isString(s) { return typeof s === 'string'; }",
    "lib/isIban": "function isIban(s) { return /^[A-Z]{2}\\d{2}[A-Z0-9]{10,30}$/.test(s); }",
  },
});
const tool = makeFindModulesTool(
  {
    loadIndex: async () => index,
    embed: async () => ({ vector: Float32Array.from([1, 0]), model: "test-model" }),
  },
  { asks: false },
);
const ask = (examples: unknown[]) =>
  json(tool.handler({ need: "check that text is a valid IBAN", examples }, http));

describe("examples that all expect one result", () => {
  it("decide nothing, and the answer asks for one whose result differs", async () => {
    const r = await ask([
      { args: ["DE89370400440532013000"], returns: true },
      { args: ["GB82WEST12345698765432"], returns: true },
      { args: ["FR1420041010050500013M02606"], returns: true },
    ]);
    expect(r.decision).toBe("same-result-examples");
    expect(r.why).toMatch(/^every example expects the same result \(true\)/);
    expect(r.why).toMatch(/Add an example whose result differs \(for a check, one that fails\)/);
    expect(whyCode(r.why)).toBe("same-result-examples");
    expect(r.candidates.length).toBeGreaterThan(0);
  });

  it("decide as before once one result differs", async () => {
    const r = await ask([
      { args: ["DE89370400440532013000"], returns: true },
      { args: ["GB82WEST12345698765432"], returns: true },
      { args: ["not an iban"], returns: false },
    ]);
    expect(r.decision).toBe("reuse");
    expect(r.id).toBe("lib/isIban");
  });

  it("count a throw as a different result", async () => {
    const r = await ask([
      { args: ["DE89370400440532013000"], returns: true },
      { args: ["GB82WEST12345698765432"], returns: true },
      { args: [null], throws: true },
    ]);
    expect(r.decision).not.toBe("same-result-examples");
  });
});
