import { test } from "node:test";
import assert from "node:assert/strict";
import { can, searchRecords, sortRecords, paginate, applyEdit, bulkUpdate } from "../src/index.ts";

const rec = (id: string, extra: object = {}): any => ({ id, ownerId: "u1", version: 1, ...extra });
const ed = { id: "u1", role: "editor" as const };
const ad = { id: "a", role: "admin" as const };
const ids = (l: { id: string }[]) => l.map((r) => r.id);

test("permissions", () => {
  const viewer = { id: "u1", role: "viewer" as const };
  assert.equal(can(viewer, "read", rec("1")), true);
  assert.equal(can(viewer, "update", rec("1")), false);
  assert.equal(can(ed, "update", rec("1")), true);
  assert.equal(can(ed, "update", rec("1", { ownerId: "z" })), false);
  assert.equal(can(ed, "update", rec("1", { locked: true })), false);
  assert.equal(can(ed, "delete", rec("1")), false);
  assert.equal(can(ad, "update", rec("1", { locked: true })), true);
  assert.equal(can(ad, "delete", rec("1", { locked: true })), false);
  assert.equal(can({ id: "u1", role: "guest" } as any, "read", rec("1")), false);
});

test("search", () => {
  const l = [
    rec("1", { name: "Acme Corp", city: "Oslo", n: 42, note: null }),
    rec("2", { name: "Bolt", city: "Acme Town", n: 7, note: "ref:x:9" }),
  ];
  const s = (q: string) => ids(searchRecords(l, q, ["name", "city", "n", "note"]));
  assert.deepEqual(s("  acme   OSLO "), ["1"]);
  assert.deepEqual(s("name:acme"), ["1"]);
  assert.deepEqual(s("name: bolt"), ["2"]);
  assert.deepEqual(s("ref:x"), ["2"]);
  assert.deepEqual(s("note:x:9"), ["2"]);
  assert.deepEqual(s("42"), ["1"]);
  assert.deepEqual(s("null"), []);
  assert.deepEqual(s("   "), ["1", "2"]);
  assert.deepEqual(ids(searchRecords(l, "oslo", ["name"])), []);
});

test("sort", () => {
  const l = [rec("a", { v: "b" }), rec("b"), rec("c", { v: true }), rec("d", { v: 10 }),
    rec("e", { v: "B" }), rec("f", { v: 9 }), rec("g", { v: null }), rec("h", { v: false }), rec("i", { v: "_" })];
  const before = ids(l);
  assert.deepEqual(ids(sortRecords(l, [{ field: "v", direction: "asc" }])), ["f", "d", "i", "a", "e", "h", "c", "b", "g"]);
  assert.deepEqual(ids(sortRecords(l, [{ field: "v", direction: "desc" }])), ["c", "h", "a", "e", "i", "d", "f", "b", "g"]);
  assert.deepEqual(ids(sortRecords(l, [])), before);
  assert.deepEqual(ids(l), before);
});

test("paginate", () => {
  const l = [1, 2, 3, 4, 5];
  assert.deepEqual(paginate(l, 99, 2), { items: [5], page: 3, pageSize: 2, totalItems: 5, totalPages: 3 });
  assert.deepEqual(paginate(l, -1, 100), { items: l, page: 1, pageSize: 100, totalItems: 5, totalPages: 1 });
  assert.throws(() => paginate(l, 1, 0), RangeError);
  assert.throws(() => paginate(l, 1, 101), RangeError);
  assert.throws(() => paginate(l, 1.5, 2), RangeError);
});

const schema = {
  name: { type: "string" as const, required: true, maxLength: 3 },
  qty: { type: "number" as const, min: 0, max: 10 },
  flag: { type: "boolean" as const, adminOnly: true },
  memo: { type: "string" as const },
};

test("applyEdit", () => {
  const r = rec("r", { name: "Old", qty: 1 });
  const copy = { ...r };
  const run = (p: any, u: any = ed, v = 1) => applyEdit(u, r, p, schema, v);
  assert.deepEqual(run({ qty: "x" }, { id: "z", role: "editor" }, 9), { ok: false, error: "forbidden" });
  assert.deepEqual(run({ qty: "x" }, ed, 9), { ok: false, error: "conflict" });
  assert.deepEqual(run({ id: "n", version: 2, zzz: 1, flag: "no", name: null, qty: "5" }), {
    ok: false, error: "invalid",
    fieldErrors: { id: "readonly", version: "readonly", zzz: "unknown", flag: "forbidden", name: "required", qty: "type" },
  });
  assert.deepEqual(run({ name: "abcd", qty: 11 }), { ok: false, error: "invalid", fieldErrors: { name: "tooLong", qty: "tooLarge" } });
  assert.deepEqual(run({ qty: NaN }), { ok: false, error: "invalid", fieldErrors: { qty: "type" } });
  assert.deepEqual(run({ qty: 10, name: " abc ", memo: "  " }), {
    ok: true, record: { ...r, version: 2, name: "abc", qty: 10 },
    changes: [{ field: "name", from: "Old", to: "abc" }, { field: "qty", from: 1, to: 10 }],
  });
  assert.deepEqual(run({ name: "Old ", memo: null }), { ok: true, record: copy, changes: [] });
  assert.deepEqual(run({ flag: false, qty: 0 }, ad), {
    ok: true, record: { ...r, version: 2, qty: 0, flag: false },
    changes: [{ field: "flag", from: null, to: false }, { field: "qty", from: 1, to: 0 }],
  });
  assert.deepEqual(r, copy);
});

test("bulkUpdate", () => {
  const l = [rec("1", { qty: 1 }), rec("2", { qty: 5, version: 4 }), rec("3", { qty: 1, locked: true })];
  const copy = structuredClone(l);
  assert.deepEqual(bulkUpdate(ed, l, ["3", "2", "9", "1", "2"], { qty: 5 }, schema), {
    records: [{ ...l[0], qty: 5, version: 2 }, l[1], l[2]],
    updated: ["1"], unchanged: ["2"],
    failed: [{ id: "3", error: "forbidden" }, { id: "9", error: "notFound" }],
  });
  assert.deepEqual(bulkUpdate(ad, l, ["2", "1"], { qty: -1 }, schema), {
    records: copy, updated: [], unchanged: [],
    failed: [
      { id: "2", error: "invalid", fieldErrors: { qty: "tooSmall" } },
      { id: "1", error: "invalid", fieldErrors: { qty: "tooSmall" } },
    ],
  });
  assert.deepEqual(l, copy);
});
