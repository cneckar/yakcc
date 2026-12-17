// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  REQUEST_TAIL,
  armOrder,
  claudeArgs,
  keptOf,
  requestText,
  typeCheckCommand,
} from "../harness/session.mjs";

test("the request is the title, the description as written, then the tail", () => {
  assert.equal(
    requestText({ title: "fix: a thing ", body: "Why:\n- [ ] box\n" }),
    `fix: a thing\n\nWhy:\n- [ ] box\n\n${REQUEST_TAIL}`,
  );
  assert.equal(requestText({ title: "t", body: null }), `t\n\n${REQUEST_TAIL}`);
});

test("the arm order is a repeatable draw, one per task", () => {
  const keys = ["a#1", "a#2", "b#3", "b#4", "c#5", "c#6", "d#7", "d#8"];
  const one = armOrder(keys, 2089);
  assert.deepEqual(one, armOrder(keys, 2089));
  for (const k of keys) assert.deepEqual([...one[k]].sort(), ["plain", "yakcc"]);
  assert.ok(Object.values(one).some((o) => o[0] === "plain"));
  assert.ok(Object.values(one).some((o) => o[0] === "yakcc"));
});

test("kept counts a fetched module still in the tree and called", () => {
  const k = keptOf([
    {
      events: [
        { kind: "search", decision: "reuse" },
        { kind: "fetch", ok: true },
        { kind: "fetch", ok: false },
        { kind: "none", reason: "too-large" },
        { kind: "kept", verdict: "unchanged", called: true },
        { kind: "kept", verdict: "changed", called: false },
        { kind: "kept", verdict: "gone", called: false },
      ],
    },
  ]);
  assert.equal(k.fetched, 1);
  assert.equal(k.settled, 3);
  assert.equal(k.kept, 1);
  assert.equal(k.searches, 1);
  assert.deepEqual(k.noneReasons, ["too-large"]);
});

test("the type check is a script the project names, else tsc with a tsconfig, else none", () => {
  assert.deepEqual(typeCheckCommand({ scripts: { "type-check": "tsc" } }, true), {
    script: "type-check",
  });
  assert.deepEqual(typeCheckCommand({ scripts: {} }, true), { bin: ["tsc", "--noEmit"] });
  assert.equal(typeCheckCommand({}, false), null);
});

test("both arms may run commands; the turn budget is passed", () => {
  const a = claudeArgs({ prompt: "p", model: "m", mcpConfig: "c.json", maxTurns: 7 });
  assert.ok(a.includes("Bash"));
  assert.equal(a[a.indexOf("--max-turns") + 1], "7");
  assert.ok(!a.includes("--no-session-persistence"));
});

test("a pull request's tests count as run only when the output names them", async () => {
  const { testsRun } = await import("../harness/session.mjs");
  const files = ["packages/a/src/x.test.ts", "packages/b/src/x.test.ts", "packages/c/y.spec.ts"];
  assert.deepEqual(testsRun(files, " ✓ src/x.test.ts (3 tests)"), files.slice(0, 2));
  assert.deepEqual(testsRun(files, "\u001b[32m ✓ y.spec.ts\u001b[39m"), [files[2]]);
  assert.deepEqual(testsRun(files, " ✓ .github/scripts/z.test.ts"), []);
});

test("a change is any file the session wrote, tracked or new, and not what setup wrote (#2089)", async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { spawnSync } = await import("node:child_process");
  const { treeState, changedPaths } = await import("../harness/session.mjs");
  const dir = mkdtempSync(join(tmpdir(), "b3v2-tree-"));
  const git = (...a) => spawnSync("git", ["-C", dir, ...a], { encoding: "utf8" });
  try {
    git("init", "-q");
    writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");
    git("add", ".");
    git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "parent");
    // Setup wrote these before the session (as `yakcc init` writes CLAUDE.md).
    writeFileSync(join(dir, "CLAUDE.md"), "setup\n");
    const before = treeState(dir);
    assert.deepEqual(changedPaths(before, treeState(dir)), []);
    // The session adds a new file only: `git diff --stat` shows nothing, the change is counted.
    writeFileSync(join(dir, "b.ts"), "export const b = 2;\n");
    assert.deepEqual(changedPaths(before, treeState(dir)), ["b.ts"]);
    // And edits a tracked file.
    writeFileSync(join(dir, "a.ts"), "export const a = 3;\n");
    assert.deepEqual(changedPaths(before, treeState(dir)), ["a.ts", "b.ts"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
