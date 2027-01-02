export type Mark = "bold" | "italic" | "underline" | "code";
export interface Span { start: number; end: number; mark: Mark }
export interface Block { type: "paragraph" | "heading" | "bullet" | "numbered"; level?: 1 | 2 | 3; text: string; spans: Span[] }
export interface Edit { author: string; time: number; inserted: number; deleted: number }
export interface Group { author: string; start: number; end: number; inserted: number; deleted: number; edits: number }
export interface Session { id: string; name: string; lastSeen: number; cursor: number | null }
export interface Peer { id: string; name: string; initials: string; colorIndex: number; cursor: number | null; idle: boolean }

const ORDER: Mark[] = ["bold", "italic", "underline", "code"];

function normalize(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const mark of ORDER) {
    let last: Span | undefined;
    for (const s of spans.filter((s) => s.mark === mark && s.end > s.start).sort((a, b) => a.start - b.start)) {
      if (last && s.start <= last.end) last.end = Math.max(last.end, s.end);
      else out.push((last = { start: s.start, end: s.end, mark }));
    }
  }
  return out.sort((a, b) => a.start - b.start || ORDER.indexOf(a.mark) - ORDER.indexOf(b.mark));
}

const clip = (spans: Span[], from: number, to: number): Span[] =>
  spans.map((s) => ({ start: Math.max(s.start, from), end: Math.min(s.end, to), mark: s.mark })).filter((s) => s.end > s.start);

export function toggleMark(spans: Span[], start: number, end: number, mark: Mark): Span[] {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start) throw new RangeError("bad range");
  const all = normalize(spans);
  if (start === end) return all;
  if (!all.some((s) => s.mark === mark && s.start <= start && s.end >= end)) return normalize([...all, { start, end, mark }]);
  return normalize(all.flatMap((s) => (s.mark === mark ? [...clip([s], 0, start), ...clip([s], end, Infinity)] : [s])));
}

export function toRuns(text: string, spans: Span[]): { text: string; marks: Mark[] }[] {
  const runs: { text: string; marks: Mark[] }[] = [];
  for (let i = 0; i < text.length; i++) {
    const marks = ORDER.filter((m) => spans.some((s) => s.mark === m && s.start <= i && i < s.end));
    const last = runs[runs.length - 1];
    if (last && last.marks.join() === marks.join()) last.text += text[i];
    else runs.push({ text: text[i]!, marks });
  }
  return runs;
}

function make(type: Block["type"], level: Block["level"], text: string, spans: Span[]): Block {
  return { type, ...(type === "heading" ? { level } : {}), text, spans: normalize(spans) };
}

function checkIndex(blocks: Block[], index: number): Block {
  if (!Number.isInteger(index) || index < 0 || index >= blocks.length) throw new RangeError("bad index");
  return blocks[index]!;
}

export function splitBlock(blocks: Block[], index: number, offset: number): Block[] {
  const b = checkIndex(blocks, index);
  const len = b.text.length;
  if (!Number.isInteger(offset) || offset < 0 || offset > len) throw new RangeError("bad offset");
  const head = clip(b.spans, 0, offset);
  const tail = clip(b.spans, offset, len).map((s) => ({ ...s, start: s.start - offset, end: s.end - offset }));
  let parts: Block[];
  if ((b.type === "bullet" || b.type === "numbered") && len === 0) parts = [make("paragraph", undefined, "", [])];
  else {
    let first = b.type;
    let second = b.type;
    if (b.type === "heading" && offset === len) second = "paragraph";
    else if (b.type === "heading" && offset === 0) first = "paragraph";
    parts = [make(first, b.level, b.text.slice(0, offset), head), make(second, b.level, b.text.slice(offset), tail)];
  }
  return [...blocks.slice(0, index), ...parts, ...blocks.slice(index + 1)];
}

export function mergeBackward(blocks: Block[], index: number): { blocks: Block[]; cursor: { index: number; offset: number } } {
  const b = checkIndex(blocks, index);
  const out = [...blocks];
  if (b.type !== "paragraph") {
    out[index] = { type: "paragraph", text: b.text, spans: b.spans.map((s) => ({ ...s })) };
    return { blocks: out, cursor: { index, offset: 0 } };
  }
  if (index === 0) return { blocks: out, cursor: { index: 0, offset: 0 } };
  const p = blocks[index - 1]!;
  const n = p.text.length;
  const moved = b.spans.map((s) => ({ ...s, start: s.start + n, end: s.end + n }));
  out.splice(index - 1, 2, make(p.type, p.level, p.text + b.text, [...p.spans, ...moved]));
  return { blocks: out, cursor: { index: index - 1, offset: n } };
}

export function buildOutline(blocks: Block[]) {
  const result: { blockIndex: number; level: 1 | 2 | 3; number: string; title: string; slug: string }[] = [];
  const stack: { level: number; number: string; children: number }[] = [{ level: 0, number: "", children: 0 }];
  const used = new Set<string>();
  blocks.forEach((b, blockIndex) => {
    if (b.type !== "heading") return;
    const title = b.text.trim().replace(/\s+/g, " ");
    if (!title) return;
    const level = b.level!;
    while (stack[stack.length - 1]!.level >= level) stack.pop();
    const parent = stack[stack.length - 1]!;
    parent.children++;
    const number = parent.number ? `${parent.number}.${parent.children}` : String(parent.children);
    stack.push({ level, number, children: 0 });
    const base = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "section";
    let slug = base;
    for (let n = 2; used.has(slug); n++) slug = `${base}-${n}`;
    used.add(slug);
    result.push({ blockIndex, level, number, title, slug });
  });
  return result;
}

export function groupHistory(edits: Edit[], gapMs: number): Group[] {
  if (gapMs < 0) throw new RangeError("bad gap");
  const groups: Group[] = [];
  for (const e of edits.filter((e) => e.inserted !== 0 || e.deleted !== 0).sort((a, b) => a.time - b.time)) {
    const g = groups[groups.length - 1];
    if (g && g.author === e.author && e.time - g.end <= gapMs) {
      g.end = e.time;
      g.inserted += e.inserted;
      g.deleted += e.deleted;
      g.edits++;
    } else groups.push({ author: e.author, start: e.time, end: e.time, inserted: e.inserted, deleted: e.deleted, edits: 1 });
  }
  return groups.reverse();
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function listPresence(sessions: Session[], selfId: string, now: number, timeoutMs: number): Peer[] {
  const latest = new Map<string, Session>();
  for (const s of sessions) {
    const prev = latest.get(s.id);
    if (!prev || s.lastSeen >= prev.lastSeen) latest.set(s.id, s);
  }
  return [...latest.values()]
    .filter((s) => s.id !== selfId && now - s.lastSeen <= timeoutMs)
    .map((s) => {
      const words = s.name.trim().split(/\s+/).filter(Boolean);
      const initials = words.length === 0 ? "?" : (words[0]![0]! + (words.length > 1 ? words[words.length - 1]![0]! : "")).toUpperCase();
      const colorIndex = s.id.split("").reduce((n, c) => n + c.charCodeAt(0), 0) % 8;
      return { id: s.id, name: s.name, initials, colorIndex, cursor: s.cursor, idle: now - s.lastSeen > timeoutMs / 2 };
    })
    .sort((a, b) => cmp(a.name.toLowerCase(), b.name.toLowerCase()) || cmp(a.id, b.id));
}
