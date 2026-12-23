// SPDX-License-Identifier: Apache-2.0
// `bootstrap --verify`'s marker says the sources were verified, so it is written only when verify
// passed (the steward, #1667 2026-12-23 03:40). The verify step is advisory (continue-on-error,
// DEC-VERIFY-CI-ADVISORY-001), so its job is green either way; before this, the marker was written
// after every run, cached by the sources' hash, and the next run skipped verify as "verified"
// although it had failed on every run since at least 12-05.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");

for (const workflow of ["bootstrap.yml", "nightly.yml"]) {
  test(`${workflow} writes the verified-marker only when verify passed`, () => {
    const text = readFileSync(join(repo, ".github", "workflows", workflow), "utf8");
    const step = (name) => {
      const at = text.indexOf(`- name: ${name}`);
      assert.notEqual(at, -1, `no step "${name}"`);
      const next = text.indexOf("\n      - ", at + 1);
      return text.slice(at, next === -1 ? undefined : next);
    };
    assert.match(step("Verify content-addressed manifest"), /\n\s+id: verify\n/);
    assert.match(step("Write verified-marker"), /steps\.verify\.outcome == 'success'/);
    // The markers cached before this change were written after failures: never restored.
    assert.match(text, /key: bootstrap-verified-v2-/);
  });
}
