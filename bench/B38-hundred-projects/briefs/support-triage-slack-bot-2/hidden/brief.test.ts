import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanSlackText as clean, parseTriageCommand as parse, businessMinutesBetween as biz, onCallAt, applyEvent, findDuplicate, formatDigest } from "../src/index.ts";

const T = (d: number, h: number, m = 0) => Date.UTC(2027, 0, d, h, m);

test("clean: mentions and broadcasts", () => {
  assert.equal(clean("<@U1> <@U2|bo> <#C1> <#C2|ops> <!here|x> <!channel> <!everyone> <!subteam^S1|@devs> <!foo>"),
    "@U1 @bo #C1 #ops @here @channel @everyone @devs @foo");
});
test("clean: links", () => {
  assert.equal(clean("<https://a.io> <https://b.io|> <https://c.io|https://c.io> <mailto:a@b.co|Ann> <https://d.io|x|y>"),
    "https://a.io https://b.io https://c.io Ann (a@b.co) x|y (https://d.io)");
});
test("clean: entities and whitespace", () => {
  assert.equal(clean("  &lt;@U1&gt; &amp;lt; \n\t a < b  "), "<@U1> &lt; a < b");
});

test("parse: valid", () => {
  assert.deepEqual(
    ["assign <@W2AB|bo>", "PRIORITY P4", "snooze 90M", "resolve  fixed   It ", "resolve"].map((s) => parse(s, "U9")),
    [
      { type: "assign", userId: "W2AB" },
      { type: "priority", level: 4 },
      { type: "snooze", minutes: 90 },
      { type: "resolve", note: "fixed It" },
      { type: "resolve", note: "" },
    ]);
});
test("parse: bad commands", () => {
  for (const bad of ["", "close", "assign", "assign me now", "assign <@C12>", "priority p5"])
    assert.throws(() => parse(bad, "U9"), Error, bad);
});
test("parse: bad durations", () => {
  for (const bad of ["snooze 0m", "snooze 30m1h", "snooze 1h1h", "snooze 5"])
    assert.throws(() => parse(bad, "U9"), Error, bad);
});

const h = { utcOffsetMinutes: 0, openMinute: 540, closeMinute: 1020, workDays: [1, 2, 3, 4, 5], holidays: [] as string[] };
test("business time", () => {
  assert.equal(biz(T(8, 16, 30), T(11, 9, 15), h), 45);
  assert.equal(biz(T(4, 0), T(7, 0), { ...h, holidays: ["2027-01-05"] }), 960);
  assert.equal(biz(T(5, 10), T(4, 10), h), 0);
  assert.equal(biz(T(4, 10) + 30000, T(4, 10, 2), h), 1);
});
test("business time: offset", () => {
  // Sunday 23:00 UTC is Monday 09:00 at UTC+10
  assert.equal(biz(T(3, 23), T(4, 0), { ...h, utcOffsetMinutes: 600 }), 60);
});
test("business time: bad hours", () => {
  assert.throws(() => biz(0, 1, { ...h, openMinute: 600, closeMinute: 600 }), RangeError);
});

const r = { members: ["a", "b", "c"], startAt: T(4, 0), shiftMinutes: 1440, overrides: [], unavailable: [] as string[] };
test("on call: rotation", () => {
  assert.deepEqual([onCallAt(r, T(3, 12)), onCallAt(r, T(5, 0)), onCallAt(r, T(7, 0))], ["c", "b", "a"]);
  assert.equal(onCallAt({ ...r, unavailable: ["c"] }, T(6, 1)), "a");
  assert.equal(onCallAt({ ...r, unavailable: ["a", "b", "c"] }, T(6, 1)), null);
  assert.equal(onCallAt({ ...r, members: [] }, T(6, 1)), null);
  assert.throws(() => onCallAt({ ...r, shiftMinutes: 0 }, 0), RangeError);
});
test("on call: overrides", () => {
  const overrides = [{ userId: "x", from: 0, to: T(9, 0) }, { userId: "y", from: T(5, 0), to: T(6, 0) }];
  const o = { ...r, overrides };
  assert.deepEqual([onCallAt(o, T(5, 0)), onCallAt(o, T(6, 0))], ["y", "x"]);
  assert.equal(onCallAt({ ...o, unavailable: ["y"] }, T(5, 0)), "x");
});

const t = { status: "new" as const, assigneeId: null, firstResponseAt: null, lastActivityAt: 100, reopenCount: 0 };
test("events: assign and replies", () => {
  const a = applyEvent(t, { type: "assign", userId: "U1", at: 200 });
  assert.deepEqual(a, { ...t, status: "open", assigneeId: "U1", lastActivityAt: 200 });
  const p = applyEvent(a, { type: "staff_reply", userId: "U2", at: 300 });
  assert.deepEqual(p, { ...a, status: "pending", firstResponseAt: 300, lastActivityAt: 300 });
  assert.deepEqual(applyEvent(p, { type: "customer_reply", at: 50 }), { ...p, status: "open" });
  const reopened = applyEvent({ ...a, status: "resolved" }, { type: "customer_reply", at: 300 }).status;
  const stillOpen = applyEvent(a, { type: "customer_reply", at: 300 }).status;
  assert.deepEqual([t.lastActivityAt, reopened, stillOpen], [100, "open", "open"]);
});
test("events: resolved", () => {
  const d = applyEvent(t, { type: "resolve", at: 200 });
  assert.deepEqual(applyEvent(d, { type: "customer_reply", at: 300 }), { ...t, reopenCount: 1, lastActivityAt: 300 });
  assert.deepEqual(applyEvent(d, { type: "staff_reply", userId: "U2", at: 300 }), { ...d, firstResponseAt: 300, lastActivityAt: 300 });
  assert.throws(() => applyEvent(d, { type: "resolve", at: 300 }), Error);
  assert.throws(() => applyEvent(d, { type: "assign", userId: "U1", at: 300 }), Error);
});

const n = { requesterId: "u", channelId: "c", text: "Login page is broken", createdAt: 1000 };
const e = { id: "B", requesterId: "u", channelId: "z", text: "login page broken!", createdAt: 500, resolved: false };
const o = { windowMs: 600, threshold: 0.5 };
test("duplicates: eligibility", () => {
  assert.equal(findDuplicate(n, [{ ...e, requesterId: "q", channelId: "c" }], o), "B");
  assert.equal(findDuplicate(n, [{ ...e, requesterId: "q" }, { ...e, resolved: true }, { ...e, createdAt: 399 }, { ...e, createdAt: 1001 }], o), null);
  assert.equal(findDuplicate(n, [{ ...e, createdAt: 400, text: "LOGIN page page" }], { windowMs: 600, threshold: 2 / 3 }), "B");
  assert.equal(findDuplicate({ ...n, text: "is it ok" }, [{ ...e, text: "is it ok" }], o), null);
});
test("duplicates: ranking", () => {
  const weaker = { ...e, id: "A", text: "login page", createdAt: 900 };
  assert.equal(findDuplicate(n, [weaker, e], o), "B");
  assert.equal(findDuplicate(n, [{ ...e, id: "A" }, { ...e, createdAt: 600 }], o), "B");
  assert.equal(findDuplicate(n, [e, { ...e, id: "A" }], o), "A");
});

const item = { id: "T", priority: 2 as const, assigneeId: "U1", title: "x", lastActivityAt: 0 };
test("digest: order, age, limit", () => {
  const now = 1500 * 60000;
  const items = [
    { ...item, id: "c", lastActivityAt: now + 5000 },
    { ...item, id: "b" },
    { ...item, id: "a" },
    { ...item, id: "d", priority: 1 as const, assigneeId: null, lastActivityAt: 60 * 60000 },
  ];
  assert.equal(formatDigest(items, now, 4),
    "[P1] d x — unassigned (idle 1d)\n[P2] a x — <@U1> (idle 1d 1h)\n[P2] b x — <@U1> (idle 1d 1h)\n[P2] c x — <@U1> (idle 0m)");
  assert.equal(formatDigest(items, now, 1), "[P1] d x — unassigned (idle 1d)\n…and 3 more");
});
test("digest: titles, empty, errors", () => {
  assert.equal(formatDigest([{ ...item, title: "<" + "a".repeat(40) }], 59999, 1), `[P2] T &lt;${"a".repeat(38)}… — <@U1> (idle 0m)`);
  assert.equal(formatDigest([{ ...item, title: "a".repeat(40) }], 0, 1), `[P2] T ${"a".repeat(40)} — <@U1> (idle 0m)`);
  assert.equal(formatDigest([], 0, 3), "No stale requests.");
  for (const limit of [0, 1.5]) assert.throws(() => formatDigest([], 0, limit), RangeError);
});
