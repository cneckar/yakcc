import { test } from "node:test";
import assert from "node:assert/strict";
import { parseEntry, addItem, completeItem, editTags, searchItems, sortItems, formatList, type Item } from "../src/index.ts";

const mk = (id: number, o: Partial<Item> = {}): Item => ({
  id, kind: "task", title: `t${id}`, tags: [], priority: null, due: null, created: "2025-01-01", completed: null, ...o,
});
const ids = (l: Item[]) => l.map((i) => i.id);

test("parseEntry extracts tags, priority, due and title", () => {
  assert.deepEqual(parseEntry("  Buy \t  milk #Home !HIGH due:2025-03-01 #home "),
    { title: "Buy milk", tags: ["home"], priority: "high", due: "2025-03-01" });
});

test("parseEntry keeps non-matching words; last priority and due win", () => {
  assert.deepEqual(parseEntry("Learn C# # #v1.2 !soon #b #a !low !medium due:2025-01-01 due:2024-02-29"),
    { title: "Learn C# # #v1.2 !soon", tags: ["b", "a"], priority: "medium", due: "2024-02-29" });
});

test("parseEntry errors", () => {
  assert.throws(() => parseEntry("x due:2025-02-29"), Error);
  assert.throws(() => parseEntry("x due:2025-1-05"), Error);
  assert.throws(() => parseEntry("x due:bad due:2025-01-01"), Error);
  assert.throws(() => parseEntry(" #a !low "), Error);
});

test("addItem assigns the next id without modifying input", () => {
  const list = [mk(7), mk(2)];
  const r = addItem(list, "note", "Wifi code #home", "2025-01-15");
  assert.deepEqual(r.item, mk(8, { kind: "note", title: "Wifi code", tags: ["home"], created: "2025-01-15" }));
  assert.deepEqual(ids(r.items), [7, 2, 8]);
  assert.equal(list.length, 2);
  assert.equal(addItem([], "task", "a", "2025-01-15").item.id, 1);
});

test("addItem rejects priority or due on notes", () => {
  assert.throws(() => addItem([], "note", "a !low", "2025-01-15"), Error);
  assert.throws(() => addItem([], "note", "a due:2025-02-01", "2025-01-15"), Error);
});

test("completeItem", () => {
  const list = [mk(1), mk(2), mk(3, { kind: "note" }), mk(4, { completed: "2025-01-02" })];
  const out = completeItem(list, 2, "2025-01-20");
  assert.deepEqual(out, [list[0], mk(2, { completed: "2025-01-20" }), list[2], list[3]]);
  assert.equal(list[1].completed, null);
  assert.throws(() => completeItem(list, 9, "2025-01-20"), Error);
  assert.throws(() => completeItem(list, 3, "2025-01-20"), Error);
  assert.throws(() => completeItem(list, 4, "2025-01-20"), Error);
});

test("editTags applies changes in order", () => {
  const list = [mk(1, { tags: ["home", "urgent"] })];
  assert.deepEqual(editTags(list, 1, ["+Work", "-HOME"])[0].tags, ["urgent", "work"]);
  assert.deepEqual(editTags(list, 1, ["+home", "-nothing"])[0].tags, ["home", "urgent"]);
  assert.deepEqual(editTags(list, 1, ["-home", "+home"])[0].tags, ["urgent", "home"]);
  assert.deepEqual(list[0].tags, ["home", "urgent"]);
});

test("editTags errors", () => {
  const list = [mk(1)];
  assert.throws(() => editTags(list, 2, ["+a"]), Error);
  for (const bad of ["work", "+", "+#work", "+two words"]) {
    assert.throws(() => editTags(list, 1, [bad]), Error);
  }
});

const s = [
  mk(1, { title: "Fix bike", tags: ["home"] }),
  mk(2, { title: "Fix report - v1.2", tags: ["work"], completed: "2025-01-02" }),
  mk(3, { kind: "note", title: "Bike lock code", tags: ["homework"] }),
];

test("searchItems text and tags", () => {
  assert.deepEqual(ids(searchItems(s, "BIKE")), [1, 3]);
  assert.deepEqual(ids(searchItems(s, "bike #Home")), [1]);
  assert.deepEqual(ids(searchItems(s, "   ")), [1, 2, 3]);
  assert.deepEqual(ids(searchItems(s, "#v1.2")), []);
  assert.deepEqual(ids(searchItems(s, "-")), [2]);
});

test("searchItems status filters and negation", () => {
  assert.deepEqual(ids(searchItems(s, "is:OPEN")), [1]);
  assert.deepEqual(ids(searchItems(s, "is:task")), [1, 2]);
  assert.deepEqual(ids(searchItems(s, "is:note")), [3]);
  assert.deepEqual(ids(searchItems(s, "fix -is:done")), [1]);
  assert.deepEqual(ids(searchItems(s, "-#home -report")), [3]);
  assert.throws(() => searchItems([], "is:closed"), Error);
});

test("sortItems groups", () => {
  const list = [
    mk(1, { priority: "high" }), mk(2, { kind: "note" }), mk(3, { due: "2025-02-01" }),
    mk(4, { completed: "2025-01-02" }), mk(5, { kind: "note" }), mk(6, { completed: "2025-01-09" }),
    mk(7, { completed: "2025-01-02" }),
  ];
  assert.deepEqual(ids(sortItems(list)), [3, 1, 5, 2, 6, 4, 7]);
  assert.deepEqual(ids(list), [1, 2, 3, 4, 5, 6, 7]);
});

test("sortItems open task ties", () => {
  const d = "2025-02-01";
  const list = [mk(1, { due: d }), mk(2, { due: d, priority: "low" }), mk(3, { due: d, priority: "high" }),
    mk(5, { due: d, priority: "medium" }), mk(4, { due: d, priority: "medium" })];
  assert.deepEqual(ids(sortItems(list)), [3, 4, 5, 2, 1]);
});

test("formatList lines and alignment", () => {
  const list = [
    mk(3, { title: "Pay rent", priority: "high", due: "2025-01-10", tags: ["home", "money"] }),
    mk(12, { kind: "note", title: "Wifi code", tags: ["home"] }),
  ];
  assert.equal(formatList(list, "2025-01-15"),
    " 3 [ ] Pay rent !high due:2025-01-10 (overdue) #home #money\n12  -  Wifi code #home");
});

test("formatList due markers and empty list", () => {
  const d = "2025-01-15";
  const list = [mk(1, { due: d }), mk(2, { due: "2025-01-16" }), mk(3, { due: "2025-01-01", completed: d })];
  assert.equal(formatList(list, d),
    "1 [ ] t1 due:2025-01-15 (today)\n2 [ ] t2 due:2025-01-16\n3 [x] t3 due:2025-01-01");
  assert.equal(formatList([], d), "No items.");
});
