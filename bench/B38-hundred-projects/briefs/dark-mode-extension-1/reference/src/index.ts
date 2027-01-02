export type Rgba = { r: number; g: number; b: number; a: number };
export type Role = "background" | "text" | "border";
export type Settings = { enabled: boolean; brightness: number; contrast: number };
export type SiteRule = { pattern: string; settings: Partial<Settings> };
export type UserStyle = { id: string; patterns: string[]; css: string; enabled: boolean };

const NAMED: Record<string, string> = {
  black: "#000000", white: "#ffffff", red: "#ff0000", green: "#008000",
  blue: "#0000ff", gray: "#808080", transparent: "#00000000",
};

export function parseColor(input: string): Rgba | null {
  let s = input.trim().toLowerCase();
  if (Object.hasOwn(NAMED, s)) s = NAMED[s];
  const hex = /^#([0-9a-f]+)$/.exec(s);
  if (hex) {
    let h = hex[1];
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join("");
    if (h.length !== 6 && h.length !== 8) return null;
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) / 255 : 1 };
  }
  const fn = /^(rgba?)\((.*)\)$/s.exec(s);
  if (!fn) return null;
  const parts = fn[2].split(",").map((p) => p.trim());
  if (parts.length !== (fn[1] === "rgb" ? 3 : 4)) return null;
  if (!parts.slice(0, 3).every((p) => /^\d+$/.test(p) && Number(p) <= 255)) return null;
  let a = 1;
  if (parts.length === 4) {
    if (!/^(\d+(\.\d+)?|\.\d+)$/.test(parts[3]) || Number(parts[3]) > 1) return null;
    a = Number(parts[3]);
  }
  return { r: Number(parts[0]), g: Number(parts[1]), b: Number(parts[2]), a };
}

export function transformColor(color: string, role: Role): string | null {
  const c = parseColor(color);
  if (!c) return null;
  const r = c.r / 255, g = c.g / 255, b = c.b / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  const l = (max + min) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d !== 0) h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  let nl = l;
  if (role === "background" && l > 0.5) nl = Math.max(1 - l, 0.08);
  if (role === "text" && l < 0.5) nl = Math.min(1 - l, 0.88);
  if (role === "border") nl = 1 - l;
  const a = s * Math.min(nl, 1 - nl);
  const ch = (n: number) => {
    const k = (n + h * 2) % 12;
    return Math.round((nl - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255);
  };
  const rgb = [ch(0), ch(8), ch(4)];
  const alpha = Math.round(c.a * 100) / 100;
  return alpha === 1
    ? "#" + rgb.map((v) => v.toString(16).padStart(2, "0")).join("")
    : `rgba(${rgb.join(", ")}, ${alpha})`;
}

function luminance(input: string): number {
  const c = parseColor(input);
  if (!c) throw new Error(`invalid color: ${input}`);
  const [r, g, b] = [c.r, c.g, c.b].map((v) => {
    const x = v / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const x = luminance(a), y = luminance(b);
  return Math.round(((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)) * 100) / 100;
}

const ROLES: Record<string, Role> = {
  color: "text", background: "background", "background-color": "background",
  "border-color": "border", "border-top-color": "border", "border-right-color": "border",
  "border-bottom-color": "border", "border-left-color": "border", "outline-color": "border",
};

export function rewriteDeclarations(css: string): string {
  const out: string[] = [];
  for (const piece of css.split(";")) {
    const i = piece.indexOf(":");
    if (i < 0) continue;
    const prop = piece.slice(0, i).trim().toLowerCase();
    let value = piece.slice(i + 1).trim();
    if (!prop || !value) continue;
    if (Object.hasOwn(ROLES, prop)) {
      const imp = /\s*!important$/i.exec(value);
      const next = transformColor(imp ? value.slice(0, imp.index) : value, ROLES[prop]);
      if (next) value = next + (imp ? " !important" : "");
    }
    out.push(`${prop}: ${value}`);
  }
  return out.join("; ");
}

function parsePattern(pattern: string) {
  const i = pattern.indexOf("/");
  let host = (i < 0 ? pattern : pattern.slice(0, i)).toLowerCase();
  const path = i < 0 ? "" : pattern.slice(i).replace(/\/$/, "");
  const kind = host === "*" ? 0 : host.startsWith("*.") ? 1 : 2;
  if (kind === 1) host = host.slice(2);
  return { host, path, kind };
}

export function matchesPattern(pattern: string, url: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  const { host, path, kind } = parsePattern(pattern);
  const h = u.hostname;
  if (kind === 1 && h !== host && !h.endsWith("." + host)) return false;
  if (kind === 2 && h !== host) return false;
  return path === "" || u.pathname === path || u.pathname.startsWith(path + "/");
}

function specificity(pattern: string): number[] {
  const { host, path, kind } = parsePattern(pattern);
  return [kind, kind === 0 ? 0 : host.split(".").length, path.split("/").filter(Boolean).length];
}

export function resolveSettings(url: string, defaults: Settings, rules: SiteRule[]): Settings {
  const sorted = rules.filter((r) => matchesPattern(r.pattern, url)).sort((x, y) => {
    const a = specificity(x.pattern), b = specificity(y.pattern);
    return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  });
  const res = sorted.reduce<Settings>((acc, r) => ({ ...acc, ...r.settings }), { ...defaults });
  const clamp = (v: number) => Math.min(150, Math.max(50, v));
  return { ...res, brightness: clamp(res.brightness), contrast: clamp(res.contrast) };
}

export function buildStylesheet(url: string, styles: UserStyle[]): string {
  return styles
    .filter((s) => s.enabled && s.css.trim() && s.patterns.some((p) => matchesPattern(p, url)))
    .map((s) => `/* ${s.id} */\n${s.css.trim()}`)
    .join("\n\n");
}

export function isScheduleActive(now: string, start: string, end: string): boolean {
  for (const t of [now, start, end]) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) throw new RangeError(`invalid time: ${t}`);
  }
  if (start === end) return true;
  return start < end ? now >= start && now < end : now >= start || now < end;
}
