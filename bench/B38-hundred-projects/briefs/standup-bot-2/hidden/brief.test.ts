import { test } from "node:test";
import assert from "node:assert/strict";
import { toLocal, isExpected, nextAction, assignSubmission, streaks, openBlockers } from "../src/index.ts";

const utc = (y: number, m: number, d: number, h: number, mi: number, s = 0) => Date.UTC(y, m - 1, d, h, mi, s);
const ana = { id: "ana", utcOffsetMinutes: 60, workdays: [1, 2, 3, 4, 5], promptAt: "09:00", timeOff: [{ start: "2027-01-06", end: "2027-01-07" }] };
const config = { reminderIntervalMinutes: 30, maxReminders: 2, cutoffAfterMinutes: 120 };
const fresh = { prompted: false, remindersSent: 0, lastSentMs: null, submitted: false };
const sent = (n: number, at: number) => ({ prompted: true, remindersSent: n, lastSentMs: at, submitted: false });

test("toLocal", () => {
  assert.deepEqual(toLocal(utc(2027, 1, 4, 23, 30), 60), { date: "2027-01-05", time: "00:30", weekday: 2 });
  assert.deepEqual(toLocal(utc(2027, 1, 1, 2, 0), -300), { date: "2026-12-31", time: "21:00", weekday: 4 });
  assert.deepEqual(toLocal(utc(2027, 1, 4, 9, 5, 59) + 999, 0), { date: "2027-01-04", time: "09:05", weekday: 1 });
});

test("toLocal errors", () => {
  assert.throws(() => toLocal(NaN, 0), RangeError);
  assert.throws(() => toLocal(0, 841), RangeError);
  assert.throws(() => toLocal(0, -721), RangeError);
  assert.throws(() => toLocal(0, 1.5), RangeError);
});

test("isExpected", () => {
  assert.equal(isExpected(ana, "2027-01-04", []), true);
  assert.equal(isExpected(ana, "2027-01-06", []), false);
  assert.equal(isExpected(ana, "2027-01-07", []), false);
  assert.equal(isExpected(ana, "2027-01-09", []), false);
  assert.equal(isExpected(ana, "2027-01-04", ["2027-01-04"]), false);
});

test("isExpected errors", () => {
  assert.throws(() => isExpected(ana, "2027-02-30", []), RangeError);
  assert.throws(() => isExpected(ana, "2027-1-4", []), RangeError);
  assert.throws(() => isExpected({ ...ana, timeOff: [{ start: "2027-02-02", end: "2027-02-01" }] }, "2027-01-04", []), RangeError);
});

test("nextAction window", () => {
  assert.equal(nextAction(ana, utc(2027, 1, 4, 8, 0), fresh, config, []), "prompt");
  assert.equal(nextAction(ana, utc(2027, 1, 4, 7, 59), fresh, config, []), "none");
  assert.equal(nextAction(ana, utc(2027, 1, 4, 9, 59, 59), fresh, config, []), "prompt");
  assert.equal(nextAction(ana, utc(2027, 1, 4, 10, 0), fresh, config, []), "none");
  assert.equal(nextAction(ana, utc(2027, 1, 4, 8, 0), fresh, config, ["2027-01-04"]), "none");
  assert.equal(nextAction(ana, utc(2027, 1, 4, 8, 0), { ...fresh, submitted: true }, config, []), "none");
  assert.equal(nextAction({ ...ana, promptAt: "23:30" }, utc(2027, 1, 4, 23, 10), fresh, config, []), "none");
});

test("nextAction reminders", () => {
  const at = utc(2027, 1, 4, 8, 0);
  assert.equal(nextAction(ana, utc(2027, 1, 4, 8, 30), sent(0, at), config, []), "remind");
  assert.equal(nextAction(ana, utc(2027, 1, 4, 8, 30) - 1, sent(0, at), config, []), "none");
  assert.equal(nextAction(ana, utc(2027, 1, 4, 9, 30), sent(2, at), config, []), "none");
});

test("assignSubmission", () => {
  assert.deepEqual(assignSubmission(ana, utc(2027, 1, 4, 9, 1), 60, []), { date: "2027-01-04", late: true });
  assert.deepEqual(assignSubmission(ana, utc(2027, 1, 4, 9, 0, 59), 60, []), { date: "2027-01-04", late: false });
  assert.deepEqual(assignSubmission(ana, utc(2027, 1, 4, 5, 0), 60, []), { date: "2027-01-04", late: false });
  assert.deepEqual(assignSubmission(ana, utc(2027, 1, 9, 12, 0), 60, []), { date: "2027-01-11", late: false });
  assert.deepEqual(assignSubmission(ana, utc(2027, 1, 6, 12, 0), 60, ["2027-01-08"]), { date: "2027-01-11", late: false });
  assert.equal(assignSubmission({ ...ana, workdays: [] }, utc(2027, 1, 4, 9, 0), 60, []), null);
});

test("streaks", () => {
  const days = ["2027-01-06", "2027-01-04", "2027-01-05", "2027-01-05"];
  const ok = (date: string) => ({ date, late: false });
  const late = (date: string) => ({ date, late: true });
  assert.deepEqual(streaks(days, [ok("2027-01-05"), ok("2027-01-04")], "2027-01-06"), { current: 2, longest: 2 });
  assert.deepEqual(streaks(days, [ok("2027-01-04"), late("2027-01-05"), ok("2027-01-06")], "2027-01-06"), { current: 1, longest: 1 });
  assert.deepEqual(streaks(days, [ok("2027-01-04"), ok("2027-01-05"), late("2027-01-06")], "2027-01-06"), { current: 0, longest: 2 });
  assert.deepEqual(streaks(days, [ok("2027-01-04"), late("2027-01-04")], "2027-01-04"), { current: 1, longest: 1 });
  assert.deepEqual(
    streaks(["2027-01-04", "2027-01-08", "2027-01-11"], [ok("2027-01-04"), ok("2027-01-08"), late("2027-01-09")], "2027-01-10"),
    { current: 2, longest: 2 });
  assert.deepEqual(streaks([], [ok("2027-01-04")], "2027-01-04"), { current: 0, longest: 0 });
});

test("openBlockers basics", () => {
  assert.deepEqual(openBlockers([
    { date: "2027-01-06", memberId: "ana", blockers: ["waiting on API key", "none", "N/A", "  "] },
    { date: "2027-01-04", memberId: "ana", blockers: [" Waiting on \t API key "] },
  ]), [{ memberId: "ana", text: "waiting on API key", since: "2027-01-04", days: 2 }]);
  assert.deepEqual(openBlockers([
    { date: "2027-01-04", memberId: "bo", blockers: ["CI down"] },
    { date: "2027-01-05", memberId: "bo", blockers: [] },
  ]), []);
});

test("openBlockers runs, merging and order", () => {
  assert.deepEqual(openBlockers([
    { date: "2027-01-04", memberId: "bo", blockers: ["CI"] },
    { date: "2027-01-05", memberId: "bo", blockers: [] },
    { date: "2027-01-06", memberId: "bo", blockers: ["CI"] },
    { date: "2027-01-06", memberId: "bo", blockers: ["ci", "Access"] },
    { date: "2027-01-05", memberId: "cy", blockers: ["vpn"] },
    { date: "2027-01-06", memberId: "al", blockers: ["zeta"] },
    { date: "2027-01-01", memberId: "di", blockers: ["db"] },
    { date: "2027-01-08", memberId: "di", blockers: ["db"] },
  ]), [
    { memberId: "di", text: "db", since: "2027-01-01", days: 2 },
    { memberId: "cy", text: "vpn", since: "2027-01-05", days: 1 },
    { memberId: "al", text: "zeta", since: "2027-01-06", days: 1 },
    { memberId: "bo", text: "Access", since: "2027-01-06", days: 1 },
    { memberId: "bo", text: "CI", since: "2027-01-06", days: 1 },
  ]);
});
