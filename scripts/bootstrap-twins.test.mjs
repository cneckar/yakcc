// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { against, compareShaves, mergeManifest, serialize } from "./bootstrap-twins.mjs";

const script = join(dirname(fileURLToPath(import.meta.url)), "bootstrap-twins.mjs");
const e = (root, tag = "") => ({ blockMerkleRoot: root, specHash: `s${root}${tag}` });

test("two shaves agree only when their bytes are the same", () => {
  const a = serialize([e("aa"), e("bb")]);
  assert.deepEqual(compareShaves(a, a), { agree: true, onlyA: [], onlyB: [] });
  const b = serialize([e("bb"), e("cc")]);
  assert.deepEqual(compareShaves(a, b), { agree: false, onlyA: ["aa"], onlyB: ["cc"] });
  // The same roots in other bytes are still a disagreement: the shave is not deterministic.
  const c = serialize([e("aa", "x"), e("bb")]);
  assert.equal(compareShaves(a, c).agree, false);
});

test("the merge is bootstrap's: union by root, the shaved entry wins, sorted ascending", () => {
  const merged = mergeManifest([e("cc"), e("aa", "old")], [e("aa", "new"), e("bb")]);
  assert.deepEqual(merged, [e("aa", "new"), e("bb"), e("cc")]);
});

test("verify's question is asked of the shave, and the merge is proposed only when it changes something", () => {
  const committed = serialize([e("aa"), e("zz")]);
  const v = against(committed, serialize([e("aa"), e("bb")]));
  assert.deepEqual([v.missing, v.archived, v.changed], [1, 1, true]);
  assert.equal(v.merged, serialize([e("aa"), e("bb"), e("zz")]));
  const same = against(committed, serialize([e("aa")]));
  assert.deepEqual([same.missing, same.changed], [0, false]);
});

test("the command: exit 2 when the shaves disagree; exit 0 and the merge written when they agree", () => {
  const dir = mkdtempSync(join(tmpdir(), "twins-"));
  const f = (name, entries) => {
    writeFileSync(join(dir, name), serialize(entries));
    return join(dir, name);
  };
  const committed = f("committed.json", [e("aa")]);
  const one = f("one.json", [e("aa"), e("bb")]);
  const other = f("other.json", [e("aa")]);
  const run = (...args) =>
    spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8",
      env: { ...process.env, GITHUB_OUTPUT: join(dir, "out") },
    });
  const bad = run(one, other, committed);
  assert.equal(bad.status, 2);
  assert.match(bad.stdout, /disagree/);
  const out = join(dir, "merged.json");
  const good = run(one, one, committed, "--write", out);
  assert.equal(good.status, 0);
  assert.equal(readFileSync(out, "utf8"), serialize([e("aa"), e("bb")]));
  assert.match(
    readFileSync(join(dir, "out"), "utf8"),
    /agree=true\nmissing=1\narchived=0\nchanged=true\n/,
  );
  const none = join(dir, "none.json");
  run(other, other, committed, "--write", none);
  assert.equal(existsSync(none), false);
});
