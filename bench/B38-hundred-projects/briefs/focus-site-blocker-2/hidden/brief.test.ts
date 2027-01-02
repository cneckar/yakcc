import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSessions, dailyTotals, parseBlockList, focusPhase, requestSnooze, findWeakenings, formatBadge } from "../src/index.ts";

const M = 60000, H = 3600000, D = Date.UTC(2026, 0, 2);
const s = (site: string, start: number, end: number) => ({ site, start, end });
const go = (at: number, site: string | null) => ({ at, type: "activate" as const, site });
const ev = (at: number, type: "blur" | "focus" | "idle" | "active") => ({ at, type });

test("sessions: focus, idle and switching", () => {
  assert.deepEqual(
    buildSessions([go(0, "a.com"), ev(100, "blur"), go(120, "b.com"), ev(150, "focus"), ev(200, "idle"), ev(250, "active")], 300),
    [s("a.com", 0, 100), s("b.com", 150, 200), s("b.com", 250, 300)],
  );
});

test("sessions: ordering, merging, untracked and late events", () => {
  const input = [go(50, null), go(10, "a.com"), go(20, "a.com"), ev(30, "blur"), ev(30, "focus"), go(500, "z.com")];
  const copy = structuredClone(input);
  assert.deepEqual(buildSessions(input, 90), [s("a.com", 10, 50)]);
  assert.deepEqual(input, copy);
  assert.deepEqual(buildSessions([go(5, "a.com"), go(5, "b.com")], 8), [s("b.com", 5, 8)]);
});

test("daily totals split and offset", () => {
  assert.deepEqual(dailyTotals([s("a.com", D, D + M)], -60), [{ day: "2026-01-01", site: "a.com", ms: M }]);
  assert.deepEqual(dailyTotals([s("a.com", D - M, D + 24 * H + M)], 0), [
    { day: "2026-01-01", site: "a.com", ms: M },
    { day: "2026-01-02", site: "a.com", ms: 24 * H },
    { day: "2026-01-03", site: "a.com", ms: M },
  ]);
});

test("daily totals summing and sorting", () => {
  const input = [s("c.com", D, D + M), s("b.com", D, D + M), s("a.com", D, D + M), s("c.com", D, D + M), s("d.com", D, D), s("e.com", D + 5, D)];
  assert.deepEqual(dailyTotals(input, 0), [
    { day: "2026-01-02", site: "c.com", ms: 2 * M },
    { day: "2026-01-02", site: "a.com", ms: M },
    { day: "2026-01-02", site: "b.com", ms: M },
  ]);
});

test("block list normalisation", () => {
  assert.deepEqual(parseBlockList("  HTTP://WWW.A.com:8080/x?y \n!a.com\na.com#frag\nwww.www.b.com?q\n#c.com\n"), {
    entries: ["a.com", "!a.com", "www.b.com"],
    errors: [],
  });
});

test("block list errors", () => {
  assert.deepEqual(parseBlockList("ok.com\r\n\r\n Bad_.com # why \r\nwww.com\na.com.\n-a.com\n! a.com\na.com:x"), {
    entries: ["ok.com"],
    errors: [
      { line: 3, text: "Bad_.com # why" },
      { line: 4, text: "www.com" },
      { line: 5, text: "a.com." },
      { line: 6, text: "-a.com" },
      { line: 7, text: "! a.com" },
      { line: 8, text: "a.com:x" },
    ],
  });
});

const c = { focusMinutes: 25, shortBreakMinutes: 5, longBreakMinutes: 15, longBreakEvery: 2, cycles: 3 };

test("focus phases and boundaries", () => {
  assert.deepEqual(focusPhase(1000, 1000, c), { phase: "focus", cycle: 1, remainingMs: 25 * M, blocking: true });
  assert.deepEqual(focusPhase(0, 25 * M, c), { phase: "shortBreak", cycle: 1, remainingMs: 5 * M, blocking: false });
  assert.deepEqual(focusPhase(0, 70 * M, c), { phase: "focus", cycle: 3, remainingMs: 25 * M, blocking: true });
  assert.deepEqual(focusPhase(0, 95 * M, c), { phase: "done", cycle: 3, remainingMs: 0, blocking: false });
  assert.deepEqual(focusPhase(0, 55 * M, { ...c, cycles: 2 }), { phase: "done", cycle: 2, remainingMs: 0, blocking: false });
});

test("focus errors", () => {
  assert.throws(() => focusPhase(10, 9, c), RangeError);
  assert.throws(() => focusPhase(0, 0, { ...c, cycles: 0 }), RangeError);
  assert.throws(() => focusPhase(0, 0, { ...c, longBreakMinutes: 1.5 }), RangeError);
});

const p = { maxPerDay: 2, maxMinutes: 10, cooldownMinutes: 30 };
const h = (site: string, grantedAt: number, minutes = 5) => ({ site, grantedAt, minutes });
const ask = (history: ReturnType<typeof h>[], at: number, minutes = 5, off = 0) =>
  requestSnooze(history, { site: "a.com", minutes, at }, p, off);

test("snooze refusals in order", () => {
  assert.deepEqual(ask([h("a.com", H)], H + M, 11), { granted: false, reason: "too-long", retryAt: null });
  assert.deepEqual(ask([h("a.com", H, 10), h("a.com", H, 2)], H + M), { granted: false, reason: "active", retryAt: H + 10 * M });
  assert.deepEqual(ask([h("a.com", H)], H + 5 * M), { granted: false, reason: "cooldown", retryAt: H + 35 * M });
  assert.throws(() => ask([], H, 0), RangeError);
  assert.throws(() => ask([], H, 2.5), RangeError);
});

test("snooze grant and quota", () => {
  assert.deepEqual(ask([h("a.com", H)], H + 35 * M, 10), { granted: true, until: H + 45 * M });
  assert.deepEqual(ask([h("b.com", D), h("c.com", D + M)], D + H), { granted: false, reason: "quota", retryAt: D + 24 * H });
  assert.deepEqual(ask([h("b.com", D - 2 * H), h("c.com", D - 2 * H)], D, 5, 60), { granted: true, until: D + 5 * M });
  assert.deepEqual(ask([h("b.com", D - H), h("c.com", D - M)], D, 5, 60), { granted: false, reason: "quota", retryAt: D + 23 * H });
  assert.deepEqual(ask([h("b.com", D), h("a.com", D + 2 * H)], D + H), { granted: true, until: D + H + 5 * M });
});

const set = (windows: { days: number[]; start: number; end: number }[], blocked: string[] = [], limits: Record<string, number> = {}) =>
  ({ blocked, limits, windows });
const w = (days: number[], start: number, end: number) => ({ days, start, end });

test("weakenings: sites and limits", () => {
  const before = set([], ["b.com", "a.com", "b.com"], { "z.com": 5, "c.com": 10, "d.com": 10 });
  const after = set([], ["n.com"], { "c.com": 20, "d.com": 5, "e.com": 1 });
  assert.deepEqual(findWeakenings(before, after), ["unblocked:a.com", "unblocked:b.com", "limit-raised:c.com", "limit-removed:z.com"]);
});

test("weakenings: schedule coverage", () => {
  assert.deepEqual(findWeakenings(set([w([1], 540, 1020)]), set([w([1], 540, 700), w([1], 700, 1020)])), []);
  assert.deepEqual(findWeakenings(set([w([6], 1380, 60)]), set([w([6], 1380, 1440), w([0], 0, 60)])), []);
  assert.deepEqual(findWeakenings(set([w([6], 1380, 60)]), set([w([6], 1380, 1440)])), ["schedule-reduced"]);
  assert.deepEqual(findWeakenings(set([w([2], 100, 100)]), set([])), []);
});

test("badge", () => {
  assert.equal(formatBadge(-5), "0");
  assert.equal(formatBadge(59999), "<1m");
  assert.equal(formatBadge(59 * M + 1), "1h");
  assert.equal(formatBadge(12 * H + 30 * M), "12h");
  assert.throws(() => formatBadge(NaN), RangeError);
});
