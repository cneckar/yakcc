import { test } from "node:test";
import assert from "node:assert/strict";
import { detectDelimiter, dedupeRows, planUpsert, orderByParent, chunkRows, buildErrorCsv } from "../src/index.ts";

test("detectDelimiter: examples and quoting", () => {
  assert.equal(detectDelimiter("name;price\npen;1,50\ncup;2,00"), ";");
  assert.equal(detectDelimiter('a|b|c\n"x,y,z,w"|2|3'), "|");
  assert.equal(detectDelimiter('a\tb\r\n"1\n,,,"\t2'), "\t");
});

test("detectDelimiter: sampling, fallback, ties", () => {
  assert.equal(detectDelimiter("a;b\n\n1;2\n3;4\n5;6\n7;8\n9,9,9"), ";");
  assert.equal(detectDelimiter("a;b;c,d\n1"), ";");
  assert.equal(detectDelimiter("a;b,c\n1;2,3"), ",");
  assert.equal(detectDelimiter(""), ",");
});

test("dedupeRows", () => {
  const rows = [{ e: "A@x.io", n: "1" }, { e: "b@x.io", n: "2" }, { e: " a@x.io ", n: "3" }];
  assert.deepEqual(dedupeRows(rows, ["e"], "first"), { kept: [rows[0], rows[1]], duplicates: [{ row: 3, keptRow: 1 }] });
  assert.deepEqual(dedupeRows(rows, ["e"], "last"), { kept: [rows[1], rows[2]], duplicates: [{ row: 1, keptRow: 3 }] });
  const odd: Record<string, string>[] = [{ a: "a|b", b: "c" }, { a: "a", b: "b|c" }, { a: "x", b: " " }, { a: "x", b: "" }, { a: "x" }];
  assert.deepEqual(dedupeRows(odd, ["a", "b"], "first"), { kept: odd, duplicates: [] });
  assert.throws(() => dedupeRows(rows, [], "first"), Error);
});

const existing = [{ id: "1", name: "Ann", city: "Oslo" }];

test("planUpsert: ignore and clear", () => {
  assert.deepEqual(
    planUpsert([{ id: "1", name: "Anne", city: "" }, { id: "2", name: " Bo ", city: "" }], existing, "id", "ignore"),
    {
      create: [{ id: "2", name: "Bo" }],
      update: [{ key: "1", changes: { name: { from: "Ann", to: "Anne" } } }],
      unchanged: [],
      rejected: [],
    },
  );
  assert.deepEqual(planUpsert([{ id: "1", city: "" }, { id: " ", city: "x" }], existing, "id", "clear"), {
    create: [],
    update: [{ key: "1", changes: { city: { from: "Oslo", to: "" } } }],
    unchanged: [],
    rejected: [{ row: 2, reason: "missing-key" }],
  });
  assert.deepEqual(planUpsert([{ id: "2", city: " " }], existing, "id", "clear").create, [{ id: "2", city: "" }]);
});

test("planUpsert: matching rules", () => {
  const old = [{ id: " A ", v: " x " }, { id: "A", v: "other" }];
  const incoming: Record<string, string>[] = [{ id: "A", v: "x" }, { id: "A ", v: "y" }, { v: "n" }];
  assert.deepEqual(planUpsert(incoming, old, "id", "ignore"), {
    create: [],
    update: [],
    unchanged: ["A"],
    rejected: [{ row: 2, reason: "duplicate-key" }, { row: 3, reason: "missing-key" }],
  });
  assert.deepEqual(planUpsert([{ id: "A", v: "z", w: "1" }], old, "id", "ignore").update, [
    { key: "A", changes: { v: { from: " x ", to: "z" }, w: { from: "", to: "1" } } },
  ]);
  assert.deepEqual(planUpsert([{ id: "a" }], old, "id", "ignore").create, [{ id: "a" }]);
});

const mk = (s: string) =>
  s.split(" ").map((part) => {
    const [id, parent] = part.split("<");
    return { id: id!, p: parent ?? "" };
  });

const run = (s: string, known: string[] = []) => {
  const r = orderByParent(mk(s), "id", "p", known);
  return { ids: r.ordered.map((x) => x.id), errors: r.errors.map((e) => `${e.row}:${e.reason}`) };
};

test("orderByParent: ordering", () => {
  assert.deepEqual(run("c<b a b<a d"), { ids: ["a", "b", "c", "d"], errors: [] });
  assert.deepEqual(run("b<a c a", ["a"]), { ids: ["c", "a", "b"], errors: [] });
});

test("orderByParent: errors", () => {
  assert.deepEqual(run("x<y y<x z<x w<q v<k", ["k"]), {
    ids: ["v"],
    errors: ["1:cycle", "2:cycle", "3:blocked", "4:unknown-parent"],
  });
  assert.deepEqual(run("a a<zz b<a s<s t<u u<nope"), {
    ids: ["a", "b"],
    errors: ["2:duplicate-id", "4:cycle", "5:blocked", "6:unknown-parent"],
  });
  assert.deepEqual(run("<zz a"), { ids: ["a"], errors: ["1:missing-id"] });
});

test("chunkRows", () => {
  const r = [{ a: "aa" }, { a: "bb" }, { a: "cccccc" }, { a: "d" }];
  assert.deepEqual(chunkRows(r, 10, 5), {
    batches: [{ startRow: 1, endRow: 2, rows: [r[0], r[1]] }, { startRow: 4, endRow: 4, rows: [r[3]] }],
    oversized: [3],
  });
  assert.deepEqual(chunkRows(r, 1, 100).batches.map((b) => [b.startRow, b.endRow]), [[1, 1], [2, 2], [3, 3], [4, 4]]);
  const s = [{ long_name: "ab", b: "c" }, { long_name: "def", b: "" }, { long_name: "g", b: "" }];
  assert.deepEqual(chunkRows(s, 10, 6).batches.map((b) => b.rows.length), [2, 1]);
  assert.throws(() => chunkRows(r, 0, 5), RangeError);
  assert.throws(() => chunkRows(r, 1, 1.5), RangeError);
});

test("buildErrorCsv: examples", () => {
  assert.equal(
    buildErrorCsv(
      ["name", "qty"],
      [{ name: "ok", qty: "1" }, { name: "=SUM(A1)", qty: "-5" }],
      [{ row: 2, column: "qty", message: "must be positive" }, { row: 2, message: "bad, row" }],
    ),
    'row,name,qty,errors\r\n2,\'=SUM(A1),-5,"qty: must be positive; bad, row"',
  );
  assert.equal(
    buildErrorCsv(["a"], [{ a: 'say "hi"' }], [{ row: 1, message: "no" }]),
    'row,a,errors\r\n1,"say ""hi""",no',
  );
});

test("buildErrorCsv: order, protection, errors", () => {
  const rows: Record<string, string>[] = [{ "@h": "+1.5" }, { "@h": "-a,b", m: " s" }];
  assert.equal(
    buildErrorCsv(["@h", "m"], rows, [{ row: 2, column: "", message: "-bad" }, { row: 1, message: "x" }]),
    'row,\'@h,m,errors\r\n1,+1.5,,x\r\n2,"\'-a,b"," s",\'-bad',
  );
  assert.equal(buildErrorCsv(["a"], [], []), "row,a,errors");
  assert.throws(() => buildErrorCsv(["a"], [{ a: "1" }], [{ row: 2, message: "x" }]), RangeError);
  assert.throws(() => buildErrorCsv(["a"], [{ a: "1" }], [{ row: 0, message: "x" }]), RangeError);
});
