// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  against,
  claimNight,
  claimOf,
  compareShaves,
  mergeManifest,
  readWindow,
  serialize,
  sinceLastNight,
} from "./bootstrap-twins.mjs";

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

test("rule 2, night to night: a root whose source text is still shaved under another root, split by what moved", () => {
  const x = (root, src, spec, parent) => ({
    blockMerkleRoot: root,
    specHash: spec,
    implSourceHash: src,
    parentBlockRoot: parent,
  });
  const previous = serialize([
    x("a1", "edited", "s", null),
    x("b1", "kept", "s", null),
    x("c1", "contract", "s1", null),
    x("d1", "parent", "s", "p1"),
    x("e1", "graph", "s", "p"),
  ]);
  const tonight = serialize([
    x("a2", "edited-now", "s", null),
    x("b1", "kept", "s", null),
    x("c2", "contract", "s2", null),
    x("d2", "parent", "s", "p2"),
    x("e2", "graph", "s", "p"),
    x("f2", "new", "s", null),
  ]);
  const n = sinceLastNight(previous, tonight);
  assert.deepEqual(
    [n.vanished, n.edited, n.sameText, n.contract, n.parent, n.graph],
    [4, 1, 3, 1, 1, 1],
  );
  assert.deepEqual(n.roots, [
    { root: "c1", kind: "contract" },
    { root: "d1", kind: "parent" },
    { root: "e1", kind: "graph" },
  ]);
});

test("the command reports rule 2 with --previous and still exits 0 (advisory)", () => {
  const dir = mkdtempSync(join(tmpdir(), "twins-prev-"));
  const x = (root, src, spec) => ({ blockMerkleRoot: root, specHash: spec, implSourceHash: src });
  const shave = serialize([x("b2", "t", "s2")]);
  for (const [n, t] of [
    ["1", shave],
    ["2", shave],
  ])
    writeFileSync(join(dir, `s${n}.json`), t);
  writeFileSync(join(dir, "c.json"), serialize([x("b1", "t", "s1")]));
  writeFileSync(join(dir, "p.json"), serialize([x("b1", "t", "s1")]));
  const r = spawnSync(
    process.execPath,
    [
      script,
      join(dir, "s1.json"),
      join(dir, "s2.json"),
      join(dir, "c.json"),
      "--previous",
      join(dir, "p.json"),
    ],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
  assert.match(
    r.stdout,
    /1 roots vanished; 0 with their source text edited.*, 1 with the same source text under a new identity \(1 a new contract/,
  );
});

test("a claim is pre-pr-check's line of its own: changes with its kind, or does not change", () => {
  assert.equal(claimOf("Part of #1667\n\nShave output changes: module records\n"), "changes");
  assert.equal(claimOf("x\r\n  shave output changes (contract)\r\n"), "changes");
  assert.equal(claimOf("Shave output does not change"), "does not change");
  // Said inside a sentence, or with no kind, it is not a claim.
  assert.equal(claimOf("This says Shave output changes: nothing"), undefined);
  assert.equal(claimOf("Shave output changes"), undefined);
  assert.equal(claimOf(null), undefined);
});

test("rule 2's claim is the whole window's: one pull request that says the shave output changes", () => {
  const window = [
    { number: 2752, body: "Shave output does not change" },
    { number: 2761, body: "Tests: none" },
    { number: 2734, body: "Part of #1667\nShave output changes: module records" },
    { number: 2694, body: "Shave output changes: module statements" },
  ];
  assert.deepEqual(claimNight(402, window), { claimed: true, by: [2694, 2734] });
  // Some root kept its text under a new identity and no pull request says so: unclaimed.
  assert.deepEqual(claimNight(3, window.slice(0, 2)), { claimed: false, by: [] });
  assert.deepEqual(claimNight(3, []), { claimed: false, by: [] });
  // Nothing to claim is claimed, whatever the window says.
  assert.equal(claimNight(0, []).claimed, true);
});

test("the window is read once per pull request, and an entry with no number is refused", () => {
  const text = '{"number":2,"body":"a"}\n{"number":1,"body":null}\n\n{"number":2,"body":"a"}\n';
  assert.deepEqual(readWindow(text), [
    { number: 2, body: "a" },
    { number: 1, body: "" },
  ]);
  assert.throws(() => readWindow('{"body":"x"}\n'), /no number/);
});

test("the command, enforced: exit 3 on an unclaimed night or an unread window, 0 when claimed", () => {
  const dir = mkdtempSync(join(tmpdir(), "twins-claim-"));
  const x = (root, src, spec) => ({ blockMerkleRoot: root, specHash: spec, implSourceHash: src });
  const shave = serialize([x("b2", "t", "s2")]);
  writeFileSync(join(dir, "s1.json"), shave);
  writeFileSync(join(dir, "s2.json"), shave);
  writeFileSync(join(dir, "c.json"), serialize([x("b1", "t", "s1")]));
  writeFileSync(join(dir, "p.json"), serialize([x("b1", "t", "s1")]));
  writeFileSync(join(dir, "none.jsonl"), '{"number":7,"body":"Shave output does not change"}\n');
  writeFileSync(join(dir, "yes.jsonl"), '{"number":8,"body":"Shave output changes: graph"}\n');
  writeFileSync(join(dir, "bad.jsonl"), "not json\n");
  const run = (...more) =>
    spawnSync(
      process.execPath,
      [script, ...["s1", "s2", "c"].map((f) => join(dir, `${f}.json`)), ...more],
      { encoding: "utf8" },
    );
  const prev = ["--previous", join(dir, "p.json")];
  const claimed = run(...prev, "--window-prs", join(dir, "yes.jsonl"), "--enforce");
  assert.equal(claimed.status, 0, claimed.stderr);
  assert.match(claimed.stdout, /rule 2, enforced/);
  assert.match(claimed.stdout, /Claimed, by the whole window \(1 pull requests.*#8 says/);
  const unclaimed = run(...prev, "--window-prs", join(dir, "none.jsonl"), "--enforce");
  assert.equal(unclaimed.status, 3);
  assert.match(unclaimed.stdout, /\*\*Unclaimed:\*\* none of the 1 pull requests/);
  // Advisory, the same night is reported and exits 0.
  const advisory = run(...prev, "--window-prs", join(dir, "none.jsonl"));
  assert.equal(advisory.status, 0);
  assert.match(advisory.stdout, /rule 2, advisory.*\n\*\*Unclaimed/);
  // A window that cannot be read, or none given, is not a claim.
  assert.equal(run(...prev, "--window-prs", join(dir, "bad.jsonl"), "--enforce").status, 3);
  assert.equal(run(...prev, "--enforce").status, 3);
  // No previous night's shave: rule 2 cannot be asked, and enforced that fails.
  const first = run("--enforce");
  assert.equal(first.status, 3);
  assert.match(first.stdout, /No previous night's shave/);
});
