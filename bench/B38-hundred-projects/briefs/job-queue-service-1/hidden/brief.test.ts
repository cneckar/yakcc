import { test } from "node:test";
import assert from "node:assert/strict";
import { backoffDelay, createJob, selectJobs, failJob, recoverStalled, nextCronTime, summarizeJobs } from "../src/index.ts";

const job = (o: any = {}): any => ({
  id: "a", type: "t", payload: null, priority: 0, state: "pending", attempts: 0, maxAttempts: 3,
  backoff: { type: "exponential", baseMs: 100 }, createdAt: 0, runAt: 0,
  startedAt: null, finishedAt: null, lastError: null, ...o,
});
const active = (o: any = {}) => job({ state: "active", attempts: 2, startedAt: 50, ...o });
const ids = (js: any[]) => js.map((j) => j.id);

test("backoffDelay", () => {
  assert.equal(backoffDelay({ type: "exponential", baseMs: 1000, maxMs: 5000, jitter: 0.5 }, 4, 0.5), 3750);
  assert.equal(backoffDelay({ type: "fixed", baseMs: 200, maxMs: 150 }, 9), 150);
  assert.equal(backoffDelay({ type: "fixed", baseMs: 101, jitter: 0.5 }, 1, 0.5), 75);
  assert.throws(() => backoffDelay({ type: "fixed", baseMs: 1 }, 0), RangeError);
  assert.throws(() => backoffDelay({ type: "fixed", baseMs: 1, jitter: 0.5 }, 1), RangeError);
  assert.throws(() => backoffDelay({ type: "fixed", baseMs: 1, jitter: 0.5 }, 1, 1), RangeError);
});

test("createJob", () => {
  assert.deepEqual(createJob({ id: "a", type: "email", priority: undefined }, 5000),
    job({ type: "email", backoff: { type: "exponential", baseMs: 1000, maxMs: 60000 }, createdAt: 5000, runAt: 5000 }));
  assert.deepEqual(createJob({ id: "a", type: "t", delayMs: 250, priority: -2, backoff: { type: "fixed", baseMs: 10 } }, 1000),
    job({ priority: -2, backoff: { type: "fixed", baseMs: 10 }, createdAt: 1000, runAt: 1250 }));
  assert.equal(createJob({ id: "a", type: "t", runAt: 5 }, 1000).runAt, 5);
  assert.throws(() => createJob({ id: "  ", type: "t" }, 0), RangeError);
  assert.throws(() => createJob({ id: "a", type: "t", delayMs: 1, runAt: 1 }, 0), RangeError);
  assert.throws(() => createJob({ id: "a", type: "t", maxAttempts: 0 }, 0), RangeError);
  assert.throws(() => createJob({ id: "a", type: "t", backoff: { type: "fixed", baseMs: -1 } }, 0), RangeError);
});

test("selectJobs", () => {
  const input = [job({ id: "a", priority: 1 }), job({ id: "b", priority: 5 }), job({ id: "c", priority: 5 })];
  const copy = structuredClone(input);
  const r = selectJobs(input, 10, { concurrency: 2 });
  assert.deepEqual(r.claimed, [job({ id: "b", priority: 5, state: "active", attempts: 1, startedAt: 10 }),
    job({ id: "c", priority: 5, state: "active", attempts: 1, startedAt: 10 })]);
  assert.deepEqual([r.jobs, input], [[copy[0], ...r.claimed], copy]);
  const order = [job({ id: "d", runAt: 5 }), job({ id: "c", createdAt: 2 }), job({ id: "b", createdAt: 1 }),
    job({ id: "B", createdAt: 2 }), job({ id: "late", runAt: 11, priority: 9 }), job({ id: "now", runAt: 10 })];
  assert.deepEqual(ids(selectJobs(order, 10, { concurrency: 9 }).claimed), ["b", "B", "c", "d", "now"]);
  const limited = [active({ id: "r", type: "x" }), job({ id: "a", type: "x", priority: 9 }), job({ id: "b" }), job({ id: "c" })];
  assert.deepEqual(ids(selectJobs(limited, 10, { concurrency: 2, typeLimits: { x: 1 } }).claimed), ["b"]);
  assert.deepEqual(selectJobs(limited, 10, { concurrency: 0 }).claimed, []);
  assert.throws(() => selectJobs([], 0, { concurrency: -1 }), RangeError);
  assert.throws(() => selectJobs([], 0, { concurrency: 1, typeLimits: { x: 1.5 } }), RangeError);
});

test("failJob", () => {
  assert.deepEqual(failJob(active(), "boom", 1000), active({ state: "pending", runAt: 1200, startedAt: null, lastError: "boom" }));
  assert.deepEqual(failJob(active(), "bad", 1000, { retryable: false }), active({ state: "failed", finishedAt: 1000, lastError: "bad" }));
  const jit = { type: "fixed", baseMs: 100, jitter: 1 };
  assert.equal(failJob(active({ attempts: 3, backoff: jit }), "e", 7).state, "failed");
  assert.equal(failJob(active({ backoff: jit }), "e", 1000, { random: 0.25 }).runAt, 1075);
  assert.throws(() => failJob(active({ backoff: jit }), "e", 1000), RangeError);
  assert.throws(() => failJob(job(), "e", 1), Error);
});

test("recoverStalled", () => {
  const x = active({ id: "x", startedAt: 1000, attempts: 1, maxAttempts: 2 });
  const y = active({ id: "y", startedAt: 0, attempts: 2, maxAttempts: 2 });
  const r = recoverStalled([y, x], 6000, 5000);
  assert.deepEqual([r.retriedIds, r.failedIds], [["x"], ["y"]]);
  assert.deepEqual(r.jobs, [
    { ...y, state: "failed", finishedAt: 6000, lastError: "stalled" },
    { ...x, state: "pending", runAt: 6000, startedAt: null, lastError: "stalled" },
  ]);
  assert.deepEqual(recoverStalled([x], 5999, 5000), { jobs: [x], retriedIds: [], failedIds: [] });
  assert.throws(() => recoverStalled([], 0, 0), RangeError);
});

test("nextCronTime", () => {
  assert.equal(nextCronTime("*/15 *", 0), 900000);
  assert.equal(nextCronTime("30 2", 9000000), 95400000);
  assert.equal(nextCronTime("  *   * ", 59999), 60000);
  assert.equal(nextCronTime("10-20/5,50 *", 20 * 60000), 50 * 60000);
  assert.equal(nextCronTime("05 1-3", 3 * 3600000 + 5 * 60000), 86400000 + 3600000 + 5 * 60000);
  for (const bad of ["*", "* * *", "60 *", "* 24", "5/2 *", "*/0 *", "5-1 *", "1,,2 *", "a *"]) {
    assert.throws(() => nextCronTime(bad, 0), RangeError, bad);
  }
  assert.throws(() => nextCronTime("* *", -1), RangeError);
});

test("summarizeJobs", () => {
  assert.deepEqual(summarizeJobs([], 100), {
    total: 0, counts: { ready: 0, delayed: 0, active: 0, completed: 0, failed: 0 },
    oldestReadyAgeMs: null, nextRunAt: null, failureRate: null, byType: {},
  });
  const done = (state: string) => job({ type: "b", state });
  assert.deepEqual(summarizeJobs([job({ runAt: 40 }), job({ runAt: 500 }), done("completed"), done("completed"), done("failed")], 100), {
    total: 5, counts: { ready: 1, delayed: 1, active: 0, completed: 2, failed: 1 },
    oldestReadyAgeMs: 60, nextRunAt: 500, failureRate: 0.3333, byType: { t: 2, b: 3 },
  });
  assert.equal(summarizeJobs([job({ runAt: 100 })], 100).oldestReadyAgeMs, 0);
});
