import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseCommand, classifySeverity, applyEvent, formatDuration,
  buildTimeline, computeMetrics, renderPage,
} from "../src/index.ts";

const inc = { id: "INC-1", status: "triggered" as const, severity: 2 as const, assignee: null, ackedAt: null, resolvedAt: null };

test("parseCommand results", () => {
  assert.deepEqual(
    [
      "  /Incident ACK inc-42 ",
      "/incident note INC-7 DB   is\nslow",
      "/incident resolve INC-007",
      "/incident severity INC-7 SEV2",
      "/incident assign INC-7 @Dana.K",
    ].map((t) => parseCommand(t)),
    [
      { action: "ack", id: "INC-42" },
      { action: "note", id: "INC-7", message: "DB is slow" },
      { action: "resolve", id: "INC-007", message: null },
      { action: "severity", id: "INC-7", severity: 2 },
      { action: "assign", id: "INC-7", assignee: "Dana.K" },
    ],
  );
});

test("parseCommand errors", () => {
  assert.throws(() => parseCommand("   "), { message: "not a command" });
  assert.throws(() => parseCommand("/incident close nope"), { message: "unknown action" });
  assert.throws(() => parseCommand("/incident ack INC- extra"), { message: "bad incident id" });
  assert.throws(() => parseCommand("/incident ack INC-1 now"), { message: "bad arguments" });
  assert.throws(() => parseCommand("/incident note INC-1"), { message: "bad arguments" });
  assert.throws(() => parseCommand("/incident severity INC-1 sev5"), { message: "bad arguments" });
  assert.throws(() => parseCommand("/incident assign INC-1 dana"), { message: "bad arguments" });
});

test("classifySeverity", () => {
  const rules = [
    { match: { env: "prod" }, severity: 3 as const },
    { match: { env: "prod", service: "pay*" }, severity: 1 as const },
    { match: { team: "*" }, severity: 2 as const },
  ];
  assert.equal(classifySeverity({ env: "prod", service: "payments" }, rules, 4), 1);
  assert.equal(classifySeverity({ env: "dev", service: "payments" }, rules, 4), 4);
  assert.equal(classifySeverity({ team: "" }, rules, 4), 2);
  assert.equal(classifySeverity({ env: "Prod" }, rules, 1), 1);
  assert.equal(classifySeverity({ a: "axxb" }, [{ match: { a: "a*b" }, severity: 1 }], 4), 4);
  assert.equal(classifySeverity({}, [{ match: {}, severity: 3 }], 1), 3);
});

test("applyEvent", () => {
  const acked = applyEvent(inc, { type: "ack", at: 5000, by: "ana" });
  assert.deepEqual(acked, { ...inc, status: "acknowledged", assignee: "ana", ackedAt: 5000 });
  assert.equal(inc.status, "triggered");
  assert.deepEqual(applyEvent(acked, { type: "ack", at: 9000, by: "bo" }), acked);
  assert.equal(applyEvent({ ...inc, assignee: "zed" }, { type: "ack", at: 1, by: "ana" }).assignee, "zed");
  const done = applyEvent(acked, { type: "resolve", at: 8000, by: "bo" });
  assert.deepEqual(done, { ...acked, status: "resolved", resolvedAt: 8000 });
  assert.deepEqual(applyEvent(done, { type: "reopen", at: 9000, by: "bo" }), { ...inc, assignee: "ana" });
  assert.deepEqual(applyEvent(done, { type: "note", at: 9000, by: "bo", text: "x" }), done);
  assert.throws(() => applyEvent(done, { type: "assign", at: 1, by: "a", to: "b" }), { message: "invalid transition" });
  assert.throws(() => applyEvent(done, { type: "ack", at: 1, by: "a" }), { message: "invalid transition" });
  assert.throws(() => applyEvent(inc, { type: "reopen", at: 1, by: "a" }), { message: "invalid transition" });
});

test("formatDuration", () => {
  assert.equal(formatDuration(999), "0s");
  assert.equal(formatDuration(3605000), "1h 5s");
  assert.equal(formatDuration(90061999), "1d 1h");
  assert.throws(() => formatDuration(-1), RangeError);
  assert.throws(() => formatDuration(Infinity), RangeError);
});

test("buildTimeline", () => {
  assert.deepEqual(buildTimeline([
    { id: "b", type: "resolve", at: 400000, by: "bo" },
    { id: "s", type: "severity", at: 70000, by: "ana", severity: 1 },
    { id: "a", type: "assign", at: 70000, by: "ana", to: "bo" },
    { id: "b", type: "reopen", at: 0, by: "dup" },
    { id: "n", type: "note", at: 8000, by: "cy", text: "early sign" },
  ], 10000), [
    "[-2s] cy noted: early sign",
    "[+1m] ana set severity to SEV1",
    "[+1m] ana assigned to bo",
    "[+6m 30s] bo resolved",
  ]);
  assert.deepEqual(buildTimeline([
    { id: "1", type: "ack", at: 10000, by: "a" },
    { id: "2", type: "reopen", at: 10500, by: "a" },
  ], 10000), ["[+0s] a acknowledged", "[+0s] a reopened"]);
});

test("computeMetrics", () => {
  assert.deepEqual(computeMetrics([
    { startedAt: 1000, ackedAt: 2000, resolvedAt: 5000 },
    { startedAt: 0, ackedAt: 2001, resolvedAt: null },
  ]), { count: 2, acked: 2, resolved: 1, mttaMs: 1501, mttrMs: 4000 });
  assert.deepEqual(computeMetrics([{ startedAt: 0, ackedAt: 0, resolvedAt: null }]),
    { count: 1, acked: 1, resolved: 0, mttaMs: 0, mttrMs: null });
});

test("renderPage", () => {
  const page = { id: "INC-9", severity: 1 as const, service: "api", title: "  Error \n rate   high " };
  assert.equal(renderPage(page, 160), "[SEV1] INC-9 api: Error rate high");
  assert.equal(renderPage(page, 27), "[SEV1] INC-9 api: Error ...");
  assert.equal(renderPage(page, 21), "[SEV1] INC-9 api: ...");
  assert.throws(() => renderPage(page, 20), RangeError);
  assert.equal(renderPage({ ...page, title: "   " }, 100), "[SEV1] INC-9 api: (no title)");
  assert.equal(renderPage({ ...page, title: "x" }, 19), "[SEV1] INC-9 api: x");
});
