import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseRequest, resolveWindow, mergeIntervals, workingIntervals,
  findCommonFree, proposeSlots, bookMeeting, formatSlot,
} from "../src/index.ts";

const iv = (start: number, end: number) => ({ start, end });
const list = (...p: [number, number][]) => p.map(([a, b]) => iv(a, b));
const wk = (offsetMinutes: number) => ({ offsetMinutes, startMinute: 540, endMinute: 1020, days: [1, 2, 3, 4, 5] });

test("parseRequest fields", () => {
  assert.deepEqual(parseRequest("Schedule 45 min with @Alice, @bob and @alice Tomorrow afternoon."),
    { durationMinutes: 45, attendees: ["alice", "bob"], day: "tomorrow", part: "afternoon" });
  assert.deepEqual(parseRequest("book @carol 1h30m friday"),
    { durationMinutes: 90, attendees: ["carol"], day: "friday", part: null });
  assert.deepEqual(parseRequest("sync with @d.e. 1.5h in 3 weeks"),
    { durationMinutes: 30, attendees: ["d.e"], day: null, part: null });
  assert.deepEqual(parseRequest("@bob 2 hours then 15m monday or today, morning or afternoon"),
    { durationMinutes: 120, attendees: ["bob"], day: "monday", part: "morning" });
  assert.equal(parseRequest("@bob 8h").durationMinutes, 480);
});

test("parseRequest errors", () => {
  assert.throws(() => parseRequest("meet tomorrow"), { message: "no attendees" });
  assert.throws(() => parseRequest("meet 0m"), { message: "no attendees" });
  assert.throws(() => parseRequest("@bob 0m"), { message: "invalid duration" });
  assert.throws(() => parseRequest("@bob 481 minutes"), { message: "invalid duration" });
});

test("resolveWindow", () => {
  assert.deepEqual(
    [
      resolveWindow("tomorrow", null, 600, 60),
      resolveWindow("today", "morning", 600, 60),
      resolveWindow("monday", "afternoon", 600, 60),
      resolveWindow("thursday", null, 600, 60),
      resolveWindow("today", "morning", 800, 0),
      // the local date is already Friday
      resolveWindow("today", null, 1400, 60),
    ],
    [list([1380, 2820]), list([600, 660]), list([6420, 7140]), list([600, 1380]), [], list([1400, 2820])],
  );
  assert.deepEqual(resolveWindow(null, null, 600, 60), list(
    [600, 1380], [1380, 2820], [2820, 4260], [4260, 5700], [5700, 7140], [7140, 8580], [8580, 10020]));
});

test("mergeIntervals", () => {
  const input = list([60, 90], [0, 30], [30, 45], [70, 80]);
  const copy = structuredClone(input);
  assert.deepEqual(mergeIntervals(input), list([0, 45], [60, 90]));
  assert.deepEqual(input, copy);
  assert.deepEqual(mergeIntervals(list([5, 5], [10, 20], [15, 25])), list([10, 25]));
  assert.throws(() => mergeIntervals(list([10, 9])), RangeError);
});

test("workingIntervals", () => {
  assert.deepEqual(workingIntervals(iv(0, 7200), wk(0)), list([540, 1020], [1980, 2460], [6300, 6780]));
  assert.deepEqual(workingIntervals(iv(0, 1440), wk(600)), list([0, 420], [1380, 1440]));
  assert.deepEqual(workingIntervals(iv(0, 2880), wk(-300)), list([840, 1320], [2280, 2760]));
  assert.deepEqual(workingIntervals(iv(0, 2880), { ...wk(0), days: [] }), []);
  assert.deepEqual(
    workingIntervals(iv(0, 2880), { offsetMinutes: 0, startMinute: 0, endMinute: 1440, days: [4, 5] }),
    list([0, 2880]),
  );
  assert.throws(() => workingIntervals(iv(0, 100), { ...wk(0), endMinute: 540 }), RangeError);
  assert.throws(() => workingIntervals(iv(0, 100), { ...wk(0), endMinute: 1441 }), RangeError);
});

test("findCommonFree", () => {
  const a = { hours: wk(0), busy: list([600, 660]) };
  const b = { hours: wk(60), busy: list([720, 780]) };
  assert.deepEqual(findCommonFree(iv(0, 1440), [a, b], 30), list([540, 600], [660, 720], [780, 960]));
  assert.deepEqual(findCommonFree(iv(0, 1440), [a, b], 90), list([780, 960]));
  const c = { hours: wk(0), busy: list([900, 2000], [500, 560], [550, 570]) };
  assert.deepEqual(findCommonFree(iv(0, 1440), [c], 30), list([570, 900]));
  assert.throws(() => findCommonFree(iv(0, 1440), [], 30), RangeError);
});

test("proposeSlots", () => {
  const free = list([545, 660], [780, 900]);
  const o = { duration: 30, step: 30, limit: 3, offsetMinutes: 0 };
  assert.deepEqual(proposeSlots(free, o), list([570, 600], [600, 630], [630, 660]));
  assert.deepEqual(proposeSlots(free, { ...o, preferredMinute: 840 }), list([840, 870], [810, 840], [870, 900]));
  assert.deepEqual(
    proposeSlots(list([540, 720]), { ...o, duration: 60, limit: 10 }),
    list([540, 600], [600, 660], [660, 720]),
  );
  assert.deepEqual(
    proposeSlots(list([0, 200]), { ...o, step: 60, offsetMinutes: 330 }),
    list([30, 60], [90, 120], [150, 180]),
  );
  assert.throws(() => proposeSlots(free, { ...o, step: 0 }), RangeError);
});

test("bookMeeting", () => {
  const e = { id: "e1", title: "Standup", start: 60, end: 90, attendees: ["bob", "amy"] };
  const events = [e];
  const ok = { id: "e2", title: "Sync", start: 90, end: 120, attendees: ["amy"] };
  assert.deepEqual(bookMeeting(events, ok), { status: "booked", events: [e, ok], conflicts: [] });
  const bad = { id: "e3", title: "Sync", start: 75, end: 105, attendees: ["zed", "bob", "amy"] };
  assert.deepEqual(bookMeeting(events, bad), { status: "conflict", events: [e], conflicts: ["amy", "bob"] });
  assert.deepEqual(bookMeeting(events, { ...bad, id: "e1" }), { status: "duplicate", events: [e], conflicts: [] });
  assert.equal(bookMeeting(events, { ...bad, attendees: ["Bob"] }).status, "booked");
  assert.throws(() => bookMeeting(events, { ...e, end: 60 }), RangeError);
});

test("formatSlot", () => {
  assert.equal(formatSlot(iv(540, 570), 60), "Thu 1970-01-01 10:00-10:30 (UTC+01:00)");
  assert.equal(formatSlot(iv(1410, 1470), 0), "Thu 1970-01-01 23:30 - Fri 1970-01-02 00:30 (UTC+00:00)");
  assert.equal(formatSlot(iv(1380, 1440), 0), "Thu 1970-01-01 23:00-24:00 (UTC+00:00)");
  assert.equal(formatSlot(iv(0, 60), -330), "Wed 1969-12-31 18:30-19:30 (UTC-05:30)");
});
