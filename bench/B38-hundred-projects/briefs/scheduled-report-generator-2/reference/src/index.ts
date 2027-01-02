export function paginate(groups: { title: string; rows: string[] }[], linesPerPage: number): string[][] {
  if (!Number.isInteger(linesPerPage) || linesPerPage < 2) throw new RangeError("linesPerPage");
  const pages: string[][] = [];
  let page: string[] = [];
  for (const { title, rows } of groups) {
    if (rows.length === 0) continue;
    const gap = page.length ? 1 : 0;
    if (page.length + gap + 2 > linesPerPage) { pages.push(page); page = []; }
    if (page.length) page.push("");
    page.push(title);
    for (const row of rows) {
      if (page.length >= linesPerPage) { pages.push(page); page = [`${title} (cont.)`]; }
      page.push(row);
    }
  }
  if (page.length) pages.push(page);
  return pages;
}

export function toCsv(headers: string[], rows: (string | number | boolean | null)[][]): string {
  if (headers.length === 0 || rows.some(r => r.length !== headers.length)) throw new RangeError("shape");
  const field = (v: string | number | boolean | null): string => {
    let s: string;
    if (v === null) s = "";
    else if (typeof v === "number") s = Number.isFinite(v) ? String(v) : "";
    else if (typeof v === "boolean") s = v ? "TRUE" : "FALSE";
    else s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
    return /[,"\r\n]|^ | $/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers, ...rows].map(r => r.map(field).join(",") + "\r\n").join("");
}

export function sheetNames(names: string[]): string[] {
  const trim = (s: string) => s.replace(/^[\s']+|[\s']+$/g, "");
  const used = new Set<string>();
  return names.map(raw => {
    let base = trim(raw.replace(/[[\]:*?/\\]/g, "_"));
    base = trim(base.slice(0, 31)) || "Sheet";
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) {
      const suffix = ` (${n})`;
      name = trim(base.slice(0, 31 - suffix.length)) + suffix;
    }
    used.add(name.toLowerCase());
    return name;
  });
}

export function resolveRecipients(input: { to: string[]; cc?: string[]; bcc?: string[] }) {
  const out = { to: [] as string[], cc: [] as string[], bcc: [] as string[], invalid: [] as string[] };
  const seen = new Set<string>();
  for (const key of ["to", "cc", "bcc"] as const) {
    for (const part of (input[key] ?? []).flatMap(e => e.split(/[,;]/))) {
      const piece = part.trim();
      if (!piece) continue;
      const m = /^[^<]*<(.*)>$/.exec(piece);
      const addr = m ? m[1].trim() : piece;
      if (!/^[^\s@<>]+@[^\s@<>.]+(\.[^\s@<>.]+)+$/.test(addr)) { out.invalid.push(piece); continue; }
      const lower = addr.toLowerCase();
      if (!seen.has(lower)) { seen.add(lower); out[key].push(lower); }
    }
  }
  if (out.to.length === 0) throw new Error("no recipients");
  return out;
}

export function renderTemplate(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{\{|\}\}|\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, name?: string) => {
    if (name === undefined) return match[0];
    if (!Object.hasOwn(values, name)) throw new Error(`unknown placeholder: ${name}`);
    return String(values[name]);
  });
}

export function batchAttachments(files: { name: string; size: number }[], maxBytes: number) {
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) throw new RangeError("maxBytes");
  if (files.some(f => !Number.isInteger(f.size) || f.size < 0)) throw new RangeError("size");
  const batches: string[][] = [];
  const oversized: string[] = [];
  let total = 0;
  for (const f of files) {
    const size = 4 * Math.ceil(f.size / 3);
    if (size > maxBytes) { oversized.push(f.name); continue; }
    if (!batches.length || total + size > maxBytes) { batches.push([]); total = 0; }
    batches[batches.length - 1].push(f.name);
    total += size;
  }
  return { batches, oversized };
}

export function nextRetryAt(attempts: number, replyCode: number | null, nowMs: number,
  policy: { baseMs: number; maxMs: number; maxAttempts: number }): number | null {
  if (!Number.isInteger(attempts) || attempts < 1) throw new RangeError("attempts");
  if (replyCode !== null && (replyCode < 400 || replyCode > 499)) return null;
  if (attempts >= policy.maxAttempts) return null;
  return nowMs + Math.min(policy.maxMs, policy.baseMs * 2 ** (attempts - 1));
}
