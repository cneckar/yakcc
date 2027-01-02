import { test } from "node:test";
import assert from "node:assert/strict";
import { createDeck, shuffle, deal, canPlay, applyMove, scoreRound, viewFor } from "../src/index.ts";

const make = (over: Record<string, unknown> = {}): any => ({
  players: ["a", "b", "c"],
  hands: { a: ["QH", "8C", "JH", "2H", "3S"], b: ["4D"], c: ["9S"] },
  drawPile: ["KD", "6S"], discardPile: ["5H"], activeSuit: "H",
  turn: 0, direction: 1, pendingDraw: 0, winner: null, version: 7, ...over,
});
const play = (card: string, suit?: string): any => ({ type: "play", card, version: 7, ...(suit ? { suit } : {}) });
const draw: any = { type: "draw", version: 7 };
const ok = (s: any, id: string, m: any): any => {
  const r: any = applyMove(s, id, m);
  assert.equal(r.ok, true);
  return r.state;
};

test("createDeck", () => {
  const ranks = "A 2 3 4 5 6 7 8 9 10 J Q K".split(" ");
  assert.deepEqual(createDeck(), ["C", "D", "H", "S"].flatMap((s) => ranks.map((r) => r + s)));
  createDeck().pop();
  assert.equal(createDeck().length, 52);
});

test("shuffle", () => {
  const cards = ["AC", "2C", "3C", "4C"];
  assert.deepEqual(shuffle(cards, () => 0), ["2C", "3C", "4C", "AC"]);
  assert.deepEqual(shuffle(cards, () => 0.5), ["AC", "4C", "2C", "3C"]);
  assert.deepEqual(cards, ["AC", "2C", "3C", "4C"]);
  let calls = 0;
  const count = () => { calls++; return 0; };
  shuffle(cards, count);
  shuffle(["AC"], count);
  shuffle([], count);
  assert.equal(calls, 3);
});

test("deal", () => {
  const deck = ["AC", "2C", "8D", "9C", "3H"];
  assert.deepEqual(deal(deck, 2, 1), { hands: [["AC"], ["2C"]], discardPile: ["9C"], drawPile: ["8D", "3H"] });
  assert.deepEqual(deck, ["AC", "2C", "8D", "9C", "3H"]);
  assert.deepEqual(deal(["AC", "2C", "3C", "4C", "5C", "6C"], 2, 2),
    { hands: [["AC", "3C"], ["2C", "4C"]], discardPile: ["5C"], drawPile: ["6C"] });
});

test("deal errors", () => {
  for (const [n, h] of [[1, 1], [7, 1], [2.5, 1], [2, 0], [2, 1.5], [2, 27]]) {
    assert.throws(() => deal(createDeck(), n, h), RangeError, `${n},${h}`);
  }
  assert.throws(() => deal(["AC", "2C", "8D"], 2, 1), RangeError);
});

test("canPlay", () => {
  assert.deepEqual(
    [canPlay("5H", "5C", "C", 0), canPlay("9H", "8C", "H", 0), canPlay("3C", "8C", "H", 0)],
    [true, true, false],
  );
  assert.deepEqual(
    [canPlay("8D", "KS", "S", 0), canPlay("8D", "2S", "S", 2), canPlay("2D", "2S", "S", 4)],
    [true, false, true],
  );
});

test("error precedence", () => {
  const err = (s: any, id: string, m: any) => (applyMove(s, id, m) as any).error;
  assert.deepEqual([
    err(make({ winner: "b" }), "zed", draw),
    err(make(), "zed", { type: "draw", version: 1 }),
    err(make(), "b", { type: "draw", version: 6 }),
    err(make(), "b", play("AS")),
  ], ["game-over", "unknown-player", "stale-version", "not-your-turn"]);
  assert.deepEqual([
    err(make(), "a", play("AS")),
    err(make(), "a", play("3S", "H")),
    err(make(), "a", play("8C")),
    err(make(), "a", play("QH", "S")),
  ], ["card-not-in-hand", "illegal-card", "suit-required", "suit-not-allowed"]);
});

test("queen, without mutating input", () => {
  const s = make();
  const n = ok(s, "a", play("QH"));
  assert.deepEqual(n, make({
    hands: { a: ["8C", "JH", "2H", "3S"], b: ["4D"], c: ["9S"] },
    discardPile: ["5H", "QH"], turn: 2, direction: -1, version: 8,
  }));
  assert.deepEqual(s, make());
});

test("eight, jack, two", () => {
  const e = ok(make(), "a", play("8C", "D"));
  assert.deepEqual([e.activeSuit, e.turn], ["D", 1]);
  assert.equal(ok(make(), "a", play("JH")).turn, 2);
  const t = ok(make({ pendingDraw: 2 }), "a", play("2H"));
  assert.deepEqual([t.pendingDraw, t.turn], [4, 1]);
});

test("two players", () => {
  const s = make({ players: ["a", "b"] });
  const q = ok(s, "a", play("QH"));
  assert.deepEqual([q.turn, q.direction], [0, -1]);
  assert.equal(ok(s, "a", play("JH")).turn, 0);
});

test("winning card", () => {
  const n = ok(make({ hands: { a: ["2H"], b: ["4D"], c: ["9S"] } }), "a", play("2H"));
  assert.deepEqual([n.winner, n.turn, n.pendingDraw], ["a", 0, 2]);
});

test("draw", () => {
  const s = make();
  const one = ok(s, "a", draw);
  assert.deepEqual([one.hands.a.at(-1), one.drawPile, one.turn, one.version, one.activeSuit], ["KD", ["6S"], 1, 8, "H"]);
  assert.deepEqual(s, make());
  assert.equal(ok(make({ direction: -1 }), "a", draw).turn, 2);
});

test("penalty draw recycles discards", () => {
  const n = ok(make({ drawPile: ["KD"], discardPile: ["AD", "7C", "2S"], pendingDraw: 4 }), "a", draw);
  assert.deepEqual([n.hands.a.slice(5), n.drawPile, n.discardPile, n.pendingDraw, n.turn],
    [["KD", "AD", "7C"], [], ["2S"], 0, 1]);
});

test("scoreRound", () => {
  assert.deepEqual(scoreRound(make({ winner: "a", hands: { a: [], b: ["8C", "KD"], c: ["AS", "7H"] } })), { a: 68, b: 0, c: 0 });
  assert.deepEqual(scoreRound(make({ winner: "b", hands: { a: ["10C", "JD", "QD"], b: [], c: [] } })), { a: 0, b: 30, c: 0 });
  assert.throws(() => scoreRound(make()), Error);
});

test("viewFor", () => {
  const s = make();
  const base = {
    players: [{ id: "a", cardCount: 5 }, { id: "b", cardCount: 1 }, { id: "c", cardCount: 1 }],
    topCard: "5H", drawCount: 2, turnPlayerId: "a", activeSuit: "H",
    direction: 1, pendingDraw: 0, winner: null, version: 7,
  };
  assert.deepEqual(viewFor(s, "a"), { ...base, you: "a", hand: s.hands.a, playable: ["QH", "8C", "JH", "2H"] });
  assert.deepEqual(viewFor(s, "b"), { ...base, you: "b", hand: ["4D"], playable: [] });
  assert.deepEqual(viewFor(s, "zed"), { ...base, you: null, hand: [], playable: [] });
  viewFor(s, "a").hand.pop();
  assert.deepEqual(s, make());
  assert.deepEqual(viewFor(make({ pendingDraw: 2 }), "a").playable, ["2H"]);
  const over: any = viewFor(make({ winner: "b" }), "a");
  assert.deepEqual([over.turnPlayerId, over.playable, over.winner], [null, [], "b"]);
});
