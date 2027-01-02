import { test } from "node:test";
import assert from "node:assert/strict";
import {
  toLocal, toInstant, generateSlots, availableSlots, groupByDay, formatSlot, checkReschedule,
} from "../src/index.ts";

const s = (a: string, b: string) => ({ start: `2027-01-15T${a}:00Z`, end: `2027-01-15T${b}:00Z` });
const to = (t: string) => `2027-01-15T${t}:00Z`;
const now = to("08:00");

test("toLocal converts and validates", () => {
  assert.deepEqual(toLocal("2027-01-15T12:00:00Z", "Asia/Kolkata"), { date: "2027-01-15", time: "17:30", offsetMinutes: 330 });
  assert.deepEqual(toLocal("2027-01-01T02:00:59Z", "America/New_York"), { date: "2026-12-31", time: "21:00", offsetMinutes: -300 });
  assert.throws(() => toLocal("2027-02-30T10:00:00Z", "UTC"), RangeError);
  assert.throws(() => toLocal("2027-01-15T10:00:00+01:00", "UTC"), RangeError);
  assert.throws(() => toLocal(now, "Mars/Olympus"), RangeError);
});

test("toInstant handles clock changes", () => {
  assert.equal(toInstant("2027-07-01", "09:00", "Europe/Paris"), "2027-07-01T07:00:00Z");
  assert.equal(toInstant("2027-03-14", "02:30", "America/New_York"), "2027-03-14T07:30:00Z");
  assert.equal(toInstant("2027-11-07", "01:30", "America/New_York"), "2027-11-07T05:30:00Z");
  assert.throws(() => toInstant("2027-01-15", "24:00", "UTC"), RangeError);
});

test("generateSlots", () => {
  const base = { date: "2027-01-15", timeZone: "UTC", open: "09:00", close: "10:30", durationMinutes: 60 };
  assert.deepEqual(generateSlots({ ...base, timeZone: "Europe/Paris", close: "10:40", durationMinutes: 30 }),
    [s("08:00", "08:30"), s("08:30", "09:00"), s("09:00", "09:30")]);
  assert.deepEqual(generateSlots({ ...base, stepMinutes: 30 }), [s("09:00", "10:00"), s("09:30", "10:30")]);
  const ny = { timeZone: "America/New_York", open: "00:00", close: "04:00", durationMinutes: 60 };
  assert.equal(generateSlots({ ...ny, date: "2027-03-14" }).length, 3);
  assert.equal(generateSlots({ ...ny, date: "2027-11-07" }).length, 5);
  // 02:30 moves to 03:30, which is after the 03:00 close
  assert.deepEqual(generateSlots({ ...ny, date: "2027-03-14", open: "02:30", close: "03:00", durationMinutes: 15 }), []);
  assert.throws(() => generateSlots({ ...base, close: "09:00" }), RangeError);
  assert.throws(() => generateSlots({ ...base, durationMinutes: 0 }), RangeError);
  assert.throws(() => generateSlots({ ...base, stepMinutes: 1.5 }), RangeError);
});

test("availableSlots", () => {
  const slots = [s("09:00", "09:30"), s("09:30", "10:00"), s("10:00", "10:30")];
  const copy = structuredClone(slots);
  assert.deepEqual(availableSlots(slots, [s("09:30", "10:00")], { now }), [copy[0], copy[2]]);
  assert.deepEqual(slots, copy);
  assert.deepEqual(availableSlots([s("09:00", "09:30"), s("10:00", "10:30"), s("11:00", "11:30")], [s("09:40", "09:50")],
    { now, minNoticeMinutes: 60, bufferMinutes: 15 }), [s("11:00", "11:30")]);
  assert.deepEqual(availableSlots([slots[2], slots[0]], [], { now, minNoticeMinutes: 60 }), [copy[2], copy[0]]);
  assert.throws(() => availableSlots(slots, [s("10:00", "10:00")], { now }), RangeError);
  assert.throws(() => availableSlots(slots, [], { now, bufferMinutes: -1 }), RangeError);
});

test("groupByDay", () => {
  const late = { start: "2027-01-15T23:30:00Z", end: "2027-01-16T00:00:00Z" };
  const input = [late, s("10:00", "11:00"), s("10:00", "10:30")];
  assert.deepEqual(groupByDay(input, "Asia/Tokyo"), [
    { date: "2027-01-15", slots: [s("10:00", "10:30"), s("10:00", "11:00")] },
    { date: "2027-01-16", slots: [late] },
  ]);
  assert.deepEqual(input, [late, s("10:00", "11:00"), s("10:00", "10:30")]);
  assert.deepEqual(groupByDay([], "UTC"), []);
  assert.throws(() => groupByDay([s("10:00", "10:30")], "Nope/Zone"), RangeError);
});

test("formatSlot", () => {
  assert.equal(formatSlot(s("08:00", "08:30"), "Europe/Paris"), "2027-01-15 09:00–09:30 UTC+01:00");
  assert.equal(formatSlot({ start: "2027-01-15T23:30:00Z", end: "2027-01-16T00:30:00Z" }, "UTC"), "2027-01-15 23:30–00:30+1 UTC+00:00");
  assert.equal(formatSlot({ start: "2027-11-07T05:30:00Z", end: "2027-11-07T06:30:00Z" }, "America/New_York"),
    "2027-11-07 01:30 UTC-04:00–01:30 UTC-05:00");
  assert.equal(formatSlot({ start: "2027-01-15T23:00:00Z", end: "2027-01-16T00:00:00Z" }, "UTC"), "2027-01-15 23:00–00:00+1 UTC+00:00");
  assert.throws(() => formatSlot(s("09:00", "08:00"), "UTC"), RangeError);
});

test("checkReschedule", () => {
  const b = s("12:00", "13:00");
  assert.deepEqual(checkReschedule(b, to("12:30"), { now, busy: [b] }), { ok: true, slot: s("12:30", "13:30") });
  assert.deepEqual(checkReschedule(b, to("14:00"), { now: to("11:00"), busy: [], cutoffMinutes: 120 }), { ok: false, reason: "too-late" });
  assert.deepEqual(checkReschedule(b, to("14:00"), { now: to("10:00"), busy: [], cutoffMinutes: 120 }), { ok: true, slot: s("14:00", "15:00") });
  assert.deepEqual(checkReschedule(b, to("14:00"), { now: to("12:01"), busy: [] }), { ok: false, reason: "too-late" });
  assert.deepEqual(checkReschedule(b, b.start, { now, busy: [], minNoticeMinutes: 600 }), { ok: false, reason: "unchanged" });
  assert.deepEqual(checkReschedule(b, to("09:00"), { now, busy: [s("09:00", "10:00")], minNoticeMinutes: 90 }), { ok: false, reason: "too-soon" });
  assert.deepEqual(checkReschedule(b, to("14:00"), { now, busy: [s("15:10", "16:00")], bufferMinutes: 15 }), { ok: false, reason: "conflict" });
  assert.deepEqual(checkReschedule(b, to("14:00"), { now, busy: [s("15:00", "16:00")] }), { ok: true, slot: s("14:00", "15:00") });
});
