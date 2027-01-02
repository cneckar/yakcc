// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { loadFunction, probeArgs } from "../behavior.js";
import { edgeDifference } from "./check-duplicates.js";

describe("an equivalent is checked on inputs the fixed probes never hold (#2793 dry run)", () => {
  // The dry run's bundle-size-checker-2: both agree on every fixed probe (none has a line break).
  const normalize = loadFunction(
    'function normalizeNewlines(text) { return text.replace(/\\r\\n/g, "\\n"); }',
    "normalizeNewlines",
  );
  const first = loadFunction(
    'function firstLine(body) { const i = body.indexOf("\\n"); const l = i === -1 ? body : body.slice(0, i); return l.endsWith("\\r") ? l.slice(0, -1) : l; }',
    "firstLine",
  );
  const probes = probeArgs(1).filter((a) => typeof a[0] === "string");

  it("finds an input on which a line-break normalizer and a first-line reader differ", () => {
    const d = edgeDifference(normalize, first, probes);
    expect(d).toBeDefined();
    expect(String(d?.args[0])).toMatch(/\n/);
  });

  it("finds none for two functions that are the same", () => {
    const again = loadFunction('function n2(t) { return t.split("\\r\\n").join("\\n"); }', "n2");
    expect(edgeDifference(normalize, again, probes)).toBeUndefined();
  });
});
