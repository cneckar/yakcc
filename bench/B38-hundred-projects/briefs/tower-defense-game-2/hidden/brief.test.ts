import { test } from "node:test";
import assert from "node:assert/strict";
import { checkPlacement, pathCoverage, spawnSchedule, tickEffects, splashDamage, settleWave } from "../src/index.ts";

const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);
const o = { x: 0, y: 0 };
const open = ["S..", "...", "..E"];

test("placement results and precedence", () => {
  assert.equal(checkPlacement(open, 1, 1, 1), "ok");
  assert.equal(checkPlacement(["S.E"], 1, 0, 1), "blocks-path");
  assert.equal(checkPlacement(open, 2, 2, 2), "out-of-bounds");
  assert.equal(checkPlacement(open, 0, 0, 1), "occupied");
});

test("placement connectivity", () => {
  // diagonal gaps do not connect
  assert.equal(checkPlacement(["S.#", "#..", "E.."], 1, 1, 1), "blocks-path");
  // already cut off before placing
  assert.equal(checkPlacement(["S#.", "#E.", "..."], 2, 2, 1), "blocks-path");
  // each spawn needs only one of the exits
  assert.equal(checkPlacement(["S.E", "###", "E.S"], 1, 0, 1), "blocks-path");
  assert.equal(checkPlacement(["S..E", "....", "E..S"], 1, 1, 2), "ok");
});

test("placement errors", () => {
  assert.throws(() => checkPlacement(open, 1, 1, 0), RangeError);
  assert.throws(() => checkPlacement(["S.E", ".."], 1, 0, 1), RangeError);
  assert.throws(() => checkPlacement(["S.."], 1, 0, 1), RangeError);
  assert.throws(() => checkPlacement(["SxE"], 1, 0, 1), RangeError);
});

test("coverage", () => {
  close(pathCoverage([o, { x: 10, y: 0 }], { x: 5, y: 0 }, 2), 4);
  close(pathCoverage([{ x: 0, y: 3 }, { x: 10, y: 3 }], o, 5), 4);
  close(pathCoverage([o, { x: 10, y: 0 }, { x: 10, y: 0 }, o], { x: 5, y: 0 }, 2), 8);
  close(pathCoverage([o, { x: 1, y: 0 }], o, 5), 1);
  close(pathCoverage([o], o, 5), 0);
  assert.throws(() => pathCoverage([], o, -1), RangeError);
});

test("schedule", () => {
  assert.deepEqual(
    spawnSchedule([{ enemy: "orc", count: 2, start: 500, interval: 500 }, { enemy: "bat", count: 2, start: 0, interval: 1000 }]),
    [{ time: 0, enemy: "bat" }, { time: 500, enemy: "orc" }, { time: 1000, enemy: "orc" }, { time: 1000, enemy: "bat" }]);
  assert.deepEqual(
    spawnSchedule([{ enemy: "a", count: 2, start: 100, interval: 0 }, { enemy: "z", count: 0, start: 0, interval: 0 }, { enemy: "b", count: 1, start: 100, interval: 0 }]),
    [{ time: 100, enemy: "a" }, { time: 100, enemy: "a" }, { time: 100, enemy: "b" }]);
  assert.throws(() => spawnSchedule([{ enemy: "a", count: 1.5, start: 0, interval: 0 }]), RangeError);
});

test("poison", () => {
  const effects = [{ kind: "poison" as const, dps: 4, remaining: 3000 }, { kind: "poison" as const, dps: 10, remaining: 1000 }];
  const r = tickEffects(100, effects, 2000);
  close(r.hp, 86);
  assert.deepEqual(r.effects, [{ kind: "poison", dps: 4, remaining: 1000 }]);
  assert.equal(effects[0]!.remaining, 3000);
  close(tickEffects(10, [{ kind: "poison", dps: 3, remaining: 5000 }], 500).hp, 8.5);
  assert.deepEqual(tickEffects(5, [{ kind: "poison", dps: 10, remaining: 9000 }], 1000), { hp: 0, speedMultiplier: 1, effects: [] });
});

test("slow", () => {
  const slows = [{ kind: "slow" as const, factor: 0.8, remaining: 900 }, { kind: "slow" as const, factor: 0.5, remaining: 100 }];
  assert.deepEqual(tickEffects(50, slows, 500), { hp: 50, speedMultiplier: 0.5, effects: [{ kind: "slow", factor: 0.8, remaining: 400 }] });
  assert.equal(tickEffects(50, slows, 0).speedMultiplier, 0.5);
  assert.equal(tickEffects(50, [{ kind: "slow", factor: 0.2, remaining: 0 }], 10).speedMultiplier, 1);
  assert.throws(() => tickEffects(50, [], -1), RangeError);
});

test("splash", () => {
  const s = { damage: 100, radius: 10, edgeFraction: 0.5 };
  const e = (id: string, x: number, hp: number, armor: number) => ({ id, x, y: 0, hp, armor });
  assert.deepEqual(splashDamage([e("a", 0, 200, 10), e("b", 5, 60, 0), e("c", 11, 60, 0), e("d", 0, 0, 0), e("f", 10, 80, 0)], o, s), [
    { id: "a", damage: 90, hp: 110, killed: false },
    { id: "b", damage: 60, hp: 0, killed: true },
    { id: "f", damage: 50, hp: 30, killed: false }]);
  assert.deepEqual(splashDamage([{ id: "t", x: 3, y: 4, hp: 20, armor: 99 }], o, { damage: 10, radius: 5, edgeFraction: 0 }),
    [{ id: "t", damage: 1, hp: 19, killed: false }]);
  assert.deepEqual(splashDamage([e("a", 0, 50, 0), e("b", 1, 50, 0)], o, { damage: 7, radius: 0, edgeFraction: 0 }),
    [{ id: "a", damage: 7, hp: 43, killed: false }]);
  assert.equal(splashDamage([e("a", 5, 50, 0)], o, { damage: 15, radius: 10, edgeFraction: 0 })[0]!.damage, 7);
  assert.throws(() => splashDamage([], o, { damage: 1, radius: 1, edgeFraction: 1.5 }), RangeError);
});

test("settle", () => {
  const base = { gold: 250, lives: 20, leaked: [] as number[], waveBonus: 25, interestPercent: 10, interestCap: 50 };
  assert.deepEqual(settleWave(base), { gold: 312, lives: 20, interest: 25, bonus: 37, gameOver: false });
  assert.deepEqual(settleWave({ ...base, gold: 999, leaked: [0] }), { gold: 1074, lives: 20, interest: 50, bonus: 25, gameOver: false });
  assert.deepEqual(settleWave({ ...base, gold: 90, lives: 3, leaked: [1, 5] }), { gold: 90, lives: 0, interest: 0, bonus: 0, gameOver: true });
  assert.throws(() => settleWave({ ...base, leaked: [-1] }), RangeError);
});
