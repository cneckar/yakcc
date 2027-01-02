import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanSlackText, classifyRequest, assignOwner, findEscalations, parseCommand, formatDigest } from "../src/index.ts";

test("cleanSlackText handles tokens", () => {
  assert.equal(cleanSlackText("<@U1|bo> hi<!subteam^S1|@ops>there <#C1> x <#C2|> <#C3|dev>"), "hi there x #dev");
  assert.equal(cleanSlackText(" <https://a.io|>\n\t<https://b.io|docs> "), "https://a.io docs");
});

test("cleanSlackText decodes once, after tokens", () => {
  assert.equal(cleanSlackText("&amp;lt; &lt;@U1&gt; a &amp; b"), "&lt; <@U1> a & b");
});

const rules = [
  { category: "billing", keywords: ["bill", "refund"], priority: "low" as const },
  { category: "dev", keywords: ["C++", "c++", "build fails", "sdk"], priority: "urgent" as const },
];

test("classifyRequest matches whole words literally", () => {
  assert.deepEqual(classifyRequest("billing rebill bill2", rules), { category: "general", priority: "normal", matched: [] });
  assert.deepEqual(classifyRequest("my c++ build \n fails", rules), { category: "dev", priority: "urgent", matched: ["C++", "build fails"] });
});

test("classifyRequest scores distinct keywords, ties to earlier rule", () => {
  assert.deepEqual(classifyRequest("sdk bill bill bill", rules), { category: "billing", priority: "low", matched: ["bill"] });
});

test("classifyRequest urgency boost", () => {
  assert.deepEqual(classifyRequest("urgent outage asap: refund", rules), { category: "billing", priority: "normal", matched: ["refund"] });
  assert.deepEqual(classifyRequest("Outage!", rules), { category: "general", priority: "high", matched: [] });
  assert.equal(classifyRequest("urgent sdk", rules).priority, "urgent");
});

const agent = (id: string, o: object = {}) => ({ id, skills: ["auth"], openTickets: 1, capacity: 3, available: true, lastAssignedAt: 10 as number | null, ...o });

test("assignOwner eligibility and fallback", () => {
  const off = agent("a", { available: false, openTickets: 0 });
  const full = agent("b", { openTickets: 3 });
  const any = agent("c", { skills: ["*"], openTickets: 0 });
  assert.equal(assignOwner("auth", [off, full, any]), "c");
  assert.equal(assignOwner("auth", [any, agent("d", { openTickets: 2 })]), "d");
  assert.equal(assignOwner("Auth", [agent("d")]), null);
});

test("assignOwner tie breaks", () => {
  assert.equal(assignOwner("auth", [agent("a", { openTickets: 2, lastAssignedAt: null }), agent("b")]), "b");
  assert.equal(assignOwner("auth", [agent("a"), agent("b", { lastAssignedAt: null })]), "b");
  const list = [agent("z"), agent("m")];
  assert.equal(assignOwner("auth", list), "m");
  assert.deepEqual(list.map((a) => a.id), ["z", "m"]);
});

const M = 60000;
const policy = { thresholdMinutes: { urgent: 10, high: 60, normal: 100, low: 1000 }, maxLevel: 3 };
const ticket = (id: string, o: object = {}) => ({ id, priority: "normal" as const, status: "open" as "open" | "pending" | "resolved", createdAt: 0, lastResponseAt: null as number | null, escalationLevel: 0, ...o });

test("findEscalations thresholds, cap and status", () => {
  assert.deepEqual(findEscalations([ticket("a")], 100 * M - 1, policy), []);
  assert.deepEqual(findEscalations([ticket("a")], 100 * M, policy), [{ id: "a", level: 1, idleMinutes: 100 }]);
  assert.deepEqual(findEscalations([ticket("a")], 900 * M, policy), [{ id: "a", level: 3, idleMinutes: 900 }]);
  assert.deepEqual(findEscalations([ticket("a", { status: "pending" }), ticket("b", { status: "resolved" }), ticket("c", { escalationLevel: 3 })], 900 * M, policy), []);
  assert.deepEqual(findEscalations([ticket("a", { lastResponseAt: 800 * M })], 900 * M, policy), [{ id: "a", level: 1, idleMinutes: 100 }]);
});

test("findEscalations ordering", () => {
  const out = findEscalations([
    ticket("n2"), ticket("n1"), ticket("old", { createdAt: -50 * M }),
    ticket("u", { priority: "urgent", createdAt: 150 * M }), ticket("h", { priority: "high" }),
  ], 200 * M, policy);
  assert.deepEqual(out.map((e) => e.id), ["u", "h", "old", "n1", "n2"]);
});

test("findEscalations rejects bad thresholds", () => {
  assert.throws(() => findEscalations([], 0, { maxLevel: 3, thresholdMinutes: { ...policy.thresholdMinutes, low: 0 } }), RangeError);
});

test("parseCommand valid commands", () => {
  assert.deepEqual(parseCommand("   "), { type: "help" });
  assert.deepEqual(parseCommand("Resolve  t-007"), { type: "resolve", ticketId: "T-007" });
  assert.deepEqual(parseCommand("assign T-1 <@W9>"), { type: "assign", ticketId: "T-1", userId: "W9" });
  assert.deepEqual(parseCommand("snooze T-1 2H5M"), { type: "snooze", ticketId: "T-1", minutes: 125 });
  assert.deepEqual(parseCommand("list"), { type: "list", priority: null });
  assert.deepEqual(parseCommand("LIST High"), { type: "list", priority: "high" });
});

test("parseCommand errors", () => {
  for (const bad of ["close T-1", "help me", "resolve", "resolve T-1 now", "resolve 12", "assign T-1 sam", "snooze T-1 0m", "snooze T-1 5m1h", "snooze T-1 10", "list huge"]) {
    assert.throws(() => parseCommand(bad), Error, bad);
  }
});

const item = (o: object = {}) => ({ id: "T-1", priority: "high" as const, title: "x", ownerId: null as string | null, idleMinutes: 0, ...o });

test("formatDigest lines", () => {
  assert.equal(formatDigest([item()], 3), "*1 stale ticket*\n• [HIGH] T-1 x — unassigned (idle 0m)");
  assert.equal(
    formatDigest([item({ ownerId: "U2", idleMinutes: 1445 }), item({ id: "T-2", title: "a&b", idleMinutes: 60 })], 2),
    "*2 stale tickets*\n• [HIGH] T-1 x — <@U2> (idle 1d 5m)\n• [HIGH] T-2 a&amp;b — unassigned (idle 1h)",
  );
});

test("formatDigest truncation and overflow", () => {
  const forty = "a".repeat(40);
  assert.ok(formatDigest([item({ title: forty })], 1).includes(` ${forty} — `));
  assert.ok(formatDigest([item({ title: "<".repeat(41) })], 1).includes(` ${"&lt;".repeat(39)}… — `));
  assert.ok(formatDigest([item(), item(), item()], 1).endsWith("(idle 0m)\n…and 2 more"));
});

test("formatDigest errors and empty", () => {
  assert.equal(formatDigest([], 1), "No stale tickets.");
  assert.throws(() => formatDigest([], 0), RangeError);
  assert.throws(() => formatDigest([item()], 1.5), RangeError);
});
