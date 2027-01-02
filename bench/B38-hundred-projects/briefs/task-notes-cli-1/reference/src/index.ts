export type Kind = "task" | "note";
export type Priority = "high" | "medium" | "low";
export interface Item {
  id: number;
  kind: Kind;
  title: string;
  tags: string[];
  priority: Priority | null;
  due: string | null;
  created: string;
  completed: string | null;
}

const TAG = /^[A-Za-z0-9_-]+$/;
const words = (s: string) => s.split(/\s+/).filter(Boolean);

function isDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const len = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  return len !== undefined && d >= 1 && d <= len;
}

export function parseEntry(text: string) {
  const title: string[] = [];
  const tags = new Set<string>();
  let priority: Priority | null = null;
  let due: string | null = null;
  for (const w of words(text)) {
    if (w.startsWith("#") && TAG.test(w.slice(1))) tags.add(w.slice(1).toLowerCase());
    else if (/^!(high|medium|low)$/i.test(w)) priority = w.slice(1).toLowerCase() as Priority;
    else if (w.startsWith("due:")) {
      due = w.slice(4);
      if (!isDate(due)) throw new Error(`Bad date: ${w}`);
    } else title.push(w);
  }
  if (!title.length) throw new Error("Title is empty");
  return { title: title.join(" "), tags: [...tags], priority, due };
}

export function addItem(items: Item[], kind: Kind, text: string, today: string) {
  const p = parseEntry(text);
  if (kind === "note" && (p.priority || p.due)) throw new Error("Notes have no priority or due date");
  const id = items.reduce((m, i) => Math.max(m, i.id), 0) + 1;
  const item: Item = { id, kind, ...p, created: today, completed: null };
  return { items: [...items, item], item };
}

function find(items: Item[], id: number): Item {
  const item = items.find((i) => i.id === id);
  if (!item) throw new Error(`No item ${id}`);
  return item;
}

export function completeItem(items: Item[], id: number, today: string): Item[] {
  const t = find(items, id);
  if (t.kind === "note" || t.completed !== null) throw new Error("Cannot complete");
  return items.map((i) => (i === t ? { ...i, completed: today } : i));
}

export function editTags(items: Item[], id: number, changes: string[]): Item[] {
  const t = find(items, id);
  const tags = new Set(t.tags);
  for (const c of changes) {
    const name = c.slice(1);
    if (!/^[+-]/.test(c) || !TAG.test(name)) throw new Error(`Bad change: ${c}`);
    if (c.startsWith("+")) tags.add(name.toLowerCase());
    else tags.delete(name.toLowerCase());
  }
  return items.map((i) => (i === t ? { ...i, tags: [...tags] } : i));
}

function matcher(term: string): (i: Item) => boolean {
  if (term.length > 1 && term.startsWith("-")) {
    const inner = matcher(term.slice(1));
    return (i) => !inner(i);
  }
  const t = term.toLowerCase();
  if (t.startsWith("is:")) {
    if (t === "is:open") return (i) => i.kind === "task" && i.completed === null;
    if (t === "is:done") return (i) => i.kind === "task" && i.completed !== null;
    if (t === "is:task") return (i) => i.kind === "task";
    if (t === "is:note") return (i) => i.kind === "note";
    throw new Error(`Unknown filter: ${term}`);
  }
  if (t.startsWith("#") && TAG.test(term.slice(1))) return (i) => i.tags.includes(t.slice(1));
  return (i) => i.title.toLowerCase().includes(t);
}

export function searchItems(items: Item[], query: string): Item[] {
  const ms = words(query).map(matcher);
  return items.filter((i) => ms.every((m) => m(i)));
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const RANK = { high: 0, medium: 1, low: 2 };
const group = (i: Item) => (i.kind === "note" ? 1 : i.completed === null ? 0 : 2);
const rank = (i: Item) => (i.priority ? RANK[i.priority] : 3);

export function sortItems(items: Item[]): Item[] {
  return [...items].sort((a, b) => {
    const g = group(a) - group(b);
    if (g) return g;
    if (group(a) === 1) return b.id - a.id;
    if (group(a) === 2) return cmp(b.completed!, a.completed!) || a.id - b.id;
    return cmp(a.due ?? "~", b.due ?? "~") || rank(a) - rank(b) || a.id - b.id;
  });
}

export function formatList(items: Item[], today: string): string {
  if (!items.length) return "No items.";
  const width = Math.max(...items.map((i) => String(i.id).length));
  return items.map((i) => {
    const open = i.kind === "task" && i.completed === null;
    const parts = [String(i.id).padStart(width), i.kind === "note" ? " - " : open ? "[ ]" : "[x]", i.title];
    if (i.priority) parts.push(`!${i.priority}`);
    if (i.due) {
      parts.push(`due:${i.due}`);
      if (open && i.due < today) parts.push("(overdue)");
      if (open && i.due === today) parts.push("(today)");
    }
    parts.push(...i.tags.map((t) => `#${t}`));
    return parts.join(" ");
  }).join("\n");
}
