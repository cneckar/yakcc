// SPDX-License-Identifier: Apache-2.0
// `bootstrap --verify`'s marker says the sources were verified, so it is written only when verify
// passed (the steward, #1667 2026-12-23 03:40). The verify step is advisory (continue-on-error,
// DEC-VERIFY-CI-ADVISORY-001), so its job is green either way; before this, the marker was written
// after every run, cached by the sources' hash, and the next run skipped verify as "verified"
// although it had failed on every run since at least 12-05.
//
// The nightly keeps no marker at all: it shaves main twice from nothing and compares (ruling b).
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

test("bootstrap.yml writes the verified-marker only when verify passed", () => {
  const text = workflow("bootstrap.yml");
  assert.match(step(text, "Verify content-addressed manifest"), /\n\s+id: verify\n/);
  assert.match(step(text, "Write verified-marker"), /steps\.verify\.outcome == 'success'/);
  // The markers cached before this change were written after failures: never restored.
  assert.match(text, /key: bootstrap-verified-v2-/);
});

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
