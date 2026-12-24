// SPDX-License-Identifier: Apache-2.0
/**
 * The machine-dependence check's fixture (#2346, steward 12-24 19:40): a module whose answer depends
 * on the machine it runs on is never answered "reuse" on the strength of examples run on ours. One
 * fixture for the time zone (date-fns formatISO's logic on B18 iso-utc-string's examples) and one for
 * the locale. scripts/pr-tests.mjs selects this file whenever the lookup's decision code changes.
 */
import { describe, expect, it } from "vitest";
import { loadFunction } from "../behavior.js";
import { type ExampleRun, decideByExamples, machineReads, runWithAdapters } from "./modules.js";

const decide = (id: string, r: ExampleRun) => decideByExamples([id], new Map([[id, r]]), 3);

describe("machine-dependence check (#2346)", () => {
  it("never decides formatISO for B18 iso-utc-string: its output depends on the time zone", () => {
    // B18 iso-utc-string's recorded lookup examples.
    const examples = [
      { args: [1709200800000], returns: "2024-02-29T10:00:00Z" },
      { args: [0], returns: "1970-01-01T00:00:00Z" },
      { args: [1709200800123], returns: "2024-02-29T10:00:00Z" },
    ];
    // date-fns formatISO's logic: local getters; "Z" only when the local offset is zero.
    const formatISO = loadFunction(
      `function formatISO(ms) {
        const d = new Date(ms), p = (n) => String(n).padStart(2, "0"), o = d.getTimezoneOffset();
        const z = o === 0 ? "Z" : (o > 0 ? "-" : "+") + p(Math.floor(Math.abs(o) / 60)) + ":" + p(Math.abs(o) % 60);
        return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" + p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds()) + z;
      }`,
      "formatISO",
    );
    const r = runWithAdapters(formatISO, examples);
    expect(r).toMatchObject({ executable: true, passed: 3, total: 3 });
    expect(decide("date-fns#formatISO", r)).toMatchObject({
      decision: "unverified",
      why: expect.stringMatching(
        /^date-fns#formatISO reproduces every example on this machine, but its results depend on the machine's time zone/,
      ),
    });
    // A UTC formatter is decided.
    const utc = loadFunction(
      "function f(ms) { return new Date(ms).toISOString().replace(/\\.\\d{3}Z$/, 'Z'); }",
      "f",
    );
    expect(decide("utc", runWithAdapters(utc, examples))).toMatchObject({ decision: "reuse" });
  });

  it("never decides a module whose output depends on the default locale", () => {
    const examples = [
      { args: [1234.5], returns: "1,234.5" },
      { args: [1000000], returns: "1,000,000" },
      { args: [7], returns: "7" },
    ];
    const byLocale = loadFunction("function fmt(n) { return n.toLocaleString(); }", "fmt");
    const r = runWithAdapters(byLocale, examples);
    expect(r).toMatchObject({ executable: true, passed: 3, total: 3 });
    expect(decide("fmt", r)).toMatchObject({
      decision: "unverified",
      why: expect.stringMatching(/depend on the machine's locale: with tr-TR/),
    });
    // The sandbox's defaults are restored after the locale run.
    expect(runWithAdapters(byLocale, examples)).toMatchObject({ passed: 3, total: 3 });
    // One that names its locale is decided.
    const fixed = loadFunction("function f(n) { return n.toLocaleString('en-US'); }", "f");
    expect(decide("f", runWithAdapters(fixed, examples))).toMatchObject({ decision: "reuse" });
    // toLocaleUpperCase: "i" is "İ" in Turkish.
    const up = loadFunction("function up(s) { return s.toLocaleUpperCase(); }", "up");
    expect(
      runWithAdapters(up, [
        { args: ["istanbul"], returns: "ISTANBUL" },
        { args: ["ok"], returns: "OK" },
      ]),
    ).toMatchObject({ zone: expect.stringMatching(/locale/) });
  });

  it("names what a candidate's code reads of the machine, in a reuse's caveat", () => {
    expect(machineReads("function f() { return Date.now(); }")).toEqual(["the clock"]);
    expect(machineReads("function f() { return Math.random() < 0.5; }")).toEqual(["randomness"]);
    expect(machineReads("function f(d) { return d.getHours(); }")).toEqual(["local time"]);
    expect(machineReads("function f(a, b) { return a.localeCompare(b); }")).toEqual(["the locale"]);
    expect(machineReads("function f() { return process.env.HOME; }")).toEqual(["the environment"]);
    expect(machineReads("function f(d) { return new Date(d).toISOString(); }")).toEqual([]);
    expect(
      decide("cmp", { executable: true, passed: 3, total: 3, reads: ["the locale"] }),
    ).toMatchObject({
      decision: "reuse",
      caveat: expect.stringMatching(/its code reads the locale/),
    });
  });
});
