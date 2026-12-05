// SPDX-License-Identifier: Apache-2.0
// B5 live self-test: every follow-up case's expected value is what the corpus library (or, for
// MD5, node:crypto) returns, so the cases follow the published semantics, as B14's do.
process.env.TZ = "UTC";

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { freshModule } from "../../B12-need-to-code/harness/sandbox.mjs";
import { tasks } from "../../B14-module-reuse/tasks.mjs";
import { followups } from "./followups.mjs";

const lib = (file, name) => {
  const m = freshModule(file, name);
  assert.ok(m, `${file} loads`);
  return m.binding;
};
const plain = (v) => JSON.parse(JSON.stringify(v));

const md5 = (s, enc) => createHash("md5").update(s, "utf8").digest(enc);
const maxS = lib("semver-7.8.0/ranges/max-satisfying.js", "maxSatisfying");
const minS = lib("semver-7.8.0/ranges/min-satisfying.js", "minSatisfying");
const norm = lib("validator-13.15.35/lib/normalizeEmail.js", "normalizeEmail");
const parseISO = lib("date-fns-4.1.0/parseISO.cjs", "parseISO");
const distinct = (xs) => xs.filter((x, i) => xs.indexOf(x) === i);
const times = (xs) => xs.map((s) => parseISO(s).getTime()).filter((t) => !Number.isNaN(t));

/** What each turn's `solve` should return, from the library. */
const oracles = {
  "best-compatible-version": [
    (v, r, includePrerelease = false) => maxS(v, r, { includePrerelease }),
    (v, r, includePrerelease = false) => minS(v, r, { includePrerelease }),
  ],
  "md5-hex": [
    (s, enc = "hex") => md5(s, enc),
    (s, enc = "hex", rounds = 1) => {
      let h = s;
      for (let i = 0; i < rounds; i++) h = md5(h, enc);
      return h;
    },
  ],
  "canonical-emails": [
    (es) => distinct(es.map((e) => norm(e, { gmail_remove_dots: false }))),
    (es) => distinct(es.map((e) => norm(e, { gmail_remove_dots: false }))).sort(),
  ],
  "sort-iso-timestamps": [
    (ss) => times(ss).sort((a, b) => a - b),
    (ss) => distinct(times(ss)).sort((a, b) => b - a),
  ],
};

describe("B5 live follow-ups", () => {
  for (const f of followups)
    it(`${f.task}: every turn's cases are the library's results`, () => {
      assert.ok(
        tasks.some((t) => t.id === f.task),
        "a B14 task",
      );
      f.turns.forEach((turn, i) => {
        for (const c of turn.cases)
          assert.deepEqual(plain(oracles[f.task][i](...c.args)), c.returns, JSON.stringify(c.args));
      });
    });
});
