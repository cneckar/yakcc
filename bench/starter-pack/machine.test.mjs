// The machine stage (the steward's ruling of 22:15 UTC 12-24 on cneckar/yakcc#2348): the
// differential's calls rerun under other time zones and locales, call by call against the base run.
// An atom that agrees with its package under one machine but reads the time zone, the locale or the
// clock is refused; one that reads none of them passes.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { machineCheck } from "./machine.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, "fixtures", "machine");
const check = (name, type = "number") =>
  machineCheck((env) => {
    const r = spawnSync(
      process.execPath,
      [
        join(here, "differential.mjs"),
        join(fixtures, "machine-pkg", "index.js"),
        name,
        join(fixtures, "closure.mjs"),
        JSON.stringify({ params: [{ type, optional: false, rest: false }] }),
      ],
      { encoding: "utf8", env: { ...process.env, ...env, YAKCC_DIFFERENTIAL_LOG: "1" } },
    );
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout.trim().split("\n").at(-1));
  });

test("an atom that reads no part of the machine gives the same calls under every setup", () => {
  const r = check("double");
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.calls, 200);
});

test("an atom that reads the local time zone is refused", () => {
  const r = check("hourOf");
  assert.equal(r.ok, false);
  assert.equal(r.setup, "America/St_Johns, en-US");
  assert.match(r.why, /^call \d+, .* gives \d+ under America\/St_Johns, en-US and \d+ under UTC/);
});

test("an atom that reads the default locale is refused", () => {
  const r = check("grouped");
  assert.equal(r.ok, false);
  assert.equal(r.setup, "UTC, tr-TR");
  assert.match(r.why, /gives "[\d.-]+.* under UTC, tr-TR and "[\d,-]+.* under UTC, en-US$/);
});

// Node's own build maps case by the root locale whatever LC_ALL says ("i".toLocaleUpperCase()
// is "I" under tr-TR), so the reruns cannot see this read: the static mark (ambient.mjs) refuses it.
test("a read of the default locale that this Node does not act on passes the reruns", () => {
  assert.equal(check("upper", "string").ok, true);
});

test("an atom that reads the clock is refused", () => {
  const r = check("stamped");
  assert.equal(r.ok, false);
});

test("without YAKCC_DIFFERENTIAL_LOG the differential logs nothing", () => {
  const r = spawnSync(
    process.execPath,
    [
      join(here, "differential.mjs"),
      join(fixtures, "machine-pkg", "index.js"),
      "double",
      join(fixtures, "closure.mjs"),
      JSON.stringify({ params: [{ type: "number", optional: false, rest: false }] }),
    ],
    { encoding: "utf8" },
  );
  const out = JSON.parse(r.stdout.trim().split("\n").at(-1));
  assert.equal(out.ok, true, r.stdout);
  assert.equal(out.log, undefined);
});
