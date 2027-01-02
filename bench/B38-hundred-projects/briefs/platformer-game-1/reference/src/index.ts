export type Box = { x: number; y: number; w: number; h: number };
type Cell = { col: number; row: number };
type Size = { w: number; h: number };

export function parseLevel(rows: string[]) {
  const width = rows[0]?.length ?? 0;
  if (!width || rows.some((r) => r.length !== width)) throw new Error("bad dimensions");
  const players: Cell[] = [], enemies: Cell[] = [], coins: Cell[] = [];
  const solid = rows.map((line, row) =>
    line.split("").map((ch, col) => {
      if (ch === "P") players.push({ col, row });
      else if (ch === "E") enemies.push({ col, row });
      else if (ch === "C") coins.push({ col, row });
      else if (ch !== "#" && ch !== ".") throw new Error("unknown tile");
      return ch === "#";
    }),
  );
  if (players.length !== 1) throw new Error("need exactly one player");
  return { width, height: rows.length, solid, playerStart: players[0], enemies, coins };
}

export function stepVelocity(
  v: { vx: number; vy: number },
  input: { left: boolean; right: boolean },
  onGround: boolean,
  dt: number,
  c: { accel: number; friction: number; gravity: number; maxRunSpeed: number; maxFallSpeed: number },
) {
  const dir = Number(input.right) - Number(input.left);
  let vx = v.vx;
  if (dir) vx = Math.max(-c.maxRunSpeed, Math.min(c.maxRunSpeed, vx + dir * c.accel * dt));
  else if (onGround) {
    const m = Math.max(0, Math.abs(vx) - c.friction * dt);
    vx = m === 0 ? 0 : Math.sign(vx) * m;
  }
  return { vx, vy: Math.min(c.maxFallSpeed, v.vy + c.gravity * dt) };
}

export function updateJump(
  s: { coyote: number; buffer: number },
  input: { onGround: boolean; jumpPressed: boolean },
  dt: number,
  c: { coyoteTime: number; bufferTime: number },
) {
  const coyote = input.onGround ? c.coyoteTime : Math.max(0, s.coyote - dt);
  const buffer = input.jumpPressed ? c.bufferTime : Math.max(0, s.buffer - dt);
  const jumped = (input.onGround || coyote > 0) && (input.jumpPressed || buffer > 0);
  return { state: jumped ? { coyote: 0, buffer: 0 } : { coyote, buffer }, jumped };
}

function isSolid(g: boolean[][], col: number, row: number): boolean {
  return col < 0 || col >= g[0].length || (g[row]?.[col] ?? false);
}

function sweep(
  pos: number, size: number, cross: number, crossSize: number, d: number, ts: number,
  solidAt: (along: number, across: number) => boolean,
) {
  const target = pos + d;
  if (d === 0) return { pos: target, hit: false };
  const a = Math.floor(cross / ts), b = Math.ceil((cross + crossSize) / ts) - 1;
  const step = Math.sign(d);
  let i = step > 0 ? Math.ceil((pos + size) / ts) : Math.floor(pos / ts) - 1;
  while (step > 0 ? i * ts < target + size : (i + 1) * ts > target) {
    for (let j = a; j <= b; j++) {
      if (solidAt(i, j)) return { pos: step > 0 ? i * ts - size : (i + 1) * ts, hit: true };
    }
    i += step;
  }
  return { pos: target, hit: false };
}

export function moveBody(box: Box, dx: number, dy: number, solid: boolean[][], ts: number) {
  const h = sweep(box.x, box.w, box.y, box.h, dx, ts, (c, r) => isSolid(solid, c, r));
  const v = sweep(box.y, box.h, h.pos, box.w, dy, ts, (r, c) => isSolid(solid, c, r));
  return {
    x: h.pos, y: v.pos,
    hitLeft: h.hit && dx < 0, hitRight: h.hit && dx > 0,
    hitUp: v.hit && dy < 0, hitDown: v.hit && dy > 0,
  };
}

export function updateWalker(
  w: Box & { dir: 1 | -1; speed: number }, dt: number, solid: boolean[][], ts: number,
) {
  const m = moveBody(w, w.dir * w.speed * dt, 0, solid, ts);
  const col = w.dir > 0 ? Math.ceil((m.x + w.w) / ts) - 1 : Math.floor(m.x / ts);
  const back: 1 | -1 = w.dir > 0 ? -1 : 1;
  if (!isSolid(solid, col, Math.round((w.y + w.h) / ts))) return { ...w, dir: back };
  return { ...w, x: m.x, dir: m.hitLeft || m.hitRight ? back : w.dir };
}

export function checkContact(p: Box & { vy: number }, previousBottom: number, e: Box) {
  const overlap = p.x < e.x + e.w && e.x < p.x + p.w && p.y < e.y + e.h && e.y < p.y + p.h;
  if (!overlap) return "none";
  return p.vy > 0 && previousBottom <= e.y ? "stomp" : "hurt";
}

function axis(cam: number, centre: number, view: number, dead: number, world: number) {
  const lo = (view - dead) / 2;
  if (centre < cam + lo) cam = centre - lo;
  else if (centre > cam + lo + dead) cam = centre - lo - dead;
  return Math.max(0, Math.min(cam, world - view));
}

export function followCamera(
  camera: { x: number; y: number }, t: Box, view: Size, dead: Size, world: Size,
) {
  return {
    x: axis(camera.x, t.x + t.w / 2, view.w, dead.w, world.w),
    y: axis(camera.y, t.y + t.h / 2, view.h, dead.h, world.h),
  };
}
