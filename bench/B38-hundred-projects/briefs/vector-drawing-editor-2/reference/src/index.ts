export type Point = { x: number; y: number };
export type Box = { x: number; y: number; width: number; height: number };
export type Item = { id: string; box: Box };
export type Shape = { id: string; layerId: string; box: Box };
export type Layer = { id: string; visible: boolean; locked: boolean };
export type Edge = "left" | "hcenter" | "right" | "top" | "vcenter" | "bottom";
export type Handle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

const copy = (items: Item[]): Item[] => items.map((i) => ({ id: i.id, box: { ...i.box } }));

export function alignBoxes(items: Item[], edge: Edge): Item[] {
  const out = copy(items);
  if (out.length < 2) return out;
  const horizontal = edge === "left" || edge === "right" || edge === "hcenter";
  const p = horizontal ? "x" : "y";
  const s = horizontal ? "width" : "height";
  const f = edge === "left" || edge === "top" ? 0 : edge === "right" || edge === "bottom" ? 1 : 0.5;
  const lo = Math.min(...out.map((i) => i.box[p]));
  const hi = Math.max(...out.map((i) => i.box[p] + i.box[s]));
  const target = lo + (hi - lo) * f;
  for (const i of out) i.box[p] = target - i.box[s] * f;
  return out;
}

export function distributeBoxes(items: Item[], axis: "x" | "y"): Item[] {
  const out = copy(items);
  if (out.length < 3) return out;
  const s = axis === "x" ? "width" : "height";
  const sorted = [...out].sort((a, b) => a.box[axis] - b.box[axis]);
  const first = sorted[0].box;
  const last = sorted[sorted.length - 1].box;
  const total = sorted.reduce((n, i) => n + i.box[s], 0);
  const gap = (last[axis] + last[s] - first[axis] - total) / (sorted.length - 1);
  let at = first[axis] + first[s] + gap;
  for (const i of sorted.slice(1, -1)) {
    i.box[axis] = at;
    at += i.box[s] + gap;
  }
  return out;
}

function snapAxis(start: number, size: number, targets: number[], threshold: number) {
  const lines = (v: number) => [v, v + size / 2, v + size];
  let best: number | undefined;
  for (const t of targets) {
    for (const l of lines(start)) {
      const d = t - l;
      if (Math.abs(d) > threshold) continue;
      if (best === undefined || Math.abs(d) < Math.abs(best) || (Math.abs(d) === Math.abs(best) && d < best)) best = d;
    }
  }
  if (best === undefined) return { pos: start, guides: [] as number[] };
  const pos = start + best;
  const mine = lines(pos);
  const guides = [...new Set(targets.filter((t) => mine.includes(t)))].sort((a, b) => a - b);
  return { pos, guides };
}

export function snapMove(moving: Box, others: Box[], threshold: number) {
  if (threshold < 0) throw new RangeError("threshold");
  const xs = others.flatMap((o) => [o.x, o.x + o.width / 2, o.x + o.width]);
  const ys = others.flatMap((o) => [o.y, o.y + o.height / 2, o.y + o.height]);
  const x = snapAxis(moving.x, moving.width, xs, threshold);
  const y = snapAxis(moving.y, moving.height, ys, threshold);
  return { x: x.pos, y: y.pos, guidesX: x.guides, guidesY: y.guides };
}

function place(start: number, old: number, size: number, dir: number, fromCenter: boolean): [number, number] {
  let a: number;
  if (dir === 0 || fromCenter) a = start + old / 2 - (dir === -1 ? -size : size) / 2;
  else a = dir === 1 ? start : start + old;
  const signed = dir === -1 ? -size : size;
  return [Math.min(a, a + signed), Math.abs(size)];
}

export function resizeBox(
  box: Box,
  handle: Handle,
  dx: number,
  dy: number,
  options: { keepAspect?: boolean; fromCenter?: boolean } = {},
): Box {
  const { keepAspect = false, fromCenter = false } = options;
  if (keepAspect && (box.width === 0 || box.height === 0)) throw new RangeError("aspect");
  const dirX = handle.includes("e") ? 1 : handle.includes("w") ? -1 : 0;
  const dirY = handle.includes("s") ? 1 : handle.includes("n") ? -1 : 0;
  const k = fromCenter ? 2 : 1;
  let w = box.width + dirX * dx * k;
  let h = box.height + dirY * dy * k;
  if (keepAspect) {
    const sx = w / box.width;
    const sy = h / box.height;
    if (dirX && dirY) {
      const m = Math.max(Math.abs(sx), Math.abs(sy));
      w = (sx < 0 ? -1 : 1) * m * box.width;
      h = (sy < 0 ? -1 : 1) * m * box.height;
    } else if (dirX) h = Math.abs(sx) * box.height;
    else w = Math.abs(sy) * box.width;
  }
  const [x, width] = place(box.x, box.width, w, dirX, fromCenter);
  const [y, height] = place(box.y, box.height, h, dirY, fromCenter);
  return { x, y, width, height };
}

export function reorder(order: string[], selected: string[], op: "front" | "back" | "forward" | "backward"): string[] {
  const sel = new Set(selected);
  const picked = order.filter((i) => sel.has(i));
  const rest = order.filter((i) => !sel.has(i));
  if (op === "front") return [...rest, ...picked];
  if (op === "back") return [...picked, ...rest];
  const a = op === "forward" ? [...order] : [...order].reverse();
  for (let i = a.length - 2; i >= 0; i--) {
    if (sel.has(a[i]) && !sel.has(a[i + 1])) [a[i], a[i + 1]] = [a[i + 1], a[i]];
  }
  return op === "forward" ? a : a.reverse();
}

export function marqueeSelect(shapes: Shape[], layers: Layer[], start: Point, end: Point, previous?: string[]): string[] {
  const open = new Set(layers.filter((l) => l.visible && !l.locked).map((l) => l.id));
  const left = Math.min(start.x, end.x);
  const right = Math.max(start.x, end.x);
  const top = Math.min(start.y, end.y);
  const bottom = Math.max(start.y, end.y);
  const crossing = end.x < start.x;
  const prev = new Set(previous ?? []);
  return shapes
    .filter((s) => {
      if (!open.has(s.layerId)) return false;
      const { x, y, width, height } = s.box;
      const hit = crossing
        ? x <= right && x + width >= left && y <= bottom && y + height >= top
        : x >= left && x + width <= right && y >= top && y + height <= bottom;
      return hit !== prev.has(s.id);
    })
    .map((s) => s.id);
}
