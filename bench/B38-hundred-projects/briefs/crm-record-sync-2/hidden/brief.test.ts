import { test } from "node:test";
import assert from "node:assert/strict";
import { toRemote, fromRemote, coalesceChanges, nextBatch, filterEchoes, pairRecords, planRetry } from "../src/index.ts";

const C = { baseMs: 1000, maxMs: 5000, maxAttempts: 6 };
const ch = (id: string, seq: number, op: "create" | "update" | "delete", fields: Record<string, string | null> = {}) => ({ id, seq, op, fields });
const c = (id: string, email: string | null, remoteId: string | null = null) => ({ id, email, remoteId });

test("toRemote", () => {
  const crm = { firstName: " Ada ", lastName: "King \t Lovelace", email: " Ada@Example.COM ", phone: "+44 (20) 7946-0958", subscribed: true };
  assert.deepStrictEqual(toRemote(crm), { fullName: "Ada King Lovelace", emailAddress: "ada@example.com", phoneNumber: "+442079460958", status: "active" });
  assert.deepStrictEqual(toRemote({ firstName: "", lastName: "Cher", email: "c@x.io", phone: "123", subscribed: false }), { fullName: "Cher", emailAddress: "c@x.io", status: "unsubscribed" });
  for (const email of ["a@@x.io", "@x.io", "a b@x.io"]) assert.throws(() => toRemote({ ...crm, email }), RangeError);
});

test("fromRemote", () => {
  assert.deepStrictEqual(fromRemote({ fullName: "  Grace  Brewster Hopper ", emailAddress: "G@navy.mil", phoneNumber: "555.010.9999", status: "active" }), { firstName: "Grace", lastName: "Brewster Hopper", email: "g@navy.mil", phone: "5550109999", subscribed: true });
  assert.deepStrictEqual(fromRemote({ fullName: "  ", emailAddress: "p@x.io", phoneNumber: "1234567890123456", status: "unsubscribed" }), { firstName: "", lastName: "", email: "p@x.io", phone: null, subscribed: false });
  assert.throws(() => fromRemote({ fullName: "A", emailAddress: "nope", status: "active" }), RangeError);
});

test("coalesce merges out of order and ignores redelivery", () => {
  assert.deepStrictEqual(
    coalesceChanges([ch("a", 2, "update", { city: null }), ch("a", 1, "create", { name: "Ann", city: "Rome" }), ch("a", 2, "update", { city: "Bad" })]),
    [ch("a", 2, "create", { name: "Ann", city: null })]);
});

test("coalesce deletes", () => {
  assert.deepStrictEqual(
    coalesceChanges([ch("b", 1, "create"), ch("c", 2, "update", { x: "1" }), ch("b", 3, "delete"), ch("c", 4, "delete"), ch("b", 5, "update", { y: "2" })]),
    [ch("c", 4, "delete")]);
  assert.deepStrictEqual(
    coalesceChanges([ch("e", 1, "delete"), ch("e", 2, "create", { n: "E" }), ch("d", 1, "delete"), ch("d", 2, "update", { n: "D" })]),
    [ch("d", 2, "delete"), ch("e", 2, "update", { n: "E" })]);
  assert.deepStrictEqual(
    coalesceChanges([ch("f", 1, "create", { old: "1" }), ch("f", 2, "delete"), ch("f", 3, "create", { n: "F" })]),
    [ch("f", 3, "create", { n: "F" })]);
});

test("nextBatch", () => {
  const R = [{ id: "b", updatedAt: 10 }, { id: "a", updatedAt: 10 }, { id: "c", updatedAt: 20 }];
  assert.deepStrictEqual(nextBatch(R, null, 1, 100), { batch: [{ id: "a", updatedAt: 10 }], cursor: { updatedAt: 10, id: "a" }, hasMore: true });
  assert.deepStrictEqual(nextBatch(R, { updatedAt: 10, id: "a" }, 5, 15), { batch: [{ id: "b", updatedAt: 10 }], cursor: { updatedAt: 10, id: "b" }, hasMore: false });
  assert.deepStrictEqual(nextBatch(R, { updatedAt: 20, id: "c" }, 5, 100), { batch: [], cursor: { updatedAt: 20, id: "c" }, hasMore: false });
  assert.equal(nextBatch(R, null, 3, 20).hasMore, false);
  assert.deepStrictEqual(R.map((r) => r.id), ["b", "a", "c"]);
  assert.throws(() => nextBatch(R, null, 0, 100), RangeError);
  assert.throws(() => nextBatch(R, null, 1.5, 100), RangeError);
});

test("filterEchoes consumes once, oldest first", () => {
  const newer = { id: "1", fields: { a: "x" }, writtenAt: 120 };
  const older = { id: "1", fields: { a: "x", b: "y" }, writtenAt: 100 };
  const one = { id: "1", fields: { a: "x" } };
  assert.deepStrictEqual(filterEchoes([one], [newer, older], 150, 1000), { changes: [], pending: [newer] });
  assert.deepStrictEqual(filterEchoes([one, one], [older], 150, 1000), { changes: [one], pending: [] });
});

test("filterEchoes non-matches and expiry", () => {
  const p = { id: "1", fields: { a: "x" }, writtenAt: 50 };
  const changes = [{ id: "1", fields: { a: "x", b: "y" } }, { id: "1", fields: {} }, { id: "2", fields: { a: "x" } }];
  assert.deepStrictEqual(filterEchoes(changes, [p], 150, 100), { changes, pending: [p] });
  const one = { id: "1", fields: { a: "x" } };
  assert.deepStrictEqual(filterEchoes([one], [p], 151, 100), { changes: [one], pending: [] });
});

test("pairRecords links and email", () => {
  assert.deepStrictEqual(
    pairRecords([c("c1", "A@x.io "), c("c2", null, "r2"), c("c3", "b@x.io", "r2"), c("c4", " ")],
      [{ id: "r1", email: "a@x.io" }, { id: "r2", email: "z@x.io" }, { id: "r3", email: "B@x.io" }, { id: "r4", email: "" }]),
    { pairs: [{ crmId: "c1", remoteId: "r1", via: "email" }, { crmId: "c2", remoteId: "r2", via: "link" }, { crmId: "c3", remoteId: "r3", via: "email" }], unmatchedCrm: ["c4"], unmatchedRemote: ["r4"], ambiguous: [] });
});

test("pairRecords ambiguity and one-sided duplicates", () => {
  assert.deepStrictEqual(
    pairRecords([c("c1", "z@x.io"), c("c2", "Z@x.io", "gone"), c("c3", "d@x.io"), c("c4", "q@x.io"), c("c5", "q@x.io")],
      [{ id: "r1", email: "z@x.io" }, { id: "r2", email: "d@x.io" }, { id: "r3", email: "D@x.io" }]),
    { pairs: [], unmatchedCrm: ["c4", "c5"], unmatchedRemote: [], ambiguous: ["d@x.io", "z@x.io"] });
});

test("planRetry outcomes", () => {
  assert.deepStrictEqual(planRetry({ status: 500 }, 3, C, 0.5), { action: "retry", delayMs: 3000 });
  assert.deepStrictEqual(planRetry({ status: 0 }, 5, C, 0), { action: "retry", delayMs: 2500 });
  assert.deepStrictEqual(planRetry({ status: 408 }, 1, { ...C, baseMs: 101 }, 0.5), { action: "retry", delayMs: 75 });
  assert.deepStrictEqual(planRetry({ status: 409 }, 1, C, 0), { action: "refetch" });
  assert.deepStrictEqual(planRetry({ status: 412 }, 6, C, 0), { action: "fail", reason: "exhausted" });
  for (const status of [404, 501]) assert.deepStrictEqual(planRetry({ status }, 9, C, 0), { action: "fail", reason: "permanent" });
});

test("planRetry retry-after and errors", () => {
  assert.deepStrictEqual(planRetry({ status: 429, retryAfterSeconds: 30 }, 1, C, 0), { action: "retry", delayMs: 30000 });
  assert.deepStrictEqual(planRetry({ status: 503, retryAfterSeconds: 1 }, 3, C, 0), { action: "retry", delayMs: 2000 });
  assert.deepStrictEqual(planRetry({ status: 500, retryAfterSeconds: 30 }, 1, C, 0), { action: "retry", delayMs: 500 });
  assert.throws(() => planRetry({ status: 500 }, 0, C, 0), RangeError);
  assert.throws(() => planRetry({ status: 500 }, 1, C, 1), RangeError);
});
