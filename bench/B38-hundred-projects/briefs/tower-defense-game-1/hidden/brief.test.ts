import { test } from "node:test";
import assert from "node:assert/strict";
import {
  positionOnPath, canPlaceTower, selectTarget, applyHit,
  buildSpawnSchedule, upgradeTower, sellValue, stepCooldown,
} from "../src/index.ts";

test("positionOnPath", () => {
  const p = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }];
  assert.deepEqual(positionOnPath(p, 15), { x: 10, y: 5, finished: false });
  assert.deepEqual(positionOnPath(p, -4), { x: 0, y: 0, finished: false });
  assert.deepEqual(positionOnPath(p, 20), { x: 10, y: 10, finished: true });
  assert.deepEqual(positionOnPath([{ x: 6, y: 8 }, { x: 0, y: 0 }], 5), { x: 3, y: 4, finished: false });
  assert.throws(() => positionOnPath([{ x: 0, y: 0 }], 0), RangeError);
});

test("canPlaceTower", () => {
  const map = { width: 5, height: 5, path: [{ x: 4, y: 2 }, { x: 1, y: 2 }, { x: 1, y: 4 }] };
  assert.deepEqual(canPlaceTower(map, [], { x: 0, y: 2 }), { ok: true });
  assert.deepEqual(canPlaceTower(map, [{ x: 1, y: 3 }], { x: 1, y: 3 }), { ok: false, reason: "on-path" });
  assert.deepEqual(canPlaceTower(map, [{ x: 0, y: 0 }], { x: 0, y: 0 }), { ok: false, reason: "occupied" });
  assert.deepEqual(canPlaceTower(map, [], { x: 5, y: 0 }), { ok: false, reason: "out-of-bounds" });
  assert.deepEqual(canPlaceTower(map, [], { x: 0.5, y: 0 }), { ok: false, reason: "out-of-bounds" });
  const diagonal = { width: 5, height: 5, path: [{ x: 0, y: 0 }, { x: 1, y: 1 }] };
  assert.throws(() => canPlaceTower(diagonal, [], { x: 9, y: 9 }), RangeError);
});

test("selectTarget", () => {
  const t = { x: 0, y: 0, range: 5 };
  const es = [
    { id: "a", x: 1, y: 0, hp: 10, progress: 3 },
    { id: "b", x: 3, y: 4, hp: 30, progress: 8 },
    { id: "c", x: 0, y: 1, hp: 30, progress: 5 },
    { id: "dead", x: 0, y: 0, hp: 0, progress: 99 },
    { id: "far", x: 6, y: 0, hp: 99, progress: 100 },
  ];
  const modes = ["first", "last", "strongest", "weakest", "closest"] as const;
  assert.deepEqual(modes.map((m) => selectTarget(t, es, m)), ["b", "a", "b", "a", "c"]);
  assert.equal(selectTarget(t, [{ ...es[0], id: "z" }, { ...es[0], id: "m" }], "first"), "m");
  assert.equal(selectTarget(t, [es[3], es[4]], "first"), null);
});

const mk = (id: string, x: number, hp: number, armor = 0, resistPercent = 0, bounty = 5) =>
  ({ id, x, y: 0, hp, armor, resistPercent, bounty });

test("applyHit", () => {
  const input = [mk("a", 0, 20, 30, 25)];
  assert.deepEqual(applyHit(input, { targetId: "a", damage: 10, type: "physical" }),
    { enemies: [mk("a", 0, 19, 30, 25)], killed: [], bounty: 0 });
  assert.deepEqual(input, [mk("a", 0, 20, 30, 25)]);
  assert.equal(applyHit(input, { targetId: "a", damage: 0, type: "physical" }).enemies[0].hp, 20);
  assert.equal(applyHit(input, { targetId: "a", damage: 10, type: "magic" }).enemies[0].hp, 13);
  assert.equal(applyHit(input, { targetId: "a", damage: 10, type: "true" }).enemies[0].hp, 10);
  const group = [mk("s", 2, 10, 0, 0, 3), mk("t", 0, 10), mk("edge", -2, 50, 4), mk("out", 3, 10), mk("gone", 0, 0)];
  assert.deepEqual(applyHit(group, { targetId: "t", damage: 10, type: "physical", splashRadius: 2 }),
    { enemies: [mk("edge", -2, 44, 4), mk("out", 3, 10)], killed: ["s", "t"], bounty: 8 });
  assert.deepEqual(applyHit(group, { targetId: "gone", damage: 10, type: "true", splashRadius: 9 }),
    { enemies: group.slice(0, 4), killed: [], bounty: 0 });
  const single = applyHit(group, { targetId: "t", damage: 1, type: "true", splashRadius: 0 });
  assert.deepEqual(single.enemies.map((e) => e.hp), [10, 9, 50, 10]);
});

test("buildSpawnSchedule", () => {
  assert.deepEqual(buildSpawnSchedule([
    { type: "orc", count: 2, interval: 100, delay: 100 },
    { type: "bat", count: 2, interval: 0, delay: 100 },
    { type: "rat", count: 0, interval: 10, delay: 0 },
    { type: "imp", count: 1, interval: 10, delay: 20 },
  ]), [
    { time: 20, type: "imp" }, { time: 100, type: "orc" }, { time: 100, type: "bat" },
    { time: 100, type: "bat" }, { time: 200, type: "orc" },
  ]);
  assert.deepEqual(buildSpawnSchedule([]), []);
  for (const bad of [{ count: -1 }, { count: 1.5 }, { interval: -1 }, { delay: -1 }]) {
    assert.throws(() => buildSpawnSchedule([{ type: "x", count: 1, interval: 1, delay: 1, ...bad }]), RangeError);
  }
});

test("upgradeTower and sellValue", () => {
  const c = { arrow: [50, 30, 60] };
  const t = { type: "arrow", level: 2, invested: 80 };
  assert.deepEqual(upgradeTower(t, c, 60), { ok: true, tower: { type: "arrow", level: 3, invested: 140 }, gold: 0 });
  assert.deepEqual(t, { type: "arrow", level: 2, invested: 80 });
  assert.deepEqual(upgradeTower(t, c, 59), { ok: false, reason: "insufficient-gold" });
  assert.deepEqual(upgradeTower({ ...t, level: 3 }, c, 0), { ok: false, reason: "max-level" });
  assert.throws(() => upgradeTower({ ...t, type: "cannon" }, c, 100), Error);
  assert.deepEqual([sellValue({ ...t, invested: 55 }, 50), sellValue(t, 100), sellValue(t, 0)], [27, 80, 0]);
  for (const bad of [-1, 101]) assert.throws(() => sellValue(t, bad), RangeError);
});

test("stepCooldown", () => {
  const s = (cooldown: number) => ({ cooldown, period: 500 });
  assert.deepEqual(
    [stepCooldown(s(100), 1200, true), stepCooldown(s(100), 100, true), stepCooldown(s(0), 0, true)],
    [{ shots: 3, cooldown: 400 }, { shots: 1, cooldown: 500 }, { shots: 1, cooldown: 500 }],
  );
  assert.deepEqual(stepCooldown(s(300), 100, true), { shots: 0, cooldown: 200 });
  assert.deepEqual(
    [stepCooldown(s(300), 100, false), stepCooldown(s(100), 900, false)],
    [{ shots: 0, cooldown: 200 }, { shots: 0, cooldown: 0 }],
  );
  assert.throws(() => stepCooldown({ cooldown: 0, period: 0 }, 1, true), RangeError);
  assert.throws(() => stepCooldown(s(0), -1, true), RangeError);
});
