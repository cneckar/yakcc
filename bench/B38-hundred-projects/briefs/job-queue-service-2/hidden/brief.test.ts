import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCron, nextCronTime, dueRuns, recoverStalled, enqueueUnique, resolveDependencies, queueReport } from "../src/index.ts";

const T = (s: string) => Date.parse(s);

test("parseCron", () => {
  assert.deepEqual(parseCron("  5,1-3,2   10-20/5 */10 06 0 "), { minutes: [1, 2, 3, 5], hours: [10, 15, 20], daysOfMonth: [1, 11, 21, 31], months: [6], daysOfWeek: [0] });
  for (const bad of ["* * * *", "* * * * * *", "60 * * * *", "* * 0 * *", "* * * * 7", "5/2 * * * *", "*/0 * * * *", "5-1 * * * *", "* * * * MON", "1,,2 * * * *"])
    assert.throws(() => parseCron(bad), RangeError, bad);
});

test("nextCronTime", () => {
  assert.equal(nextCronTime("30 9 * * *", T("2027-01-02T09:30:00Z")), T("2027-01-03T09:30:00Z"));
  assert.equal(nextCronTime("30 9 * * *", T("2027-01-02T09:29:59.999Z")), T("2027-01-02T09:30:00Z"));
  assert.equal(nextCronTime("0 0 13 * 5", T("2027-01-02T00:00:00Z")), T("2027-01-08T00:00:00Z"));
  assert.equal(nextCronTime("0 0 13 * 5", T("2027-01-08T00:00:00Z")), T("2027-01-13T00:00:00Z"));
  assert.equal(nextCronTime("0 0 * * 5", T("2027-01-08T00:00:00Z")), T("2027-01-15T00:00:00Z"));
  // "*/2" is not "*", so either day field may match: 4 Jan 2027 is a Monday with an even date.
  assert.equal(nextCronTime("0 0 */2 * 1", T("2027-01-03T00:00:00Z")), T("2027-01-04T00:00:00Z"));
  assert.equal(nextCronTime("0 0 29 2 *", T("2027-01-01T00:00:00Z")), T("2028-02-29T00:00:00Z"));
  assert.equal(nextCronTime("0 0 30 2 *", 0), null);
  assert.throws(() => nextCronTime("nope", 0), RangeError);
});

test("dueRuns", () => {
  const base = { anchor: 1000, every: 100, lastRun: 1100, now: 1400 } as const;
  assert.deepEqual(dueRuns({ ...base, policy: "all" }), { run: [1200, 1300, 1400], skipped: 0, nextAt: 1500 });
  assert.deepEqual(dueRuns({ ...base, lastRun: 1150, policy: "all", maxRuns: 2 }), { run: [1300, 1400], skipped: 1, nextAt: 1500 });
  assert.deepEqual(dueRuns({ ...base, policy: "all", maxRuns: 0 }), { run: [], skipped: 3, nextAt: 1500 });
  assert.deepEqual(dueRuns({ ...base, lastRun: null, policy: "latest", maxRuns: 0 }), { run: [1400], skipped: 4, nextAt: 1500 });
  assert.deepEqual(dueRuns({ ...base, policy: "none" }), { run: [], skipped: 3, nextAt: 1500 });
  assert.deepEqual(dueRuns({ ...base, lastRun: null, now: 500, policy: "all" }), { run: [], skipped: 0, nextAt: 1000 });
  assert.throws(() => dueRuns({ ...base, every: 0, policy: "all" }), RangeError);
  assert.throws(() => dueRuns({ ...base, policy: "none", maxRuns: -1 }), RangeError);
});

test("recoverStalled", () => {
  const input = [
    { id: "a", state: "active" as const, stalls: 0, leaseExpiresAt: 50 },
    { id: "b", state: "active" as const, stalls: 1, leaseExpiresAt: 10 },
    { id: "c", state: "active" as const, stalls: 0, leaseExpiresAt: 51 },
    { id: "d", state: "completed" as const, stalls: 0 },
  ];
  const copy = structuredClone(input);
  assert.deepEqual(recoverStalled(input, 50, 1), {
    jobs: [{ id: "a", state: "waiting", stalls: 1 }, { id: "b", state: "failed", stalls: 2, error: "stalled" }, input[2], input[3]],
    requeued: ["a"], failed: ["b"],
  });
  assert.deepEqual(input, copy);
});

test("enqueueUnique", () => {
  const J = [{ id: "1", key: "k", state: "delayed" as const, runAt: 500, payload: "old" }];
  const inc = { id: "2", key: "k", runAt: 100, payload: "new" };
  assert.deepEqual(enqueueUnique(J, inc, "ignore", 100), { jobs: J, outcome: "ignored", id: "1" });
  assert.deepEqual(enqueueUnique(J, inc, "replace", 100), { jobs: [{ ...J[0], runAt: 100, payload: "new", state: "waiting" }], outcome: "replaced", id: "1" });
  assert.deepEqual(enqueueUnique(J, inc, "debounce", 100), { jobs: [{ ...J[0], payload: "new" }], outcome: "debounced", id: "1" });
  assert.equal(J[0].payload, "old");
  const active = [{ ...J[0], state: "active" as const }];
  assert.deepEqual(enqueueUnique(active, inc, "replace", 100), { jobs: active, outcome: "ignored", id: "1" });
  const done = [{ ...J[0], state: "completed" as const }];
  assert.deepEqual(enqueueUnique(done, inc, "ignore", 100), { jobs: [done[0], { ...inc, state: "waiting" }], outcome: "added", id: "2" });
  const plain = { id: "3", runAt: 101, payload: 1 };
  assert.deepEqual(enqueueUnique(J, plain, "replace", 100), { jobs: [J[0], { ...plain, state: "delayed" }], outcome: "added", id: "3" });
  assert.throws(() => enqueueUnique(done, { ...inc, id: "1" }, "ignore", 100), Error);
});

test("resolveDependencies", () => {
  type S = "blocked" | "waiting" | "active" | "completed" | "failed" | "cancelled";
  const j = (id: string, state: S, ...dependsOn: string[]) => ({ id, dependsOn, state });
  const states = (r: { jobs: { state: string }[] }) => r.jobs.map((x) => x.state);
  const a = resolveDependencies([j("a", "completed"), j("b", "blocked", "a"), j("c", "blocked", "b"), j("d", "blocked"), j("e", "blocked", "a", "f"), j("f", "active", "gone")]);
  assert.deepEqual(states(a), ["completed", "waiting", "blocked", "waiting", "blocked", "active"]);
  assert.deepEqual(a.unblocked, ["b", "d"]);
  assert.deepEqual(a.cancelled, []);
  const b = resolveDependencies([j("z", "blocked", "y"), j("y", "blocked", "x"), j("x", "blocked", "gone"), j("f", "failed"), j("g", "blocked", "f"), j("k", "cancelled"), j("h", "blocked", "k")]);
  assert.deepEqual(b.cancelled, ["z", "y", "x", "g", "h"]);
  const c = resolveDependencies([j("t", "blocked", "p"), j("p", "blocked", "q"), j("q", "blocked", "p"), j("s", "blocked", "s")]);
  assert.deepEqual(states(c), ["cancelled", "cancelled", "cancelled", "cancelled"]);
});

test("queueReport", () => {
  assert.deepEqual(queueReport([], 1000, 100), { counts: { delayed: 0, waiting: 0, active: 0, completed: 0, failed: 0 }, oldestWaitingAge: null, failureRate: null, p95Duration: null });
  const fin = (state: "completed" | "failed", finishedAt: number, d: number) => ({ state, enqueuedAt: 0, startedAt: finishedAt - d, finishedAt });
  const r = queueReport([
    { state: "waiting", enqueuedAt: 800 }, { state: "waiting", enqueuedAt: 400 }, { state: "delayed", enqueuedAt: 0 },
    fin("completed", 1000, 30), fin("completed", 950, 10), fin("failed", 960, 999),
    fin("completed", 900, 500), fin("completed", 1001, 500),
  ], 1000, 100);
  assert.deepEqual(r.counts, { delayed: 1, waiting: 2, active: 0, completed: 4, failed: 1 });
  assert.equal(r.oldestWaitingAge, 600);
  assert.equal(r.failureRate, 0.3333);
  assert.equal(r.p95Duration, 30);
  const many = Array.from({ length: 20 }, (_, i) => fin("completed", 1000, 20 - i));
  assert.equal(queueReport(many, 1000, 100).p95Duration, 19);
});
