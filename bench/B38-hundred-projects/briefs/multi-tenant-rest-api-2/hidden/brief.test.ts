import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolveTenant, consumeRateLimit, checkIdempotency,
  evaluatePreconditions, applyPatch, checkQuota,
} from "../src/index.ts";

const req = (host: string, path = "/x", headers: Record<string, string> = {}) =>
  resolveTenant({ host, path, headers }, "example.com");

test("tenant: sources, priority, none and errors", () => {
  assert.deepEqual(req("Acme.Example.com:8080"), { slug: "acme", source: "subdomain", path: "/x" });
  assert.deepEqual(req("acme.example.com", "/t/ACME", { "X-Tenant-ID": " Acme " }), { slug: "acme", source: "header", path: "/" });
  assert.deepEqual(req("www.example.com", "/t/globex/users", { "x-tenant-id": "  " }), { slug: "globex", source: "path", path: "/users" });
  assert.deepEqual([req("a.acme.example.com", "/T/globex"), req("api.example.com", "/t/")], [null, null]);
  assert.throws(() => req("acme.example.com", "/t/globex"), { code: "tenant_mismatch" });
  assert.throws(() => req("acme.example.com", "/t/bad-"), { code: "invalid_tenant" });
  assert.throws(() => req("example.com", "/x", { "x-tenant-id": "ab" }), { code: "invalid_tenant" });
});

const cfg = { capacity: 10, refillPerSecond: 2 };

test("rate limit", () => {
  assert.deepEqual(consumeRateLimit(null, cfg, 5000), { allowed: true, state: { tokens: 9, updatedAt: 5000 }, remaining: 9, retryAfterSeconds: 0 });
  const state = Object.freeze({ tokens: 0, updatedAt: 1000 });
  assert.deepEqual(consumeRateLimit(state, cfg, 1750, 4), { allowed: false, state: { tokens: 1.5, updatedAt: 1750 }, remaining: 1, retryAfterSeconds: 2 });
  const capped = consumeRateLimit({ tokens: 5, updatedAt: 0 }, cfg, 60000, 10);
  const skewed = consumeRateLimit({ tokens: 3, updatedAt: 9000 }, cfg, 1000);
  assert.deepEqual([capped.state, skewed.state], [{ tokens: 0, updatedAt: 60000 }, { tokens: 2, updatedAt: 9000 }]);
  assert.equal(consumeRateLimit(null, cfg, 0, 11).retryAfterSeconds, null);
  for (const [refillPerSecond, cost] of [[2, 0], [0, 1]]) {
    assert.throws(() => consumeRateLimit(null, { capacity: 10, refillPerSecond }, 0, cost), RangeError);
  }
});

const base = { tenantId: "t1", key: "abc", method: "POST", path: "/orders", body: { a: 1, b: [1, 2] } };
const rec = { ...base, createdAt: 1000, response: { status: 201, body: { id: "o1" } } };

test("idempotency", () => {
  assert.deepEqual(checkIdempotency([rec], { ...base, method: "post", body: { b: [1, 2], a: 1 } }, 2000, 5000), { action: "replay", status: 201, body: { id: "o1" } });
  assert.deepEqual(checkIdempotency([rec], { ...base, tenantId: "t2" }, 2000, 5000), { action: "proceed" });
  assert.deepEqual(checkIdempotency([rec], base, 6000, 5000), { action: "proceed" });
  assert.deepEqual(checkIdempotency([], { ...base, method: "get", key: "" }, 0, 5000), { action: "proceed" });
  const pending = { ...rec, response: null };
  assert.deepEqual(checkIdempotency([pending], base, 2000, 5000), { action: "conflict", reason: "in_progress" });
  assert.deepEqual(checkIdempotency([pending], { ...base, body: { a: 1, b: [2, 1] } }, 2000, 5000), { action: "conflict", reason: "payload_mismatch" });
  assert.throws(() => checkIdempotency([], { ...base, key: "a b" }, 0, 5000), { code: "invalid_key" });
  assert.throws(() => checkIdempotency([], { ...base, key: "k".repeat(256) }, 0, 5000), { code: "invalid_key" });
});

test("preconditions", () => {
  const cur = { version: 3 };
  assert.equal(evaluatePreconditions("get", { ifNoneMatch: 'W/"v3"' }, cur), "not_modified");
  assert.equal(evaluatePreconditions("PATCH", { ifMatch: '"v1", "v3"' }, cur), "ok");
  assert.equal(evaluatePreconditions("PATCH", { ifMatch: 'W/"v3"' }, cur), "precondition_failed");
  assert.equal(evaluatePreconditions("PUT", { ifMatch: "*" }, null), "precondition_failed");
  assert.equal(evaluatePreconditions("PUT", { ifNoneMatch: "*" }, cur), "precondition_failed");
  assert.equal(evaluatePreconditions("PUT", { ifNoneMatch: "*" }, null), "ok");
  assert.equal(evaluatePreconditions("delete", {}, cur), "precondition_required");
  assert.equal(evaluatePreconditions("POST", {}, cur), "ok");
});

test("patch", () => {
  const resource = { id: "p1", name: "Old", tags: ["a"], meta: { a: 1, b: 2 }, version: 4 };
  const copy = structuredClone(resource);
  assert.deepEqual(
    applyPatch(resource, { name: "Old", meta: { a: null, c: { d: 1, e: null } }, tags: ["b"], note: null }, { writable: ["name", "meta", "tags", "note"], nullable: ["note"] }),
    { resource: { id: "p1", name: "Old", tags: ["b"], meta: { b: 2, c: { d: 1 } }, note: null, version: 5 }, changed: ["meta", "note", "tags"] },
  );
  assert.deepEqual(resource, copy);
  assert.deepEqual(applyPatch(resource, { meta: { b: 2 } }, { writable: ["meta"], nullable: [] }), { resource: copy, changed: [] });
  assert.throws(() => applyPatch({ id: "p1", name: "x" }, { other: 1, name: null, id: "p1" }, { writable: ["name", "id"], nullable: [] }), {
    code: "invalid_patch",
    fields: [{ field: "id", reason: "read_only" }, { field: "name", reason: "not_nullable" }, { field: "other", reason: "read_only" }],
  });
  assert.throws(() => applyPatch({}, [1], { writable: [], nullable: [] }), { code: "invalid_patch", fields: [] });
});

test("quota", () => {
  const plans = { free: { projects: 3, seats: null } };
  const active = { plan: "free", status: "active" as const };
  const overrides = { projects: null };
  assert.deepEqual(checkQuota(plans, active, "projects", 2, 2), { allowed: false, limit: 3, remaining: 1, reason: "limit_exceeded" });
  assert.deepEqual(checkQuota(plans, active, "exports", 0), { allowed: false, limit: 0, remaining: 0, reason: "limit_exceeded" });
  assert.deepEqual(checkQuota(plans, { ...active, overrides }, "projects", 50), { allowed: true, limit: null, remaining: null });
  assert.deepEqual(checkQuota(plans, { plan: "free", status: "past_due", overrides }, "projects", 5), { allowed: false, limit: 3, remaining: 0, reason: "limit_exceeded" });
  assert.deepEqual(checkQuota(plans, { plan: "free", status: "suspended" }, "projects", 0), { allowed: false, limit: 3, remaining: 0, reason: "suspended" });
  assert.throws(() => checkQuota(plans, { plan: "gold", status: "suspended" }, "projects", 0), { code: "unknown_plan" });
  assert.throws(() => checkQuota(plans, active, "projects", 0, 1.5), RangeError);
});
