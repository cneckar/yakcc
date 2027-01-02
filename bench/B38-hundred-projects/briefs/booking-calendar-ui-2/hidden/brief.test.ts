import { test } from "node:test";
import assert from "node:assert/strict";
import { findConflicts, checkReschedule, placeHold, diffSlots, suggestAlternatives, formatTimeUntil } from "../src/index.ts";

const c = "confirmed" as const;
const bookings = [
  { id: "b", start: 160, end: 190, status: c },
  { id: "a", start: 60, end: 90, status: c },
  { id: "x", start: 100, end: 130, status: "cancelled" as const },
];
const cand = { start: 100, end: 150 };

test("findConflicts buffer, order, cancelled, ignore", () => {
  assert.deepEqual(findConflicts(cand, bookings, 10), []);
  assert.deepEqual(findConflicts(cand, bookings, 15), ["a", "b"]);
  assert.deepEqual(findConflicts(cand, bookings, 15, "a"), ["b"]);
});

test("findConflicts adjacency, ties, errors", () => {
  const same = ["b", "B", "a"].map((id) => ({ id, start: 120, end: 130, status: c }));
  assert.deepEqual(findConflicts(cand, same, 0), ["B", "a", "b"]);
  assert.deepEqual(findConflicts({ start: 90, end: 160 }, bookings, 0), []);
  assert.throws(() => findConflicts({ start: 5, end: 5 }, [], 0), RangeError);
  assert.throws(() => findConflicts(cand, [], -1), RangeError);
});

const policy = { minNotice: 60, maxReschedules: 2, maxAdvance: 1000 };
const bk = { start: 500, status: c, rescheduleCount: 0 };
const no = (reason: string) => ({ ok: false, reason });

test("checkReschedule booking rules", () => {
  assert.deepEqual(checkReschedule(bk, 600, 100, policy), { ok: true });
  assert.deepEqual(checkReschedule({ ...bk, status: "cancelled" }, 600, 900, policy), no("cancelled"));
  assert.deepEqual(checkReschedule(bk, 600, 500, policy), no("already-started"));
  assert.deepEqual(checkReschedule(bk, 600, 450, policy), no("too-late"));
  assert.deepEqual(checkReschedule(bk, 600, 440, policy), { ok: true });
  assert.deepEqual(checkReschedule({ ...bk, rescheduleCount: 2 }, 500, 100, policy), no("limit-reached"));
});

test("checkReschedule new time rules", () => {
  assert.deepEqual(checkReschedule(bk, 500, 100, policy), no("same-time"));
  assert.deepEqual(checkReschedule(bk, 159, 100, policy), no("too-soon"));
  assert.deepEqual(checkReschedule(bk, 160, 100, policy), { ok: true });
  assert.deepEqual(checkReschedule(bk, 1100, 100, policy), { ok: true });
  assert.deepEqual(checkReschedule(bk, 1101, 100, policy), no("too-far"));
});

const holds = [
  { slotId: "s1", customerId: "ann", expiresAt: 110 },
  { slotId: "s2", customerId: "bob", expiresAt: 100 },
];

test("placeHold blocking and expiry", () => {
  const copy = structuredClone(holds);
  assert.deepEqual(placeHold(holds, { slotId: "s1", customerId: "cat" }, 100, 5), { ok: false, heldUntil: 110 });
  assert.deepEqual(placeHold(holds, { slotId: "s2", customerId: "cat" }, 100, 5), {
    ok: true, holds: [holds[0], { slotId: "s2", customerId: "cat", expiresAt: 105 }],
  });
  assert.deepEqual(holds, copy);
});

test("placeHold replaces own hold and validates ttl", () => {
  assert.deepEqual(placeHold(holds, { slotId: "s1", customerId: "ann" }, 100, 20), {
    ok: true, holds: [{ slotId: "s1", customerId: "ann", expiresAt: 120 }],
  });
  assert.deepEqual(placeHold(holds, { slotId: "s3", customerId: "ann" }, 100, 20), {
    ok: true, holds: [{ slotId: "s3", customerId: "ann", expiresAt: 120 }],
  });
  assert.throws(() => placeHold([], { slotId: "s", customerId: "c" }, 0, 0), RangeError);
});

const s = (id: string, start: number, remaining = 1) => ({ id, start, remaining });

test("diffSlots", () => {
  assert.deepEqual(diffSlots([s("a", 10), s("b", 20, 2)], [s("b", 20), s("c", 30)]),
    { added: ["c"], removed: ["a"], changed: ["b"] });
  assert.deepEqual(diffSlots([s("a", 10, 0)], [s("a", 10, 3)]), { added: ["a"], removed: [], changed: [] });
  assert.deepEqual(diffSlots([s("a", 10)], [s("a", 10, 0), s("z", 5, 0)]), { added: [], removed: ["a"], changed: [] });
});

test("diffSlots ordering", () => {
  assert.deepEqual(diffSlots([s("p", 1), s("q", 2)], [s("p", 9), s("q", 3), s("n", 5), s("m", 5), s("o", 4)]),
    { added: ["o", "m", "n"], removed: [], changed: ["q", "p"] });
  assert.deepEqual(diffSlots([s("a", 20), s("b", 10)], []).removed, ["b", "a"]);
});

test("suggestAlternatives", () => {
  assert.deepEqual(suggestAlternatives(100, [160, 70, 100, 130, 90], 3, 0), [70, 90, 130]);
  assert.deepEqual(suggestAlternatives(100, [130, 70, 70], 1, 0), [70]);
  assert.deepEqual(suggestAlternatives(100, [50, 80, 81, 81, 140], 5, 80), [81, 140]);
  assert.throws(() => suggestAlternatives(100, [], -1, 0), RangeError);
  assert.throws(() => suggestAlternatives(100, [], 1.5, 0), RangeError);
});

test("formatTimeUntil", () => {
  assert.equal(formatTimeUntil(1625, 0), "in 1d 3h");
  assert.equal(formatTimeUntil(125, 0), "in 2h 5m");
  assert.equal(formatTimeUntil(10, 10), "now");
  assert.equal(formatTimeUntil(2939, 0), "in 2d");
  assert.equal(formatTimeUntil(180, 0), "in 3h");
  assert.equal(formatTimeUntil(159, 100), "in 59m");
});
