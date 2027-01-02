import { test } from "node:test";
import assert from "node:assert/strict";
import { lobbyCommand, viewFor, checkAction, chargeTurn, diffState, applyPatch, catchUp } from "../src/index.ts";

const s = (playerId: string, ready = false) => ({ playerId, ready });
const L = (seats: any[], hostId: string | null, started = false) => ({ seats, hostId, started });
const cmd = (l: any, type: string, playerId: string, extra = {}) =>
  lobbyCommand(l, { type, playerId, ...extra } as any);
const err = (error: string) => ({ ok: false, error });

test("lobby join", () => {
  assert.deepEqual(cmd(L([null, null], null), "join", "a"), { ok: true, lobby: L([s("a"), null], "a") });
  assert.deepEqual(cmd(L([null, s("b")], "b"), "join", "a"), { ok: true, lobby: L([s("a"), s("b")], "b") });
  assert.deepEqual(cmd(L([s("a"), s("b")], "a"), "join", "a"), err("ALREADY_SEATED"));
  assert.deepEqual(cmd(L([s("a"), s("b")], "a"), "join", "c"), err("FULL"));
  assert.deepEqual(cmd(L([s("a"), s("b")], "a", true), "join", "a"), err("ALREADY_STARTED"));
});

test("lobby leave and ready", () => {
  const l = L([s("a"), s("b"), s("c"), null], "b");
  assert.deepEqual(cmd(l, "leave", "b"), { ok: true, lobby: L([s("a"), null, s("c"), null], "c") });
  assert.deepEqual(l, L([s("a"), s("b"), s("c"), null], "b"));
  assert.deepEqual(cmd(L([s("a"), null, s("c")], "c"), "leave", "c"), { ok: true, lobby: L([s("a"), null, null], "a") });
  assert.deepEqual(cmd(L([s("a"), null], "a"), "leave", "a"), { ok: true, lobby: L([null, null], null) });
  assert.deepEqual(cmd(l, "leave", "z"), err("NOT_SEATED"));
  assert.deepEqual(cmd(l, "ready", "z", { ready: true }), err("NOT_SEATED"));
  assert.deepEqual(cmd(L([s("a", true), null], "a"), "ready", "a", { ready: true }), {
    ok: true,
    lobby: L([s("a", true), null], "a"),
  });
});

test("lobby start", () => {
  assert.deepEqual(cmd(L([s("a"), null], "a"), "start", "z"), err("NOT_SEATED"));
  assert.deepEqual(cmd(L([s("a"), s("b")], "a"), "start", "b"), err("NOT_HOST"));
  assert.deepEqual(cmd(L([s("a"), null], "a"), "start", "a"), err("NOT_ENOUGH_PLAYERS"));
  assert.deepEqual(cmd(L([s("a"), s("b")], "a"), "start", "a"), err("NOT_READY"));
  assert.deepEqual(cmd(L([s("a"), s("b", true), null], "a"), "start", "a"), {
    ok: true,
    lobby: L([s("a"), s("b", true), null], "a", true),
  });
});

test("viewFor", () => {
  const st = {
    version: 3,
    players: [{ id: "a", hand: ["2H"] }, { id: "b", hand: ["KS", "4D"] }],
    deck: ["9C"],
    discard: ["5H", "7H"],
    turn: "b",
  };
  const v: any = viewFor(st, "b");
  assert.deepEqual(v, {
    version: 3,
    you: "b",
    players: [{ id: "a", handCount: 1, hand: null }, { id: "b", handCount: 2, hand: ["KS", "4D"] }],
    deckCount: 1,
    discardTop: "7H",
    discardCount: 2,
    turn: "b",
  });
  assert.notEqual(v.players[1].hand, st.players[1].hand);
  const spec: any = viewFor({ ...st, discard: [] }, "zed");
  assert.deepEqual([spec.you, spec.discardTop], [null, null]);
  assert.deepEqual((viewFor(st, null) as any).players.map((p: any) => p.hand), [null, null]);
});

test("checkAction", () => {
  const ses = () => ({ version: 5, turn: "a", lastSeq: { a: 2, b: 0 } });
  const run = (playerId: string, seq: number, baseVersion: number) =>
    checkAction(ses(), { playerId, seq, baseVersion });
  const input = ses();
  assert.deepEqual(checkAction(input, { playerId: "a", seq: 3, baseVersion: 5 }), {
    status: "accept",
    session: { version: 6, turn: "a", lastSeq: { a: 3, b: 0 } },
  });
  assert.deepEqual(input, ses());
  assert.deepEqual(
    [run("toString", 1, 5), run("a", 2, 1), run("a", 4, 1), run("b", 1, 6), run("b", 1, 5)],
    [
      { status: "reject", reason: "UNKNOWN_PLAYER", session: ses() },
      { status: "duplicate", session: ses() },
      { status: "reject", reason: "GAP", session: ses() },
      { status: "reject", reason: "STALE", session: ses() },
      { status: "reject", reason: "NOT_YOUR_TURN", session: ses() },
    ],
  );
});

test("chargeTurn", () => {
  const c = { baseMs: 1000, bankMs: 5000 };
  assert.deepEqual(
    [50, 2100, 6100, 6101].map((now) => chargeTurn(c, 100, now)),
    [
      { expired: false, bankMs: 5000, deadline: 6100 },
      { expired: false, bankMs: 4000, deadline: 6100 },
      { expired: false, bankMs: 0, deadline: 6100 },
      { expired: true, bankMs: 0, deadline: 6100 },
    ],
  );
});

test("diffState", () => {
  assert.deepEqual(diffState({ z: 1, b: { d: 3, c: 2 }, a: 1 }, { e: { f: 1 }, b: { c: 4 }, a: 1 }), [
    { op: "set", path: ["b", "c"], value: 4 },
    { op: "remove", path: ["b", "d"] },
    { op: "set", path: ["e"], value: { f: 1 } },
    { op: "remove", path: ["z"] },
  ]);
  assert.deepEqual(diffState({ h: [{ x: 1, y: 2 }], n: null }, { n: null, h: [{ y: 2, x: 1 }] }), []);
  assert.deepEqual(diffState({ h: [1, 2], o: {} }, { h: [2, 1], o: null }), [
    { op: "set", path: ["h"], value: [2, 1] },
    { op: "set", path: ["o"], value: null },
  ]);
});

test("applyPatch", () => {
  const st = { a: { b: 1 }, k: 2 };
  assert.deepEqual(
    applyPatch(st, [{ op: "set", path: ["a", "c"], value: 2 }, { op: "remove", path: ["k"] }]),
    { a: { b: 1, c: 2 } },
  );
  assert.deepEqual(st, { a: { b: 1 }, k: 2 });
  assert.throws(() => applyPatch(st, [{ op: "set", path: [], value: 1 }]), Error);
  assert.throws(() => applyPatch(st, [{ op: "set", path: ["q", "r"], value: 1 }]), Error);
  assert.throws(() => applyPatch(st, [{ op: "set", path: ["k", "r"], value: 1 }]), Error);
  assert.throws(() => applyPatch(st, [{ op: "remove", path: ["a", "z"] }]), Error);
});

test("catchUp", () => {
  const log = [{ version: 4, event: "x" }, { version: 5, event: "y" }];
  assert.deepEqual(catchUp(log, 5, 5, 0), { type: "up-to-date" });
  assert.deepEqual(catchUp(log, 3, 5, 2), { type: "replay", entries: log });
  assert.deepEqual(
    [
      catchUp(log, 6, 5, 10),
      catchUp(log, -1, 5, 10),
      catchUp(log, 3, 5, 1),
      catchUp(log, 2, 5, 10),
      catchUp([], 2, 5, 10),
    ],
    Array(5).fill({ type: "snapshot" }),
  );
});
