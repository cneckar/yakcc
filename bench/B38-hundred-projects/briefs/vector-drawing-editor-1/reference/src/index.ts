export type Point = { x: number; y: number };
export type Bounds = { x: number; y: number; width: number; height: number };
type Style = { fill?: string; stroke?: string };
export type BoxShape = Style & Bounds & { id: string; type: "rect" | "ellipse"; rotation?: number };
export type LineShape = Style & { id: string; type: "line"; x1: number; y1: number; x2: number; y2: number };
export type Shape = BoxShape | LineShape;
export type Layer = { id: string; visible: boolean; locked: boolean; shapes: Shape[] };
export type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
export type ReorderOp = "front" | "back" | "forward" | "backward";
export type History<T> = { past: T[]; present: T; future: T[]; limit: number };

const rad = (d: number) => (d * Math.PI) / 180;
const rotate = (p: Point, c: Point, deg: number): Point => {
  const cos = Math.cos(rad(deg)), sin = Math.sin(rad(deg));
  const dx = p.x - c.x, dy = p.y - c.y;
  return { x: c.x + dx * cos - dy * sin, y: c.y + dx * sin + dy * cos };
};
const center = (b: Bounds): Point => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

export function shapeBounds(s: Shape): Bounds {
  if (s.type === "line") {
    return { x: Math.min(s.x1, s.x2), y: Math.min(s.y1, s.y2), width: Math.abs(s.x2 - s.x1), height: Math.abs(s.y2 - s.y1) };
  }
  const c = center(s), a = s.width / 2, b = s.height / 2;
  const cos = Math.cos(rad(s.rotation ?? 0)), sin = Math.sin(rad(s.rotation ?? 0));
  const hw = s.type === "rect" ? Math.abs(a * cos) + Math.abs(b * sin) : Math.hypot(a * cos, b * sin);
  const hh = s.type === "rect" ? Math.abs(a * sin) + Math.abs(b * cos) : Math.hypot(a * sin, b * cos);
  return { x: c.x - hw, y: c.y - hh, width: hw * 2, height: hh * 2 };
}

export function selectionBounds(shapes: Shape[]): Bounds | null {
  if (shapes.length === 0) return null;
  const all = shapes.map(shapeBounds);
  const x = Math.min(...all.map((b) => b.x)), y = Math.min(...all.map((b) => b.y));
  return {
    x, y,
    width: Math.max(...all.map((b) => b.x + b.width)) - x,
    height: Math.max(...all.map((b) => b.y + b.height)) - y,
  };
}

function hits(s: Shape, p: Point, t: number): boolean {
  if (s.type === "line") {
    const vx = s.x2 - s.x1, vy = s.y2 - s.y1, len = vx * vx + vy * vy;
    const k = len === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - s.x1) * vx + (p.y - s.y1) * vy) / len));
    return Math.hypot(p.x - s.x1 - k * vx, p.y - s.y1 - k * vy) <= t + 1e-9;
  }
  const c = center(s);
  const q = rotate(p, c, -(s.rotation ?? 0));
  const a = s.width / 2 + t, b = s.height / 2 + t;
  const dx = q.x - c.x, dy = q.y - c.y;
  if (s.type === "rect") return Math.abs(dx) <= a + 1e-9 && Math.abs(dy) <= b + 1e-9;
  if (a === 0 || b === 0) return false;
  return (dx / a) ** 2 + (dy / b) ** 2 <= 1 + 1e-9;
}

const editable = (layers: Layer[]) => layers.filter((l) => l.visible && !l.locked).flatMap((l) => l.shapes);

export function hitTest(layers: Layer[], point: Point, tolerance = 0): string | null {
  if (tolerance < 0) throw new RangeError("tolerance");
  return editable(layers).findLast((s) => hits(s, point, tolerance))?.id ?? null;
}

export function marqueeSelect(layers: Layer[], area: Bounds, mode: "contain" | "intersect"): string[] {
  const l = Math.min(area.x, area.x + area.width), r = Math.max(area.x, area.x + area.width);
  const t = Math.min(area.y, area.y + area.height), b = Math.max(area.y, area.y + area.height);
  const e = 1e-9;
  return editable(layers).filter((s) => {
    const o = shapeBounds(s), right = o.x + o.width, bottom = o.y + o.height;
    return mode === "contain"
      ? o.x >= l - e && right <= r + e && o.y >= t - e && bottom <= b + e
      : o.x <= r + e && right >= l - e && o.y <= b + e && bottom >= t - e;
  }).map((s) => s.id);
}

export function clickSelect(selection: string[], hitId: string | null, shift: boolean): string[] {
  if (hitId === null) return shift ? [...selection] : [];
  const has = selection.includes(hitId);
  if (shift) return has ? selection.filter((i) => i !== hitId) : [...selection, hitId];
  return has ? [...selection] : [hitId];
}

export function resizeBounds(
  bounds: Bounds, handle: Handle, dx: number, dy: number, keepAspect = false,
): Bounds & { flipX: boolean; flipY: boolean } {
  const hx = handle.includes("w") ? -1 : handle.includes("e") ? 1 : 0;
  const hy = handle.includes("n") ? -1 : handle.includes("s") ? 1 : 0;
  const { x, y, width: w, height: h } = bounds;
  let sw = w + hx * dx, sh = h + hy * dy;
  if (keepAspect && hx && hy && w !== 0 && h !== 0) {
    const m = Math.max(Math.abs(sw / w), Math.abs(sh / h));
    sw = (sw < 0 ? -m : m) * w;
    sh = (sh < 0 ? -m : m) * h;
  }
  const axis = (start: number, size: number, signed: number, dir: number) => {
    if (dir === 0) return start;
    const anchor = dir === 1 ? start : start + size;
    return Math.min(anchor, anchor + dir * signed);
  };
  return {
    x: axis(x, w, sw, hx), y: axis(y, h, sh, hy),
    width: Math.abs(sw), height: Math.abs(sh),
    flipX: sw < 0, flipY: sh < 0,
  };
}

export function rotateShapes(shapes: Shape[], degrees: number, pivot?: Point): Shape[] {
  const box = selectionBounds(shapes);
  if (!box) return [];
  const p = pivot ?? center(box);
  return shapes.map((s) => {
    if (s.type === "line") {
      const a = rotate({ x: s.x1, y: s.y1 }, p, degrees), b = rotate({ x: s.x2, y: s.y2 }, p, degrees);
      return { ...s, x1: a.x, y1: a.y, x2: b.x, y2: b.y };
    }
    const c = rotate(center(s), p, degrees);
    const rotation = ((((s.rotation ?? 0) + degrees) % 360) + 360) % 360;
    return { ...s, x: c.x - s.width / 2, y: c.y - s.height / 2, rotation };
  });
}

export function reorder(order: string[], selected: string[], op: ReorderOp): string[] {
  const sel = new Set(selected);
  const inSel = order.filter((i) => sel.has(i)), rest = order.filter((i) => !sel.has(i));
  if (op === "front") return [...rest, ...inSel];
  if (op === "back") return [...inSel, ...rest];
  const out = [...order];
  if (op === "backward") out.reverse();
  for (let i = out.length - 2; i >= 0; i--) {
    if (sel.has(out[i]) && !sel.has(out[i + 1])) [out[i], out[i + 1]] = [out[i + 1], out[i]];
  }
  if (op === "backward") out.reverse();
  return out;
}

export function createHistory<T>(initial: T, limit = 100): History<T> {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError("limit");
  return { past: [], present: initial, future: [], limit };
}
export function commit<T>(h: History<T>, state: T): History<T> {
  if (Object.is(state, h.present)) return h;
  return { past: [...h.past, h.present].slice(-h.limit), present: state, future: [], limit: h.limit };
}
export function undo<T>(h: History<T>): History<T> {
  if (h.past.length === 0) return h;
  return { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future], limit: h.limit };
}
export function redo<T>(h: History<T>): History<T> {
  if (h.future.length === 0) return h;
  return { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1), limit: h.limit };
}

const num = (n: number) => String(Math.round(n * 1000) / 1000 || 0);
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const attr = (k: string, v: string) => ` ${k}="${v}"`;

function element(s: Shape): string {
  const stroke = attr("stroke", esc(s.stroke ?? "#000000"));
  const id = attr("id", esc(s.id));
  if (s.type === "line") {
    return `<line${id}${attr("x1", num(s.x1))}${attr("y1", num(s.y1))}${attr("x2", num(s.x2))}${attr("y2", num(s.y2))}${stroke}/>`;
  }
  const c = center(s);
  const geo = s.type === "rect"
    ? attr("x", num(s.x)) + attr("y", num(s.y)) + attr("width", num(s.width)) + attr("height", num(s.height))
    : attr("cx", num(c.x)) + attr("cy", num(c.y)) + attr("rx", num(s.width / 2)) + attr("ry", num(s.height / 2));
  const r = num(s.rotation ?? 0);
  const tr = r === "0" ? "" : attr("transform", `rotate(${r} ${num(c.x)} ${num(c.y)})`);
  return `<${s.type}${id}${geo}${attr("fill", esc(s.fill ?? "none"))}${stroke}${tr}/>`;
}

export function exportSvg(layers: Layer[], width: number, height: number): string {
  const w = num(width), h = num(height);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
    ...layers.filter((l) => l.visible).flatMap((l) => [`<g id="${esc(l.id)}">`, ...l.shapes.map(element), "</g>"]),
    "</svg>",
  ].join("\n");
}
