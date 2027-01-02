import { test } from "node:test";
import assert from "node:assert/strict";
import { placeRooms, carveMap, findPath, visibleTiles, resolveAttack, addItem, takeTurn } from "../src/index.ts";

const P = (x: number, y: number) => ({ x, y });
const R = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });

test("placeRooms", () => {
  assert.deepEqual(placeRooms(12, 8, [R(1, 1, 3, 3), R(4, 1, 2, 2), R(5, 1, 2, 2)], 5), [R(1, 1, 3, 3), R(5, 1, 2, 2)]);
  assert.deepEqual(placeRooms(12, 8, [R(0, 1, 2, 2), R(1, 1, 2, 2), R(6, 1, 2, 2)], 1), [R(1, 1, 2, 2)]);
  // corner contact, far border, empty size
  assert.deepEqual(
    placeRooms(12, 8, [R(1, 1, 2, 2), R(3, 3, 2, 2), R(9, 1, 3, 2), R(6, 5, 2, 3), R(6, 1, 0, 2), R(9, 5, 2, 2)], 9),
    [R(1, 1, 2, 2), R(9, 5, 2, 2)],
  );
  assert.throws(() => placeRooms(2, 8, [], 1), RangeError);
  assert.throws(() => placeRooms(8, 8, [], -1), RangeError);
});

test("carveMap", () => {
  assert.deepEqual(carveMap(7, 5, [R(1, 1, 2, 1), R(4, 3, 2, 1)]), ["#######", "#....##", "####.##","####..#", "#######"]);
  // later room up and to the left; even sizes round the centre down
  assert.deepEqual(carveMap(7, 6, [R(4, 3, 2, 2), R(1, 1, 1, 1)]), ["#######", "#.#####", "#.#####", "#.....#", "####..#", "#######"]);
  assert.throws(() => carveMap(7, 5, [R(5, 1, 2, 1)]), RangeError);
});

test("findPath", () => {
  const open = ["...", "...", "..."];
  assert.deepEqual(findPath(open, P(0, 0), P(1, 1)), [P(0, 0), P(1, 0), P(1, 1)]);
  assert.deepEqual(findPath(open, P(1, 1), P(0, 2)), [P(1, 1), P(1, 2), P(0, 2)]);
  assert.deepEqual(findPath(open, P(2, 2), P(2, 2)), [P(2, 2)]);
  assert.equal(findPath([".#."], P(0, 0), P(2, 0)), null);
  assert.equal(findPath([".#."], P(1, 0), P(1, 0)), null);
  assert.equal(findPath(open, P(0, 0), P(3, 0)), null);
});

test("visibleTiles", () => {
  assert.deepEqual(visibleTiles(["..#.."], P(0, 0), 4), [P(0, 0), P(1, 0), P(2, 0)]);
  assert.deepEqual(visibleTiles(["...", "...", "..."], P(1, 1), 1), [P(1, 0), P(0, 1), P(1, 1), P(2, 1), P(1, 2)]);
  // halves round away from zero: the line to (2,1) passes through (1,1)
  assert.deepEqual(visibleTiles(["...", ".#."], P(0, 0), 3), [P(0, 0), P(1, 0), P(2, 0), P(0, 1), P(1, 1)]);
  // same in the negative direction
  assert.deepEqual(visibleTiles([".#.", "..."], P(2, 1), 3), [P(1, 0), P(2, 0), P(0, 1), P(1, 1), P(2, 1)]);
  assert.deepEqual(visibleTiles([".#", "#."], P(0, 0), 2), [P(0, 0), P(1, 0), P(0, 1), P(1, 1)]);
  assert.throws(() => visibleTiles(["..."], P(0, 0), -1), RangeError);
  assert.throws(() => visibleTiles(["..."], P(3, 0), 1), RangeError);
});

test("resolveAttack", () => {
  assert.deepEqual(resolveAttack({ attack: 5 }, { hp: 10, defense: 2 }, 0.5), { damage: 3, hp: 7, killed: false, critical: false });
  assert.deepEqual(resolveAttack({ attack: 5 }, { hp: 6, defense: 2 }, 0.9), { damage: 8, hp: 0, killed: true, critical: true });
  assert.deepEqual(resolveAttack({ attack: 5 }, { hp: 6, defense: 2 }, 0.05), { damage: 0, hp: 6, killed: false, critical: false });
  assert.deepEqual(resolveAttack({ attack: 1 }, { hp: 6, defense: 9 }, 0.1), { damage: 1, hp: 5, killed: false, critical: false });
  assert.throws(() => resolveAttack({ attack: 5 }, { hp: 6, defense: 2 }, 1), RangeError);
  assert.throws(() => resolveAttack({ attack: 5 }, { hp: 0, defense: 2 }, 0.5), Error);
});

test("addItem", () => {
  const inv = [{ id: "potion", quantity: 4 }];
  assert.deepEqual(addItem(inv, { id: "potion", quantity: 8 }, 3, 5), {
    inventory: [{ id: "potion", quantity: 5 }, { id: "potion", quantity: 5 }, { id: "potion", quantity: 2 }],
    leftover: 0,
  });
  assert.deepEqual(inv, [{ id: "potion", quantity: 4 }]);
  assert.deepEqual(addItem([{ id: "a", quantity: 2 }, { id: "b", quantity: 1 }], { id: "a", quantity: 9 }, 3, 5), {
    inventory: [{ id: "a", quantity: 5 }, { id: "b", quantity: 1 }, { id: "a", quantity: 5 }],
    leftover: 1,
  });
  assert.throws(() => addItem([], { id: "a", quantity: 0 }, 1, 5), RangeError);
  assert.throws(() => addItem([], { id: "a", quantity: 1 }, 1, 0), RangeError);
});

const rat = { id: "rat", x: 3, y: 0, hp: 3, attack: 3, defense: 0 };
const S = () => ({
  map: ["....."],
  player: { x: 1, y: 0, hp: 10, attack: 4, defense: 1 },
  monsters: [{ ...rat }],
  turn: 0,
  status: "playing" as "playing" | "dead",
});

test("takeTurn movement", () => {
  const s = S();
  assert.deepEqual(takeTurn(s, { type: "move", dir: "right" }, [0.5]), { ...S(), player: { ...S().player, x: 2, hp: 8 }, turn: 1 });
  assert.deepEqual(s, S());
  assert.deepEqual(takeTurn(S(), { type: "move", dir: "up" }, []), S());
  assert.deepEqual(takeTurn(S(), { type: "wait" }, []), { ...S(), turn: 1 });
});

test("takeTurn combat and permadeath", () => {
  const s = S();
  s.player.x = 2;
  assert.deepEqual(takeTurn(s, { type: "move", dir: "right" }, [0.5]), { ...s, monsters: [], turn: 1 });
  const missed = takeTurn(s, { type: "move", dir: "right" }, [0, 0.95]);
  assert.deepEqual(missed, { ...s, player: { ...s.player, hp: 5 }, turn: 1 });
  assert.throws(() => takeTurn(s, { type: "wait" }, []), RangeError);

  const doomed = S();
  doomed.player = { ...doomed.player, x: 2, hp: 2 };
  doomed.monsters.push({ ...rat, id: "bat", x: 1 });
  const dead = takeTurn(doomed, { type: "wait" }, [0.5]);
  assert.deepEqual(dead, { ...doomed, player: { ...doomed.player, hp: 0 }, turn: 1, status: "dead" });
  assert.deepEqual(takeTurn(dead, { type: "move", dir: "left" }, [0.5]), dead);
});
