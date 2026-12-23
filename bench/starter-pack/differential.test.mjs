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
