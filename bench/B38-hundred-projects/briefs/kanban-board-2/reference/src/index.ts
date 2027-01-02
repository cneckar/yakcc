export type QuickCard = { title: string; labels: string[]; assignees: string[]; priority: "low" | "medium" | "high" | null; due: string | null };
export type Rect = { id: string; top: number; height: number };
export type Card = { title: string; column: string };
export type BoardEvent =
  | { seq: number; type: "add"; id: string; title: string; column: string }
  | { seq: number; type: "move"; id: string; column: string }
  | { seq: number; type: "rename"; id: string; title: string }
  | { seq: number; type: "remove"; id: string };
export type SyncState = { seq: number; cards: Record<string, Card>; pending: BoardEvent[] };
export type Move = { actor: string; cardId: string; from: string; to: string; at: number };
export type Group = { actor: string; cardId: string; from: string; to: string; start: number; end: number; count: number };

function day(s: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const d = new Date(0);
  d.setUTCFullYear(+m[1], +m[2] - 1, +m[3]);
  return d.toISOString().slice(0, 10) === s ? d.getTime() / 86400000 : null;
}

export function parseQuickAdd(input: string): QuickCard {
  const words: string[] = [];
  const labels = new Set<string>();
  const assignees = new Set<string>();
  let priority: QuickCard["priority"] = null;
  let due: string | null = null;
  for (const t of input.split(/\s+/).filter(Boolean)) {
    let m: RegExpExecArray | null;
    if ((m = /^([#@])([A-Za-z0-9_-]+)$/.exec(t))) (m[1] === "#" ? labels : assignees).add(m[2].toLowerCase());
    else if ((m = /^!(low|medium|high)$/i.exec(t))) priority = m[1].toLowerCase() as QuickCard["priority"];
    else if ((m = /^due:(.+)$/i.exec(t)) && day(m[1]) !== null) due = m[1];
    else words.push(t);
  }
  if (!words.length) throw new Error("empty title");
  return { title: words.join(" "), labels: [...labels], assignees: [...assignees], priority, due };
}

export function dropTarget(cards: Rect[], pointerY: number, draggedId: string): { index: number; changed: boolean } {
  const index = cards.filter((c) => c.id !== draggedId && c.top + c.height / 2 < pointerY).length;
  return { index, changed: cards.findIndex((c) => c.id === draggedId) !== index };
}

export function applyEvents(state: SyncState, events: BoardEvent[]): SyncState {
  const queue = new Map<number, BoardEvent>();
  for (const e of [...state.pending, ...events]) if (e.seq > state.seq && !queue.has(e.seq)) queue.set(e.seq, e);
  const cards = new Map(Object.entries(state.cards));
  let seq = state.seq;
  for (let e = queue.get(seq + 1); e; e = queue.get(seq + 1)) {
    queue.delete(++seq);
    if (e.type === "add") cards.set(e.id, { title: e.title, column: e.column });
    else if (e.type === "remove") cards.delete(e.id);
    else {
      const c = cards.get(e.id);
      if (c) cards.set(e.id, e.type === "move" ? { ...c, column: e.column } : { ...c, title: e.title });
    }
  }
  return { seq, cards: Object.fromEntries(cards), pending: [...queue.values()].sort((a, b) => a.seq - b.seq) };
}

export function timeInColumns(history: { column: string; at: number }[], now: number): Record<string, number> {
  const h = history.filter((e) => e.at <= now).sort((a, b) => a.at - b.at);
  const out = new Map<string, number>();
  h.forEach((e, i) => out.set(e.column, (out.get(e.column) ?? 0) + (h[i + 1]?.at ?? now) - e.at));
  return Object.fromEntries(out);
}

export function dueStatus(due: string | null, today: string, done: boolean): "none" | "done" | "overdue" | "today" | "soon" | "later" {
  const t = day(today);
  const d = due === null ? null : day(due);
  if (t === null || (due !== null && d === null)) throw new RangeError("invalid date");
  if (d === null) return "none";
  if (done) return "done";
  const n = d - t;
  return n < 0 ? "overdue" : n === 0 ? "today" : n <= 3 ? "soon" : "later";
}

export function groupActivity(moves: Move[], windowMs: number): Group[] {
  const groups: Group[] = [];
  for (const { actor, cardId, from, to, at } of moves) {
    const g = groups.at(-1);
    if (g && g.actor === actor && g.cardId === cardId && at - g.end <= windowMs) {
      g.to = to;
      g.end = at;
      g.count++;
    } else groups.push({ actor, cardId, from, to, start: at, end: at, count: 1 });
  }
  return groups.filter((g) => g.from !== g.to);
}
