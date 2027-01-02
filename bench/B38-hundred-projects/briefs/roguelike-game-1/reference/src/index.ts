export type Point = { x: number; y: number };
export type Room = { x: number; y: number; w: number; h: number };
export type Stack = { id: string; quantity: number };
export type Actor = { x: number; y: number; hp: number; attack: number; defense: number };
export type Monster = Actor & { id: string };
export type GameState = { map: string[]; player: Actor; monsters: Monster[]; turn: number; status: "playing" | "dead" };
type Dir = "up" | "right" | "down" | "left";
export type Action = { type: "wait" } | { type: "move"; dir: Dir };

// Declaration order is the tie-break order used by findPath.
const DIRS: Record<Dir, [number, number]> = { up: [0, -1], right: [1, 0], down: [0, 1], left: [-1, 0] };
const int = (v: number, min: number) => Number.isInteger(v) && v >= min;
const fits = (r: Room, w: number, h: number) =>
  r.w >= 1 && r.h >= 1 && r.x >= 1 && r.y >= 1 && r.x + r.w <= w - 1 && r.y + r.h <= h - 1;
const floor = (map: string[], x: number, y: number) => map[y]?.[x] === ".";

export function placeRooms(width: number, height: number, candidates: Room[], maxRooms: number): Room[] {
  if (!int(width, 3) || !int(height, 3) || !int(maxRooms, 0)) throw new RangeError("bad argument");
  const out: Room[] = [];
  for (const r of candidates) {
    if (out.length >= maxRooms) break;
    if (!fits(r, width, height)) continue;
    if (out.some((o) => r.x <= o.x + o.w && o.x <= r.x + r.w && r.y <= o.y + o.h && o.y <= r.y + r.h)) continue;
    out.push({ ...r });
  }
  return out;
}

export function carveMap(width: number, height: number, rooms: Room[]): string[] {
  if (rooms.some((r) => !fits(r, width, height))) throw new RangeError("room does not fit");
  const g = Array.from({ length: height }, () => Array<string>(width).fill("#"));
  let prev: Point | undefined;
  for (const r of rooms) {
    for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) g[y][x] = ".";
    const c = { x: r.x + Math.floor((r.w - 1) / 2), y: r.y + Math.floor((r.h - 1) / 2) };
    if (prev) {
      for (let x = Math.min(prev.x, c.x); x <= Math.max(prev.x, c.x); x++) g[prev.y][x] = ".";
      for (let y = Math.min(prev.y, c.y); y <= Math.max(prev.y, c.y); y++) g[y][c.x] = ".";
    }
    prev = c;
  }
  return g.map((row) => row.join(""));
}

export function findPath(map: string[], start: Point, goal: Point): Point[] | null {
  if (!floor(map, start.x, start.y) || !floor(map, goal.x, goal.y)) return null;
  const key = (x: number, y: number) => `${x},${y}`;
  const dist = new Map([[key(goal.x, goal.y), 0]]);
  const queue = [goal];
  for (let i = 0; i < queue.length; i++) {
    const p = queue[i];
    for (const [dx, dy] of Object.values(DIRS)) {
      const x = p.x + dx, y = p.y + dy;
      if (floor(map, x, y) && !dist.has(key(x, y))) {
        dist.set(key(x, y), dist.get(key(p.x, p.y))! + 1);
        queue.push({ x, y });
      }
    }
  }
  let d = dist.get(key(start.x, start.y));
  if (d === undefined) return null;
  let p = { x: start.x, y: start.y };
  const path = [p];
  while (d > 0) {
    d--;
    for (const [dx, dy] of Object.values(DIRS)) {
      if (dist.get(key(p.x + dx, p.y + dy)) === d) {
        p = { x: p.x + dx, y: p.y + dy };
        break;
      }
    }
    path.push(p);
  }
  return path;
}

export function visibleTiles(map: string[], origin: Point, radius: number): Point[] {
  if (!int(radius, 0) || map[origin.y]?.[origin.x] === undefined) throw new RangeError("bad argument");
  const out: Point[] = [];
  for (let y = 0; y < map.length; y++) {
    for (let x = 0; x < map[y].length; x++) {
      const dx = x - origin.x, dy = y - origin.y;
      if (dx * dx + dy * dy > radius * radius) continue;
      const n = Math.max(Math.abs(dx), Math.abs(dy));
      const off = (d: number, i: number) => Math.sign(d) * Math.floor((2 * i * Math.abs(d) + n) / (2 * n));
      let clear = true;
      for (let i = 1; i < n; i++) if (!floor(map, origin.x + off(dx, i), origin.y + off(dy, i))) clear = false;
      if (clear) out.push({ x, y });
    }
  }
  return out;
}

export function resolveAttack(attacker: { attack: number }, defender: { hp: number; defense: number }, roll: number) {
  if (!(roll >= 0 && roll < 1)) throw new RangeError("bad roll");
  if (defender.hp <= 0) throw new Error("defender is dead");
  const critical = roll >= 0.9;
  const damage = roll < 0.1 ? 0 : Math.max(1, attacker.attack * (critical ? 2 : 1) - defender.defense);
  const hp = Math.max(0, defender.hp - damage);
  return { damage, hp, killed: hp === 0, critical };
}

export function addItem(inventory: Stack[], item: Stack, capacity: number, maxStack: number) {
  if (!int(item.quantity, 1) || !int(maxStack, 1) || !int(capacity, 0)) throw new RangeError("bad argument");
  let leftover = item.quantity;
  const out = inventory.map((s) => {
    const n = s.id === item.id ? Math.min(leftover, maxStack - s.quantity) : 0;
    leftover -= n;
    return { id: s.id, quantity: s.quantity + n };
  });
  while (leftover > 0 && out.length < capacity) {
    const n = Math.min(leftover, maxStack);
    out.push({ id: item.id, quantity: n });
    leftover -= n;
  }
  return { inventory: out, leftover };
}

export function takeTurn(state: GameState, action: Action, rolls: number[]): GameState {
  const next = structuredClone(state);
  if (next.status === "dead") return next;
  let used = 0;
  const roll = () => {
    if (used >= rolls.length) throw new RangeError("out of rolls");
    return rolls[used++];
  };
  const p = next.player;
  if (action.type === "move") {
    const x = p.x + DIRS[action.dir][0], y = p.y + DIRS[action.dir][1];
    if (!floor(next.map, x, y)) return next;
    const m = next.monsters.find((o) => o.x === x && o.y === y);
    if (m) {
      m.hp = resolveAttack(p, m, roll()).hp;
      next.monsters = next.monsters.filter((o) => o.hp > 0);
    } else {
      p.x = x;
      p.y = y;
    }
  }
  for (const m of next.monsters) {
    if (Math.abs(m.x - p.x) + Math.abs(m.y - p.y) !== 1) continue;
    p.hp = resolveAttack(m, p, roll()).hp;
    if (p.hp === 0) {
      next.status = "dead";
      break;
    }
  }
  next.turn++;
  return next;
}
