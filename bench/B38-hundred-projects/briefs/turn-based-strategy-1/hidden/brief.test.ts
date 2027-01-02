import { test } from "node:test";
import assert from "node:assert/strict";
import { reachableTiles, findPath, attackableTargets, resolveCombat, applyAction, chooseAiAction } from "../src/index.ts";

const U = (id: string, owner: string, x: number, y: number, extra: object = {}) => ({
  id, owner, x, y, hp: 10, maxHp: 10, attack: 5, defense: 2, move: 3,
  minRange: 1, maxRange: 1, moved: false, acted: false, ...extra,
});
const S = (map: string[], units: ReturnType<typeof U>[], extra: object = {}) => ({
  map, units, turnOrder: ["p1", "p2"], current: "p1", turn: 1, ...extra,
});
const P = (x: number, y: number) => ({ x, y });
const C = (x: number, y: number, cost: number) => ({ x, y, cost });

test("reachable: terrain costs, water and budget", () => {
  assert.deepEqual(reachableTiles(["..F."], [U("a", "p1", 0, 0)], "a"), [C(0, 0, 0), C(1, 0, 1), C(2, 0, 3)]);
  assert.deepEqual(reachableTiles([".M~."], [U("a", "p1", 0, 0, { moved: true, acted: true })], "a"), [C(0, 0, 0), C(1, 0, 3)]);
});
test("reachable: enemies and zone of control", () => {
  assert.deepEqual(reachableTiles(["....", "...."], [U("a", "p1", 0, 0), U("e", "p2", 2, 0)], "a"),
    [C(0, 0, 0), C(1, 0, 1), C(0, 1, 1), C(1, 1, 2), C(2, 1, 3)]);
  assert.deepEqual(reachableTiles(["...."], [U("e", "p2", 0, 0), U("a", "p1", 1, 0, { move: 2 })], "a"),
    [C(1, 0, 0), C(2, 0, 1), C(3, 0, 2)]);
});
test("reachable: allies and errors", () => {
  assert.deepEqual(reachableTiles(["..."], [U("a", "p1", 0, 0), U("b", "p1", 1, 0)], "a"), [C(0, 0, 0), C(2, 0, 2)]);
  assert.deepEqual(reachableTiles(["...", "~.~"], [U("a", "p1", 0, 0), U("b", "p1", 1, 0), U("e", "p2", 1, 1)], "a"), [C(0, 0, 0)]);
  assert.throws(() => reachableTiles(["."], [], "a"), Error);
});
test("findPath", () => {
  const a = [U("a", "p1", 0, 0)];
  assert.deepEqual(findPath(["..", ".."], a, "a", P(1, 1)), [P(0, 0), P(1, 0), P(1, 1)]);
  assert.deepEqual(findPath(["..", ".."], [U("a", "p1", 0, 1)], "a", P(1, 0)), [P(0, 1), P(0, 0), P(1, 0)]);
  assert.deepEqual(findPath([".F", ".."], a, "a", P(1, 1)), [P(0, 0), P(0, 1), P(1, 1)]);
  assert.equal(findPath([".~."], a, "a", P(2, 0)), null);
  assert.deepEqual(findPath([".."], a, "a", P(0, 0)), [P(0, 0)]);
  assert.throws(() => findPath(["."], a, "z", P(0, 0)), Error);
});
test("attackableTargets", () => {
  const units = [U("a", "p1", 0, 0), U("c", "p2", 1, 0), U("b", "p2", 0, 1, { hp: 4 }), U("d", "p2", 2, 0)];
  assert.deepEqual(attackableTargets(units, "a"), ["b", "c"]);
  assert.deepEqual(attackableTargets(units, "a", P(2, 1)), ["d"]);
  const archer = [U("a", "p1", 0, 0, { minRange: 2, maxRange: 3 }), U("y", "p2", 3, 0), U("x", "p2", 2, 0), U("n", "p2", 1, 0), U("f", "p1", 0, 2)];
  assert.deepEqual(attackableTargets(archer, "a"), ["x", "y"]);
  assert.throws(() => attackableTargets(units, "zz"), Error);
});
test("resolveCombat", () => {
  assert.deepEqual(resolveCombat([".."], U("a", "p1", 0, 0, { attack: 8 }), U("d", "p2", 1, 0)),
    { attackerHp: 9, defenderHp: 4, damageDealt: 6, damageTaken: 1 });
  assert.deepEqual(resolveCombat([".F"], U("a", "p1", 0, 0, { attack: 8 }), U("d", "p2", 1, 0, { hp: 3 })),
    { attackerHp: 10, defenderHp: 0, damageDealt: 3, damageTaken: 0 });
  assert.deepEqual(resolveCombat(["MF"], U("a", "p1", 0, 0, { attack: 9, hp: 7 }), U("d", "p2", 1, 0, { attack: 12 })),
    { attackerHp: 3, defenderHp: 7, damageDealt: 3, damageTaken: 4 });
  assert.equal(resolveCombat(["..."], U("a", "p1", 0, 0, { maxRange: 2 }), U("d", "p2", 2, 0)).damageTaken, 0);
  assert.throws(() => resolveCombat(["..."], U("a", "p1", 0, 0), U("d", "p2", 2, 0)), Error);
  assert.throws(() => resolveCombat([".."], U("a", "p1", 0, 0), U("d", "p1", 1, 0)), Error);
});
test("applyAction: move", () => {
  const s = S(["..."], [U("a", "p1", 0, 0), U("e", "p2", 2, 0)]);
  const n = applyAction(s, { type: "move", unitId: "a", to: P(1, 0) });
  assert.deepEqual([n, s.units[0]], [S(["..."], [U("a", "p1", 1, 0, { moved: true }), U("e", "p2", 2, 0)]), U("a", "p1", 0, 0)]);
  assert.throws(() => applyAction(n, { type: "move", unitId: "a", to: P(0, 0) }), Error);
  assert.throws(() => applyAction(s, { type: "move", unitId: "e", to: P(1, 0) }), Error);
});
test("applyAction: attack", () => {
  const s = S([".."], [U("a", "p1", 0, 0, { attack: 8, moved: true }), U("d", "p2", 1, 0)]);
  const n = applyAction(s, { type: "attack", unitId: "a", targetId: "d" });
  assert.deepEqual(n.units, [U("a", "p1", 0, 0, { attack: 8, moved: true, acted: true, hp: 9 }), U("d", "p2", 1, 0, { hp: 4 })]);
  assert.throws(() => applyAction(n, { type: "attack", unitId: "a", targetId: "d" }), Error);
  const kill = S([".."], [U("a", "p1", 0, 0), U("d", "p2", 1, 0, { hp: 1 })]);
  assert.deepEqual(applyAction(kill, { type: "attack", unitId: "a", targetId: "d" }).units, [U("a", "p1", 0, 0, { acted: true })]);
});
test("applyAction: endTurn", () => {
  const s = S(["..."], [U("a", "p1", 0, 0, { moved: true, acted: true }), U("e", "p2", 2, 0, { moved: true, acted: true })]);
  const n = applyAction(s, { type: "endTurn" });
  assert.deepEqual(n, S(["..."], [s.units[0]!, U("e", "p2", 2, 0)], { current: "p2" }));
  const w = applyAction(n, { type: "endTurn" });
  assert.deepEqual([w.current, w.turn], ["p1", 2]);
  const skip = applyAction({ ...s, turnOrder: ["p1", "p3", "p2"] }, { type: "endTurn" });
  assert.deepEqual([skip.current, skip.turn], ["p2", 1]);
  const alone = applyAction(S(["."], [U("a", "p1", 0, 0)]), { type: "endTurn" });
  assert.deepEqual([alone.current, alone.turn], ["p1", 2]);
});
test("ai: attack, advance, end", () => {
  assert.deepEqual(chooseAiAction(S(["..."], [U("b", "p1", 2, 0), U("a", "p1", 0, 0), U("e", "p2", 1, 0)])),
    { type: "attack", unitId: "a", targetId: "e" });
  assert.deepEqual(chooseAiAction(S(["........"], [U("a", "p1", 0, 0), U("e", "p2", 7, 0)])), { type: "move", unitId: "a", to: P(3, 0) });
  assert.deepEqual(chooseAiAction(S(["...."], [U("a", "p1", 0, 0, { moved: true }), U("e", "p2", 3, 0)])), { type: "endTurn" });
  assert.deepEqual(chooseAiAction(S([".."], [U("a", "p1", 0, 0, { attack: 1 }), U("e", "p2", 1, 0, { attack: 9 })])), { type: "endTurn" });
});
test("ai: tie-breaks, zero score and later units", () => {
  const got = [
    // equal targets: lower id
    S(["..."], [U("a", "p1", 1, 0), U("c", "p2", 2, 0), U("b", "p2", 0, 0)]),
    // equal score and cost: lower y
    S(["...", "...", "..."], [U("a", "p1", 0, 0), U("e", "p2", 1, 1)]),
    // advance tie: lower y
    S(["....", "....", "....", "...."], [U("a", "p1", 0, 0, { move: 1 }), U("e", "p2", 3, 3)]),
    // a zero score is still an attack
    S([".."], [U("a", "p1", 0, 0, { attack: 1 }), U("e", "p2", 1, 0, { attack: 1 })]),
    // first unit cannot get closer, second can
    S([".....", "....."], [U("a", "p1", 0, 0, { move: 0 }), U("b", "p1", 0, 1, { move: 1 }), U("e", "p2", 4, 0)]),
  ].map((s) => chooseAiAction(s));
  assert.deepEqual(got, [
    { type: "attack", unitId: "a", targetId: "b" },
    { type: "move", unitId: "a", to: P(1, 0) },
    { type: "move", unitId: "a", to: P(1, 0) },
    { type: "attack", unitId: "a", targetId: "e" },
    { type: "move", unitId: "b", to: P(1, 1) },
  ]);
});
test("ai: scoring", () => {
  const units = [U("a", "p1", 1, 0, { attack: 8 }), U("b", "p2", 0, 0), U("c", "p2", 2, 0, { hp: 2 })];
  assert.deepEqual(chooseAiAction(S(["..."], units)), { type: "attack", unitId: "a", targetId: "c" });
  assert.deepEqual(chooseAiAction(S(["...", ".F."], [U("a", "p1", 0, 0, { attack: 8 }), U("e", "p2", 2, 1, { attack: 12 })])),
    { type: "move", unitId: "a", to: P(1, 1) });
});
