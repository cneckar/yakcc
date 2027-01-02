export type Pos = { x: number; y: number };
export type Unit = {
  id: string; owner: string; x: number; y: number;
  hp: number; maxHp: number; attack: number; defense: number;
  move: number; minRange: number; maxRange: number;
  moved: boolean; acted: boolean;
};
export type State = { map: string[]; units: Unit[]; turnOrder: string[]; current: string; turn: number };
export type Action =
  | { type: "move"; unitId: string; to: Pos }
  | { type: "attack"; unitId: string; targetId: string }
  | { type: "endTurn" };

const COST: Record<string, number> = { ".": 1, F: 2, M: 3 };
const BONUS: Record<string, number> = { F: 1, M: 2 };
const DIRS = [[0, -1], [1, 0], [0, 1], [-1, 0]] as const;
const dist = (a: Pos, b: Pos) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function find(units: Unit[], id: string): Unit {
  const u = units.find((v) => v.id === id);
  if (!u) throw new Error("no unit " + id);
  return u;
}

type Node = { x: number; y: number; cost: number; dirs: string; path: Pos[] };
const order = (a: Node, b: Node) => a.cost - b.cost || cmp(a.dirs, b.dirs);

function search(map: string[], units: Unit[], id: string): Node[] {
  const u = find(units, id);
  const enemies = units.filter((v) => v.owner !== u.owner);
  const start: Node = { x: u.x, y: u.y, cost: 0, dirs: "", path: [{ x: u.x, y: u.y }] };
  const best = new Map<string, Node>([[`${u.x},${u.y}`, start]]);
  const open = [start];
  while (open.length) {
    open.sort(order);
    const n = open.shift()!;
    if (best.get(`${n.x},${n.y}`) !== n) continue;
    if (n !== start && enemies.some((e) => dist(e, n) === 1)) continue;
    DIRS.forEach(([dx, dy], d) => {
      const x = n.x + dx, y = n.y + dy;
      const c = COST[map[y]?.[x] ?? ""];
      if (c === undefined || enemies.some((e) => e.x === x && e.y === y)) return;
      const next = { x, y, cost: n.cost + c, dirs: n.dirs + d, path: [...n.path, { x, y }] };
      const old = best.get(`${x},${y}`);
      if (next.cost <= u.move && (!old || order(next, old) < 0)) {
        best.set(`${x},${y}`, next);
        open.push(next);
      }
    });
  }
  return [...best.values()]
    .filter((n) => !units.some((v) => v.id !== u.id && v.x === n.x && v.y === n.y))
    .sort((a, b) => a.y - b.y || a.x - b.x);
}

export function reachableTiles(map: string[], units: Unit[], unitId: string) {
  return search(map, units, unitId).map(({ x, y, cost }) => ({ x, y, cost }));
}

export function findPath(map: string[], units: Unit[], unitId: string, target: Pos): Pos[] | null {
  return search(map, units, unitId).find((n) => n.x === target.x && n.y === target.y)?.path ?? null;
}

const inRange = (u: Unit, d: number) => d >= u.minRange && d <= u.maxRange;

export function attackableTargets(units: Unit[], attackerId: string, from?: Pos): string[] {
  const a = find(units, attackerId);
  return units
    .filter((v) => v.owner !== a.owner && inRange(a, dist(from ?? a, v)))
    .sort((p, q) => p.hp - q.hp || cmp(p.id, q.id))
    .map((v) => v.id);
}

export function resolveCombat(map: string[], attacker: Unit, defender: Unit) {
  const d = dist(attacker, defender);
  if (attacker.owner === defender.owner || !inRange(attacker, d)) throw new Error("illegal attack");
  const strike = (s: Unit, hp: number, t: Unit) =>
    Math.max(1, Math.floor((s.attack * hp) / s.maxHp) - t.defense - (BONUS[map[t.y]![t.x]!] ?? 0));
  const defenderHp = Math.max(0, defender.hp - strike(attacker, attacker.hp, defender));
  let attackerHp = attacker.hp;
  if (defenderHp > 0 && inRange(defender, d)) {
    attackerHp = Math.max(0, attackerHp - strike(defender, defenderHp, attacker));
  }
  return { attackerHp, defenderHp, damageDealt: defender.hp - defenderHp, damageTaken: attacker.hp - attackerHp };
}

export function applyAction(state: State, action: Action): State {
  if (action.type === "endTurn") {
    const n = state.turnOrder.length;
    const i = state.turnOrder.indexOf(state.current);
    let j = i;
    for (let k = 1; k < n; k++) {
      const c = (i + k) % n;
      if (state.units.some((u) => u.owner === state.turnOrder[c])) { j = c; break; }
    }
    const current = state.turnOrder[j]!;
    return {
      ...state, current, turn: state.turn + (j <= i ? 1 : 0),
      units: state.units.map((u) => (u.owner === current ? { ...u, moved: false, acted: false } : u)),
    };
  }
  const u = find(state.units, action.unitId);
  if (u.owner !== state.current || u.acted) throw new Error("unit cannot act");
  if (action.type === "move") {
    const { x, y } = action.to;
    if (u.moved || !search(state.map, state.units, u.id).some((t) => t.x === x && t.y === y)) {
      throw new Error("illegal move");
    }
    return { ...state, units: state.units.map((v) => (v === u ? { ...v, x, y, moved: true } : v)) };
  }
  const t = find(state.units, action.targetId);
  const r = resolveCombat(state.map, u, t);
  const units = state.units
    .map((v) => (v === u ? { ...v, hp: r.attackerHp, acted: true } : v === t ? { ...v, hp: r.defenderHp } : v))
    .filter((v) => v.hp > 0);
  return { ...state, units };
}

export function chooseAiAction(state: State): Action {
  const { map, units, current } = state;
  const mine = units.filter((u) => u.owner === current).sort((a, b) => cmp(a.id, b.id));
  const options: { score: number; u: Unit; cost: number; x: number; y: number; target: string }[] = [];
  for (const u of mine.filter((v) => !v.acted)) {
    const spots = u.moved ? [{ x: u.x, y: u.y, cost: 0 }] : reachableTiles(map, units, u.id);
    for (const s of spots) {
      for (const target of attackableTargets(units, u.id, s)) {
        const r = resolveCombat(map, { ...u, x: s.x, y: s.y }, find(units, target));
        const score = r.damageDealt - r.damageTaken + (r.defenderHp === 0 ? 100 : 0);
        if (score >= 0) options.push({ score, u, ...s, target });
      }
    }
  }
  options.sort((a, b) =>
    b.score - a.score || cmp(a.u.id, b.u.id) || a.cost - b.cost || a.y - b.y || a.x - b.x || cmp(a.target, b.target));
  const o = options[0];
  if (o) {
    return o.x === o.u.x && o.y === o.u.y
      ? { type: "attack", unitId: o.u.id, targetId: o.target }
      : { type: "move", unitId: o.u.id, to: { x: o.x, y: o.y } };
  }
  const enemies = units.filter((u) => u.owner !== current);
  const near = (p: Pos) => Math.min(...enemies.map((e) => dist(p, e)));
  for (const u of mine.filter((v) => !v.moved && !v.acted)) {
    const t = reachableTiles(map, units, u.id)
      .sort((a, b) => near(a) - near(b) || a.cost - b.cost || a.y - b.y || a.x - b.x)[0]!;
    if (near(t) < near(u)) return { type: "move", unitId: u.id, to: { x: t.x, y: t.y } };
  }
  return { type: "endTurn" };
}
