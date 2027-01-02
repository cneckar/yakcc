import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTopic, topicMatches, dueSensors, applyDeadband, nextHealth, parseCommand, packBatches } from "../src/index.ts";

test("buildTopic", () => {
  assert.equal(buildTopic("/dev-{id}_{n}//", { id: "a", n: "2", x: "/" }), "/dev-a_2//");
  assert.equal(buildTopic("a/{v}", { v: "{v}" }), "a/{v}");
  const bad: [string, Record<string, string>][] = [["", {}], ["a/{b", {}], ["a/{}", {}], ["a/{toString}", {}], ["a/+", {}], ["a/{x}", { x: "b/c" }], ["a/{x}", { x: "" }]];
  for (const [t, v] of bad) assert.throws(() => buildTopic(t, v), Error, t);
});

test("topicMatches", () => {
  const cases: [string, string, boolean][] = [
    ["cmd/+/set", "cmd/t1/set", true], ["cmd/+", "cmd/t1/set", false], ["a/#", "a", true], ["a/+", "a/", true],
    ["a/+", "a", false], ["#", "$SYS/x", false], ["$SYS/#", "$SYS/x", true], ["A", "a", false],
  ];
  for (const [f, t, want] of cases) assert.equal(topicMatches(f, t), want, `${f} ${t}`);
  for (const [f, t] of [["a/#/b", "a"], ["a+/b", "a"], ["", "a"], ["a", "a/+"], ["#", ""]])
    assert.throws(() => topicMatches(f!, t!), Error);
});

test("dueSensors", () => {
  const s = (...ids: string[]) => ids.map(id => ({ id, intervalMs: 100 }));
  assert.deepEqual(dueSensors(s("a", "b", "c"), { a: 900, b: 700, c: 950 }, 1000), ["b", "a"]);
  assert.deepEqual(dueSensors(s("y", "b", "a", "B", "f"), { b: 0, a: 0, f: 2000 }, 1000), ["B", "f", "y", "a", "b"]);
  assert.throws(() => dueSensors(s("a", "a"), {}, 0), Error);
  assert.throws(() => dueSensors([{ id: "a", intervalMs: 0 }], {}, 0), Error);
});

test("applyDeadband", () => {
  const rule = { absolute: 1, percent: 10, maxSilenceMs: 1000 };
  const st = { value: -200, sentAt: 0 };
  assert.deepEqual(applyDeadband(null, { value: 20, at: 5 }, rule), { publish: true, reason: "first", state: { value: 20, sentAt: 5 } });
  assert.deepEqual(applyDeadband(st, { value: -180, at: 10 }, rule), { publish: false, reason: "unchanged", state: st });
  assert.deepEqual(applyDeadband(st, { value: -179, at: 10 }, rule), { publish: true, reason: "change", state: { value: -179, sentAt: 10 } });
  assert.equal(applyDeadband({ value: 2, sentAt: 0 }, { value: 4, at: 1 }, rule).reason, "change");
  assert.equal(applyDeadband(st, { value: -200, at: 1000 }, rule).reason, "heartbeat");
  assert.deepEqual(applyDeadband(st, { value: NaN, at: 7 }, rule), { publish: true, reason: "fault", state: { value: null, sentAt: 7 } });
  const down = { value: null, sentAt: 0 };
  assert.equal(applyDeadband(down, { value: 0, at: 1 }, rule).reason, "recovered");
  assert.equal(applyDeadband(down, { value: Infinity, at: 999 }, rule).reason, "unchanged");
  assert.equal(applyDeadband(down, { value: null, at: 1000 }, rule).reason, "heartbeat");
  assert.throws(() => applyDeadband(null, { value: 1, at: 0 }, { ...rule, percent: -1 }), Error);
  assert.throws(() => applyDeadband(null, { value: 1, at: 0 }, { ...rule, maxSilenceMs: 0 }), Error);
});

test("nextHealth", () => {
  const l = { degradedAfter: 2, offlineAfter: 4, recoverAfter: 2 };
  const h = (status: "ok" | "degraded" | "offline", failures: number, successes: number) => ({ status, failures, successes });
  assert.deepEqual(nextHealth(h("ok", 1, 0), false, l), { state: h("degraded", 2, 0), changed: true });
  assert.deepEqual(nextHealth(h("degraded", 3, 0), false, l), { state: h("offline", 4, 0), changed: true });
  assert.deepEqual(nextHealth(h("offline", 0, 1), false, l), { state: h("offline", 1, 0), changed: false });
  assert.deepEqual(nextHealth(h("offline", 7, 0), true, l), { state: h("offline", 0, 1), changed: false });
  assert.deepEqual(nextHealth(h("offline", 0, 1), true, l), { state: h("ok", 0, 2), changed: true });
  assert.throws(() => nextHealth(h("ok", 0, 0), true, { ...l, offlineAfter: 2 }), Error);
  assert.throws(() => nextHealth(h("ok", 0, 0), true, { ...l, recoverAfter: 0 }), Error);
});

test("parseCommand", () => {
  assert.deepEqual(parseCommand('{"cmd":"set_interval","sensor":"t1","intervalMs":1000,"x":1}'), { ok: true, command: { cmd: "set_interval", sensor: "t1", intervalMs: 1000 } });
  assert.deepEqual(parseCommand('{"cmd":"read_now"}'), { ok: true, command: { cmd: "read_now" } });
  assert.deepEqual(parseCommand('{"cmd":"reboot"}'), { ok: true, command: { cmd: "reboot", delayS: 0 } });
  for (const [p, error] of [
    ["{", "bad_json"], ["null", "not_object"], ["[1]", "not_object"], ['{"cmd":"Reboot"}', "unknown_cmd"],
    ['{"cmd":"read_now","sensor":null}', "bad_field"], ['{"cmd":"reboot","delayS":301}', "bad_field"],
    ['{"cmd":"set_interval","sensor":"t","intervalMs":"5000"}', "bad_field"],
  ]) assert.deepEqual(parseCommand(p!), { ok: false, error }, p);
});

test("packBatches", () => {
  const r = (sensor: string) => ({ value: 2, at: 1, sensor });
  const one = (s: string) => `{"s":"${s}","t":1,"v":2}`;
  assert.deepEqual(packBatches([], 10), { batches: [], dropped: [] });
  assert.deepEqual(packBatches([r("a"), r("b")], 45), { batches: [`[${one("a")},${one("b")}]`], dropped: [] });
  assert.deepEqual(packBatches([r("a"), r("b")], 44), { batches: [`[${one("a")}]`, `[${one("b")}]`], dropped: [] });
  assert.deepEqual(packBatches([r("a"), r("x".repeat(30)), r("b")], 45), { batches: [`[${one("a")},${one("b")}]`], dropped: [1] });
  assert.deepEqual(packBatches([r("é")], 23), { batches: [], dropped: [0] });
  assert.deepEqual(packBatches([r("é")], 24), { batches: [`[${one("é")}]`], dropped: [] });
  assert.throws(() => packBatches([], 0), Error);
  assert.throws(() => packBatches([], 1.5), Error);
});
