import { test } from "node:test";
import assert from "node:assert/strict";
import {
  hasLineOfSight, visibleTiles, areaTiles, applyStatus, endTurnStatuses,
  nextActivation, updateCapture, gameOutcome,
} from "../src/index.ts";

const p = (x: number, y: number) => ({ x, y });
const open = ["...", "...", "..."];
const a = (id: string, speed: number, charge: number, alive = true) => ({ id, speed, charge, alive });
const c = (owner: any, capturer: any, progress: number) => ({ owner, capturer, progress });
const u = (team: "red" | "blue", alive = true, commander = false) => ({ team, alive, commander });
const g = (units: any[], owners: any[] = [], turn = 1) =>
  gameOutcome({ units, points: owners.map((owner) => ({ owner })), turn, turnLimit: 10 });
const won = (winner: string, reason: string) => ({ status: "won", winner, reason });

test("line of sight: walls and corners", () => {
  assert.deepEqual([
    hasLineOfSight(["...", ".#.", "..."], p(0, 1), p(2, 1)),
    hasLineOfSight([".#", ".."], p(0, 0), p(1, 1)),
    hasLineOfSight([".#", "#."], p(0, 0), p(1, 1)),
  ], [false, true, false]);
});

test("line of sight: shallow angles, endpoints, errors", () => {
  assert.deepEqual([
    hasLineOfSight(["...", ".#."], p(0, 0), p(2, 1)),
    hasLineOfSight(["#.#"], p(0, 0), p(2, 0)),
    hasLineOfSight(["#"], p(0, 0), p(0, 0)),
  ], [false, true, true]);
  assert.throws(() => hasLineOfSight(open, p(0, 0), p(3, 0)), RangeError);
});

test("vision", () => {
  assert.deepEqual(visibleTiles([".#."], [{ x: 0, y: 0, sight: 5 }]), [p(0, 0), p(1, 0)]);
  assert.deepEqual(visibleTiles(["...", "..."], [{ x: 0, y: 0, sight: 1 }]), [p(0, 0), p(1, 0), p(0, 1)]);
  assert.deepEqual(
    visibleTiles(["...."], [{ x: 3, y: 0, sight: 1 }, { x: 1, y: 0, sight: 1 }]),
    [p(0, 0), p(1, 0), p(2, 0), p(3, 0)],
  );
  assert.deepEqual(visibleTiles(open, []), []);
  assert.throws(() => visibleTiles(open, [{ x: -1, y: 0, sight: 1 }]), RangeError);
});

test("areas", () => {
  assert.deepEqual(areaTiles(open, p(0, 0), p(1, 1), { kind: "diamond", radius: 1 }),
    [p(1, 0), p(0, 1), p(1, 1), p(2, 1), p(1, 2)]);
  assert.deepEqual(areaTiles([".#.", "..."], p(2, 1), p(0, 0), { kind: "square", radius: 1 }),
    [p(0, 0), p(0, 1), p(1, 1)]);
  assert.deepEqual(areaTiles(["....#."], p(0, 0), p(1, 0), { kind: "line", length: 5 }),
    [p(1, 0), p(2, 0), p(3, 0)]);
  assert.deepEqual(areaTiles(open, p(1, 2), p(1, 0), { kind: "line", length: 9 }), [p(1, 1), p(1, 0)]);
});

test("area errors", () => {
  const bad = [
    [p(1, 1), { kind: "line", length: 2 }],
    [p(0, 0), { kind: "line", length: 2 }],
    [p(1, 0), { kind: "line", length: 0 }],
    [p(1, 0), { kind: "square", radius: -1 }],
    [p(0, 3), { kind: "diamond", radius: 1 }],
  ] as const;
  for (const [target, shape] of bad) assert.throws(() => areaTiles(open, p(0, 0), target, shape), RangeError);
});

test("applying statuses", () => {
  assert.deepEqual(applyStatus([], { kind: "stun", turns: 1, power: 0 }), [{ kind: "stun", turns: 1, power: 0 }]);
  const held = [{ kind: "poison" as const, turns: 3, power: 2 }, { kind: "stun" as const, turns: 1, power: 0 }];
  const before = structuredClone(held);
  assert.deepEqual(applyStatus(held, { kind: "poison", turns: 1, power: 5 }),
    [{ kind: "poison", turns: 3, power: 5 }, { kind: "stun", turns: 1, power: 0 }]);
  assert.deepEqual(held, before);
});

test("end of turn", () => {
  assert.deepEqual(
    endTurnStatuses({ hp: 3, maxHp: 10, statuses: [{ kind: "regen", turns: 2, power: 5 }, { kind: "poison", turns: 1, power: 6 }] }),
    { hp: 2, statuses: [{ kind: "regen", turns: 1, power: 5 }], died: false });
  assert.deepEqual(
    endTurnStatuses({ hp: 3, maxHp: 10, statuses: [{ kind: "poison", turns: 1, power: 6 }, { kind: "regen", turns: 2, power: 5 }] }),
    { hp: 0, statuses: [], died: true });
  assert.deepEqual(
    endTurnStatuses({ hp: 9, maxHp: 10, statuses: [{ kind: "regen", turns: 1, power: 5 }, { kind: "stun", turns: 2, power: 0 }] }),
    { hp: 10, statuses: [{ kind: "stun", turns: 1, power: 0 }], died: false });
});

test("initiative", () => {
  assert.deepEqual(nextActivation([a("a", 30, 0), a("b", 45, 0)]),
    { activeId: "b", ticks: 3, units: [a("a", 30, 90), a("b", 45, 35)] });
  assert.deepEqual(nextActivation([a("a", 10, 120)]), { activeId: "a", ticks: 0, units: [a("a", 10, 20)] });
  assert.deepEqual([
    nextActivation([a("a", 10, 100), a("b", 20, 100)]).activeId,
    nextActivation([a("a", 10, 100), a("b", 10, 100)]).activeId,
    nextActivation([a("a", 50, 100), a("b", 1, 101)]).activeId,
  ], ["b", "a", "b"]);
  assert.deepEqual(nextActivation([a("d", 99, 150, false), a("a", 100, 0)]),
    { activeId: "a", ticks: 1, units: [a("d", 99, 150, false), a("a", 100, 0)] });
  assert.deepEqual(nextActivation([a("a", 0, 40), a("d", 5, 0, false)]),
    { activeId: null, ticks: 0, units: [a("a", 0, 40), a("d", 5, 0, false)] });
});

test("capture", () => {
  assert.deepEqual(updateCapture(c(null, null, 0), ["red"], 3), { point: c(null, "red", 1), captured: false });
  assert.deepEqual(updateCapture(c("blue", "red", 2), ["red", "red"], 3), { point: c("red", null, 0), captured: true });
  assert.deepEqual(updateCapture(c(null, "red", 2), ["red", "blue"], 3), { point: c(null, "red", 2), captured: false });
  assert.deepEqual(updateCapture(c("blue", "red", 2), [], 3), { point: c("blue", null, 0), captured: false });
  assert.deepEqual(updateCapture(c("blue", "red", 2), ["blue"], 3), { point: c("blue", null, 0), captured: false });
  assert.deepEqual(updateCapture(c(null, "red", 2), ["blue"], 3), { point: c(null, "blue", 1), captured: false });
  assert.throws(() => updateCapture(c(null, null, 0), ["red"], 0), RangeError);
});

test("victory: defeat and domination", () => {
  assert.deepEqual(g([u("red"), u("blue", false)]), won("red", "elimination"));
  assert.deepEqual(g([u("red", false), u("blue", false)]), { status: "draw" });
  assert.deepEqual(g([u("red", false, true), u("red"), u("blue")], ["red"]), won("blue", "commander"));
  assert.deepEqual(g([u("red", false, true), u("red"), u("blue", false, true), u("blue")]), { status: "draw" });
  assert.deepEqual(g([u("red"), u("blue")], ["blue", "blue"]), won("blue", "domination"));
});

test("victory: turn limit", () => {
  assert.deepEqual(g([u("red"), u("blue")], ["blue", null]), { status: "ongoing" });
  assert.deepEqual(g([u("red"), u("blue"), u("blue")], ["red", null], 10), won("red", "points"));
  assert.deepEqual(g([u("red"), u("blue"), u("blue")], ["red", "blue"], 11), won("blue", "units"));
  assert.deepEqual(g([u("red"), u("blue")], [], 10), { status: "draw" });
});
