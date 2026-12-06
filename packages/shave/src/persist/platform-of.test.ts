// SPDX-License-Identifier: Apache-2.0
// platformOf (#1770, DEC-SHAVE-PLATFORM-OF-001): a shaved contract's effects and its implementation's
// base set come from the graph.
import { describe, expect, it } from "vitest";
import { platformOf } from "./platform-of.js";
import { specFromIntent } from "./spec-from-intent.js";

// semver's internal/debug.js, the statement a receiver refused (#1770).
const DEBUG = `const debug = (typeof process === 'object' && process.env && process.env.NODE_DEBUG && /\\bsemver\\b/i.test(process.env.NODE_DEBUG)) ? (...args) => console.error('SEMVER', ...args) : () => {}`;

describe("platformOf", () => {
  it("a Node statement closes on Node's base set and declares the capabilities it uses", () => {
    expect(platformOf(DEBUG)).toEqual({
      baseSet: { target: "node", version: 5 },
      effects: ["io", "process"],
    });
    expect(platformOf(`export function f() { return require("fs").readFileSync("x"); }`)).toEqual({
      baseSet: { target: "node", version: 5 },
      effects: ["io"],
    });
  });

  it("pure code closes on ECMAScript's and declares nothing; a nondeterministic result says so", () => {
    expect(platformOf("export function f(a: number) { return a + 1; }")).toEqual({
      baseSet: { target: "ecmascript", version: 2 },
      effects: [],
    });
    expect(
      platformOf("export function f(a: number) { return a + Math.random(); }").effects,
    ).toEqual(["nondeterministic"]);
  });

  it("code no one base set closes has none, and declares what it may do on any", () => {
    expect(platformOf("export function f() { return [window.x, process.y]; }")).toEqual({
      baseSet: null,
      effects: ["process"],
    });
  });

  it("source the lifter refuses has neither", () => {
    expect(platformOf("export function (")).toEqual({ baseSet: null, effects: [] });
  });
});

describe("specFromIntent with the source", () => {
  const card = {
    schemaVersion: 1 as const,
    behavior: "debug logger",
    inputs: [],
    outputs: [],
    preconditions: [],
    postconditions: [],
    notes: [],
    modelVersion: "static",
    promptVersion: "1",
    sourceHash: "0".repeat(64),
    extractedAt: "1970-01-01T00:00:00.000Z",
  };
  it("declares the graph's effects; without the source, none", () => {
    expect(specFromIntent(card, "a".repeat(64), DEBUG).effects).toEqual(["io", "process"]);
    expect(specFromIntent(card, "a".repeat(64)).effects).toEqual([]);
  });
});
