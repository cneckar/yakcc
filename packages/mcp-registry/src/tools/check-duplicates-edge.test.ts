// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { loadFunction, probeArgs } from "../behavior.js";
import { edgeDifference, stringLiterals } from "./check-duplicates.js";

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

describe("edge inputs take the tokens either source compares against (#2793 dry run)", () => {
  // The dry run's db-migration-cli-2: a variable substituter acts only on "${", which no probe or
  // generated string holds; on every other string it returns its input, and so does a zero-padder
  // handed a string and an object (padStart of NaN). They agreed on all 200 stored tests.
  const SUBST = `function substituteVariables(sql, vars) {
    let out = ""; let i = 0;
    while (i < sql.length) {
      if (sql.startsWith("\${", i)) {
        const end = sql.indexOf("}", i);
        if (end === -1) throw new Error("unterminated");
        const name = sql.slice(i + 2, end);
        if (!(name in vars)) throw new Error("missing " + name);
        out += vars[name]; i = end + 1;
      } else { out += sql[i]; i++; }
    }
    return out;
  }`;
  const PAD = 'function pad(n, width) { return String(n).padStart(width, "0"); }';
  const subst = loadFunction(SUBST, "substituteVariables");
  const pad = loadFunction(PAD, "pad");
  // Inputs of the substituter's declared types (a string and a record), as the check runs it on.
  const probes = ["abc", "", "Hello World", "kitten", "a/b~c"].map((t) => [t, { a: "x", b: "" }]);

  it("reads the short string literals of a source", () => {
    expect(stringLiterals(SUBST)).toEqual(expect.arrayContaining(["${", "}", "unterminated"]));
    expect(stringLiterals(PAD)).toEqual(["0"]);
  });

  it("without the literals the two look the same; with them they differ", () => {
    expect(edgeDifference(subst, pad, probes)).toBeUndefined();
    const d = edgeDifference(subst, pad, probes, [
      ...stringLiterals(SUBST),
      ...stringLiterals(PAD),
    ]);
    expect(d).toBeDefined();
    expect(String(d?.args[0])).toContain("${");
  });
});
