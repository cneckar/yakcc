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
