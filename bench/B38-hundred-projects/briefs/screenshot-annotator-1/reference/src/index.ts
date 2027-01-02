export type Point = { x: number; y: number };
export type Rect = { x: number; y: number; width: number; height: number };
export type Tile = {
  scrollX: number; scrollY: number; srcX: number; srcY: number;
  destX: number; destY: number; width: number; height: number;
};
export type Shape =
  | ({ id: string; type: "rect"; filled: boolean } & Rect)
  | { id: string; type: "line"; from: Point; to: Point }
  | { id: string; type: "path"; points: Point[] };
export type History<T> = { past: T[]; present: T; future: T[]; limit: number };
export type FileInfo = { title: string; url: string; date: Date; format: "png" | "jpeg" };

function axis(page: number, view: number) {
  const out = [];
  for (let dest = 0; dest < page; dest += view) {
    const scroll = Math.max(0, Math.min(dest, page - view));
    out.push({ scroll, src: dest - scroll, dest, size: Math.min(view, page - dest) });
  }
  return out;
}

export function planCapture(pageWidth: number, pageHeight: number, viewportWidth: number, viewportHeight: number): Tile[] {
  if ([pageWidth, pageHeight, viewportWidth, viewportHeight].some((n) => !Number.isInteger(n) || n <= 0))
    throw new RangeError("dimensions must be positive integers");
  const cols = axis(pageWidth, viewportWidth);
  return axis(pageHeight, viewportHeight).flatMap((r) =>
    cols.map((c) => ({
      scrollX: c.scroll, scrollY: r.scroll, srcX: c.src, srcY: r.src,
      destX: c.dest, destY: r.dest, width: c.size, height: r.size,
    })));
}

export function selectionToPixels(start: Point, end: Point, viewport: { width: number; height: number }, devicePixelRatio: number): Rect | null {
  if (!Number.isFinite(devicePixelRatio) || devicePixelRatio <= 0) throw new RangeError("bad ratio");
  const px = (v: number, max: number) => Math.round(Math.min(max, Math.max(0, v)) * devicePixelRatio);
  const x1 = px(Math.min(start.x, end.x), viewport.width);
  const x2 = px(Math.max(start.x, end.x), viewport.width);
  const y1 = px(Math.min(start.y, end.y), viewport.height);
  const y2 = px(Math.max(start.y, end.y), viewport.height);
  return x2 > x1 && y2 > y1 ? { x: x1, y: y1, width: x2 - x1, height: y2 - y1 } : null;
}

export function arrowHead(from: Point, to: Point, size: number): [Point, Point] | null {
  if (!Number.isFinite(size) || size <= 0) throw new RangeError("bad size");
  const dx = from.x - to.x, dy = from.y - to.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) return null;
  const s = Math.min(size, len);
  const round = (n: number) => Math.round(n * 100) / 100 + 0;
  const wing = (a: number): Point => ({
    x: round(to.x + ((dx * Math.cos(a) - dy * Math.sin(a)) / len) * s),
    y: round(to.y + ((dx * Math.sin(a) + dy * Math.cos(a)) / len) * s),
  });
  return [wing(Math.PI / 6), wing(-Math.PI / 6)];
}

function segmentDistance(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l = dx * dx + dy * dy;
  const t = l === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

function hits(s: Shape, p: Point, tol: number): boolean {
  if (s.type === "line") return segmentDistance(p, s.from, s.to) <= tol;
  if (s.type === "path")
    return s.points.some((a, i) => segmentDistance(p, a, s.points[i + 1] ?? a) <= tol);
  const r = s.x + s.width, b = s.y + s.height;
  if (s.filled && p.x >= s.x && p.x <= r && p.y >= s.y && p.y <= b) return true;
  const c = [{ x: s.x, y: s.y }, { x: r, y: s.y }, { x: r, y: b }, { x: s.x, y: b }];
  return c.some((a, i) => segmentDistance(p, a, c[(i + 1) % 4]) <= tol);
}

export function hitTest(shapes: Shape[], point: Point, tolerance: number): string | null {
  for (let i = shapes.length - 1; i >= 0; i--) if (hits(shapes[i], point, tolerance)) return shapes[i].id;
  return null;
}

export function createHistory<T>(initial: T, limit = 100): History<T> {
  if (!Number.isInteger(limit) || limit < 0) throw new RangeError("bad limit");
  return { past: [], present: initial, future: [], limit };
}

export function commit<T>(h: History<T>, next: T): History<T> {
  if (next === h.present) return h;
  const past = [...h.past, h.present];
  return { past: past.slice(Math.max(0, past.length - h.limit)), present: next, future: [], limit: h.limit };
}

export function undo<T>(h: History<T>): History<T> {
  if (h.past.length === 0) return h;
  return { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future], limit: h.limit };
}

export function redo<T>(h: History<T>): History<T> {
  if (h.future.length === 0) return h;
  return { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1), limit: h.limit };
}

export function pixelate(data: Uint8ClampedArray, width: number, height: number, rect: Rect, blockSize: number): Uint8ClampedArray {
  if (data.length !== width * height * 4) throw new RangeError("bad data length");
  if (!Number.isInteger(blockSize) || blockSize < 1) throw new RangeError("bad block size");
  const out = new Uint8ClampedArray(data);
  const x1 = Math.max(0, rect.x), y1 = Math.max(0, rect.y);
  const x2 = Math.min(width, rect.x + rect.width), y2 = Math.min(height, rect.y + rect.height);
  for (let by = y1; by < y2; by += blockSize)
    for (let bx = x1; bx < x2; bx += blockSize) {
      const idx: number[] = [];
      for (let y = by; y < Math.min(by + blockSize, y2); y++)
        for (let x = bx; x < Math.min(bx + blockSize, x2); x++) idx.push((y * width + x) * 4);
      for (let c = 0; c < 4; c++) {
        const avg = Math.round(idx.reduce((sum, i) => sum + data[i + c], 0) / idx.length);
        for (const i of idx) out[i + c] = avg;
      }
    }
  return out;
}

export function buildFilename(template: string, info: FileInfo): string {
  let host = "";
  try { host = new URL(info.url).hostname.replace(/^www\./, ""); } catch {}
  const iso = info.date.toISOString();
  const values: Record<string, string> = {
    title: info.title, host, date: iso.slice(0, 10), time: iso.slice(11, 19).replaceAll(":", "-"),
  };
  const trim = (s: string) => s.replace(/^[ .-]+|[ .-]+$/g, "");
  const clean = trim(template
    .replace(/\{(title|host|date|time)\}/g, (_, k) => values[k])
    .replace(/\s+/g, " ")
    .replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, "-")
    .replace(/-{2,}/g, "-"));
  const base = trim(Array.from(clean).slice(0, 100).join("")) || "screenshot";
  return `${base}.${info.format === "jpeg" ? "jpg" : "png"}`;
}
