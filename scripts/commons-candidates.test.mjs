// SPDX-License-Identifier: Apache-2.0
// The licence test of DEC-COMMONS-BREADTH-001 (#2130), as scripts/commons-candidates.mjs applies it.
// Run: node --test scripts/commons-candidates.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { CATEGORIES, licenceAllowed } from "./commons-candidates.mjs";

test("an allowed licence, and an SPDX expression the user may take under one", () => {
  for (const e of ["MIT", "ISC", "0BSD", "(MIT OR CC0-1.0)", "(BSD-2-Clause AND MIT)"])
    assert.equal(licenceAllowed(e), true, e);
});

test("a licence outside the set, a conjunction with one, and a string that is not SPDX", () => {
  for (const e of [
    "BlueOak-1.0.0",
    "GPL-3.0",
    "(BSD-3-Clause AND GPL-2.0)",
    "MIT/X11",
    "",
    undefined,
  ])
    assert.equal(licenceAllowed(e), false, String(e));
});

test("each keyword belongs to one category", () => {
  const keywords = CATEGORIES.flatMap(([, k]) => k);
  assert.equal(new Set(keywords).size, keywords.length);
});
