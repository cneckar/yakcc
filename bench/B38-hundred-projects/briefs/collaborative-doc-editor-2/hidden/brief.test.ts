import { test } from "node:test";
import assert from "node:assert/strict";
import { toggleMark, toRuns, splitBlock, mergeBackward, buildOutline, groupHistory, listPresence } from "../src/index.ts";

const sp = (start: number, end: number, mark: any = "bold") => ({ start, end, mark });
const p = (text: string, spans: any[] = []) => ({ type: "paragraph" as const, text, spans });
const h = (level: 1 | 2 | 3, text: string, spans: any[] = []) => ({ type: "heading" as const, level, text, spans });
const li = (text: string, type: "bullet" | "numbered" = "bullet") => ({ type, text, spans: [] as any[] });

test("toggleMark adds and removes", () => {
  assert.deepEqual(toggleMark([sp(0, 3)], 2, 6, "bold"), [sp(0, 6)]);
  assert.deepEqual(toggleMark([sp(0, 10)], 3, 5, "bold"), [sp(0, 3), sp(5, 10)]);
  assert.deepEqual(toggleMark([sp(3, 6), sp(0, 3)], 1, 5, "bold"), [sp(0, 1), sp(5, 6)]);
});

test("toggleMark normalises and keeps other marks", () => {
  assert.deepEqual(toggleMark([sp(4, 6, "code"), sp(0, 2, "italic")], 0, 2, "bold"), [sp(0, 2), sp(0, 2, "italic"), sp(4, 6, "code")]);
  assert.deepEqual(toggleMark([sp(2, 4), sp(0, 2), sp(7, 7)], 5, 5, "bold"), [sp(0, 4)]);
});

test("toggleMark errors", () => {
  assert.throws(() => toggleMark([], -1, 2, "bold"), RangeError);
  assert.throws(() => toggleMark([], 3, 2, "bold"), RangeError);
  assert.throws(() => toggleMark([], 0, 1.5, "bold"), RangeError);
});

test("toRuns", () => {
  assert.deepEqual(toRuns("abc", [sp(1, 99, "italic"), sp(1, 2)]), [
    { text: "a", marks: [] }, { text: "b", marks: ["bold", "italic"] }, { text: "c", marks: ["italic"] },
  ]);
  assert.deepEqual(toRuns("abcd", [sp(-3, 2), sp(1, 4), sp(0, 4), sp(3, 1, "code")]), [{ text: "abcd", marks: ["bold"] }]);
  assert.deepEqual(toRuns("", [sp(0, 2)]), []);
});

test("splitBlock cuts spans and does not mutate", () => {
  const input = [p("abcd", [sp(1, 3)]), p("z")];
  const copy = structuredClone(input);
  assert.deepEqual(splitBlock(input, 0, 2), [p("ab", [sp(1, 2)]), p("cd", [sp(0, 1)]), p("z")]);
  assert.deepEqual(input, copy);
});

test("splitBlock type rules", () => {
  assert.deepEqual(splitBlock([li("")], 0, 0), [p("")]);
  assert.deepEqual(splitBlock([li("ab", "numbered")], 0, 2), [li("ab", "numbered"), li("", "numbered")]);
  assert.deepEqual(splitBlock([h(2, "Title")], 0, 5), [h(2, "Title"), p("")]);
  assert.deepEqual(splitBlock([h(1, "")], 0, 0), [h(1, ""), p("")]);
  assert.deepEqual(splitBlock([h(3, "Hi", [sp(0, 2)])], 0, 0), [p(""), h(3, "Hi", [sp(0, 2)])]);
  assert.deepEqual(splitBlock([h(2, "ab")], 0, 1), [h(2, "a"), h(2, "b")]);
});

test("splitBlock errors", () => {
  assert.throws(() => splitBlock([p("a")], 1, 0), RangeError);
  assert.throws(() => splitBlock([p("a")], 0, 2), RangeError);
});

test("mergeBackward", () => {
  assert.deepEqual(mergeBackward([h(2, "ab", [sp(0, 2)]), p("cd", [sp(0, 1)])], 1), {
    blocks: [h(2, "abcd", [sp(0, 3)])], cursor: { index: 0, offset: 2 },
  });
  assert.deepEqual(mergeBackward([p("a"), h(1, "b", [sp(0, 1)])], 1), {
    blocks: [p("a"), p("b", [sp(0, 1)])], cursor: { index: 1, offset: 0 },
  });
  assert.deepEqual(mergeBackward([li("x")], 0), { blocks: [p("x")], cursor: { index: 0, offset: 0 } });
  assert.deepEqual(mergeBackward([p("q")], 0), { blocks: [p("q")], cursor: { index: 0, offset: 0 } });
  assert.throws(() => mergeBackward([p("q")], -1), RangeError);
});

test("buildOutline numbering", () => {
  const out = buildOutline([h(2, "A"), h(1, "B"), h(3, "C"), p("x"), h(2, "D"), h(3, "E"), h(1, "  "), h(2, "F")]);
  assert.deepEqual(out.map((e) => e.number), ["1", "2", "2.1", "2.2", "2.2.1", "2.3"]);
  assert.deepEqual(out.map((e) => e.blockIndex), [0, 1, 2, 4, 5, 7]);
});

test("buildOutline titles and slugs", () => {
  assert.deepEqual(buildOutline([p("x"), h(2, "  Q  &\t A  ")]), [{ blockIndex: 1, level: 2, number: "1", title: "Q & A", slug: "q-a" }]);
  const out = buildOutline([h(1, "A 2"), h(1, "A"), h(1, "a!"), h(1, "???"), h(1, "!!")]);
  assert.deepEqual(out.map((e) => e.slug), ["a-2", "a", "a-3", "section", "section-2"]);
});

test("groupHistory", () => {
  const e = (author: string, time: number, inserted = 1, deleted = 0) => ({ author, time, inserted, deleted });
  const g = (author: string, start: number, end: number, inserted: number, deleted: number, edits: number) => ({ author, start, end, inserted, deleted, edits });
  assert.deepEqual(groupHistory([e("a", 100, 1, 1), e("a", 0, 2), e("b", 50, 0, 0)], 100), [g("a", 0, 100, 3, 1, 2)]);
  assert.deepEqual(groupHistory([e("a", 0), e("a", 90), e("a", 180), e("a", 281), e("b", 282, 0, 4)], 100), [
    g("b", 282, 282, 0, 4, 1), g("a", 281, 281, 1, 0, 1), g("a", 0, 180, 3, 0, 3),
  ]);
  assert.deepEqual(groupHistory([e("a", 5), e("b", 5)], 10).map((x) => x.author), ["b", "a"]);
  assert.throws(() => groupHistory([], -1), RangeError);
});

test("listPresence sessions, filtering and idle", () => {
  const s = (id: string, name: string, lastSeen: number, cursor: number | null = null) => ({ id, name, lastSeen, cursor });
  assert.deepEqual(listPresence([s("a", "ada king lovelace", 90, 4), s("a", "old", 10, 1), s("me", "Me", 100)], "me", 100, 60), [
    { id: "a", name: "ada king lovelace", initials: "AL", colorIndex: 1, cursor: 4, idle: false },
  ]);
  assert.deepEqual(listPresence([s("b", "Bo", 70, 1), s("b", "Bo", 70, 2)], "me", 100, 60).map((x) => [x.cursor, x.idle]), [[2, false]]);
  assert.deepEqual(listPresence([s("c", "C", 40), s("d", "D", 39)], "me", 100, 60).map((x) => [x.id, x.idle]), [["c", true]]);
});

test("listPresence initials, colour and order", () => {
  const s = (id: string, name: string) => ({ id, name, lastSeen: 0, cursor: null });
  const out = listPresence([s("z", "bob"), s("y", "Carl"), s("xy", "Bob"), s("w", "  ")], "me", 0, 10);
  assert.deepEqual(out.map((x) => x.id), ["w", "xy", "z", "y"]);
  assert.deepEqual(out.map((x) => x.initials), ["?", "B", "B", "C"]);
  assert.equal(out[1]!.colorIndex, 1);
});
