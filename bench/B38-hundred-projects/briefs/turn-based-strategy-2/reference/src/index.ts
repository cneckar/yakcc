export type Pos = { x: number; y: number };
export type GameMap = string[];
export type Team = "red" | "blue";
export type Shape =
  | { kind: "diamond"; radius: number }
  | { kind: "square"; radius: number }
  | { kind: "line"; length: number };
export type Status = { kind: "poison" | "regen" | "stun"; turns: number; power: number };
export type Actor = { id: string; speed: number; charge: number; alive: boolean };
export type CapturePoint = { owner: Team | null; capturer: Team | null; progress: number };
export type GameState = {
  units: { team: Team; alive: boolean; commander: boolean }[];
  points: { owner: Team | null }[];
  turn: number;
  turnLimit: number;
};
type Reason = "elimination" | "commander" | "domination" | "points" | "units";
export type Outcome =
  | { status: "ongoing" }
  | { status: "draw" }
  | { status: "won"; winner: Team; reason: Reason };

const inside = (m: GameMap, p: Pos) => p.y >= 0 && p.y < m.length && p.x >= 0 && p.x < m[0].length;
const wall = (m: GameMap, x: number, y: number) => m[y][x] === "#";
function check(m: GameMap, p: Pos) {
  if (!inside(m, p)) throw new RangeError("outside the map");
}

export function hasLineOfSight(map: GameMap, from: Pos, to: Pos): boolean {
  check(map, from);
  check(map, to);
  const nx = Math.abs(to.x - from.x), ny = Math.abs(to.y - from.y);
  const sx = Math.sign(to.x - from.x), sy = Math.sign(to.y - from.y);
  let x = from.x, y = from.y, ix = 0, iy = 0;
  while (ix < nx || iy < ny) {
    const d = (1 + 2 * ix) * ny - (1 + 2 * iy) * nx;
    if (d === 0 && wall(map, x + sx, y) && wall(map, x, y + sy)) return false;
    if (d <= 0) { x += sx; ix++; }
    if (d >= 0) { y += sy; iy++; }
    if ((x !== to.x || y !== to.y) && wall(map, x, y)) return false;
  }
  return true;
}

function cells(map: GameMap, keep: (p: Pos) => boolean): Pos[] {
  const out: Pos[] = [];
  for (let y = 0; y < map.length; y++)
    for (let x = 0; x < map[0].length; x++) if (keep({ x, y })) out.push({ x, y });
  return out;
}
const manhattan = (a: Pos, b: Pos) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

export function visibleTiles(map: GameMap, viewers: (Pos & { sight: number })[]): Pos[] {
  viewers.forEach((v) => check(map, v));
  return cells(map, (p) => viewers.some((v) => manhattan(v, p) <= v.sight && hasLineOfSight(map, v, p)));
}

export function areaTiles(map: GameMap, origin: Pos, target: Pos, shape: Shape): Pos[] {
  check(map, origin);
  check(map, target);
  if (shape.kind === "line") {
    const dx = Math.sign(target.x - origin.x), dy = Math.sign(target.y - origin.y);
    if (shape.length < 1 || Math.abs(dx) + Math.abs(dy) !== 1) throw new RangeError("bad line");
    const out: Pos[] = [];
    for (let i = 1; i <= shape.length; i++) {
      const p = { x: origin.x + dx * i, y: origin.y + dy * i };
      if (!inside(map, p) || wall(map, p.x, p.y)) break;
      out.push(p);
    }
    return out;
  }
  const { radius, kind } = shape;
  if (radius < 0) throw new RangeError("bad radius");
  return cells(map, (p) => {
    const d = kind === "diamond"
      ? manhattan(p, target)
      : Math.max(Math.abs(p.x - target.x), Math.abs(p.y - target.y));
    return d <= radius && !wall(map, p.x, p.y);
  });
}

export function applyStatus(statuses: Status[], incoming: Status): Status[] {
  if (!statuses.some((s) => s.kind === incoming.kind)) return [...statuses, { ...incoming }];
  return statuses.map((s) =>
    s.kind === incoming.kind
      ? { kind: s.kind, turns: Math.max(s.turns, incoming.turns), power: Math.max(s.power, incoming.power) }
      : s,
  );
}

export function endTurnStatuses(unit: { hp: number; maxHp: number; statuses: Status[] }) {
  let hp = unit.hp;
  for (const s of unit.statuses) {
    if (s.kind === "poison") hp -= s.power;
    if (s.kind === "regen") hp = Math.min(unit.maxHp, hp + s.power);
    if (hp <= 0) return { hp: 0, statuses: [] as Status[], died: true };
  }
  const statuses = unit.statuses.map((s) => ({ ...s, turns: s.turns - 1 })).filter((s) => s.turns > 0);
  return { hp, statuses, died: false };
}

export function nextActivation(units: Actor[]) {
  const next = units.map((u) => ({ ...u }));
  const living = next.filter((u) => u.alive);
  const ready = () => living.filter((u) => u.charge >= 100);
  if (!ready().length && !living.some((u) => u.speed > 0))
    return { activeId: null as string | null, ticks: 0, units: next };
  let ticks = 0;
  while (!ready().length) {
    for (const u of living) u.charge += u.speed;
    ticks++;
  }
  const actor = ready().sort((a, b) => b.charge - a.charge || b.speed - a.speed)[0];
  actor.charge -= 100;
  return { activeId: actor.id as string | null, ticks, units: next };
}

export function updateCapture(point: CapturePoint, occupants: Team[], required: number) {
  if (required < 1) throw new RangeError("bad required");
  const same = (p: CapturePoint) => ({ point: p, captured: false });
  const team = occupants[0];
  if (occupants.some((t) => t !== team)) return same({ ...point });
  if (team === undefined || team === point.owner) return same({ owner: point.owner, capturer: null, progress: 0 });
  const progress = (point.capturer === team ? point.progress : 0) + occupants.length;
  if (progress >= required)
    return { point: { owner: team, capturer: null, progress: 0 } as CapturePoint, captured: true };
  return same({ owner: point.owner, capturer: team, progress });
}

export function gameOutcome(state: GameState): Outcome {
  const teams: Team[] = ["red", "blue"];
  const alive = (t: Team) => state.units.filter((u) => u.team === t && u.alive).length;
  const owned = (t: Team) => state.points.filter((p) => p.owner === t).length;
  const won = (winner: Team, reason: Reason): Outcome => ({ status: "won", winner, reason });
  const defeat = (lost: (t: Team) => boolean, reason: Reason): Outcome | null => {
    const r = lost("red"), b = lost("blue");
    if (r && b) return { status: "draw" };
    return r ? won("blue", reason) : b ? won("red", reason) : null;
  };
  const early =
    defeat((t) => alive(t) === 0, "elimination") ??
    defeat((t) => {
      const c = state.units.filter((u) => u.team === t && u.commander);
      return c.length > 0 && !c.some((u) => u.alive);
    }, "commander");
  if (early) return early;
  for (const t of teams)
    if (state.points.length && owned(t) === state.points.length) return won(t, "domination");
  if (state.turn < state.turnLimit) return { status: "ongoing" };
  if (owned("red") !== owned("blue")) return won(owned("red") > owned("blue") ? "red" : "blue", "points");
  if (alive("red") !== alive("blue")) return won(alive("red") > alive("blue") ? "red" : "blue", "units");
  return { status: "draw" };
}
