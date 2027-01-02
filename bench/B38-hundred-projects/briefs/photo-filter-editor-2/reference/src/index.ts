type Size = { width: number; height: number };
type Point = { x: number; y: number };
const posInt = (n: number) => { if (!Number.isInteger(n) || n < 1) throw new RangeError("not a positive integer"); };
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function cropFromDrag(anchor: Point, pointer: Point, image: Size, ratio: { w: number; h: number } | null) {
  posInt(image.width); posInt(image.height);
  if (ratio) { posInt(ratio.w); posInt(ratio.h); }
  const fix = (p: Point) => ({ x: Math.round(clamp(p.x, 0, image.width)), y: Math.round(clamp(p.y, 0, image.height)) });
  const a = fix(anchor), b = fix(pointer);
  let width = Math.abs(b.x - a.x), height = Math.abs(b.y - a.y);
  if (ratio) {
    if (width * ratio.h > height * ratio.w) width = Math.floor((height * ratio.w) / ratio.h);
    else height = Math.floor((width * ratio.h) / ratio.w);
  }
  if (width < 1 || height < 1) return null;
  return { x: b.x < a.x ? a.x - width : a.x, y: b.y < a.y ? a.y - height : a.y, width, height };
}

export function combineOrientation(ops: string[]) {
  let r = 0, flipped = false;
  for (const op of ops) {
    if (op === "rotateCW") r += 90;
    else if (op === "rotateCCW") r += 270;
    else if (op === "flipH") { r = 360 - r; flipped = !flipped; }
    else if (op === "flipV") { r = 540 - r; flipped = !flipped; }
    else throw new RangeError("unknown op");
    r %= 360;
  }
  return { rotation: r as 0 | 90 | 180 | 270, flipped };
}

export function exportSize(source: Size, limits: { maxWidth?: number; maxHeight?: number; allowUpscale?: boolean }): Size {
  const { width: w, height: h } = source;
  const { maxWidth: mw, maxHeight: mh, allowUpscale } = limits;
  posInt(w); posInt(h);
  if (mw !== undefined) posInt(mw);
  if (mh !== undefined) posInt(mh);
  const fits = (mw === undefined || w <= mw) && (mh === undefined || h <= mh);
  if ((mw === undefined && mh === undefined) || (!allowUpscale && fits)) return { width: w, height: h };
  if (mh === undefined || (mw !== undefined && mw * h <= mh * w))
    return { width: mw!, height: Math.max(1, Math.round((h * mw!) / w)) };
  return { width: Math.max(1, Math.round((w * mh) / h)), height: mh };
}

export function exportFileName(originalName: string, format: string, existing: string[]): string {
  const ext = format === "jpeg" ? "jpg" : format === "png" || format === "webp" ? format : null;
  if (!ext) throw new RangeError("bad format");
  const trim = (s: string) => s.replace(/^[ .]+|[ .]+$/g, "");
  let s = originalName.split(/[/\\]/).pop()!;
  const dot = s.lastIndexOf(".");
  if (dot > 0) s = s.slice(0, dot);
  s = trim(s.replace(/[<>:"|?*\u0000-\u001f]+/g, "_"));
  s = trim(s.replace(/-edited( \(\d+\))?$/i, "")) || "image";
  const taken = new Set(existing.map((n) => n.toLowerCase()));
  let name = `${s}-edited.${ext}`;
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${s}-edited (${n}).${ext}`;
  return name;
}

type Snap = Record<string, number>;
type History = { present: Snap; past: Snap[]; future: Snap[]; limit: number; mergeKey: string | null };

export function createHistory(limit: number): History {
  posInt(limit);
  return { present: {}, past: [], future: [], limit, mergeKey: null };
}
export function setValue(h: History, key: string, value: number): History {
  if ((Object.hasOwn(h.present, key) ? h.present[key] : 0) === value) return h;
  const past = h.mergeKey === key ? h.past : [...h.past, h.present].slice(-h.limit);
  return { ...h, present: { ...h.present, [key]: value }, past, future: [], mergeKey: key };
}
export function commit(h: History): History {
  return { ...h, mergeKey: null };
}
export function undo(h: History): History {
  if (!h.past.length) return h;
  return { ...h, present: h.past[h.past.length - 1], past: h.past.slice(0, -1), future: [h.present, ...h.future], mergeKey: null };
}
export function redo(h: History): History {
  if (!h.future.length) return h;
  return { ...h, present: h.future[0], past: [...h.past, h.present], future: h.future.slice(1), mergeKey: null };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const RANGES = { brightness: [-100, 100], contrast: [-100, 100], saturation: [-100, 100], blur: [0, 50], sepia: [0, 100] };

export function parsePreset(text: string) {
  const data: unknown = JSON.parse(text);
  if (!isObject(data) || !isObject(data.adjustments)) throw new TypeError("bad preset");
  const name = (typeof data.name === "string" && data.name.trim()) || "Untitled";
  const adjustments = { brightness: 0, contrast: 0, saturation: 0, blur: 0, sepia: 0 };
  const ignored: string[] = [];
  for (const [key, v] of Object.entries(data.adjustments)) {
    if (Object.hasOwn(RANGES, key) && typeof v === "number" && Number.isFinite(v)) {
      const k = key as keyof typeof RANGES;
      adjustments[k] = clamp(Math.round(v), RANGES[k][0], RANGES[k][1]) + 0;
    } else ignored.push(key);
  }
  return { name, adjustments, ignored: ignored.sort() };
}

export function autoLevels(values: number[], clipPercent: number) {
  if (!values.length || values.some((v) => !Number.isInteger(v) || v < 0 || v > 255)) throw new RangeError("bad values");
  if (!Number.isInteger(clipPercent) || clipPercent < 0 || clipPercent > 49) throw new RangeError("bad clip");
  const sorted = [...values].sort((a, b) => a - b);
  const k = Math.floor((values.length * clipPercent) / 100);
  let black = sorted[k], white = sorted[sorted.length - 1 - k];
  if (white === black) { black = 0; white = 255; }
  // "+ 0" turns -0 into 0
  const table = Array.from({ length: 256 }, (_, i) => clamp(Math.round(((i - black) * 255) / (white - black)), 0, 255) + 0);
  return { black, white, table };
}
