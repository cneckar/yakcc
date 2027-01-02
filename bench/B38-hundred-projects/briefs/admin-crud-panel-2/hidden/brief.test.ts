import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseFieldValue, diffRecords, resolveAccess, mergeEdit, planBulkUpdate, buildUndo,
} from "../src/index.ts";

const ok = (value: unknown) => ({ ok: true, value });
const no = (error: string) => ({ ok: false, error });

test("parse: empty and text", () => {
  assert.deepEqual(parseFieldValue({ name: "n", type: "text", required: true }, "   "), no("required"));
  assert.deepEqual(parseFieldValue({ name: "n", type: "integer" }, " "), ok(null));
  assert.deepEqual(parseFieldValue({ name: "n", type: "text", maxLength: 2 }, " a😀 "), ok("a😀"));
  assert.deepEqual(parseFieldValue({ name: "n", type: "text", maxLength: 2 }, "abc"), no("too_long"));
});

test("parse: integer", () => {
  const d = { name: "q", type: "integer" as const, min: -5, max: 10 };
  assert.deepEqual(parseFieldValue(d, " 007 "), ok(7));
  assert.deepEqual(parseFieldValue(d, "-0"), ok(0));
  assert.deepEqual([parseFieldValue(d, "-5"), parseFieldValue(d, "10")], [ok(-5), ok(10)]);
  assert.deepEqual(
    [parseFieldValue(d, "-6"), parseFieldValue(d, "11")],
    [no("out_of_range"), no("out_of_range")],
  );
  for (const bad of ["1.5", "+3", "1e1", "1,000", "9007199254740993"]) {
    assert.deepEqual(parseFieldValue({ name: "q", type: "integer" }, bad), no("not_integer"), bad);
  }
});

test("parse: boolean and enum", () => {
  const b = { name: "b", type: "boolean" as const };
  assert.deepEqual(["YES", "1", "True"].map((s) => parseFieldValue(b, s)), [ok(true), ok(true), ok(true)]);
  assert.deepEqual(["no", "0", "FALSE"].map((s) => parseFieldValue(b, s)), [ok(false), ok(false), ok(false)]);
  assert.deepEqual(parseFieldValue(b, "on"), no("not_boolean"));
  const e = { name: "s", type: "enum" as const, options: ["Active", "Closed"] };
  assert.deepEqual(parseFieldValue(e, " closed "), ok("Closed"));
  assert.deepEqual(parseFieldValue(e, "clos"), no("not_option"));
});

test("diffRecords", () => {
  assert.deepEqual(diffRecords({ name: "Ann", age: 30 }, { name: "Anne", age: 30 }), [
    { field: "name", from: "Ann", to: "Anne" },
  ]);
  assert.deepEqual(diffRecords({ b: 1, z: 2 }, { b: "1", a: true, c: null }), [
    { field: "a", from: null, to: true },
    { field: "b", from: 1, to: "1" },
  ]);
  assert.deepEqual(diffRecords({}, { a: 1, B: 2 }).map((c) => c.field), ["B", "a"]);
});

test("resolveAccess", () => {
  const roles = {
    viewer: { fields: { "*": "read" as const, salary: "none" as const } },
    editor: { inherits: ["viewer"], fields: { name: "write" as const } },
    boss: { inherits: ["editor"], fields: {} },
    writer: { fields: { x: "write" as const } },
    limited: { inherits: ["writer"], fields: { "*": "read" as const } },
    a: { inherits: ["b"], fields: {} },
    b: { inherits: ["a", "ghost", "viewer"], fields: {} },
  };
  assert.equal(resolveAccess(roles, ["editor"], "name"), "write");
  assert.equal(resolveAccess(roles, ["editor"], "city"), "read");
  assert.equal(resolveAccess(roles, ["boss"], "name"), "write");
  assert.equal(resolveAccess(roles, ["viewer"], "salary"), "none");
  assert.equal(resolveAccess(roles, ["limited"], "x"), "read");
  assert.equal(resolveAccess(roles, ["a"], "city"), "read");
  assert.equal(resolveAccess(roles, ["viewer", "writer"], "x"), "write");
  assert.equal(resolveAccess(roles, ["ghost"], "name"), "none");
});

test("mergeEdit", () => {
  const current = { a: 1, b: 5, c: 7, d: 4, z: 0 };
  const r = mergeEdit({ a: 1, b: 2, c: 3, d: 3 }, current, { d: 8, c: 7, b: 2, a: 9 });
  assert.deepEqual(r, {
    merged: { a: 9, b: 5, c: 7, d: 4, z: 0 },
    applied: [{ field: "a", from: 1, to: 9 }],
    conflicts: [{ field: "d", base: 3, theirs: 4, mine: 8 }],
  });
  assert.deepEqual(current, { a: 1, b: 5, c: 7, d: 4, z: 0 });
  assert.deepEqual(mergeEdit({}, {}, { n: "x", m: null }), {
    merged: { n: "x" },
    applied: [{ field: "n", from: null, to: "x" }],
    conflicts: [],
  });
});

const roles = {
  admin: { fields: { "*": "write" as const } },
  clerk: { fields: { "*": "read" as const, note: "write" as const } },
};
const records = [
  { id: "1", version: 3, values: { status: "open" } },
  { id: "2", version: 1, values: { status: "done" } },
  { id: "3", version: 2, values: { status: "open" } },
];
const base = { records, roles, userRoles: ["admin"], patch: { status: "done" } };

test("planBulkUpdate: outcomes", () => {
  const r = planBulkUpdate({ ...base, ids: ["2", "1", "9", "1", "3"], expectedVersions: { "1": 3, "3": 1 } });
  assert.deepEqual(r, {
    updates: [{ id: "1", version: 4, changes: [{ field: "status", from: "open", to: "done" }] }],
    skipped: [
      { id: "2", reason: "unchanged" },
      { id: "9", reason: "not_found" },
      { id: "3", reason: "stale" },
    ],
  });
  const both = planBulkUpdate({ ...base, ids: ["2"], expectedVersions: { "2": 9 } });
  assert.deepEqual(both.skipped, [{ id: "2", reason: "stale" }]);
  assert.equal(records[0].values.status, "open");
});

test("planBulkUpdate: errors", () => {
  assert.throws(() => planBulkUpdate({ ...base, ids: [], patch: {}, userRoles: [] }), RangeError);
  assert.throws(
    () => planBulkUpdate({ ...base, ids: [], userRoles: ["clerk"], patch: { status: "x", note: "y", owner: "z" } }),
    (e: any) => {
      assert.equal(e.name, "ForbiddenError");
      assert.deepEqual(e.fields, ["owner", "status"]);
      return true;
    },
  );
});

test("buildUndo", () => {
  const u = (id: string) => ({
    id,
    version: 4,
    changes: [
      { field: "a", from: null, to: 1 },
      { field: "status", from: "open", to: "done" },
    ],
  });
  const r = buildUndo(
    [
      { id: "1", version: 6, values: { a: 1, status: "done", note: "x" } },
      { id: "2", version: 4, values: { a: 1, status: "held" } },
    ],
    [u("2"), u("9"), u("1")],
  );
  assert.deepEqual(r.updates, [
    {
      id: "1",
      version: 7,
      changes: [
        { field: "a", from: 1, to: null },
        { field: "status", from: "done", to: "open" },
      ],
    },
  ]);
  assert.deepEqual(r.skipped, [{ id: "2", reason: "modified" }, { id: "9", reason: "not_found" }]);
});
