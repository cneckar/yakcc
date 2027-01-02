export type Position = { line: number; character: number };
export type TextEdit = { range: { start: Position; end: Position }; newText: string };
export type Diagnostic = { line: number; start: number; end: number; code: string; severity: "warning" | "info" };
export type Settings = { maxLineLength: number; todoWords: string[]; commentToken: string };

function lines(text: string): { start: number; text: string }[] {
  const out: { start: number; text: string }[] = [];
  const re = /\r?\n/g;
  let start = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    out.push({ start, text: text.slice(start, m.index) });
    start = re.lastIndex;
  }
  out.push({ start, text: text.slice(start) });
  return out;
}
const clamp = (n: number, max: number) => Math.max(0, Math.min(n, max));

export function positionAt(text: string, offset: number): Position {
  const o = clamp(offset, text.length);
  const all = lines(text);
  let line = 0;
  while (line + 1 < all.length && all[line + 1].start <= o) line++;
  return { line, character: Math.min(o - all[line].start, all[line].text.length) };
}

export function offsetAt(text: string, position: Position): number {
  const all = lines(text);
  if (position.line < 0) return 0;
  if (position.line >= all.length) return text.length;
  const l = all[position.line];
  return l.start + clamp(position.character, l.text.length);
}

export function applyEdits(text: string, edits: TextEdit[]): string {
  const resolved = edits.map((e) => ({ s: offsetAt(text, e.range.start), e: offsetAt(text, e.range.end), t: e.newText }));
  if (resolved.some((r) => r.s > r.e)) throw new RangeError("reversed range");
  resolved.sort((a, b) => a.s - b.s || a.e - b.e);
  let out = "";
  let at = 0;
  for (const r of resolved) {
    if (r.s < at) throw new RangeError("overlapping edits");
    out += text.slice(at, r.s) + r.t;
    at = r.e;
  }
  return out + text.slice(at);
}

export function toggleLineComment(input: string[], token: string): string[] {
  if (!token) throw new Error("empty token");
  const indent = (l: string) => /^[ \t]*/.exec(l)![0].length;
  const blank = (l: string) => indent(l) === l.length;
  const used = input.filter((l) => !blank(l));
  if (!used.length) return [...input];
  const un = used.every((l) => l.startsWith(token, indent(l)));
  const col = Math.min(...used.map(indent));
  return input.map((l) => {
    if (blank(l)) return l;
    if (!un) return l.slice(0, col) + token + " " + l.slice(col);
    const i = indent(l);
    let rest = l.slice(i + token.length);
    if (rest.startsWith(" ")) rest = rest.slice(1);
    return l.slice(0, i) + rest;
  });
}

export function getCompletions(lineText: string, character: number, candidates: string[]) {
  const end = clamp(character, lineText.length);
  const prefix = /[A-Za-z0-9_$]*$/.exec(lineText.slice(0, end))![0];
  const p = prefix.toLowerCase();
  const group = (c: string) => {
    if (c.startsWith(prefix)) return 1;
    const l = c.toLowerCase();
    if (l.startsWith(p)) return 2;
    if (l[0] !== p[0]) return 0;
    let i = 0;
    for (const ch of l) if (ch === p[i]) i++;
    return i === p.length ? 3 : 0;
  };
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const items = [...new Set(candidates)]
    .filter((c) => group(c) > 0)
    .sort((a, b) => group(a) - group(b) || cmp(a.toLowerCase(), b.toLowerCase()) || cmp(a, b));
  return { replaceStart: end - prefix.length, replaceEnd: end, items };
}

export function expandSnippet(snippet: string) {
  const re = /\\([$}\\])|\$(\d+)|\$\{(\d+)(?::((?:\\[$}\\]|\\(?![$}\\])|[^\\}])*))?\}/g;
  const parts: (string | number)[] = [];
  const defaults = new Map<number, string>();
  let last = 0;
  for (let m = re.exec(snippet); m; m = re.exec(snippet)) {
    parts.push(snippet.slice(last, m.index));
    last = re.lastIndex;
    if (m[1] !== undefined) parts.push(m[1]);
    else {
      const n = Number(m[2] ?? m[3]);
      parts.push(n);
      if (m[4] !== undefined && !defaults.has(n)) defaults.set(n, m[4].replace(/\\([$}\\])/g, "$1"));
    }
  }
  parts.push(snippet.slice(last));
  let text = "";
  const tabStops: { index: number; start: number; end: number }[] = [];
  for (const part of parts) {
    if (typeof part === "string") text += part;
    else {
      const start = text.length;
      text += defaults.get(part) ?? "";
      tabStops.push({ index: part, start, end: text.length });
    }
  }
  const rank = (n: number) => (n === 0 ? Number.MAX_VALUE : n);
  tabStops.sort((a, b) => rank(a.index) - rank(b.index) || a.start - b.start);
  return { text, tabStops };
}

const CODES = ["trailing-whitespace", "line-too-long", "todo"];

export function findDiagnostics(text: string, options: { maxLineLength: number; todoWords: string[] }): Diagnostic[] {
  const all = lines(text).map((l) => l.text);
  const off = all.map(() => new Set<string>());
  all.forEach((l, i) => {
    const m = /lint-disable-(next-)?line/.exec(l);
    if (!m) return;
    const target = off[i + (m[1] ? 1 : 0)];
    if (!target) return;
    const named = l.slice(m.index + m[0].length).split(/[ \t,]+/).filter((c) => CODES.includes(c));
    for (const c of named.length ? named : CODES) target.add(c);
  });
  const out: Diagnostic[] = [];
  all.forEach((l, line) => {
    const add = (start: number, end: number, code: string, severity: "warning" | "info") => {
      if (!off[line].has(code)) out.push({ line, start, end, code, severity });
    };
    const t = /(?<![ \t])[ \t]+$/.exec(l);
    if (t) add(t.index, l.length, CODES[0], "warning");
    const max = options.maxLineLength;
    if (max > 0 && l.length > max) add(max, l.length, CODES[1], "info");
    for (const m of l.matchAll(/[A-Za-z0-9_]+/g))
      if (options.todoWords.includes(m[0])) add(m.index, m.index + m[0].length, "todo", "info");
  });
  return out.sort((a, b) => a.line - b.line || a.start - b.start || (a.code < b.code ? -1 : 1));
}

export function resolveSettings(layers: unknown[]): { settings: Settings; warnings: string[] } {
  const settings: Settings = { maxLineLength: 100, todoWords: ["TODO", "FIXME"], commentToken: "//" };
  const warnings: string[] = [];
  layers.forEach((layer, i) => {
    if (layer === undefined || layer === null) return;
    if (typeof layer !== "object" || Array.isArray(layer)) {
      warnings.push(`${i}:*`);
      return;
    }
    for (const [key, v] of Object.entries(layer)) {
      const known = key === "maxLineLength" || key === "todoWords" || key === "commentToken";
      if (known && v === undefined) continue;
      if (key === "maxLineLength" && typeof v === "number" && Number.isInteger(v) && v >= 0) settings.maxLineLength = v;
      else if (key === "todoWords" && Array.isArray(v) && v.every((w) => typeof w === "string" && /^[A-Za-z0-9_]+$/.test(w)))
        settings.todoWords = [...new Set(v as string[])];
      else if (key === "commentToken" && typeof v === "string" && /^\S+$/.test(v)) settings.commentToken = v;
      else warnings.push(`${i}:${key}`);
    }
  });
  return { settings, warnings };
}
