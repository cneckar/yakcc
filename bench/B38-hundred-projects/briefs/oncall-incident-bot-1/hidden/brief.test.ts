import { test } from "node:test";
import assert from "node:assert/strict";
import { onCallAt, groupAlerts, duePages, replayIncident, incidentStats, formatDuration, parseCommand } from "../src/index.ts";

const s = { start: 1000, shiftMs: 100, users: ["ann", "bob"], overrides: [{ user: "cat", start: 1150, end: 1160 }] };

test("onCallAt", () => {
  assert.deepEqual([1000, 1099, 1100, 1200].map((t) => onCallAt(s, t)), ["ann", "ann", "bob", "ann"]);
  assert.deepEqual([1150, 1160, 999].map((t) => onCallAt(s, t)), ["cat", "bob", null]);
  const o = { ...s, overrides: [{ user: "x", start: 0, end: 50 }, { user: "y", start: 10, end: 20 }] };
  assert.deepEqual([onCallAt(o, 15), onCallAt(o, 30)], ["y", "x"]);
  assert.throws(() => onCallAt({ ...s, users: [] }, 1155), Error);
  assert.throws(() => onCallAt({ ...s, shiftMs: 0 }, 1155), Error);
});

const a = (key: string, severity: "info" | "warning" | "error" | "critical", at: number) => ({ key, severity, at });

test("groupAlerts", () => {
  const input = [a("db", "error", 50), a("db", "info", 10)];
  assert.deepEqual(groupAlerts(input, 40), [{ key: "db", severity: "error", firstAt: 10, lastAt: 50, count: 2 }]);
  assert.deepEqual(input, [a("db", "error", 50), a("db", "info", 10)]);
  assert.deepEqual(groupAlerts([a("k", "critical", 0), a("k", "warning", 10), a("k", "info", 20), a("k", "info", 31)], 10), [
    { key: "k", severity: "critical", firstAt: 0, lastAt: 20, count: 3 },
    { key: "k", severity: "info", firstAt: 31, lastAt: 31, count: 1 },
  ]);
  assert.deepEqual(groupAlerts([a("b", "info", 0), a("a", "warning", 0), a("B", "info", 0)], 5).map((g) => g.key), ["B", "a", "b"]);
  assert.deepEqual(groupAlerts([], 0), []);
  assert.throws(() => groupAlerts([], -1), Error);
});

const p = { levels: [{ targets: ["ann"], waitMs: 10 }, { targets: ["bob", "cat", "bob"], waitMs: 20 }], repeat: 1 };
const pg = (level: number, target: string, at: number) => ({ level, target, at });

test("duePages", () => {
  const first = [pg(1, "ann", 100), pg(2, "bob", 110), pg(2, "cat", 110)];
  assert.deepEqual(duePages(p, 100, null, 110), first);
  assert.deepEqual(duePages(p, 100, null, 10000), [...first, pg(1, "ann", 130), pg(2, "bob", 140), pg(2, "cat", 140)]);
  assert.deepEqual(duePages(p, 100, 110, 500), [pg(1, "ann", 100)]);
  assert.deepEqual(duePages(p, 100, 100, 500), []);
  assert.deepEqual(duePages(p, 100, null, 99), []);
  assert.throws(() => duePages({ levels: [], repeat: 0 }, 0, null, 0), Error);
  assert.throws(() => duePages({ levels: [{ targets: ["a"], waitMs: 0 }], repeat: 0 }, 0, null, 0), Error);
  assert.throws(() => duePages({ ...p, repeat: 1.5 }, 0, null, 0), Error);
  assert.throws(() => duePages({ ...p, repeat: -1 }, 0, null, 0), Error);
});

const e = (type: "ack" | "resolve" | "reopen" | "note", at: number, by = "ann", text?: string) =>
  text === undefined ? { type, at, by } : { type, at, by, text };

test("replayIncident", () => {
  assert.deepEqual(replayIncident(0, [e("resolve", 9, "bob"), e("ack", 5)]), {
    status: "resolved", assignee: "ann", ackedAt: 5, resolvedAt: 9, timeline: [e("ack", 5), e("resolve", 9, "bob")],
  });
  assert.deepEqual(replayIncident(0, [e("ack", 1), e("ack", 2), e("ack", 3, "bob", "mine")]), {
    status: "acknowledged", assignee: "bob", ackedAt: 1, resolvedAt: null, timeline: [e("ack", 1), e("ack", 3, "bob")],
  });
  assert.deepEqual(replayIncident(0, [e("resolve", 1), e("ack", 2), e("resolve", 3), e("note", 4, "bob", " done ")]), {
    status: "resolved", assignee: null, ackedAt: null, resolvedAt: 1, timeline: [e("resolve", 1), e("note", 4, "bob", "done")],
  });
  assert.deepEqual(replayIncident(0, [e("ack", 1), e("resolve", 2), e("reopen", 2)]), {
    status: "triggered", assignee: null, ackedAt: null, resolvedAt: null,
    timeline: [e("ack", 1), e("resolve", 2), e("reopen", 2)],
  });
  assert.deepEqual(replayIncident(5, [e("reopen", 5), e("note", 6, "ann", "  "), e("note", 7)]).timeline, []);
  assert.throws(() => replayIncident(5, [e("ack", 4)]), Error);
});

test("incidentStats", () => {
  const i = (triggeredAt: number, ackedAt: number | null, resolvedAt: number | null) => ({ triggeredAt, ackedAt, resolvedAt });
  assert.deepEqual(incidentStats([i(0, 10, 100), i(0, 15, null)]), { total: 2, open: 1, mttaMs: 13, mttrMs: 100 });
  assert.deepEqual(incidentStats([i(50, null, 60), i(100, null, 121)]), { total: 2, open: 0, mttaMs: null, mttrMs: 16 });
  assert.deepEqual(incidentStats([]), { total: 0, open: 0, mttaMs: null, mttrMs: null });
});

test("formatDuration", () => {
  assert.deepEqual([0, 999, 59999].map((n) => formatDuration(n)), ["0s", "0s", "59s"]);
  assert.deepEqual([90500, 3630000, 7500000].map((n) => formatDuration(n)), ["1m 30s", "1h", "2h 5m"]);
  assert.deepEqual([97200000, 86700000].map((n) => formatDuration(n)), ["1d 3h", "1d"]);
  for (const bad of [-1, NaN, Infinity]) assert.throws(() => formatDuration(bad), Error);
});

test("parseCommand", () => {
  assert.deepEqual(parseCommand("/incident ACK inc-12"), { action: "ack", id: 12 });
  assert.deepEqual(parseCommand("  /Incident\nAcknowledge   7 "), { action: "ack", id: 7 });
  assert.deepEqual(parseCommand("reopen INC-4"), { action: "reopen", id: 4 });
  assert.deepEqual(parseCommand("note 3  DB  is back "), { action: "note", id: 3, text: "DB  is back" });
  assert.equal(parseCommand("resolve 3 now"), null);
  assert.deepEqual(["note 3", "ack 0", "ack -1", "ack 1.5", "close 1", "ack", ""].map((t) => parseCommand(t)), Array(7).fill(null));
});
