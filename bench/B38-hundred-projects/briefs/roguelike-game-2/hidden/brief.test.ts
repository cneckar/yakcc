import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addToInventory, effectiveStats, tickStatuses, turnOrder, gainExperience, displayName, recordRun,
} from "../src/index.ts";

const s = (id: string, quantity: number) => ({ id, quantity });

test("addToInventory", () => {
  const inv = [s("arrow", 8)];
  assert.deepEqual(addToInventory(inv, s("arrow", 15), { maxStack: 10, maxSlots: 3 }),
    { inventory: [s("arrow", 10), s("arrow", 10), s("arrow", 3)], leftover: 0 });
  assert.deepEqual(inv, [s("arrow", 8)]);
  assert.deepEqual(addToInventory([s("bread", 2)], s("gem", 4), { maxStack: 3, maxSlots: 2 }),
    { inventory: [s("bread", 2), s("gem", 3)], leftover: 1 });
  assert.deepEqual(addToInventory([s("a", 12), s("a", 4)], s("a", 9), { maxStack: 10, maxSlots: 2 }),
    { inventory: [s("a", 12), s("a", 10)], leftover: 3 });
  assert.deepEqual(addToInventory([], s("a", 0), { maxStack: 5, maxSlots: 2 }), { inventory: [], leftover: 0 });
  assert.throws(() => addToInventory([], s("a", -1), { maxStack: 5, maxSlots: 2 }), RangeError);
  assert.throws(() => addToInventory([], s("a", 1), { maxStack: 0, maxSlots: 2 }), RangeError);
  assert.throws(() => addToInventory([], s("a", 1), { maxStack: 5, maxSlots: 1.5 }), RangeError);
});

test("effectiveStats", () => {
  assert.deepEqual(effectiveStats({ attack: 3, defense: 1, maxHp: 20 },
    [{ slot: "weapon", attack: 4 }, { slot: "ring", maxHp: 5 }, { slot: "ring", defense: 2 }]),
    { attack: 7, defense: 3, maxHp: 25 });
  assert.deepEqual(effectiveStats({ attack: 2, defense: 1, maxHp: 10 },
    [{ slot: "weapon", attack: -5 }, { slot: "armor", defense: 3, maxHp: -30 }]),
    { attack: 0, defense: 4, maxHp: 1 });
  // clamping happens after summing, not per item
  assert.deepEqual(effectiveStats({ attack: 1, defense: 0, maxHp: 5 },
    [{ slot: "ring", attack: -3 }, { slot: "ring", attack: 4 }]), { attack: 2, defense: 0, maxHp: 5 });
  const base = { attack: 1, defense: 1, maxHp: 1 };
  assert.throws(() => effectiveStats(base, [{ slot: "ring" }, { slot: "ring" }, { slot: "ring" }]), Error);
  assert.throws(() => effectiveStats(base, [{ slot: "armor" }, { slot: "armor" }]), Error);
});

test("tickStatuses", () => {
  const actor = { hp: 10, maxHp: 12, statuses: [
    { kind: "regen" as const, power: 5, turns: 1 }, { kind: "poison" as const, power: 3, turns: 2 }] };
  const copy = structuredClone(actor);
  assert.deepEqual(tickStatuses(actor), { hp: 9, statuses: [{ kind: "poison", power: 3, turns: 1 }], died: false });
  assert.deepEqual(actor, copy);
  assert.deepEqual(tickStatuses({ hp: 2, maxHp: 12, statuses: [
    { kind: "poison", power: 2, turns: 4 }, { kind: "regen", power: 5, turns: 3 }] }),
    { hp: 0, statuses: [], died: true });
  assert.deepEqual(tickStatuses({ hp: 4, maxHp: 9, statuses: [{ kind: "haste", power: 7, turns: 3 }] }),
    { hp: 4, statuses: [{ kind: "haste", power: 7, turns: 2 }], died: false });
});

test("turnOrder", () => {
  const actors = [{ id: "hero", speed: 100, energy: 0 }, { id: "bat", speed: 200, energy: 0 }];
  const copy = structuredClone(actors);
  assert.deepEqual(turnOrder(actors, 3), { order: ["bat", "hero", "bat"], actors: copy });
  assert.deepEqual(actors, copy);
  assert.deepEqual(turnOrder([{ id: "a", speed: 60, energy: 0 }, { id: "b", speed: 50, energy: 0 }], 2),
    { order: ["a", "b"], actors: [{ id: "a", speed: 60, energy: 20 }, { id: "b", speed: 50, energy: 0 }] });
  assert.deepEqual(turnOrder([], 0), { order: [], actors: [] });
  assert.throws(() => turnOrder([], 1), RangeError);
  assert.throws(() => turnOrder([{ id: "a", speed: 0, energy: 0 }], 1), RangeError);
  assert.throws(() => turnOrder(actors, -1), RangeError);
});

test("gainExperience", () => {
  assert.deepEqual(gainExperience({ level: 1, xp: 40, hp: 7, maxHp: 20 }, 130),
    { level: 3, xp: 20, hp: 17, maxHp: 30, levelsGained: 2 });
  assert.deepEqual(gainExperience({ level: 19, xp: 900, hp: 50, maxHp: 110 }, 500),
    { level: 20, xp: 0, hp: 55, maxHp: 115, levelsGained: 1 });
  assert.deepEqual(gainExperience({ level: 20, xp: 0, hp: 5, maxHp: 115 }, 999),
    { level: 20, xp: 0, hp: 5, maxHp: 115, levelsGained: 0 });
  assert.throws(() => gainExperience({ level: 1, xp: 0, hp: 1, maxHp: 1 }, -5), RangeError);
});

test("displayName", () => {
  const k = { appearances: { healing: "amber", fire: "ZELGO" }, identified: [] as string[] };
  assert.equal(displayName({ kind: "potion", type: "healing", quantity: 1 }, k), "an amber potion");
  assert.equal(displayName({ kind: "scroll", type: "fire", quantity: 2 }, k), "2 scrolls labelled ZELGO");
  const known = { appearances: {}, identified: ["healing"] };
  assert.equal(displayName({ kind: "potion", type: "healing", quantity: 3 }, known), "3 potions of healing");
  assert.equal(displayName({ kind: "scroll", type: "healing", quantity: 1 }, known), "a scroll of healing");
  assert.throws(() => displayName({ kind: "potion", type: "fire", quantity: 1 }, known), Error);
  assert.throws(() => displayName({ kind: "potion", type: "healing", quantity: 0 }, k), RangeError);
});

test("recordRun", () => {
  const table = [{ name: "Ada", score: 900, turns: 300 }, { name: "Bo", score: 500, turns: 200 }];
  const copy = structuredClone(table);
  const run = { name: "Cy", depth: 3, gold: 150, kills: 5, turns: 180, won: false };
  assert.deepEqual(recordRun(table, run, 3),
    { table: [copy[0], { name: "Cy", score: 500, turns: 180 }, copy[1]], rank: 2 });
  assert.deepEqual(table, copy);
  assert.equal(recordRun(table, { ...run, turns: 200 }, 5).rank, 3);
  assert.deepEqual(recordRun(table, { name: "Dee", depth: 1, gold: 0, kills: 0, turns: 10, won: false }, 2),
    { table: copy, rank: null });
  assert.deepEqual(recordRun([], { ...run, won: true }, 1), { table: [{ name: "Cy", score: 1500, turns: 180 }], rank: 1 });
  assert.throws(() => recordRun(table, run, -1), RangeError);
});
