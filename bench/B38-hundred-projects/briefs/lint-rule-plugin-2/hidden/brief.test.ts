import { test } from "node:test";
import assert from "node:assert/strict";
import {
  locate, formatMessage, matchGlob, resolveConfig, parseDirective,
  applySuppressions, applyBaseline, summarize,
} from "../src/index.ts";

const c = (value: string, line: number, endLine = line) => ({ value, line, endLine });
const d = (ruleId: string, line: number) => ({ ruleId, line });

test("locate", () => {
  assert.deepEqual(locate("ab\ncd", 4), { line: 2, column: 2 });
  assert.deepEqual(locate("a\r\nb", 2), { line: 1, column: 3 });
  assert.deepEqual(locate("a\rb\r\n", 5), { line: 3, column: 1 });
  assert.throws(() => locate("ab", 3), RangeError);
  assert.throws(() => locate("ab", -1), RangeError);
  assert.throws(() => locate("ab", 0.5), RangeError);
});

test("formatMessage", () => {
  assert.equal(formatMessage("Unexpected {{ kind }} '{{name}}'.", { kind: "var", name: "x" }), "Unexpected var 'x'.");
  assert.equal(formatMessage("{{count}} of {{ total }}", { count: 0 }), "0 of {{ total }}");
  assert.equal(formatMessage("{{a}} {b} {{toString}} {{a-b}}", { a: "{{c}}", c: "no" }), "{{c}} {b} {{toString}} {{a-b}}");
});

test("matchGlob", () => {
  assert.equal(matchGlob("src/**/*.ts", "src/a.ts"), true);
  assert.equal(matchGlob("src/*.ts", "src/lib/a.ts"), false);
  assert.equal(matchGlob("*.ts", "deep/er/.hidden.ts"), true);
  assert.equal(matchGlob("**/test/**", "test"), true);
  assert.equal(matchGlob("a?.{js}", "ab.{js}"), true);
  assert.deepEqual(
    [matchGlob("a.ts", "axts"), matchGlob("src/a**.ts", "src/a/b.ts"), matchGlob("A.ts", "a.ts"), matchGlob("a?c", "ac")],
    [false, false, false, false]);
});

test("resolveConfig", () => {
  assert.deepEqual(
    resolveConfig({ rules: { a: ["warn", 4] }, overrides: [{ files: ["*.test.ts"], rules: { a: 2 } }] }, "src/x.test.ts"),
    { a: { severity: "error", options: [4] } });
  assert.deepEqual(
    resolveConfig({ rules: { a: 1 }, overrides: [{ files: ["lib/**"], rules: { a: "off" } }] }, "src/x.ts"),
    { a: { severity: "warn", options: [] } });
  assert.deepEqual(
    resolveConfig({
      rules: { a: ["error", { x: 1 }, 2], b: ["warn", 1] },
      overrides: [
        { files: ["src/**"], rules: { a: ["warn", { y: 2 }], b: [0], n: "error" } },
        { files: ["src/**"], excludedFiles: ["*.ts"], rules: { n: "off" } },
      ],
    }, "src/x.ts"),
    { a: { severity: "warn", options: [{ y: 2 }] }, b: { severity: "off", options: [1] }, n: { severity: "error", options: [] } });
  assert.throws(() => resolveConfig({ overrides: [{ files: ["nope"], rules: { a: 3 as any } }] }, "x.ts"), TypeError);
  assert.throws(() => resolveConfig({ rules: { a: [] as any } }, "x.ts"), TypeError);
});

test("parseDirective", () => {
  assert.deepEqual(parseDirective(" lint-disable-next-line no-foo, team/bar -- legacy code "),
    { kind: "disable-next-line", rules: ["no-foo", "team/bar"], description: "legacy code" });
  assert.equal(parseDirective("lint-disabled"), null);
  assert.deepEqual(parseDirective("lint-enable b,,a , b"), { kind: "enable", rules: ["b", "a"], description: null });
  assert.deepEqual(parseDirective("lint-disable -- why -- so"), { kind: "disable", rules: [], description: "why -- so" });
  assert.deepEqual(parseDirective("lint-disable-line a--b --"), { kind: "disable-line", rules: ["a--b"], description: null });
});

test("applySuppressions", () => {
  assert.deepEqual(applySuppressions([d("a", 2), d("b", 2)], [c("lint-disable-next-line a", 1)]),
    { kept: [d("b", 2)], suppressed: [d("a", 2)], unused: [] });
  assert.deepEqual(applySuppressions([d("a", 5)], [c("lint-disable", 1), c("lint-enable a", 4)]),
    { kept: [d("a", 5)], suppressed: [], unused: [0] });
  assert.deepEqual(
    applySuppressions([d("b", 6), d("a", 3), d("a", 4), d("a", 8)],
      [c("lint-disable", 3), c("lint-enable a", 4), c("note", 5), c("lint-disable a", 8)]),
    { kept: [d("a", 4)], suppressed: [d("b", 6), d("a", 3), d("a", 8)], unused: [] });
  assert.deepEqual(
    applySuppressions([d("a", 9)], [c("lint-disable a", 1), c("lint-disable", 2), c("lint-enable", 9)]),
    { kept: [d("a", 9)], suppressed: [], unused: [0, 1] });
  assert.deepEqual(
    applySuppressions([d("a", 4)],
      [c("lint-disable", 1), c("lint-disable-next-line", 2, 3), c("lint-disable-line b", 4), c("lint-disable-line", 3, 4)]),
    { kept: [], suppressed: [d("a", 4)], unused: [2, 3] });
  assert.deepEqual(
    applySuppressions([d("a", 2)], [c("lint-disable-line", 2), c("lint-enable", 2)]),
    { kept: [], suppressed: [d("a", 2)], unused: [] });
});

test("applyBaseline", () => {
  assert.deepEqual(applyBaseline([d("a", 1), d("b", 2)], { a: 3 }),
    { reported: [d("b", 2)], hiddenCount: 1, stale: { a: 2 } });
  assert.deepEqual(applyBaseline([d("a", 1), d("a", 2)], { a: 1 }),
    { reported: [d("a", 1), d("a", 2)], hiddenCount: 0, stale: {} });
  assert.deepEqual(applyBaseline([d("a", 1)], { a: 1, z: 2, y: 0 }),
    { reported: [], hiddenCount: 1, stale: { z: 2 } });
  assert.throws(() => applyBaseline([], { a: -1 }), RangeError);
  assert.throws(() => applyBaseline([], { a: 1.5 }), RangeError);
});

test("summarize", () => {
  const w = { ruleId: "a", line: 2, column: 1, severity: "warn" as const, fixable: true };
  const e = { ruleId: "b", line: 1, column: 5, severity: "error" as const, fixable: false };
  assert.deepEqual(summarize([w, e]),
    { diagnostics: [e, w], errorCount: 1, warningCount: 1, fixableErrorCount: 0, fixableWarningCount: 1, exitCode: 1 });
  assert.deepEqual(summarize([w], { maxWarnings: 0, quiet: true }),
    { diagnostics: [], errorCount: 0, warningCount: 1, fixableErrorCount: 0, fixableWarningCount: 1, exitCode: 1 });
  const list = [{ ...w, column: 2, fixable: false }, w, { ...w, ruleId: "Z" }];
  assert.deepEqual(summarize(list).diagnostics, [list[2], list[1], list[0]]);
  assert.deepEqual([3, -1].map((maxWarnings) => summarize(list, { maxWarnings }).exitCode), [0, 0]);
});
