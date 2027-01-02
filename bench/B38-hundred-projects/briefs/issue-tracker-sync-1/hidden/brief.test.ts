import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mapStatus, mapLabels, translateMentions, formatMirroredBody,
  parseMirrorMarker, planCommentSync, mergeIssue,
} from "../src/index.ts";

test("mapStatus", () => {
  assert.equal(mapStatus(" in progress ", { "In Progress": "Doing" }), "Doing");
  assert.equal(mapStatus("Blocked", { Open: "To Do" }, "To Do"), "To Do");
  assert.throws(() => mapStatus("Blocked", {}), Error);
  assert.throws(() => mapStatus("constructor", {}), Error);
});

test("mapLabels", () => {
  assert.deepEqual(mapLabels([" Bug ", "wontfix", "ui"], { bug: "defect", wontfix: null }), ["defect", "ui"]);
  assert.deepEqual(mapLabels(["UI", "frontend", " "], { frontend: "ui" }), ["UI"]);
  assert.deepEqual(mapLabels(["constructor"], {}), ["constructor"]);
});

test("translateMentions", () => {
  const u = { ann: "asmith", "bo-b": "bob" };
  assert.equal(translateMentions("ping @Ann, cc bob@ann.io", u), "ping @asmith, cc bob@ann.io");
  assert.equal(translateMentions("`@ann` @ann @anna", u), "`@ann` @asmith @anna");
  assert.equal(translateMentions("(@bo-b) x_@ann", u), "(@bob) x_@ann");
  assert.equal(translateMentions("a ` @ann", u), "a ` @asmith");
});

test("formatMirroredBody", () => {
  assert.equal(formatMirroredBody({ source: "jira", id: "10", author: "Ann", body: "Hi" }),
    "**Ann** wrote:\n\nHi\n\n<!-- mirror:jira:10 -->");
  assert.equal(formatMirroredBody({ source: "linear", id: "c_2", author: "Bo", body: "a\nb" }),
    "**Bo** wrote:\n\na\nb\n\n<!-- mirror:linear:c_2 -->");
  assert.throws(() => formatMirroredBody({ source: "a:b", id: "1", author: "A", body: "" }), Error);
  assert.throws(() => formatMirroredBody({ source: "a", id: "", author: "A", body: "" }), Error);
});

test("parseMirrorMarker", () => {
  assert.deepEqual(parseMirrorMarker("text\r\n<!-- mirror:jira:10 -->\n"), { source: "jira", id: "10" });
  assert.deepEqual(parseMirrorMarker("<!-- mirror:a-b:c_1 -->"), { source: "a-b", id: "c_1" });
  assert.equal(parseMirrorMarker("<!-- mirror:jira:10 -->\nmore"), null);
  assert.equal(parseMirrorMarker("see <!-- mirror:jira:10 -->"), null);
});

const copy = (id: string, body: string) => `**Ann** wrote:\n\n${body}\n\n<!-- mirror:a:${id} -->`;

test("planCommentSync create and update", () => {
  assert.deepEqual(planCommentSync([{ id: "1", author: "Ann", body: "Hi" }], [{ id: "t9", body: "unrelated" }], "a", "b"),
    { create: [{ sourceId: "1", body: copy("1", "Hi") }], update: [], delete: [] });
  assert.deepEqual(planCommentSync(
    [{ id: "1", author: "Ann", body: "New" }, { id: "2", author: "Bo", body: "x", deleted: true }],
    [{ id: "t1", body: copy("1", "Old") }, { id: "t2", body: "<!-- mirror:a:2 -->" }], "a", "b"),
    { create: [], update: [{ targetId: "t1", body: copy("1", "New") }], delete: ["t2"] });
});

test("planCommentSync echoes, unchanged, duplicates, orphans", () => {
  const none = { create: [], update: [], delete: [] };
  assert.deepEqual(planCommentSync([{ id: "1", author: "Ann", body: "x\n<!-- mirror:b:7 -->" }], [], "a", "b"), none);
  assert.deepEqual(planCommentSync([{ id: "1", author: "Ann", body: "p\nq" }],
    [{ id: "t1", body: copy("1", "p\nq").replace(/\n/g, "\r\n") }], "a", "b"), none);
  assert.deepEqual(planCommentSync([{ id: "1", author: "Ann", body: "Hi" }], [
    { id: "t3", body: copy("9", "gone") },
    { id: "t1", body: copy("1", "Hi") },
    { id: "t2", body: copy("1", "Hi") },
    { id: "t4", body: "<!-- mirror:c:1 -->" },
  ], "a", "b"), { create: [], update: [], delete: ["t3", "t2"] });
});

const base = { title: "T", status: "open", assignee: null, labels: ["a", "b"] };

test("mergeIssue one-sided changes and labels", () => {
  assert.deepEqual(mergeIssue(base,
    { ...base, title: "L", labels: ["b", "a", "c"], updatedAt: 1 },
    { ...base, status: "done", labels: ["a"], updatedAt: 2 }), {
    merged: { title: "L", status: "done", assignee: null, labels: ["a", "c"] },
    conflicts: [],
    changesForLeft: { status: "done", labels: ["a", "c"] },
    changesForRight: { title: "L", labels: ["a", "c"] },
  });
});

test("mergeIssue conflicts", () => {
  assert.deepEqual(mergeIssue(base,
    { ...base, assignee: "ann", updatedAt: 5 },
    { ...base, assignee: "bo", updatedAt: 9 }), {
    merged: { title: "T", status: "open", assignee: "bo", labels: ["a", "b"] },
    conflicts: ["assignee"],
    changesForLeft: { assignee: "bo" },
    changesForRight: {},
  });
  const tie = mergeIssue(base,
    { ...base, title: "L", status: "x", updatedAt: 3 },
    { ...base, title: "R", status: "y", updatedAt: 3 });
  assert.equal(tie.merged.title, "L");
  assert.deepEqual(tie.conflicts, ["title", "status"]);
});

test("mergeIssue agreement and label sets", () => {
  const r = mergeIssue(base,
    { ...base, title: "S", labels: ["b", "a", "a"], updatedAt: 1 },
    { ...base, title: "S", labels: ["b", "a", "Z"], updatedAt: 2 });
  assert.deepEqual(r.conflicts, []);
  assert.deepEqual(r.merged.labels, ["Z", "a", "b"]);
  assert.deepEqual(r.changesForLeft, { labels: ["Z", "a", "b"] });
  assert.deepEqual(r.changesForRight, {});
});
