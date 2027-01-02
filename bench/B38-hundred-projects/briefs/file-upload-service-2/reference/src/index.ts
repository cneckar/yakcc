export function sanitizeFilename(name: string): string {
  let s = name.split(/[/\\]/).pop()!;
  s = s.replace(/[\x00-\x1f\x7f]/g, "").replace(/[<>:"|?*]/g, "_").replace(/ +/g, " ");
  s = s.replace(/^[ .]+|[ .]+$/g, "") || "file";
  const chars = [...s];
  if (chars.length <= 100) return s;
  const dot = chars.lastIndexOf(".");
  const ext = dot > 0 && chars.length - dot <= 10 ? chars.slice(dot).join("") : "";
  return chars.slice(0, 100 - [...ext].length).join("").replace(/[ .]+$/, "") + ext;
}

export function dedupeFilename(name: string, existing: readonly string[]): string {
  const taken = new Set(existing.map((n) => n.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  const dot = name.lastIndexOf(".");
  let stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  let k = 1;
  const m = /^(.*) \(([1-9]\d*)\)$/s.exec(stem);
  if (m) {
    stem = m[1]!;
    k = Number(m[2]) + 1;
  }
  for (;; k++) {
    const candidate = `${stem} (${k})${ext}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

export function detectType(bytes: Uint8Array): string | null {
  const at = (offset: number, sig: string) =>
    bytes.length >= offset + sig.length && [...sig].every((c, i) => bytes[offset + i] === c.charCodeAt(0));
  if (at(0, "\x89PNG\r\n\x1a\n")) return "image/png";
  if (at(0, "\xff\xd8\xff")) return "image/jpeg";
  if (at(0, "GIF87a") || at(0, "GIF89a")) return "image/gif";
  if (at(0, "RIFF") && at(8, "WEBP")) return "image/webp";
  if (at(0, "%PDF-")) return "application/pdf";
  if (at(0, "PK\x03\x04")) return "application/zip";
  if (at(4, "ftyp") && bytes.length >= 12) {
    if (at(8, "avif")) return "image/avif";
    return at(8, "qt  ") ? "video/quicktime" : "video/mp4";
  }
  return null;
}

export type RangeResult = { status: 200 } | { status: 206; start: number; end: number } | { status: 416 };

export function parseRange(header: string | null, size: number): RangeResult {
  const m = header === null ? null : /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!m || (!m[1] && !m[2])) return { status: 200 };
  if (!m[1]) {
    const n = Number(m[2]);
    if (n === 0 || size === 0) return { status: 416 };
    return { status: 206, start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(m[1]);
  const last = m[2] ? Number(m[2]) : Infinity;
  if (last < start) return { status: 200 };
  if (start >= size) return { status: 416 };
  return { status: 206, start, end: Math.min(last, size - 1) };
}

export function contentDisposition(filename: string, type: "inline" | "attachment"): string {
  const fallback = filename.replace(/[^\x20-\x7e]|["\\]/gu, "_");
  const base = `${type}; filename="${fallback}"`;
  if (fallback === filename) return base;
  let enc = "";
  for (const b of new TextEncoder().encode(filename)) {
    const c = String.fromCharCode(b);
    enc += /[A-Za-z0-9!#$&+\-.^_`|~]/.test(c) ? c : "%" + b.toString(16).toUpperCase().padStart(2, "0");
  }
  return `${base}; filename*=UTF-8''${enc}`;
}

export function planThumbnail(
  source: { width: number; height: number; orientation: number },
  box: { width: number; height: number },
) {
  const o = source.orientation;
  const dims = [source.width, source.height, box.width, box.height];
  if (!dims.every((d) => Number.isInteger(d) && d > 0) || !Number.isInteger(o) || o < 1 || o > 8) {
    throw new RangeError("invalid thumbnail input");
  }
  const rotate = ([0, 0, 180, 180, 270, 90, 90, 270] as const)[o - 1]!;
  const flip = [2, 4, 5, 7].includes(o);
  const W = o >= 5 ? source.height : source.width;
  const H = o >= 5 ? source.width : source.height;
  const wider = W * box.height > H * box.width;
  const width = wider ? Math.max(1, Math.round((H * box.width) / box.height)) : W;
  const height = wider ? H : Math.max(1, Math.round((W * box.height) / box.width));
  const crop = { x: Math.floor((W - width) / 2), y: Math.floor((H - height) / 2), width, height };
  const fits = width >= box.width && height >= box.height;
  const output = fits ? { width: box.width, height: box.height } : { width, height };
  return { rotate, flip, crop, output };
}
