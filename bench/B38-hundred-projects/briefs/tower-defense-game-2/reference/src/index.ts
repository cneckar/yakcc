export type Point = { x: number; y: number };
export type Effect =
  | { kind: "slow"; factor: number; remaining: number }
  | { kind: "poison"; dps: number; remaining: number };
export type Enemy = { id: string; x: number; y: number; hp: number; armor: number };

function need(ok: boolean): void {
  if (!ok) throw new RangeError("invalid input");
}
const natural = (n: number) => Number.isInteger(n) && n >= 0;

export function checkPlacement(grid: string[], x: number, y: number, size: number) {
  need(Number.isInteger(size) && size > 0 && Number.isInteger(x) && Number.isInteger(y));
  need(grid.length > 0);
  const h = grid.length, w = grid[0]!.length;
  need(grid.every((r) => r.length === w && /^[.#SE]*$/.test(r)));
  const all = grid.join("");
  need(all.includes("S") && all.includes("E"));
  if (x < 0 || y < 0 || x + size > w || y + size > h) return "out-of-bounds";
  const cells = grid.map((r) => [...r]);
  for (let r = y; r < y + size; r++)
    for (let c = x; c < x + size; c++) if (cells[r]![c] !== ".") return "occupied";
  for (let r = y; r < y + size; r++)
    for (let c = x; c < x + size; c++) cells[r]![c] = "#";
  const seen = new Set<number>();
  const queue: [number, number][] = [];
  const visit = (r: number, c: number) => {
    const v = cells[r]?.[c];
    if (v === undefined || v === "#" || seen.has(r * w + c)) return;
    seen.add(r * w + c);
    queue.push([r, c]);
  };
  cells.forEach((row, r) => row.forEach((v, c) => v === "E" && visit(r, c)));
  for (let i = 0; i < queue.length; i++) {
    const [r, c] = queue[i]!;
    visit(r + 1, c); visit(r - 1, c); visit(r, c + 1); visit(r, c - 1);
  }
  const cut = cells.some((row, r) => row.some((v, c) => v === "S" && !seen.has(r * w + c)));
  return cut ? "blocks-path" : "ok";
}

export function pathCoverage(path: Point[], center: Point, range: number): number {
  need(Number.isFinite(range) && range >= 0);
  let total = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!, b = path[i]!;
    const dx = b.x - a.x, dy = b.y - a.y, fx = a.x - center.x, fy = a.y - center.y;
    const A = dx * dx + dy * dy;
    if (A === 0) continue;
    const B = 2 * (fx * dx + fy * dy), C = fx * fx + fy * fy - range * range;
    const disc = B * B - 4 * A * C;
    if (disc <= 0) continue;
    const lo = Math.max(0, (-B - Math.sqrt(disc)) / (2 * A));
    const hi = Math.min(1, (-B + Math.sqrt(disc)) / (2 * A));
    if (hi > lo) total += (hi - lo) * Math.sqrt(A);
  }
  return total;
}

export function spawnSchedule(groups: { enemy: string; count: number; start: number; interval: number }[]) {
  const out: { time: number; enemy: string }[] = [];
  for (const g of groups) {
    need(natural(g.count) && g.start >= 0 && g.interval >= 0);
    for (let k = 0; k < g.count; k++) out.push({ time: g.start + k * g.interval, enemy: g.enemy });
  }
  return out.sort((a, b) => a.time - b.time);
}

export function tickEffects(hp: number, effects: Effect[], dt: number) {
  need(dt >= 0);
  let damage = 0, covered = 0, speedMultiplier = 1;
  const poisons = effects.flatMap((e) => (e.kind === "poison" && e.remaining > 0 ? [e] : []));
  for (const p of poisons.sort((a, b) => b.dps - a.dps)) {
    const end = Math.min(p.remaining, dt);
    if (end > covered) {
      damage += (p.dps * (end - covered)) / 1000;
      covered = end;
    }
  }
  for (const e of effects)
    if (e.kind === "slow" && e.remaining > 0) speedMultiplier = Math.min(speedMultiplier, e.factor);
  const left = Math.max(0, hp - damage);
  const rest = left === 0 ? [] : effects
    .map((e) => ({ ...e, remaining: e.remaining - dt }))
    .filter((e) => e.remaining > 0);
  return { hp: left, speedMultiplier, effects: rest };
}

export function splashDamage(enemies: Enemy[], impact: Point, splash: { damage: number; radius: number; edgeFraction: number }) {
  const { damage, radius, edgeFraction } = splash;
  need(damage > 0 && radius >= 0 && edgeFraction >= 0 && edgeFraction <= 1);
  return enemies.flatMap((e) => {
    const d = Math.hypot(e.x - impact.x, e.y - impact.y);
    if (e.hp <= 0 || d > radius) return [];
    const raw = radius === 0 ? damage : damage * (1 - (1 - edgeFraction) * (d / radius));
    const dealt = Math.min(e.hp, Math.max(1, Math.floor(raw - e.armor)));
    return [{ id: e.id, damage: dealt, hp: e.hp - dealt, killed: dealt === e.hp }];
  });
}

export function settleWave(state: { gold: number; lives: number; leaked: number[]; waveBonus: number; interestPercent: number; interestCap: number }) {
  const { gold, lives, leaked, waveBonus, interestPercent, interestCap } = state;
  need([gold, lives, waveBonus, interestPercent, interestCap, ...leaked].every(natural));
  const left = Math.max(0, lives - leaked.reduce((a, b) => a + b, 0));
  if (left === 0) return { gold, lives: 0, interest: 0, bonus: 0, gameOver: true };
  const interest = Math.min(interestCap, Math.floor((gold * interestPercent) / 100));
  const bonus = waveBonus + (leaked.length === 0 ? Math.floor(waveBonus / 2) : 0);
  return { gold: gold + interest + bonus, lives: left, interest, bonus, gameOver: false };
}
