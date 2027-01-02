export interface Point { x: number; y: number }
export interface Enemy { col: number; row: number; dir: 1 | -1 }
export interface Rect { x: number; y: number; w: number; h: number }
export interface State { score: number; coins: number; lives: number; combo: number; over: boolean }

function check(bad: boolean): void {
  if (bad) throw new RangeError("invalid argument");
}
const isCount = (n: number) => Number.isInteger(n) && n >= 0;

export function followCamera(
  cameraX: number,
  playerX: number,
  c: { viewWidth: number; levelWidth: number; deadZoneLeft: number; deadZoneRight: number },
): number {
  check(c.viewWidth <= 0 || c.levelWidth <= 0 || c.deadZoneLeft < 0 ||
    c.deadZoneLeft > c.deadZoneRight || c.deadZoneRight > c.viewWidth);
  let cam = cameraX;
  if (playerX - cam < c.deadZoneLeft) cam = playerX - c.deadZoneLeft;
  else if (playerX - cam > c.deadZoneRight) cam = playerX - c.deadZoneRight;
  return Math.max(0, Math.min(cam, c.levelWidth - c.viewWidth));
}

export function platformPosition(
  p: { from: Point; to: Point; travel: number; pause: number },
  time: number,
): Point {
  check(p.travel <= 0 || p.pause < 0 || time < 0);
  const half = p.pause + p.travel;
  const t = time % (2 * half);
  const local = t % half;
  let f = local <= p.pause ? 0 : (local - p.pause) / p.travel;
  if (t >= half) f = 1 - f;
  return { x: p.from.x + (p.to.x - p.from.x) * f, y: p.from.y + (p.to.y - p.from.y) * f };
}

export function patrol(grid: string[], enemy: Enemy, steps: number): Enemy {
  check(!isCount(steps));
  let { col, row, dir } = enemy;
  for (let i = 0; i < steps; i++) {
    const next = col + dir;
    const blocked = next < 0 || next >= grid[row].length ||
      grid[row][next] === "#" || grid[row + 1]?.[next] !== "#";
    if (blocked) dir = dir === 1 ? -1 : 1;
    else col = next;
  }
  return { col, row, dir };
}

export function resolveContact(
  p: Rect & { vy: number },
  prevBottom: number,
  e: Rect,
): "none" | "stomp" | "hurt" {
  const overlap = p.x < e.x + e.w && e.x < p.x + p.w && p.y < e.y + e.h && e.y < p.y + p.h;
  if (!overlap) return "none";
  return p.vy > 0 && prevBottom <= e.y ? "stomp" : "hurt";
}

export function applyEvents(state: State, events: ("coin" | "stomp" | "land" | "death")[]): State {
  const s = { ...state };
  for (const ev of events) {
    if (s.over) break;
    if (ev === "coin") {
      s.coins++;
      s.score += 10;
      if (s.coins === 100) { s.coins = 0; s.lives++; }
    } else if (ev === "stomp") {
      s.score += Math.min(800, 100 * 2 ** s.combo);
      s.combo++;
    } else if (ev === "land") {
      s.combo = 0;
    } else {
      s.lives--;
      s.combo = 0;
      if (s.lives === 0) s.over = true;
    }
  }
  return s;
}

export function jumpFrames(
  frames: { grounded: boolean; jumpPressed: boolean }[],
  c: { coyoteFrames: number; bufferFrames: number },
): number[] {
  check(!isCount(c.coyoteFrames) || !isCount(c.bufferFrames));
  const jumps: number[] = [];
  let press = -Infinity;
  let ground = -Infinity;
  frames.forEach((f, i) => {
    if (f.jumpPressed) press = i;
    if (f.grounded) ground = i;
    if (i - press <= c.bufferFrames && i - ground <= c.coyoteFrames) {
      jumps.push(i);
      press = ground = -Infinity;
    }
  });
  return jumps;
}

export function animationFrame(durations: number[], elapsed: number, loop: boolean): number {
  check(durations.length === 0 || durations.some((d) => d <= 0) || elapsed < 0);
  const total = durations.reduce((a, b) => a + b, 0);
  let t = loop ? elapsed % total : elapsed;
  for (let i = 0; i < durations.length; i++) {
    if (t < durations[i]) return i;
    t -= durations[i];
  }
  return durations.length - 1;
}
