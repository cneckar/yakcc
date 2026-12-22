// SPDX-License-Identifier: Apache-2.0
// The Node that CI's test jobs run is the vendored Node's version (#1667, 2026-12-22). Tests such as
// packages/duc/src/raise-cpp-node-constants.test.ts raise constants from packages/duc/vendor/node
// and compare them with the running Node's; a floating `node-version: 22` picked up 22.24.0, whose
// zlib differs, and they would fail for no change of ours. .github/node-version is the one pin:
// re-vendoring Node moves it in the same change, and this test fails when the two disagree.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(repo, p), "utf8");

test(".github/node-version is the vendored Node's version", () => {
  const header = read("packages/duc/vendor/node/src/node_version.h");
  const part = (name) => new RegExp(`#define NODE_${name}_VERSION (\\d+)`).exec(header)?.[1];
  const vendored = `${part("MAJOR")}.${part("MINOR")}.${part("PATCH")}`;
  assert.equal(read(".github/node-version").trim(), vendored);
});

test("the nightly and pull-request CI take Node from the pin, not a floating major", () => {
  for (const wf of [".github/workflows/nightly.yml", ".github/workflows/pr-ci.yml"]) {
    const s = read(wf);
    assert.doesNotMatch(s, /node-version:\s*\d/, `${wf} names a Node version of its own`);
    assert.match(s, /node-version-file: \.github\/node-version/, `${wf} does not read the pin`);
  }
});
