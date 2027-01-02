import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeContact, selectChanges, coalesceChanges, mergeContact, matchContacts, planSync } from "../src/index.ts";

const F = (x: Record<string, string | null> = {}) => ({ email: null, firstName: null, lastName: null, phone: null, company: null, ...x });
const V = (x: Record<string, string | null>, updatedAt: number) => ({ fields: F(x), updatedAt });

test("normalizeContact cleans values", () => {
  assert.deepStrictEqual(
    normalizeContact({ email: "  Ann@Example.COM ", firstName: " Ann   Marie ", phone: "+1 (555) 010-2000" }),
    F({ email: "ann@example.com", firstName: "Ann Marie", phone: "+15550102000" }));
  assert.deepStrictEqual(
    normalizeContact({ email: "a@@b.com", lastName: "   ", phone: "n/a", company: "Acme\t Inc", extra: "x" } as any),
    F({ company: "Acme Inc" }));
});

test("normalizeContact email and phone edges", () => {
  assert.deepStrictEqual(["@b.com", "a@", "a b@c.com", "abc"].map((email) => normalizeContact({ email }).email), [null, null, null, null]);
  assert.deepStrictEqual([" +44 20 ", "(0)1+2", "+"].map((phone) => normalizeContact({ phone }).phone), ["+4420", "012", null]);
});

test("selectChanges pages in order", () => {
  const recs = [{ id: "b", updatedAt: 5 }, { id: "a", updatedAt: 5 }, { id: "c", updatedAt: 3 }];
  const copy = structuredClone(recs);
  assert.deepStrictEqual(selectChanges(recs, null, 2),
    { batch: [copy[2], copy[1]], nextCursor: { updatedAt: 5, id: "a" }, hasMore: true });
  assert.deepStrictEqual(recs, copy);
  assert.deepStrictEqual(selectChanges(recs, { updatedAt: 5, id: "a" }, 1),
    { batch: [copy[0]], nextCursor: { updatedAt: 5, id: "b" }, hasMore: false });
});

test("selectChanges empty page, string order, bad limit", () => {
  const cur = { updatedAt: 5, id: "b" };
  assert.deepStrictEqual(selectChanges([{ id: "a", updatedAt: 5 }, { id: "b", updatedAt: 5 }], cur, 10),
    { batch: [], nextCursor: cur, hasMore: false });
  assert.deepStrictEqual(selectChanges([], null, 1), { batch: [], nextCursor: null, hasMore: false });
  assert.deepStrictEqual(selectChanges([{ id: "a", updatedAt: 1 }, { id: "B", updatedAt: 1 }], null, 5).batch.map((r) => r.id), ["B", "a"]);
  for (const n of [0, -1, 1.5]) assert.throws(() => selectChanges([], null, n), RangeError);
});

test("coalesceChanges merges and cancels", () => {
  assert.deepStrictEqual(coalesceChanges([
    { id: "1", type: "update", seq: 3, fields: { phone: "2" } },
    { id: "1", type: "create", seq: 1, fields: { phone: "1", company: "A" } },
  ]), [{ id: "1", type: "create", seq: 3, fields: { phone: "2", company: "A" } }]);
  assert.deepStrictEqual(coalesceChanges([
    { id: "x", type: "create", seq: 1 }, { id: "y", type: "delete", seq: 2 },
    { id: "x", type: "delete", seq: 3 }, { id: "y", type: "update", seq: 4, fields: { company: "B" } },
  ]), [{ id: "y", type: "delete", seq: 4 }]);
});

test("coalesceChanges other transitions", () => {
  assert.deepStrictEqual(coalesceChanges([
    { id: "a", type: "update", seq: 1, fields: { phone: "1" } },
    { id: "a", type: "create", seq: 2, fields: { phone: null } },
  ]), [{ id: "a", type: "update", seq: 2, fields: { phone: null } }]);
  assert.deepStrictEqual(coalesceChanges([
    { id: "a", type: "update", seq: 1, fields: { phone: "1" } },
    { id: "a", type: "delete", seq: 2 },
    { id: "a", type: "create", seq: 3, fields: { company: "C" } },
  ]), [{ id: "a", type: "update", seq: 3, fields: { company: "C" } }]);
  assert.deepStrictEqual(coalesceChanges([
    { id: "a", type: "create", seq: 1, fields: { phone: "1" } },
    { id: "a", type: "delete", seq: 2 },
    { id: "a", type: "create", seq: 3 },
  ]), [{ id: "a", type: "create", seq: 3, fields: {} }]);
});

test("coalesceChanges redelivery and sort", () => {
  assert.deepStrictEqual(coalesceChanges([
    { id: "b", type: "update", seq: 2, fields: { phone: "first" } },
    { id: "b", type: "update", seq: 2, fields: { phone: "second" } },
    { id: "a", type: "delete", seq: 2 },
    { id: "c", type: "delete", seq: 1 },
  ]), [
    { id: "c", type: "delete", seq: 1 }, { id: "a", type: "delete", seq: 2 },
    { id: "b", type: "update", seq: 2, fields: { phone: "first" } },
  ]);
});

test("mergeContact with base", () => {
  assert.deepStrictEqual(
    mergeContact(F({ phone: "1", company: "A" }), V({ phone: "2", company: "A" }, 10), V({ phone: "3" }, 20)),
    { fields: F({ phone: "3" }), conflicts: ["phone"], toCrm: { phone: "3", company: null }, toOther: {} });
  const tie = mergeContact(F(), V({ company: "C", email: "c@x" }, 5), V({ company: "O", email: "o@x" }, 5));
  assert.deepStrictEqual(tie.conflicts, ["email", "company"]);
  assert.deepStrictEqual(tie.fields, F({ company: "C", email: "c@x" }));
  assert.deepStrictEqual(mergeContact(F({ phone: "1" }), V({}, 1), V({ phone: "2" }, 9), "crm").fields, F());
});

test("mergeContact without base", () => {
  assert.deepStrictEqual(
    mergeContact(null, V({ firstName: "Al" }, 1), V({ firstName: "Alan", company: "A" }, 9), "crm"),
    { fields: F({ firstName: "Al", company: "A" }), conflicts: ["firstName"], toCrm: { company: "A" }, toOther: { firstName: "Al" } });
  assert.equal(mergeContact(null, V({ firstName: "Al" }, 9), V({ firstName: "al" }, 1), "other").fields.firstName, "al");
});

test("matchContacts links then email", () => {
  assert.deepStrictEqual(matchContacts(
    [{ id: "c1", email: "a@x.io" }, { id: "c2", email: "B@x.io" }],
    [{ id: "o1", email: "b@x.io " }, { id: "o2", email: "z@x.io" }],
    [{ crmId: "c1", otherId: "o2" }]),
    { pairs: [{ crmId: "c1", otherId: "o2", via: "link" }, { crmId: "c2", otherId: "o1", via: "email" }],
      unmatchedCrm: [], unmatchedOther: [], ambiguousEmails: [] });
  assert.deepStrictEqual(matchContacts([{ id: "c1", email: "a@x" }], [{ id: "o1", email: "a@x" }], [{ crmId: "c1", otherId: "gone" }]).pairs,
    [{ crmId: "c1", otherId: "o1", via: "email" }]);
});

test("matchContacts ambiguous and blank", () => {
  assert.deepStrictEqual(matchContacts(
    [{ id: "c1", email: "d@x.io" }, { id: "c2", email: "D@x.io" }, { id: "c3", email: null }, { id: "c4", email: " " }],
    [{ id: "o1", email: "d@x.io" }, { id: "o2", email: null }, { id: "o3", email: "" }], []),
    { pairs: [], unmatchedCrm: ["c1", "c2", "c3", "c4"], unmatchedOther: ["o1", "o2", "o3"], ambiguousEmails: ["d@x.io"] });
  assert.deepStrictEqual(matchContacts(
    [{ id: "1", email: "z@x" }, { id: "2", email: "a@x" }],
    [{ id: "3", email: "z@x" }, { id: "4", email: "Z@x" }, { id: "5", email: "a@x" }, { id: "6", email: "a@x" }], []).ambiguousEmails,
    ["a@x", "z@x"]);
});

test("batch keeps extra properties; link pairs follow links order", () => {
  const rec = { id: "a", updatedAt: 1, name: "n" };
  assert.deepStrictEqual(selectChanges([rec], null, 1).batch, [rec]);
  const rs = [{ id: "1", email: null }, { id: "2", email: null }];
  assert.deepStrictEqual(matchContacts(rs, rs, [{ crmId: "2", otherId: "2" }, { crmId: "1", otherId: "1" }]).pairs.map((p) => p.crmId), ["2", "1"]);
});

test("planSync updates, deletes, creates", () => {
  assert.deepStrictEqual(planSync(
    [{ id: "c1", ...V({ phone: "2" }, 5) }],
    [{ id: "o1", ...V({ phone: "1", company: "A" }, 6) }],
    [{ crmId: "c1", otherId: "o1", base: F({ phone: "1" }) }]),
    [{ system: "crm", type: "update", id: "c1", fields: { company: "A" } },
      { system: "other", type: "update", id: "o1", fields: { phone: "2" } }]);
  assert.deepStrictEqual(planSync(
    [{ id: "c1", ...V({ phone: "1" }, 5) }, { id: "c2", ...V({ email: "n@x.io" }, 5) }], [],
    [{ crmId: "c1", otherId: "o1", base: F({ phone: "1" }) }]),
    [{ system: "crm", type: "delete", id: "c1" },
      { system: "other", type: "create", sourceId: "c2", fields: F({ email: "n@x.io" }) }]);
});

test("planSync deletions and order", () => {
  assert.deepStrictEqual(planSync(
    [{ id: "u", ...V({}, 1) }, { id: "c1", ...V({}, 1), deleted: true }, { id: "dead", ...V({}, 1), deleted: true }],
    [{ id: "v", ...V({}, 1) }, { id: "o1", ...V({ phone: "9" }, 2) }],
    [{ crmId: "c1", otherId: "o1", base: F() }, { crmId: "no", otherId: "nope", base: F() }]),
    [{ system: "crm", type: "create", sourceId: "o1", fields: F({ phone: "9" }) },
      { system: "other", type: "create", sourceId: "u", fields: F() },
      { system: "crm", type: "create", sourceId: "v", fields: F() }]);
});

test("planSync policy and no-op", () => {
  const c = [{ id: "c", ...V({ phone: "2" }, 9) }];
  const o = [{ id: "o", ...V({ phone: "3" }, 1) }];
  const l = [{ crmId: "c", otherId: "o", base: F({ phone: "1" }) }];
  assert.deepStrictEqual(planSync(c, o, l), [{ system: "other", type: "update", id: "o", fields: { phone: "2" } }]);
  assert.deepStrictEqual(planSync(c, o, l, "other"), [{ system: "crm", type: "update", id: "c", fields: { phone: "3" } }]);
  assert.deepStrictEqual(planSync(c, [{ ...c[0], id: "o" }], l), []);
});
