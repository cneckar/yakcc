export interface CaptureInfo { title: string; url: string; timestamp: number; sequence: number }

export function buildFilename(template: string, info: CaptureInfo, format: "png" | "jpeg" | "pdf", existing: string[]): string {
  let host = "";
  try { host = new URL(info.url).hostname.replace(/^www\./, ""); } catch {}
  const iso = new Date(info.timestamp).toISOString();
  const values: Record<string, string> = {
    title: info.title, host: host || "page", date: iso.slice(0, 10),
    time: iso.slice(11, 19).replace(/:/g, "-"), seq: String(info.sequence).padStart(3, "0"),
  };
  const trimEnd = (s: string) => s.replace(/[ .]+$/, "");
  let name = template.replace(/\{(title|host|date|time|seq)\}/g, (_, k: string) => values[k]!)
    .replace(/\s+/g, " ").replace(/[\\/:*?"<>|\x00-\x1f]/g, "-").replace(/-{2,}/g, "-")
    .replace(/^[ .]+/, "");
  name = trimEnd(Array.from(trimEnd(name)).slice(0, 80).join("")) || "screenshot";
  const ext = format === "jpeg" ? ".jpg" : "." + format;
  const taken = new Set(existing.map((e) => e.toLowerCase()));
  let out = name + ext;
  for (let n = 2; taken.has(out.toLowerCase()); n++) out = `${name} (${n})${ext}`;
  return out;
}

export function normalizeShortcut(input: string, platform: "mac" | "other"): string {
  const mods = new Map([["ctrl", "Ctrl"], ["control", "Ctrl"], ["alt", "Alt"], ["option", "Alt"], ["shift", "Shift"],
    ["meta", "Meta"], ["cmd", "Meta"], ["command", "Meta"], ["mod", platform === "mac" ? "Meta" : "Ctrl"]]);
  const named = new Map([["space", "Space"], ["enter", "Enter"], ["escape", "Escape"], ["esc", "Escape"],
    ["delete", "Delete"], ["del", "Delete"], ["up", "Up"], ["down", "Down"], ["left", "Left"], ["right", "Right"]]);
  const parts = input.split("+").map((p) => p.trim().toLowerCase());
  const found = new Set<string>();
  let key: string | undefined;
  for (const p of parts) {
    if (key !== undefined) throw new Error("key must be last and unique");
    const m = mods.get(p);
    if (m) {
      if (found.has(m)) throw new Error("duplicate modifier");
      found.add(m);
    } else if (/^([a-z0-9]|f([1-9]|1[0-2]))$/.test(p)) key = p.toUpperCase();
    else if (named.has(p)) key = named.get(p);
    else throw new Error("unknown part");
  }
  if (key === undefined) throw new Error("no key");
  if (!/^F\d+$/.test(key) && !["Ctrl", "Alt", "Meta"].some((m) => found.has(m))) throw new Error("modifier required");
  return [...["Ctrl", "Alt", "Shift", "Meta"].filter((m) => found.has(m)), key].join("+");
}

const positive = (n: number) => {
  if (!Number.isInteger(n) || n < 1) throw new RangeError("positive integer required");
};

export function fitExportSize(size: { width: number; height: number }, limits: { maxSide?: number; maxArea?: number }) {
  const { width, height } = size;
  const { maxSide, maxArea } = limits;
  positive(width);
  positive(height);
  let scale = 1;
  if (maxSide !== undefined) { positive(maxSide); scale = Math.min(scale, maxSide / Math.max(width, height)); }
  if (maxArea !== undefined) { positive(maxArea); scale = Math.min(scale, Math.sqrt(maxArea / (width * height))); }
  const side = (n: number) => Math.max(1, Math.floor(n * scale + 1e-6));
  return { width: side(width), height: side(height), scale };
}

export function labelTextColor(background: string): "#000000" | "#ffffff" {
  if (!/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(background)) throw new TypeError("bad color");
  let hex = background.slice(1);
  if (hex.length === 3) hex = hex.replace(/./g, "$&$&");
  const [r, g, b, a = 255] = hex.match(/../g)!.map((h) => parseInt(h, 16));
  const lin = (c: number) => {
    const s = Math.round(c * (a / 255) + 255 * (1 - a / 255)) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const l = 0.2126 * lin(r!) + 0.7152 * lin(g!) + 0.0722 * lin(b!);
  return (l + 0.05) / 0.05 >= 1.05 / (l + 0.05) ? "#000000" : "#ffffff";
}

export function wrapLabel(text: string, maxChars: number, maxLines?: number): string[] {
  positive(maxChars);
  if (maxLines !== undefined) positive(maxLines);
  const lines: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    let line: string[] = [];
    for (const word of para.split(/[ \t]+/).filter(Boolean)) {
      let chars = Array.from(word);
      if (line.length && line.length + 1 + chars.length <= maxChars) { line.push(" ", ...chars); continue; }
      if (line.length) lines.push(line.join(""));
      while (chars.length > maxChars) { lines.push(chars.slice(0, maxChars).join("")); chars = chars.slice(maxChars); }
      line = chars;
    }
    lines.push(line.join(""));
  }
  if (maxLines === undefined || lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  const last = Array.from(kept[maxLines - 1]!);
  const base = last.length < maxChars ? last.join("") : last.slice(0, maxChars - 1).join("").replace(/ +$/, "");
  kept[maxLines - 1] = base + "…";
  return kept;
}

export interface StepMarker { id: string; createdAt: number; style: "number" | "letter"; restart?: boolean }
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function numberSteps(markers: StepMarker[]): { id: string; label: string }[] {
  let n = 0;
  return [...markers].sort((a, b) => a.createdAt - b.createdAt || cmp(a.id, b.id)).map((m) => {
    n = m.restart ? 1 : n + 1;
    let label = String(n);
    if (m.style === "letter") {
      label = "";
      for (let v = n; v > 0; v = Math.floor((v - 1) / 26)) label = String.fromCharCode(65 + ((v - 1) % 26)) + label;
    }
    return { id: m.id, label };
  });
}

export interface StoredCapture { id: string; bytes: number; capturedAt: number; pinned: boolean }

export function pruneLibrary(captures: StoredCapture[], limits: { maxCount?: number; maxBytes?: number; maxAgeMs?: number }, now: number) {
  const { maxCount = Infinity, maxBytes = Infinity, maxAgeMs = Infinity } = limits;
  const sorted = [...captures].sort((a, b) => a.capturedAt - b.capturedAt || cmp(a.id, b.id));
  const gone = new Set(sorted.filter((c) => !c.pinned && now - c.capturedAt > maxAgeMs));
  let count = sorted.length - gone.size;
  let bytes = sorted.reduce((s, c) => s + (gone.has(c) ? 0 : c.bytes), 0);
  for (const c of sorted) {
    if (count <= maxCount && bytes <= maxBytes) break;
    if (c.pinned || gone.has(c)) continue;
    gone.add(c);
    count--;
    bytes -= c.bytes;
  }
  return {
    keep: sorted.filter((c) => !gone.has(c)).reverse().map((c) => c.id),
    remove: sorted.filter((c) => gone.has(c)).map((c) => c.id),
  };
}
