export type Range = { start: number; end: number };
export type Size = { width: number; height: number };
type Signer = (message: string) => string;

const isInt = (n: number, min: number) => Number.isSafeInteger(n) && n >= min;

export function planChunks(totalSize: number, chunkSize: number) {
  if (!isInt(totalSize, 0) || !isInt(chunkSize, 1)) throw new RangeError("invalid size");
  const out: { index: number; start: number; end: number }[] = [];
  for (let start = 0; start < totalSize; start += chunkSize) {
    out.push({ index: out.length, start, end: Math.min(start + chunkSize, totalSize) - 1 });
  }
  return out;
}

export function parseContentRange(header: string) {
  const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(header);
  if (!m) return null;
  const [start, end, total] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (![start, end, total].every(Number.isSafeInteger) || start > end || end >= total) return null;
  return { start, end, total };
}

export function addRange(received: Range[], chunk: Range, total: number) {
  if (!isInt(total, 1) || !isInt(chunk.start, 0) || !isInt(chunk.end, chunk.start) || chunk.end >= total) {
    throw new RangeError("invalid chunk");
  }
  const merged: Range[] = [];
  for (const r of [...received, chunk].sort((a, b) => a.start - b.start)) {
    const last = merged[merged.length - 1];
    if (last && r.start <= last.end + 1) last.end = Math.max(last.end, r.end);
    else merged.push({ start: r.start, end: r.end });
  }
  const missing: Range[] = [];
  let next = 0;
  for (const r of merged) {
    if (r.start > next) missing.push({ start: next, end: r.start - 1 });
    next = r.end + 1;
  }
  if (next < total) missing.push({ start: next, end: total - 1 });
  return {
    received: merged,
    missing,
    nextOffset: missing.length ? missing[0].start : total,
    complete: missing.length === 0,
  };
}

export function detectFileType(bytes: Uint8Array): string | null {
  const at = (offset: number, sig: string) =>
    bytes.length >= offset + sig.length && [...sig].every((c, i) => bytes[offset + i] === c.charCodeAt(0));
  if (at(0, "\xFF\xD8\xFF")) return "image/jpeg";
  if (at(0, "\x89PNG\r\n\x1A\n")) return "image/png";
  if (at(0, "GIF87a") || at(0, "GIF89a")) return "image/gif";
  if (at(0, "RIFF") && at(8, "WEBP")) return "image/webp";
  if (at(0, "%PDF-")) return "application/pdf";
  return null;
}

export function sanitizeFilename(name: string): string {
  let s = name.split(/[\/\\]/).pop()!;
  s = s.replace(/[\x00-\x1F\x7F]/g, "").replace(/[<>:"|?*]/g, "_").replace(/^[ .]+|[ .]+$/g, "");
  if (!s) return "file";
  if (s.length <= 100) return s;
  const dot = s.lastIndexOf(".");
  const ext = dot > 0 && s.length - dot <= 10 ? s.slice(dot) : "";
  return s.slice(0, 100 - ext.length) + ext;
}

export function fitThumbnail(source: Size, box: Size, mode: "contain" | "cover") {
  const { width: w, height: h } = source;
  const { width: bw, height: bh } = box;
  if (![w, h, bw, bh].every((n) => isInt(n, 1))) throw new RangeError("invalid dimension");
  const round = (n: number) => Math.max(1, Math.round(n));
  const wider = w * bh > h * bw;
  if (mode === "contain") {
    let width = w;
    let height = h;
    if (w > bw || h > bh) {
      width = wider ? bw : round((w * bh) / h);
      height = wider ? round((h * bw) / w) : bh;
    }
    return { width, height, crop: { x: 0, y: 0, width: w, height: h } };
  }
  const cw = wider ? round((h * bw) / bh) : w;
  const ch = wider ? h : round((w * bh) / bw);
  const small = cw < bw || ch < bh;
  return {
    width: small ? cw : bw,
    height: small ? ch : bh,
    crop: { x: Math.floor((w - cw) / 2), y: Math.floor((h - ch) / 2), width: cw, height: ch },
  };
}

export function createSignedLink(
  file: { fileId: string; expiresAt: number; filename?: string },
  sign: Signer,
): string {
  if (file.fileId === "" || !isInt(file.expiresAt, 0)) throw new RangeError("invalid link input");
  let base = `/files/${encodeURIComponent(file.fileId)}?expires=${file.expiresAt}`;
  if (file.filename !== undefined) base += `&name=${encodeURIComponent(file.filename)}`;
  return `${base}&sig=${encodeURIComponent(sign(base))}`;
}

export function verifySignedLink(link: string, now: number, sign: Signer) {
  const malformed = { ok: false as const, reason: "malformed" as const };
  const m = /^(\/files\/([^\/?&]+)\?expires=(\d+)(?:&name=([^&]*))?)&sig=([^&]+)$/.exec(link);
  if (!m) return malformed;
  let fileId: string, filename: string | null, sig: string;
  try {
    fileId = decodeURIComponent(m[2]);
    filename = m[4] === undefined ? null : decodeURIComponent(m[4]);
    sig = decodeURIComponent(m[5]);
  } catch {
    return malformed;
  }
  if (sign(m[1]) !== sig) return { ok: false as const, reason: "bad_signature" as const };
  if (now >= Number(m[3])) return { ok: false as const, reason: "expired" as const };
  return { ok: true as const, fileId, filename };
}
