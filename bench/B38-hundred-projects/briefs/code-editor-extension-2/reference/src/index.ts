export type Position = { line: number; character: number };
export type Range = { start: number; end: number };
export type TextEdit = { start: number; end: number; newText: string };
export type Tabstop = { index: number; start: number; end: number };
export type Context = Record<string, string | number | boolean | undefined>;

function splitLines(text: string): { start: number; length: number }[] {
  const out: { start: number; length: number }[] = [];
  let start = 0;
  for (const m of text.matchAll(/\r\n|\r|\n/g)) {
    out.push({ start, length: m.index - start });
    start = m.index + m[0].length;
  }
  out.push({ start, length: text.length - start });
  return out;
}

export function positionAt(text: string, offset: number): Position {
  const o = Math.max(0, Math.min(offset, text.length));
  const all = splitLines(text);
  let line = 0;
  while (line + 1 < all.length && all[line + 1].start <= o) line++;
  return { line, character: Math.min(o - all[line].start, all[line].length) };
}

export function offsetAt(text: string, p: Position): number {
  if (p.line < 0) return 0;
  const l = splitLines(text)[p.line];
  if (!l) return text.length;
  return l.start + Math.max(0, Math.min(p.character, l.length));
}

export function applyEdits(text: string, edits: TextEdit[]): string {
  for (const e of edits) {
    if (!Number.isInteger(e.start) || !Number.isInteger(e.end) || e.start < 0 || e.end > text.length || e.start > e.end)
      throw new RangeError("invalid edit");
  }
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  let out = "";
  let at = 0;
  for (const e of sorted) {
    if (e.start < at) throw new Error("overlapping edits");
    out += text.slice(at, e.start) + e.newText;
    at = e.end;
  }
  return out + text.slice(at);
}

export function adjustRange(r: Range, e: TextEdit): Range | null {
  const d = e.newText.length - (e.end - e.start);
  if (e.end <= r.start) return { start: r.start + d, end: r.end + d };
  if (e.start >= r.end) return { start: r.start, end: r.end };
  if (e.start <= r.start && e.end >= r.end) return null;
  if (e.start >= r.start && e.end <= r.end) return { start: r.start, end: r.end + d };
  if (e.start < r.start) return { start: e.start + e.newText.length, end: r.end + d };
  return { start: r.start, end: e.start };
}

export function toggleLineComment(input: string[], marker: string): string[] {
  if (marker === "") throw new Error("empty marker");
  const indent = (s: string) => /^[ \t]*/.exec(s)![0].length;
  const blank = (s: string) => indent(s) === s.length;
  const used = input.filter((s) => !blank(s));
  if (used.length === 0) return [...input];
  const uncomment = used.every((s) => s.startsWith(marker, indent(s)));
  const column = Math.min(...used.map(indent));
  return input.map((s) => {
    if (blank(s)) return s;
    if (!uncomment) return s.slice(0, column) + marker + " " + s.slice(column);
    const i = indent(s);
    const rest = s.slice(i + marker.length);
    return s.slice(0, i) + (rest.startsWith(" ") ? rest.slice(1) : rest);
  });
}

export function expandSnippet(template: string): { text: string; tabstops: Tabstop[] } {
  const token = /\\([$}\\])|\$(\d+)|\$\{(\d+)\}|\$\{(\d+):((?:\\[$}\\]|\\(?![$}\\])|[^\\}])*)\}|([\s\S])/g;
  const parts: (string | number)[] = [];
  const defaults = new Map<number, string>();
  for (const m of template.matchAll(token)) {
    if (m[1] !== undefined) parts.push(m[1]);
    else if (m[6] !== undefined) parts.push(m[6]);
    else {
      const index = Number(m[2] ?? m[3] ?? m[4]);
      if (m[5] !== undefined && !defaults.has(index)) defaults.set(index, m[5].replace(/\\([$}\\])/g, "$1"));
      parts.push(index);
    }
  }
  let text = "";
  const tabstops: Tabstop[] = [];
  for (const p of parts) {
    if (typeof p === "string") text += p;
    else {
      const start = text.length;
      text += defaults.get(p) ?? "";
      tabstops.push({ index: p, start, end: text.length });
    }
  }
  const rank = (i: number) => (i === 0 ? Number.MAX_VALUE : i);
  tabstops.sort((a, b) => rank(a.index) - rank(b.index));
  return { text, tabstops };
}

export function evaluateWhen(expression: string, context: Context): boolean {
  if (/^[ \t]*$/.test(expression)) return true;
  const tokens: string[] = [];
  const re = /[ \t]*(&&|\|\||==|!=|!|\(|\)|'[^']*'|[A-Za-z0-9_.-]+|$)/y;
  while (re.lastIndex < expression.length) {
    const m = re.exec(expression);
    if (!m) throw new SyntaxError("bad token");
    if (m[1]) tokens.push(m[1]);
  }
  let i = 0;
  const fail = (): never => {
    throw new SyntaxError("bad condition");
  };
  function or(): boolean {
    let v = and();
    while (tokens[i] === "||") {
      i++;
      const r = and();
      v = v || r;
    }
    return v;
  }
  function and(): boolean {
    let v = unary(false);
    while (tokens[i] === "&&") {
      i++;
      const r = unary(false);
      v = v && r;
    }
    return v;
  }
  function unary(negated: boolean): boolean {
    const t = tokens[i++];
    if (t === "!") return !unary(true);
    if (t === "(") {
      const v = or();
      if (tokens[i++] !== ")") fail();
      return v;
    }
    if (t === undefined || !/^[A-Za-z_][A-Za-z0-9_.]*$/.test(t)) return fail();
    const value = context[t];
    const op = tokens[i];
    if (op !== "==" && op !== "!=") return Boolean(value);
    if (negated) fail();
    i++;
    let lit = tokens[i++] ?? fail();
    if (lit.startsWith("'")) lit = lit.slice(1, -1);
    else if (!/^[A-Za-z0-9_.-]+$/.test(lit)) fail();
    const equal = value !== undefined && String(value) === lit;
    return op === "==" ? equal : !equal;
  }
  const result = or();
  if (i !== tokens.length) fail();
  return result;
}
