import { test } from "node:test";
import assert from "node:assert/strict";
import {
  registerDevice, mergeConfig, diffConfig, renderTemplate, evaluateHealth, summarizeFleet, planRollout,
} from "../src/index.ts";

test("registerDevice normalises and appends without mutating", () => {
  const first = registerDevice([], { serial: "  ab-12345 ", model: " Sensor X ", tags: [" Lab", "edge", "lab"] }, 1000);
  assert.deepEqual(first.device, { id: "dev-AB-12345", serial: "AB-12345", model: "Sensor X", tags: ["edge", "lab"], registeredAt: 1000 });
  const before = structuredClone(first.registry);
  const second = registerDevice(first.registry, { serial: "zz9999", model: "m" }, 2000);
  assert.deepEqual(second.registry, [...before, { id: "dev-ZZ9999", serial: "ZZ9999", model: "m", tags: [], registeredAt: 2000 }]);
  assert.deepEqual(first.registry, before);
});

test("registerDevice errors and their precedence", () => {
  const { registry } = registerDevice([], { serial: "AB-12345", model: "m" }, 0);
  for (const serial of ["abc12", "-abc123", "abc123-", "abc_123", "a".repeat(21)]) {
    assert.throws(() => registerDevice([], { serial, model: " ", tags: [""] }, 0), { message: "INVALID_SERIAL" });
  }
  assert.throws(() => registerDevice([], { serial: "abc123", model: "  ", tags: [""] }, 0), { message: "INVALID_MODEL" });
  assert.throws(() => registerDevice(registry, { serial: "ab-12345", model: "m", tags: ["a b"] }, 0), { message: "INVALID_TAG" });
  assert.throws(() => registerDevice(registry, { serial: "ab-12345", model: "m" }, 0), { message: "DUPLICATE_SERIAL" });
});

test("mergeConfig merges objects, replaces arrays, removes nulls", () => {
  assert.deepEqual(
    mergeConfig([{ net: { dns: "a", mtu: 1500 }, tags: [1, 2] }, { net: { dns: "b" }, tags: [3] }]),
    { net: { dns: "b", mtu: 1500 }, tags: [3] });
  assert.deepEqual(mergeConfig([{ a: 1, b: { c: 2 } }, { a: null, b: { c: null } }]), { b: {} });
  assert.deepEqual(mergeConfig([{ x: null, y: { z: null } }, { n: { m: null }, l: [null] }]), { y: {}, n: {}, l: [null] });
  assert.deepEqual(mergeConfig([{ o: { p: 1 } }, { o: null }, { o: { q: 2 } }]), { o: { q: 2 } });
  assert.deepEqual(mergeConfig([]), {});
});

test("mergeConfig result shares nothing with inputs", () => {
  const layer = { o: { list: [{ v: 1 }] } };
  const out = mergeConfig([layer]) as any;
  out.o.list[0].v = 2;
  out.o.extra = true;
  assert.deepEqual(layer, { o: { list: [{ v: 1 }] } });
});

test("diffConfig", () => {
  assert.deepStrictEqual(diffConfig({ a: 1, n: { x: 1 } }, { a: 2, n: { x: 1, y: true } }), [
    { path: "a", type: "change", before: 1, after: 2 },
    { path: "n.y", type: "add", after: true },
  ]);
  assert.deepStrictEqual(diffConfig({ old: { k: 1 }, list: [1, 2] }, { list: [2, 1] }), [
    { path: "list", type: "change", before: [1, 2], after: [2, 1] },
    { path: "old", type: "remove", before: { k: 1 } },
  ]);
  assert.deepStrictEqual(diffConfig({ l: [{ a: 1, b: 2 }], z: null }, { l: [{ b: 2, a: 1 }], z: null }), []);
  assert.deepStrictEqual(diffConfig({ a: { b: 1 }, "a-c": 1 }, { a: { b: null }, "a-c": 2 }), [
    { path: "a-c", type: "change", before: 1, after: 2 },
    { path: "a.b", type: "change", before: 1, after: null },
  ]);
});

test("renderTemplate", () => {
  assert.equal(renderTemplate("host={{ net.host }}:{{net.port|80}}", { net: { host: "gw" } }), "host=gw:80");
  assert.equal(renderTemplate("{{a}},{{b|9}},{{c|9}},[{{d|9}}]", { a: 0, b: false, c: null, d: "" }), "0,false,9,[]");
  assert.equal(renderTemplate("{{o| x y }}/{{l|}}/{{toString|t}}", { o: {}, l: [1] }), "x y//t");
  assert.equal(renderTemplate("{{a-b}} {x} {{v}}", { v: "{{w}}" }), "{{a-b}} {x} {{w}}");
  assert.throws(() => renderTemplate("{{b}} {{a.c}} {{b}}", {}), { message: "MISSING_VARIABLE: b, a.c" });
});

test("evaluateHealth", () => {
  assert.deepEqual(evaluateHealth({ lastSeen: null, cpuPercent: 99 }, 5), { status: "unknown", reasons: [] });
  assert.deepEqual(evaluateHealth({ lastSeen: 0, cpuPercent: 80, temperatureC: 90 }, 1000), { status: "critical", reasons: ["cpu", "temperature"] });
  assert.deepEqual(evaluateHealth({ lastSeen: 0, cpuPercent: 99 }, 300001), { status: "offline", reasons: ["offline"] });
  assert.deepEqual(evaluateHealth({ lastSeen: 0, cpuPercent: 79, memoryPercent: 84, temperatureC: 69 }, 60000), { status: "healthy", reasons: [] });
  assert.deepEqual(evaluateHealth({ lastSeen: 0, memoryPercent: 85 }, 300000), { status: "degraded", reasons: ["stale", "memory"] });
  assert.deepEqual(evaluateHealth({ lastSeen: 100, memoryPercent: 95 }, 0), { status: "critical", reasons: ["memory"] });
  assert.deepEqual(evaluateHealth({ lastSeen: 0 }, 11, { staleAfterMs: 10 }), { status: "degraded", reasons: ["stale"] });
  assert.deepEqual(evaluateHealth({ lastSeen: 0 }, 101, { offlineAfterMs: 100 }), { status: "offline", reasons: ["offline"] });
});

test("summarizeFleet", () => {
  assert.deepEqual(
    summarizeFleet([{ id: "c", status: "degraded" }, { id: "b", status: "offline" }, { id: "a", status: "healthy" }, { id: "d", status: "unknown" }]),
    { total: 4, counts: { healthy: 1, degraded: 1, critical: 0, offline: 1, unknown: 1 }, availability: 66.7, attention: ["b", "c"] });
  assert.deepEqual(summarizeFleet([]),
    { total: 0, counts: { healthy: 0, degraded: 0, critical: 0, offline: 0, unknown: 0 }, availability: null, attention: [] });
  const many = Array.from({ length: 16 }, (_, i) => ({ id: `d${i}`, status: i === 0 ? "critical" as const : "offline" as const }));
  assert.equal(summarizeFleet(many).availability, 6.3);
  assert.deepEqual(
    summarizeFleet([{ id: "z", status: "degraded" }, { id: "b", status: "critical" }, { id: "B", status: "critical" }, { id: "a", status: "offline" }]).attention,
    ["B", "b", "a", "z"]);
});

test("planRollout", () => {
  assert.deepEqual(planRollout([
    { id: "e", version: "1.0.0", status: "critical" },
    { id: "d", version: "2.0.0", status: "offline" },
    { id: "c", version: "1.0.0", status: "degraded" },
    { id: "b", version: "1.9.0", status: "healthy" },
    { id: "a", version: "1.10.0", status: "healthy" },
  ], { targetVersion: "2.0.0", canaryCount: 1, batchSize: 2 }), {
    waves: [["b"], ["a", "c"]],
    skipped: [{ id: "d", reason: "up-to-date" }, { id: "e", reason: "unhealthy" }],
  });
  assert.deepEqual(planRollout(
    [{ id: "x", version: "1.0.0", status: "unknown" }, { id: "z", version: "1.0.0", status: "healthy" }, { id: "y", version: "1.0.0", status: "healthy" }],
    { targetVersion: "1.0.1", canaryCount: 0, batchSize: 5 }),
    { waves: [["y", "z"]], skipped: [{ id: "x", reason: "unavailable" }] });
  assert.deepEqual(planRollout([{ id: "a", version: "1.0.0", status: "healthy" }], { targetVersion: "2.0.0", canaryCount: 3, batchSize: 1 }).waves, [["a"]]);
  assert.throws(() => planRollout([], { targetVersion: "x", canaryCount: 0, batchSize: 0 }), { message: "INVALID_OPTIONS" });
  assert.throws(() => planRollout([{ id: "a", version: "1.0", status: "offline" }], { targetVersion: "2.0.0", canaryCount: 0, batchSize: 1 }), { message: "INVALID_VERSION" });
});
