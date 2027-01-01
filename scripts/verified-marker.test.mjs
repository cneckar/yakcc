// SPDX-License-Identifier: Apache-2.0
// The nightly keeps no verified-marker and no cache: it shaves main twice from nothing and
// compares (ruling b, #1667 12-23). `bootstrap.yml`, which kept a marker cached by the sources'
// hash and ran verify advisory, read green while verify failed: from 12-05 to 12-23, and again on
// 01-01 (run 53090232401). It was removed (DEC-VERIFY-CI-GATE-001, revised 2027-01-01), and its
// test here with it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const workflow = (name) => readFileSync(join(repo, ".github", "workflows", name), "utf8");
const step = (text, name) => {
  const at = text.indexOf(`- name: ${name}`);
  assert.notEqual(at, -1, `no step "${name}"`);
  const next = text.indexOf("\n      - ", at + 1);
  return text.slice(at, next === -1 ? undefined : next);
};

test("the nightly shaves main twice with no cache and compares the two", () => {
  const whole = workflow("nightly.yml");
  // The two bootstrap jobs: from the first to the job after the second.
  const from = whole.indexOf("\n  bootstrap-shave:\n");
  const to = whole.indexOf("\n  # duc-tests");
  assert.ok(from !== -1 && to > from, "the bootstrap jobs come before duc-tests");
  const text = whole.slice(from, to);
  assert.doesNotMatch(text, /verified-marker|actions\/cache|cache: pnpm/);
  assert.match(text, /copy: \[1, 2\]/);
  assert.match(text, /--manifest shave\/manifest\.json/);
  assert.match(
    text,
    /node scripts\/bootstrap-twins\.mjs shaves\/bootstrap-shave-1\/manifest\.json\s*\\\s*shaves\/bootstrap-shave-2\/manifest\.json/,
  );
  assert.match(whole, /needs: \[[^\]]*bootstrap-shave, bootstrap-verify\]/);
});
