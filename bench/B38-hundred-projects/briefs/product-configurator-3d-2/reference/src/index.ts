export type Vec3 = [number, number, number];
export type Box = { min: Vec3; max: Vec3 };
export type Part = { id: string; box: Box; position?: Vec3; scale?: number; visible?: boolean };
export type View = { yaw: number; pitch: number; distance: number };
export type Material = { color: string; roughness: number; metalness: number };
export type Layer = { target: string; color?: string; roughness?: number; metalness?: number };
export type Resolved = { color: Vec3; roughness: number; metalness: number };
export type Selection = Record<string, string>;
export type History = { past: Selection[]; present: Selection; future: Selection[] };
export type Action = { type: "set"; option: string; value: string } | { type: "undo" } | { type: "redo" };

const fail = (m: string): never => { throw new RangeError(m); };
const map = (f: (i: number) => number): Vec3 => [f(0), f(1), f(2)];
const sub = (a: Vec3, b: Vec3) => map(i => a[i] - b[i]);
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3) => { const l = Math.hypot(...a); return map(i => a[i] / l); };
const rad = (d: number) => (d * Math.PI) / 180;
const okFov = (f: number) => Number.isFinite(f) && f > 0 && f < 180;

function world(p: Part): Box {
  const s = p.scale ?? 1, o = p.position ?? [0, 0, 0];
  if (!(Number.isFinite(s) && s > 0)) fail("scale");
  return { min: map(i => o[i] + p.box.min[i] * s), max: map(i => o[i] + p.box.max[i] * s) };
}
const visible = (parts: Part[]) => parts.filter(p => p.visible !== false).map(p => ({ id: p.id, box: world(p) }));

export function computeBounds(parts: Part[]): Box | null {
  const boxes = visible(parts).map(p => p.box);
  if (!boxes.length) return null;
  return { min: map(i => Math.min(...boxes.map(b => b.min[i]))), max: map(i => Math.max(...boxes.map(b => b.max[i]))) };
}

export function fitDistance(box: Box, fovY: number, aspect: number, padding = 1): number {
  if (!okFov(fovY) || !(Number.isFinite(aspect) && aspect > 0) || !(Number.isFinite(padding) && padding >= 1)) fail("args");
  const r = Math.hypot(...sub(box.max, box.min)) / 2;
  const v = rad(fovY / 2);
  return (r * padding) / Math.sin(Math.min(v, Math.atan(Math.tan(v) * aspect)));
}

export function pickPart(parts: Part[], origin: Vec3, direction: Vec3) {
  if (direction.every(c => c === 0)) fail("direction");
  const d = unit(direction);
  let best: { id: string; distance: number; point: Vec3 } | null = null;
  for (const { id, box } of visible(parts)) {
    let near = 0, far = Infinity;
    for (let i = 0; i < 3; i++) {
      if (d[i] === 0) {
        if (origin[i] < box.min[i] || origin[i] > box.max[i]) far = -Infinity;
        continue;
      }
      const a = (box.min[i] - origin[i]) / d[i], b = (box.max[i] - origin[i]) / d[i];
      near = Math.max(near, Math.min(a, b));
      far = Math.min(far, Math.max(a, b));
    }
    if (near > far + 1e-12) continue;
    if (!best || near < best.distance - 1e-9) best = { id, distance: near, point: map(i => origin[i] + d[i] * near) };
  }
  return best;
}

export function projectPoint(point: Vec3, camera: { position: Vec3; target: Vec3; fovY: number }, viewport: { width: number; height: number }) {
  const { width, height } = viewport;
  if (!okFov(camera.fovY) || !(width > 0) || !(height > 0)) fail("args");
  const look = sub(camera.target, camera.position);
  if (look.every(c => c === 0)) fail("camera");
  const f = unit(look);
  const side = cross(f, [0, 1, 0]);
  if (Math.hypot(...side) < 1e-9) fail("vertical");
  const r = unit(side), u = cross(r, f), d = sub(point, camera.position);
  const depth = dot(d, f);
  if (depth <= 0) return null;
  const h = depth * Math.tan(rad(camera.fovY / 2));
  const nx = dot(d, r) / (h * (width / height)), ny = dot(d, u) / h;
  return { x: ((nx + 1) / 2) * width, y: ((1 - ny) / 2) * height, depth, inView: Math.abs(nx) <= 1 + 1e-12 && Math.abs(ny) <= 1 + 1e-12 };
}

const wrap = (a: number) => ((a % 360) + 360) % 360;

export function interpolateView(from: View, to: View, t: number): View {
  if (Number.isNaN(t) || !(from.distance > 0) || !(to.distance > 0)) fail("args");
  const c = Math.min(1, Math.max(0, t)), e = c * c * (3 - 2 * c);
  let delta = wrap(to.yaw - from.yaw);
  if (delta > 180) delta -= 360;
  return {
    yaw: wrap(from.yaw + delta * e),
    pitch: from.pitch + (to.pitch - from.pitch) * e,
    distance: from.distance * Math.pow(to.distance / from.distance, e),
  };
}

function linear(hex: string): Vec3 {
  if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex)) fail("color");
  let s = hex.slice(1);
  if (s.length === 3) s = [...s].map(x => x + x).join("");
  return map(i => {
    const c = parseInt(s.slice(i * 2, i * 2 + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
}

export function resolveMaterials(defaults: Record<string, Material>, layers: Layer[]): Record<string, Resolved> {
  for (const m of [...Object.values(defaults), ...layers]) if (m.color !== undefined) linear(m.color);
  const rank = (l: Layer) => (l.target.endsWith("*") ? l.target.length - 1 : Number.MAX_SAFE_INTEGER);
  const sorted = [...layers].sort((a, b) => rank(a) - rank(b));
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  return Object.fromEntries(Object.entries(defaults).map(([id, base]) => {
    const m = { ...base };
    for (const l of sorted) {
      if (!(l.target.endsWith("*") ? id.startsWith(l.target.slice(0, -1)) : id === l.target)) continue;
      m.color = l.color ?? m.color;
      m.roughness = l.roughness ?? m.roughness;
      m.metalness = l.metalness ?? m.metalness;
    }
    return [id, { color: linear(m.color), roughness: clamp(m.roughness), metalness: clamp(m.metalness) }];
  }));
}

export function updateHistory(history: History, action: Action, limit = 50): History {
  if (!(Number.isInteger(limit) && limit >= 0)) fail("limit");
  const { past, present, future } = history;
  const push = () => [...past, present].slice(Math.max(0, past.length + 1 - limit));
  if (action.type === "set") {
    if (present[action.option] === action.value) return history;
    return { past: push(), present: { ...present, [action.option]: action.value }, future: [] };
  }
  if (action.type === "undo") {
    if (!past.length) return history;
    return { past: past.slice(0, -1), present: past[past.length - 1], future: [present, ...future] };
  }
  if (!future.length) return history;
  return { past: push(), present: future[0], future: future.slice(1) };
}
