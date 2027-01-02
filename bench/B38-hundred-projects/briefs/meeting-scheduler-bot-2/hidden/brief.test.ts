import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDuration, parseRequest, resolveAttendees, rankSlots, formatSlot, parseReply, pickRoom } from "../src/index.ts";

const D = 29985120;
const s = (a: number, b: number) => ({ start: D + a, end: D + b });

test("parseDuration", () => {
  assert.equal(parseDuration(" 45 MIN "), 45);
  assert.equal(parseDuration("1.5h"), 90);
  assert.equal(parseDuration("1 hr 30"), 90);
  assert.equal(parseDuration("8 hours"), 480);
  assert.deepEqual(["45", "0m", "481m", "1h60m", "1.5h 10m", "1.01h"].map(parseDuration), [null, null, null, null, null, null]);
});

test("parseRequest", () => {
  assert.deepEqual(parseRequest('book "Design review" with @Ana and @bo.li, for 1 hour 30 minutes.'),
    { attendees: ["ana", "bo.li"], durationMinutes: 90, title: "Design review" });
  assert.deepEqual(parseRequest("sync @sam @SAM for the launch (@kim) @lee's"),
    { attendees: ["sam"], durationMinutes: 30, title: "Meeting" });
  assert.deepEqual(parseRequest('" @x for 2h " FOR lunch for 45 min, for 2h'),
    { attendees: [], durationMinutes: 45, title: "@x for 2h" });
  assert.deepEqual(parseRequest('"  " @a for 2 hours "b'), { attendees: ["a"], durationMinutes: 120, title: "Meeting" });
});

const dir = [
  { handle: "me", email: "me@x.io" },
  { handle: "ana", email: "Ana@x.io", aliases: ["annie", "al", "bob"] },
  { handle: "alan", email: "alan@x.io", aliases: ["al"] },
  { handle: "bob", email: "bob@x.io" },
];

test("resolveAttendees", () => {
  assert.deepEqual(resolveAttendees(["Annie", "Zed", "zed", "ANA"], dir, "me"), { emails: ["me@x.io", "Ana@x.io"], unknown: ["zed"] });
  assert.deepEqual(resolveAttendees(["al", "me", "ana"], dir, "ANNIE"), { emails: ["Ana@x.io", "me@x.io"], unknown: ["al"] });
  assert.deepEqual(resolveAttendees(["bob"], dir, "me").emails, ["me@x.io", "bob@x.io"]);
  assert.throws(() => resolveAttendees([], dir, "nobody"), Error);
});

const o = { utcOffsetMinutes: 60, preferredStartMinute: 540, preferredEndMinute: 1020, limit: 2 };

test("rankSlots", () => {
  assert.deepEqual(rankSlots([s(420, 450), s(495, 525), s(540, 570)], o), [s(540, 570), s(495, 525)]);
  assert.deepEqual(rankSlots([s(660, 720), s(630, 690), s(600, 660)], o), [s(600, 660), s(660, 720)]);
  // fewer minutes outside beats earlier start
  assert.deepEqual(rankSlots([s(465, 495), s(600, 630)], { ...o, limit: 5 }), [s(600, 630), s(465, 495)]);
  // aligned start beats earlier start when both are fully inside
  assert.deepEqual(rankSlots([s(485, 515), s(510, 540)], { ...o, limit: 1 }), [s(510, 540)]);
  // a slot crossing local midnight is judged minute by minute
  const night = { ...o, preferredStartMinute: 0, preferredEndMinute: 60, limit: 1 };
  assert.deepEqual(rankSlots([s(600, 660), s(1350, 1410)], night), [s(1350, 1410)]);
  assert.throws(() => rankSlots([], { ...o, limit: 0 }), RangeError);
  assert.throws(() => rankSlots([s(10, 10)], o), RangeError);
});

test("formatSlot", () => {
  assert.equal(formatSlot(s(780, 810), 60), "Tue 5 Jan, 14:00-14:30 (UTC+01:00)");
  assert.equal(formatSlot(s(60, 120), -90), "Mon 4 Jan, 23:30 - Tue 5 Jan, 00:30 (UTC-01:30)");
  assert.equal(formatSlot(s(1380, 1440), 0), "Tue 5 Jan, 23:00-24:00 (UTC+00:00)");
  assert.equal(formatSlot(s(1380, 2880), 0), "Tue 5 Jan, 23:00 - Thu 7 Jan, 00:00 (UTC+00:00)");
});

test("parseReply", () => {
  assert.deepEqual(parseReply("Option 2!", 3), { type: "select", index: 1 });
  assert.deepEqual(parseReply(" #3 ", 3), { type: "select", index: 2 });
  assert.deepEqual(parseReply("The  second one.", 3), { type: "select", index: 1 });
  assert.deepEqual(parseReply("ok", 1), { type: "select", index: 0 });
  assert.deepEqual(parseReply("yes", 2), { type: "unknown" });
  assert.deepEqual(parseReply("0", 3), { type: "unknown" });
  assert.deepEqual(parseReply("the third one", 2), { type: "unknown" });
  assert.deepEqual(parseReply("Never   mind.", 3), { type: "cancel" });
  assert.deepEqual(parseReply("others", 3), { type: "more" });
  assert.deepEqual(parseReply("no thanks", 3), { type: "unknown" });
});

test("pickRoom", () => {
  const rooms = [{ id: "big", capacity: 10, busy: [] }, { id: "small", capacity: 4, busy: [s(600, 660)] }];
  assert.equal(pickRoom(rooms, 3, s(660, 690)), "small");
  assert.equal(pickRoom(rooms, 3, s(630, 690)), "big");
  assert.equal(pickRoom(rooms, 11, s(0, 30)), null);
  assert.equal(pickRoom([{ id: "b", capacity: 4, busy: [] }, { id: "a", capacity: 4, busy: [] }], 4, s(0, 30)), "a");
  assert.throws(() => pickRoom(rooms, 0, s(0, 30)), RangeError);
  assert.throws(() => pickRoom(rooms, 2, s(30, 30)), RangeError);
});
