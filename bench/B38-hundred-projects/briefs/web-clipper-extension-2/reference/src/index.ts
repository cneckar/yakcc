export interface Highlight { start: number; end: number; note?: string }
export interface Passage { start: number; end: number; text: string; notes: string[] }

export function canonicalizeUrl(url: string): string {
  const u = new URL(url);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new TypeError("unsupported scheme");
  const query = u.search.slice(1).split("&").filter((s) => {
    const name = s.split("=")[0]!.toLowerCase();
    return s !== "" && !name.startsWith("utm_") && !["fbclid", "gclid", "mc_cid", "mc_eid"].includes(name);
  }).join("&");
  return `${u.protocol}//${u.host}${u.pathname}${query ? "?" + query : ""}`;
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

export function cleanTitle(title: string, siteName: string, url: string): string {
  let t = squash(title);
  const site = squash(siteName).toLowerCase();
  if (site) {
    for (const sep of [" | ", " - ", " – ", " — ", " · "]) {
      const suffix = sep + site;
      if (t.toLowerCase().endsWith(suffix)) {
        t = t.slice(0, -suffix.length);
        break;
      }
    }
  }
  if (!t) {
    try { t = new URL(url).hostname.replace(/^www\./, ""); } catch { t = ""; }
    t ||= "Untitled";
  }
  const chars = [...t];
  return chars.length > 100 ? chars.slice(0, 99).join("").trimEnd() + "…" : t;
}

export function normalizeTags(input: string): string[] {
  const tags = input.split(/[,\n]/)
    .map((p) => p.trim().replace(/^#+/, "").trim().toLowerCase().replace(/\s+/g, "-"))
    .filter(Boolean);
  return [...new Set(tags)].slice(0, 10);
}

export function renderTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{\s*([A-Za-z0-9_]+)\s*(?:\|([^{}]*))?\}\}/g, (_m, name: string, fallback?: string) =>
    (Object.hasOwn(values, name) && values[name]) || (fallback ?? ""));
}

export function splitNote(body: string, maxLength: number): string[] {
  if (!Number.isInteger(maxLength) || maxLength < 1) throw new RangeError("bad maxLength");
  const len = (s: string) => [...s].length;
  const parts: string[] = [];
  let current = "";
  const flush = () => { if (current) parts.push(current); current = ""; };
  for (const raw of body.replace(/\r\n/g, "\n").split(/\n(?:[^\S\n]*\n)+/)) {
    let p = raw.trim();
    if (!p) continue;
    if (len(p) <= maxLength) {
      const joined = current ? current + "\n\n" + p : p;
      if (len(joined) <= maxLength) current = joined;
      else { flush(); current = p; }
      continue;
    }
    flush();
    while (len(p) > maxLength) {
      const c = [...p];
      let i = maxLength;
      while (i > 0 && !/\s/.test(c[i]!)) i--;
      const cut = i > 0 ? i : maxLength;
      parts.push(c.slice(0, cut).join("").trimEnd());
      p = c.slice(cut).join("").trimStart();
    }
    current = p;
  }
  flush();
  return parts;
}

export function mergeHighlights(text: string, highlights: Highlight[]): Passage[] {
  const clamp = (n: number) => Math.min(Math.max(n, 0), text.length);
  const sorted = highlights
    .map((h) => ({ start: clamp(h.start), end: clamp(h.end), note: h.note?.trim() ?? "" }))
    .filter((h) => h.start < h.end)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const out: Passage[] = [];
  for (const h of sorted) {
    let last = out.at(-1);
    if (last && (h.start <= last.end || text.slice(last.end, h.start).trim() === "")) {
      last.end = Math.max(last.end, h.end);
    } else {
      last = { start: h.start, end: h.end, text: "", notes: [] };
      out.push(last);
    }
    if (h.note && !last.notes.includes(h.note)) last.notes.push(h.note);
  }
  for (const p of out) p.text = text.slice(p.start, p.end);
  return out;
}
