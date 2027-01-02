import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ApiError, parseBearerToken, authenticate, authorize, validateResourceInput,
  parsePageQuery, listResources, checkRateLimit,
} from "../src/index.ts";

// Returns the value, or a description of the ApiError thrown.
const run = (fn: () => unknown): any => {
  try {
    return fn();
  } catch (e) {
    if (!(e instanceof ApiError && e instanceof Error)) throw e;
    return e.status === 422 ? [`${e.status} ${e.code}`, e.details] : `${e.status} ${e.code}`;
  }
};

test("bearer token", () => {
  assert.equal(parseBearerToken("  bEaReR   x1.y_~+/-==  "), "x1.y_~+/-==");
  assert.deepEqual([undefined, "   "].map((h) => run(() => parseBearerToken(h))), Array(2).fill("401 missing_token"));
  const bad = ["Basic abc", "Bearer", "Bearer a b", "Bearer a=b", "Bearerabc", "Bearer a!"];
  assert.deepEqual(bad.map((h) => run(() => parseBearerToken(h))), Array(bad.length).fill("401 invalid_token"));
});

test("authenticate", () => {
  const base = { userId: "u1", orgId: "o1", role: "member" as const, expiresAt: 1000 };
  const s = [{ token: "t1", ...base }, { token: "t2", ...base, revoked: true }];
  assert.deepEqual(authenticate("t1", s, 999), { userId: "u1", orgId: "o1", role: "member" });
  assert.equal(run(() => authenticate("t1", s, 1000)), "401 token_expired");
  assert.deepEqual([run(() => authenticate("T1", s, 0)), run(() => authenticate("t2", s, 5000))], Array(2).fill("401 invalid_token"));
});

test("authorize", () => {
  const can = (role: any, action: any, ownerId: string, orgId = "o1") =>
    run(() => authorize({ userId: "u1", orgId: "o1", role }, action, { orgId, ownerId }));
  assert.deepEqual(
    [can("viewer", "read", "u2"), can("member", "read", "u2"), can("member", "create", "u2"),
      can("member", "update", "u1"), can("member", "delete", "u1"), can("admin", "delete", "u2")],
    Array(6).fill(undefined));
  assert.deepEqual(
    [can("viewer", "create", "u1"), can("viewer", "update", "u1"), can("member", "update", "u2"), can("member", "delete", "u2")],
    Array(4).fill("403 forbidden"));
  assert.equal(can("guest", "read", "u1"), "403 forbidden");
  assert.deepEqual([can("admin", "read", "u1", "o2"), can("guest", "delete", "u1", "o2")], Array(2).fill("404 not_found"));
});

const ten = Array.from({ length: 10 }, (_, i) => `t${i}`);
const check = (body: unknown, mode: "create" | "update") => run(() => validateResourceInput(body, mode));

test("validate input: accepted", () => {
  assert.deepEqual(check({ name: "  Report ", tags: ["B", "b ", "a"] }, "create"), { name: "Report", description: "", tags: ["b", "a"] });
  assert.deepEqual(check({ description: "  " }, "update"), { description: "" });
  const limits = { name: ` ${"x".repeat(80)} `, description: "d".repeat(500), tags: [...ten.slice(1), "y".repeat(30), "T1"] };
  assert.deepEqual(check(limits, "create"), { name: "x".repeat(80), description: "d".repeat(500), tags: limits.tags.slice(0, 10) });
});

test("validate input: rejected", () => {
  assert.deepEqual([[], null, "x", 3].map((b) => check(b, "create")), Array(4).fill("400 invalid_body"));
  assert.equal(check({}, "update"), "400 empty_update");
  assert.deepEqual(check({ orgId: "o2", description: 5 }, "create"), ["422 validation_failed", [
    { field: "description", reason: "type" }, { field: "name", reason: "required" }, { field: "orgId", reason: "unknown" },
  ]]);
  assert.deepEqual(check({ tags: ["", 3], name: "  ", description: "d".repeat(501) }, "update"), ["422 validation_failed", [
    { field: "description", reason: "length" }, { field: "name", reason: "length" }, { field: "tags", reason: "type" },
  ]]);
  const tagLength = ["422 validation_failed", [{ field: "tags", reason: "length" }]];
  assert.deepEqual(
    [[...ten, "extra"], [" "], ["y".repeat(31)]].map((tags) => check({ tags }, "update")),
    [tagLength, tagLength, tagLength]);
  assert.deepEqual(check({ name: "x".repeat(81) }, "create"), ["422 validation_failed", [{ field: "name", reason: "length" }]]);
});

test("page query", () => {
  assert.deepEqual(parsePageQuery({ other: "1", cursor: "" }), { limit: 20, sortField: "createdAt", direction: "desc", cursor: null });
  assert.deepEqual(parsePageQuery({ limit: "500", sort: "name", cursor: "xyz" }), { limit: 100, sortField: "name", direction: "asc", cursor: "xyz" });
  assert.deepEqual(parsePageQuery({ limit: "1", sort: "-name" }), { limit: 1, sortField: "name", direction: "desc", cursor: null });
  assert.deepEqual(["", "0", "-1", "2.5", "10a"].map((limit) => run(() => parsePageQuery({ limit }))), Array(5).fill("400 invalid_limit"));
  assert.deepEqual(["", "id", "--name"].map((sort) => run(() => parsePageQuery({ sort }))), Array(3).fill("400 invalid_sort"));
});

const rec = (id: string, name: string, createdAt: number, orgId = "o1") => ({ id, orgId, ownerId: "u1", name, createdAt });
const p = { userId: "u1", orgId: "o1", role: "viewer" as const };
const q = (sortField: any, direction: any, limit = 2, cursor: string | null = null) => ({ limit, sortField, direction, cursor });
const ids = (r: { data: { id: string }[] }) => r.data.map((x) => x.id);

test("listing order and isolation", () => {
  const rows = [rec("d", "beta", 5), rec("b", "beta", 5), rec("a", "Zed", 1), rec("x", "aaa", 9, "o2"), rec("c", "élan ✓", 7)];
  const copy = [...rows];
  assert.deepEqual(ids(listResources(rows, p, q("name", "asc", 10))), ["a", "b", "d", "c"]);
  assert.deepEqual(ids(listResources(rows, p, q("createdAt", "desc", 10))), ["c", "b", "d", "a"]);
  assert.deepEqual([rows, listResources(rows, p, q("name", "asc", 4)).nextCursor], [copy, null]);
  assert.deepEqual(listResources([], p, q("name", "asc")), { data: [], nextCursor: null });
});

test("cursor paging", () => {
  const rows = [rec("c", "é ✓", 5), rec("b", "é ✓", 5), rec("a", "é ✓", 5), rec("d", "z", 1)];
  const first = listResources(rows, p, q("name", "desc"));
  assert.deepEqual(ids(first), ["a", "b"]);
  const c = first.nextCursor!;
  assert.match(c, /^[A-Za-z0-9_-]+$/);
  const second = listResources(rows, p, q("name", "desc", 5, c));
  assert.deepEqual([ids(second), second.nextCursor], [["c", "d"], null]);
  const changed = [rec("0", "é ✓", 5), rec("c", "é ✓", 5), rec("d", "z", 1)];
  assert.deepEqual(ids(listResources(changed, p, q("name", "desc", 5, c))), ["c", "d"]);
  const use = (query: ReturnType<typeof q>, who = p) => run(() => listResources(rows, who, query));
  assert.deepEqual(
    [use(q("name", "asc", 2, c)), use(q("createdAt", "desc", 2, c)), use(q("name", "desc", 2, c), { ...p, orgId: "o2" })],
    Array(3).fill("400 invalid_cursor"));
  assert.equal(use(q("name", "desc", 2, "not a cursor!")), "400 invalid_cursor");
});

test("rate limit", () => {
  const rule = { limit: 2, windowMs: 10000 };
  assert.deepEqual(checkRateLimit({}, "o1", 1000, rule), { allowed: true, remaining: 1, retryAfterSeconds: 0, state: { o1: [1000] } });
  const input = { o1: [1000, 2000], o2: [5] };
  const r = checkRateLimit(input, "o1", 2500, rule);
  assert.deepEqual([r.allowed, r.remaining, r.retryAfterSeconds], [false, 0, 9]);
  const later = checkRateLimit(r.state, "o1", 11000, rule);
  assert.deepEqual([later.allowed, later.remaining, later.state.o2], [true, 0, [5]]);
  assert.deepEqual(input, { o1: [1000, 2000], o2: [5] });
  assert.equal(checkRateLimit(input, "o3", 2500, rule).remaining, 1);
});
