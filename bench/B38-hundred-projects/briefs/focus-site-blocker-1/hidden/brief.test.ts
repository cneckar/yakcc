import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSite, matchSite, isScheduleActive, buildSessions, dailyTotals, checkAccess, topSites } from "../src/index.ts";

const win = (days: number[], start: string, end: string) => ({ days, start, end });

test("parseSite", () => {
  const good = ["  HTTPS://user@WWW.Example.com:8080/a?b#c ", "news.bbc.co.uk./sport", "example.com?next=http://other.org"];
  assert.deepEqual(good.map((s) => parseSite(s)), ["example.com", "news.bbc.co.uk", "example.com"]);
  const bad = ["chrome://extensions", "ftp://a.com", "localhost:3000", "www.com", "-a.com", "a..com", "a_b.com", "a.com:x"];
  assert.deepEqual(bad.map((s) => parseSite(s)), bad.map(() => null));
  const long = "a".repeat(63) + ".com";
  assert.deepEqual([parseSite(long), parseSite("a" + long)], [long, null]);
});

test("matchSite hosts and paths", () => {
  assert.deepEqual(["https://old.reddit.com/r/all", "https://notreddit.com"].map((u) => matchSite(u, ["reddit.com"])), ["reddit.com", null]);
  const p = "https://www.a.com/r//";
  const urls = ["a.com/r", "a.com/r/x?q=1", "a.com/rx", "a.com/R", "a.com"];
  assert.deepEqual(urls.map((u) => matchSite(u, [p])), [p, p, null, null, null]);
  assert.equal(matchSite("a.com/any/thing", ["bad", "a.com/"]), "a.com/");
  assert.equal(matchSite("chrome://a.com", ["a.com"]), null);
});

test("matchSite precedence", () => {
  const cases: [string, string[]][] = [
    ["https://reddit.com/r/programming/top", ["reddit.com", "!reddit.com/r/programming"]],
    ["https://m.youtube.com/shorts/abc", ["!youtube.com", "m.youtube.com/shorts/"]],
    ["m.a.com/x/y", ["!a.com/x/y", "m.a.com"]],
    ["a.com", ["a.com", "!a.com"]],
    ["a.com", ["www.a.com", "a.com"]],
  ];
  assert.deepEqual(cases.map(([u, p]) => matchSite(u, p)), [null, "m.youtube.com/shorts/", "m.a.com", null, "www.a.com"]);
});

test("isScheduleActive", () => {
  const w = [win([1], "09:00", "17:00")];
  assert.deepEqual(["08:59", "09:00", "16:59", "17:00"].map((time) => isScheduleActive(w, { day: 1, time })), [false, true, true, false]);
  assert.equal(isScheduleActive(w, { day: 2, time: "10:00" }), false);
  const n = [win([6], "22:00", "02:00")];
  const moments = [{ day: 6, time: "23:00" }, { day: 0, time: "01:59" }, { day: 0, time: "02:00" }, { day: 6, time: "01:00" }];
  assert.deepEqual(moments.map((m) => isScheduleActive(n, m)), [true, true, false, false]);
  assert.deepEqual([
    isScheduleActive([win([1], "09:00", "09:00")], { day: 1, time: "09:00" }),
    isScheduleActive([win([1], "00:00", "24:00")], { day: 1, time: "23:59" }),
    isScheduleActive([], { day: 1, time: "10:00" }),
  ], [false, true, false]);
});

test("isScheduleActive errors", () => {
  const at = { day: 1, time: "10:00" };
  assert.throws(() => isScheduleActive([win([1], "00:00", "24:00"), win([1], "9:00", "10:00")], at), RangeError);
  assert.throws(() => isScheduleActive([win([7], "09:00", "10:00")], at), RangeError);
  assert.throws(() => isScheduleActive([win([1], "24:00", "10:00")], at), RangeError);
  assert.throws(() => isScheduleActive([], { day: 1, time: "24:00" }), RangeError);
});

test("buildSessions", () => {
  assert.deepEqual(
    buildSessions([{ at: 0, url: "https://a.com/x" }, { at: 10, url: "https://www.a.com/y" }, { at: 30, url: null }], 100, 60),
    [{ site: "a.com", start: 0, end: 30 }],
  );
  const events = [{ at: 500, url: "b.com" }, { at: 0, url: "a.com" }];
  assert.deepEqual(buildSessions(events, 1000, 200), [{ site: "a.com", start: 0, end: 200 }, { site: "b.com", start: 500, end: 700 }]);
  assert.equal(events[0].at, 500);
  assert.deepEqual(
    buildSessions([{ at: 0, url: "x.com" }, { at: 0, url: "a.com" }, { at: 10, url: "chrome://tabs" }, { at: 20, url: "a.com" }, { at: 50, url: "b.com" }], 50, 100),
    [{ site: "a.com", start: 0, end: 10 }, { site: "a.com", start: 20, end: 50 }],
  );
  assert.deepEqual(buildSessions([{ at: 0, url: "a.com" }, { at: 60, url: "a.com" }], 200, 60), [{ site: "a.com", start: 0, end: 120 }]);
  assert.throws(() => buildSessions([], 10, 0), RangeError);
});

test("dailyTotals", () => {
  const s = [{ site: "a.com", start: 1772323140000, end: 1772323320000 }];
  assert.deepEqual(dailyTotals(s, 0), { "2026-02-28": { "a.com": 60000 }, "2026-03-01": { "a.com": 120000 } });
  assert.deepEqual(dailyTotals(s, 60), { "2026-03-01": { "a.com": 180000 } });
  assert.deepEqual(dailyTotals(s, -60), { "2026-02-28": { "a.com": 180000 } });
  const m = 1772323200000;
  const d = 86400000;
  assert.deepEqual(
    dailyTotals([{ site: "a.com", start: m - 1000, end: m + d }, { site: "a.com", start: m, end: m + 5 }, { site: "b.com", start: m, end: m }], 0),
    { "2026-02-28": { "a.com": 1000 }, "2026-03-01": { "a.com": d + 5 } },
  );
});

const base = {
  now: { day: 1, time: "10:00" },
  blockList: ["x.com", "!x.com/work"],
  schedule: [win([1], "09:00", "17:00")],
  limits: { "youtube.com": 30 } as Record<string, number>,
  usedToday: { "youtube.com": 600000, "m.youtube.com": 300000, "notyoutube.com": 9999999 } as Record<string, number>,
};

test("checkAccess", () => {
  assert.deepEqual(checkAccess({ ...base, url: "https://x.com/home" }), { blocked: true, reason: "schedule", rule: "x.com" });
  assert.deepEqual(checkAccess({ ...base, url: "https://x.com/home", now: { day: 1, time: "18:00" } }), { blocked: false, remainingMs: null });
  assert.deepEqual(checkAccess({ ...base, url: "https://www.youtube.com/" }), { blocked: false, remainingMs: 900000 });
  assert.deepEqual(checkAccess({ ...base, url: "chrome://newtab" }), { blocked: false, remainingMs: null });
  assert.deepEqual(checkAccess({ ...base, url: "m.youtube.com", limits: { "youtube.com": 15 } }), { blocked: true, reason: "limit", rule: "youtube.com" });
  assert.deepEqual(checkAccess({ ...base, url: "m.youtube.com", limits: { "youtube.com": 30, "m.youtube.com": 6 } }), { blocked: false, remainingMs: 60000 });
  assert.deepEqual(checkAccess({ ...base, url: "m.youtube.com", limits: { "youtube.com": 1, "m.youtube.com": 0 } }), { blocked: true, reason: "limit", rule: "m.youtube.com" });
  assert.deepEqual(checkAccess({ ...base, url: "x.com/work", limits: { "x.com": 0 } }), { blocked: true, reason: "limit", rule: "x.com" });
});

test("topSites", () => {
  assert.deepEqual(
    topSites({ "a.com": 59999, "b.com": 3900000, "c.com": 0 }, 5),
    [{ site: "b.com", ms: 3900000, label: "1h 5m" }, { site: "a.com", ms: 59999, label: "59s" }],
  );
  assert.deepEqual(
    topSites({ "c.com": 120000, "a.com": 120000, "b.com": 7200000, "d.com": 1000 }, 2),
    [{ site: "b.com", ms: 7200000, label: "2h" }, { site: "a.com", ms: 120000, label: "2m" }, { site: "other", ms: 121000, label: "2m" }],
  );
  assert.deepEqual(topSites({ "a.com": 90000000, "b.com": 999, "c.com": -5 }, 2).map((r) => r.label), ["25h", "0s"]);
  assert.deepEqual(topSites({ "a.com": 5000, "b.com": 4000, "c.com": 4000 }, 1).map((r) => r.site), ["a.com", "other"]);
  assert.throws(() => topSites({}, 0), RangeError);
  assert.throws(() => topSites({}, 1.5), RangeError);
});
