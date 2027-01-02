type Point = { x: number; y: number };
export type Enemy = Point & { id: string; hp: number; armor: number; resistPercent: number; bounty: number };
type Tower = { type: string; level: number; invested: number };

const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

export function positionOnPath(path: Point[], distance: number) {
  if (path.length < 2) throw new RangeError("path too short");
  let left = Math.max(0, distance);
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    const len = dist(a, b);
    if (left < len) {
      return { x: a.x + ((b.x - a.x) * left) / len, y: a.y + ((b.y - a.y) * left) / len, finished: false };
    }
    left -= len;
  }
  const end = path[path.length - 1];
  return { x: end.x, y: end.y, finished: true };
}

export function canPlaceTower(map: { width: number; height: number; path: Point[] }, towers: Point[], cell: Point) {
  const { path } = map;
  for (let i = 1; i < path.length; i++) {
    if (path[i].x !== path[i - 1].x && path[i].y !== path[i - 1].y) throw new RangeError("diagonal path");
  }
  const { x, y } = cell;
  const fail = (reason: "out-of-bounds" | "on-path" | "occupied") => ({ ok: false as const, reason });
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= map.width || y >= map.height) {
    return fail("out-of-bounds");
  }
  const onPath = path.some((b, i) => {
    const a = path[Math.max(0, i - 1)];
    return x >= Math.min(a.x, b.x) && x <= Math.max(a.x, b.x) && y >= Math.min(a.y, b.y) && y <= Math.max(a.y, b.y);
  });
  if (onPath) return fail("on-path");
  if (towers.some((t) => t.x === x && t.y === y)) return fail("occupied");
  return { ok: true as const };
}

type Target = Point & { id: string; hp: number; progress: number };

export function selectTarget(
  tower: Point & { range: number },
  enemies: Target[],
  mode: "first" | "last" | "strongest" | "weakest" | "closest",
): string | null {
  const score = (e: Target) =>
    mode === "first" ? e.progress
    : mode === "last" ? -e.progress
    : mode === "strongest" ? e.hp
    : mode === "weakest" ? -e.hp
    : -dist(e, tower);
  const found = enemies
    .filter((e) => e.hp > 0 && dist(e, tower) <= tower.range)
    .sort((a, b) => score(b) - score(a) || b.progress - a.progress || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return found.length ? found[0].id : null;
}

export function applyHit(
  enemies: Enemy[],
  hit: { targetId: string; damage: number; type: "physical" | "magic" | "true"; splashRadius?: number },
) {
  const target = enemies.find((e) => e.id === hit.targetId && e.hp > 0);
  const radius = hit.splashRadius ?? 0;
  const survivors: Enemy[] = [];
  const killed: string[] = [];
  let bounty = 0;
  for (const e of enemies) {
    if (e.hp <= 0) continue;
    let dealt = 0;
    if (target && (e === target || (radius > 0 && dist(e, target) <= radius))) {
      if (hit.type === "true") dealt = hit.damage;
      else if (hit.type === "magic") dealt = Math.floor((hit.damage * (100 - e.resistPercent)) / 100);
      else if (hit.damage > 0) dealt = Math.max(1, hit.damage - e.armor);
    }
    const hp = e.hp - dealt;
    if (hp > 0) survivors.push({ ...e, hp });
    else {
      killed.push(e.id);
      bounty += e.bounty;
    }
  }
  return { enemies: survivors, killed, bounty };
}

export function buildSpawnSchedule(groups: { type: string; count: number; interval: number; delay: number }[]) {
  const out: { time: number; type: string }[] = [];
  for (const g of groups) {
    if (!Number.isInteger(g.count) || g.count < 0 || g.interval < 0 || g.delay < 0) {
      throw new RangeError("invalid group");
    }
    for (let i = 0; i < g.count; i++) out.push({ time: g.delay + i * g.interval, type: g.type });
  }
  return out.sort((a, b) => a.time - b.time);
}

export function upgradeTower(tower: Tower, catalog: Record<string, number[]>, gold: number) {
  if (!Object.hasOwn(catalog, tower.type)) throw new Error("unknown tower type");
  const costs = catalog[tower.type];
  if (tower.level >= costs.length) return { ok: false as const, reason: "max-level" as const };
  const cost = costs[tower.level];
  if (gold < cost) return { ok: false as const, reason: "insufficient-gold" as const };
  return {
    ok: true as const,
    tower: { type: tower.type, level: tower.level + 1, invested: tower.invested + cost },
    gold: gold - cost,
  };
}

export function sellValue(tower: Tower, refundPercent: number): number {
  if (refundPercent < 0 || refundPercent > 100) throw new RangeError("bad percent");
  return Math.floor((tower.invested * refundPercent) / 100);
}

export function stepCooldown(state: { cooldown: number; period: number }, dt: number, hasTarget: boolean) {
  const { cooldown, period } = state;
  if (period <= 0 || dt < 0) throw new RangeError("bad timing");
  if (!hasTarget) return { shots: 0, cooldown: Math.max(0, cooldown - dt) };
  if (cooldown > dt) return { shots: 0, cooldown: cooldown - dt };
  const shots = Math.floor((dt - cooldown) / period) + 1;
  return { shots, cooldown: cooldown + shots * period - dt };
}
