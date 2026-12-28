// The test of the test (the steward's ruling of 01:05 UTC 12-23 on #1667): the differential stage
// compares the emitted closure with the package's published function, so an emit that drops a
// member the module sets on the function fails it. fnv1a's `hash` passed 190 of 200 against its own
// source run standalone while the package returned another value (cneckar/yakcc#2460).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, "fixtures", "differential");
const declared = JSON.stringify({ params: [{ type: "string", optional: false, rest: false }] });
const run = (name, closure) => {
  const r = spawnSync(
    process.execPath,
    [
      join(here, "differential.mjs"),
      join(fixtures, "member-pkg", "index.js"),
      name,
      join(fixtures, closure),
      declared,
    ],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};

test("an emit that keeps the member the function reads agrees with the published function", () => {
  const r = run("hash", "keeps-member.mjs");
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.reference, "published");
});

test("an emit that drops a member the module sets on the function fails the stage", () => {
  const r = run("hash", "drops-member.mjs");
  assert.equal(r.ok, false);
  assert.equal(r.why, "computes otherwise");
  assert.match(r.counterexample, /"package":\{"value":2166136261\}/);
});

test("a name the package's file does not export is not loadable", () => {
  const r = run("unexported", "keeps-member.mjs");
  assert.equal(r.ok, false);
  assert.equal(r.loadable, false);
});

// An overloaded declaration (the steward's ruling of 20:40 UTC 12-23 on #1667): each overload's
// calls are drawn apart, and each value is of that overload's declared return type at run time.
const overloadedRun = (name, closure, returns) => {
  const r = spawnSync(
    process.execPath,
    [
      join(here, "differential.mjs"),
      join(fixtures, "overloaded-pkg", "index.js"),
      name,
      join(fixtures, closure),
      JSON.stringify({
        overloads: [
          [{ type: "string", optional: false, rest: false }],
          [{ type: "Uint8Array<ArrayBufferLike>", optional: false, rest: false }],
        ],
        overloadReturns: returns,
      }),
    ],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};

test("an overloaded function whose every value is of its overload's return type agrees", () => {
  const r = overloadedRun("convert", "overloaded-convert.mjs", [
    "string",
    "Uint8Array<ArrayBufferLike>",
  ]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.overloads.length, 2);
  for (const o of r.overloads) assert.ok(o.exercised >= 50, JSON.stringify(o));
});

test("an overload that returns a value not of its declared type fails, though both sides agree", () => {
  const r = overloadedRun("measure", "overloaded-measure.mjs", [
    "string",
    "Uint8Array<ArrayBufferLike>",
  ]);
  assert.equal(r.ok, false);
  assert.match(r.why, /^overload 1 of 2: returns a value not of its declared type string/);
});

test("an overload whose return type no run-time check decides is refused, not passed", () => {
  const r = overloadedRun("convert", "overloaded-convert.mjs", ["Shout", "Uint8Array"]);
  assert.equal(r.ok, false);
  assert.match(r.why, /^overload 1 of 2: its return type Shout has no run-time check/);
});

// The closure's own literals (the steward's rulings of 06:45 and 07:40 UTC 12-25 on #1667): a
// random string is never one of a function's case labels, so `serialize`'s `sameSite: "none"`
// was never drawn and its wrong answer was admitted. The literals the function compares an
// options field with are drawn for that field.
const literalRun = (closure) => {
  const r = spawnSync(
    process.execPath,
    [
      join(here, "differential.mjs"),
      join(fixtures, "literal-pkg", "index.js"),
      "serialize",
      join(fixtures, closure),
      JSON.stringify({
        params: [
          { type: "string", optional: false, rest: false },
          { type: '{ "sameSite"?: string | boolean }', optional: true, rest: false },
        ],
        returns: "string",
      }),
    ],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};

test("an emit wrong only on a case label the function switches on fails on that literal", () => {
  const r = literalRun("literal-wrong.mjs");
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.why, "computes otherwise (on the literals the function compares with)");
  assert.match(r.counterexample, /"sameSite":"none"/);
  // The typed run alone passed it: the literals are what find it.
  assert.ok(r.exercised >= 50, JSON.stringify(r));
});

test("an emit that agrees on its literals passes, and says how many it drew from", () => {
  const r = literalRun("literal-right.mjs");
  assert.equal(r.ok, true, JSON.stringify(r));
  // "strict", "lax" and "none" (the `typeof` test's "string" is a type's name, not a value).
  assert.equal(r.literals, 3);
});

// An error is known by its kind and its message (the steward's ruling of 19:45 UTC 12-28 on #1667):
// a function that returns errors naming its input exercises the property with each one, and an
// emit whose errors say something else does not agree with the package.
const errorRun = (name, closure) => {
  const r = spawnSync(
    process.execPath,
    [
      join(here, "differential.mjs"),
      join(fixtures, "error-pkg", "index.js"),
      name,
      join(fixtures, closure),
      declared,
    ],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};

test("a function that returns errors with different messages is exercised by them", () => {
  const r = errorRun("invalid", "error-right.mjs");
  assert.equal(r.ok, true, JSON.stringify(r));
  // Every error was one answer before: `{}`, and 0 calls exercised it.
  assert.ok(r.exercised >= 50, JSON.stringify(r));
});

test("an emit that throws an error of the same kind with another message fails", () => {
  assert.equal(errorRun("evenLength", "error-right.mjs").ok, true);
  const r = errorRun("evenLength", "error-wrong.mjs");
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.match(JSON.stringify(r.counterexample), /odd length: \d+/);
});

test("an emit that returns the package's own error class with another message fails", () => {
  assert.equal(errorRun("parseFailure", "error-right.mjs").ok, true);
  const r = errorRun("parseFailure", "error-wrong.mjs");
  assert.equal(r.ok, false, JSON.stringify(r));
});

test("an error the engine raises agrees with one it raises for the same call written another way", () => {
  // `input.missing()` throws "input.missing is not a function"; `m.call(input)` throws "Cannot read
  // properties of undefined (reading 'call')". Both quote the code, not the function.
  const r = errorRun("callMissing", "error-right.mjs");
  assert.equal(r.ok, true, JSON.stringify(r));
  // A message the function wrote is compared as written, even on an error of the engine's kind.
  assert.equal(errorRun("callMissing", "error-wrong.mjs").ok, false);
});
