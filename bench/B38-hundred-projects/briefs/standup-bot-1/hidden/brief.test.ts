import { test } from "node:test";
import assert from "node:assert/strict";
import { parseUpdate, localDateTime, membersToPrompt, collectUpdates, submissionStreak, formatSummary, splitMessage } from "../src/index.ts";

const U = (yesterday: string[] = [], today: string[] = [], blockers: string[] = []) => ({ yesterday, today, blockers });
const week = [1, 2, 3, 4, 5];
const D = "2026-03-02";
const now = Date.UTC(2026, 2, 2, 9, 0);
const a = { id: "a", utcOffsetMinutes: 0, promptAt: "09:00", workdays: week };
const sub = (memberId: string, sentAt: number, text: string, date = D) => ({ memberId, date, sentAt, text });

test("parseUpdate: sections, bullets, none", () => {
  assert.deepEqual(parseUpdate("Yesterday: fixed login\n- wrote tests\nToday:\n* deploy\nBlockers: None"), U(["fixed login", "wrote tests"], ["deploy"]));
  assert.deepEqual(parseUpdate("hi all\r\nTODAY : review\r\nblocker: waiting on API key"), U([], ["review"], ["waiting on API key"]));
});

test("parseUpdate: edges", () => {
  assert.deepEqual(parseUpdate("today: • a\n\n  -  b \n-\n- today: c\n-d\nyesterday: none\ntoday: e"), U(["none"], ["a", "b", "today: c", "-d", "e"]));
  assert.deepEqual(parseUpdate("Blockers:\n- N/A\n- nothing\n- no\nno access to prod"), U([], [], ["no access to prod"]));
});

test("localDateTime", () => {
  const t = Date.UTC(2026, 2, 2, 23, 30, 59, 999);
  assert.deepEqual(localDateTime(t, 60), { date: "2026-03-03", time: "00:30", weekday: 2 });
  assert.deepEqual(localDateTime(t, -300), { date: D, time: "18:30", weekday: 1 });
  for (const off of [-721, 841, 1.5]) assert.throws(() => localDateTime(t, off), RangeError);
  assert.throws(() => localDateTime(NaN, 0), RangeError);
});

test("membersToPrompt", () => {
  const b = { ...a, id: "b", utcOffsetMinutes: -60 };
  const c = { ...a, id: "c", utcOffsetMinutes: 840, promptAt: "08:00" };
  assert.deepEqual(membersToPrompt([c, a, b], now, []), ["c", "a"]);
  assert.deepEqual(membersToPrompt([a], now, [{ memberId: "a", date: D }]), []);
  assert.deepEqual(membersToPrompt([a], now, [{ memberId: "a", date: "2026-03-01" }]), ["a"]);
  assert.deepEqual(membersToPrompt([{ ...a, workdays: [2] }], now, []), []);
  assert.deepEqual(membersToPrompt([{ ...a, away: [{ from: "2026-02-20", to: D }] }], now, []), []);
  assert.deepEqual(membersToPrompt([{ ...a, away: [{ from: D, to: "2026-03-05" }] }], now, []), []);
  assert.throws(() => membersToPrompt([{ ...a, promptAt: "9:00" }], now, []), RangeError);
  assert.throws(() => membersToPrompt([{ ...a, workdays: [], promptAt: "24:00" }], now, []), RangeError);
});

test("collectUpdates", () => {
  assert.deepEqual(collectUpdates([sub("a", 100, "today: x"), sub("a", 300, "today: y")], D, 200),
    [{ memberId: "a", sentAt: 300, late: true, update: U([], ["y"]) }]);
  assert.deepEqual(collectUpdates([sub("a", 100, "hello")], D, 200), []);
  const got = collectUpdates([
    sub("c", 200, "today: first"), sub("b", 200, "today: b"), sub("c", 200, "today: second"),
    sub("a", 50, "today: keep"), sub("a", 60, "blockers: none"), sub("d", 10, "today: other", "2026-03-01"),
  ], D, 200);
  assert.deepEqual(got.map((g) => [g.memberId, g.late, g.update.today[0]]), [["a", false, "keep"], ["b", false, "b"], ["c", false, "second"]]);
});

test("submissionStreak", () => {
  assert.equal(submissionStreak(["2026-03-02", "2026-02-26", "2026-02-27", "2026-02-27"], D, week), 3);
  assert.equal(submissionStreak(["2026-02-27"], D, week), 1);
  assert.equal(submissionStreak(["2026-02-26"], D, week), 0);
  assert.equal(submissionStreak(["2026-02-28", "2026-03-03"], D, week), 0);
  assert.equal(submissionStreak([], D, week), 0);
  assert.throws(() => submissionStreak([], D, []), RangeError);
  assert.throws(() => submissionStreak(["2026-02-30"], D, week), RangeError);
  assert.throws(() => submissionStreak([], "2026-3-2", week), RangeError);
});

test("formatSummary", () => {
  const ms = [{ id: "a", name: "Ana" }, { id: "b", name: "Ben" }];
  assert.equal(formatSummary(D, ms, [{ memberId: "a", sentAt: 1, late: true, update: U([], ["ship"], ["CI down"]) }], []),
    "Standup for 2026-03-02\nSubmitted: 1/2\n\nAna (late)\nToday:\n  - ship\nBlockers:\n  - CI down\n\nBlocked: Ana\nMissing: Ben");
  assert.equal(formatSummary(D, [ms[0]!], [], ["a"]), "Standup for 2026-03-02\nSubmitted: 0/0\n\nAway: Ana");
  assert.equal(formatSummary(D, ms, [
    { memberId: "b", sentAt: 1, late: false, update: U(["x", "y"]) },
    { memberId: "a", sentAt: 2, late: false, update: U([], ["z"]) },
    { memberId: "zz", sentAt: 3, late: false, update: U([], [], ["q"]) },
  ], ["a", "nobody"]), "Standup for 2026-03-02\nSubmitted: 2/2\n\nAna\nToday:\n  - z\n\nBen\nYesterday:\n  - x\n  - y");
});

test("splitMessage", () => {
  assert.deepEqual(splitMessage("aaa\nbbb\ncc", 7), ["aaa\nbbb", "cc"]);
  assert.deepEqual(splitMessage("ab\ncdefghij\nk", 4), ["ab", "cdef", "ghij", "k"]);
  assert.deepEqual(splitMessage("abcde\nf", 4), ["abcd", "e\nf"]);
  assert.deepEqual(splitMessage("a\n\nb", 10), ["a\n\nb"]);
  assert.deepEqual(splitMessage("abc\n\ndef", 3), ["abc", "def"]);
  assert.deepEqual(splitMessage("", 5), []);
  for (const n of [0, -1, 2.5]) assert.throws(() => splitMessage("a", n), RangeError);
});
