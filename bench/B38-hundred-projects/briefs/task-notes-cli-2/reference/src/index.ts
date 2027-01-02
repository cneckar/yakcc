const toMs = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
const fmt = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const DAY = 86400000;

export function parseDue(input: string, today: string): string | null {
  const s = input.trim().toLowerCase();
  const base = toMs(today);
  if (s === "today") return today;
  if (s === "tomorrow") return fmt(base + DAY);
  const rel = /^\+(\d{1,3})([dw])$/.exec(s);
  if (rel) return fmt(base + Number(rel[1]) * (rel[2] === "w" ? 7 : 1) * DAY);
  const names = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  const wd = names.findIndex((n) => s === n || s === n.slice(0, 3));
  if (wd >= 0) return fmt(base + (((wd - new Date(base).getUTCDay() + 6) % 7) + 1) * DAY);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return fmt(toMs(s)) === s ? s : null;
  return null;
}

export function nextDue(due: string, rule: { every: number; unit: "day" | "week" | "month" }, completedOn: string): string {
  if (!Number.isInteger(rule.every) || rule.every < 1) throw new RangeError("every");
  const d = new Date(toMs(due));
  for (let k = 1; ; k++) {
    let next: string;
    if (rule.unit === "month") {
      const m = d.getUTCMonth() + k * rule.every;
      const last = new Date(Date.UTC(d.getUTCFullYear(), m + 1, 0)).getUTCDate();
      next = fmt(Date.UTC(d.getUTCFullYear(), m, Math.min(d.getUTCDate(), last)));
    } else {
      next = fmt(d.getTime() + k * rule.every * (rule.unit === "week" ? 7 : 1) * DAY);
    }
    if (next > completedOn) return next;
  }
}

export function resolveId(ids: string[], ref: string) {
  const q = ref.trim().replace(/^#/, "").toLowerCase();
  if (!q) return { status: "missing" as const };
  const exact = ids.find((i) => i.toLowerCase() === q);
  if (exact !== undefined) return { status: "found" as const, id: exact };
  const m = ids.filter((i) => i.toLowerCase().startsWith(q));
  if (m.length === 0) return { status: "missing" as const };
  if (m.length === 1) return { status: "found" as const, id: m[0]! };
  return { status: "ambiguous" as const, matches: m.sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1)) };
}

function fill(words: string[], width: number): string[] {
  const out: string[] = [];
  let line = "";
  for (let w of words) {
    if (line && line.length + 1 + w.length <= width) {
      line += " " + w;
      continue;
    }
    if (line) out.push(line);
    while (w.length > width) {
      out.push(w.slice(0, width));
      w = w.slice(width);
    }
    line = w;
  }
  if (line) out.push(line);
  return out.length ? out : [""];
}

export function wrapText(text: string, width: number): string[] {
  if (!Number.isInteger(width) || width < 1) throw new RangeError("width");
  const words = (s: string) => s.split(/[ \t]+/).filter(Boolean);
  return text.split(/\r?\n/).flatMap((p) => {
    if (width >= 3 && p.startsWith("- ") && words(p.slice(2)).length) {
      return fill(words(p.slice(2)), width - 2).map((l, i) => (i ? "  " : "- ") + l);
    }
    return fill(words(p), width);
  });
}

export function highlight(text: string, terms: string[], open: string, close: string): string {
  const hit = new Array<boolean>(text.length).fill(false);
  const low = text.toLowerCase();
  for (const t of terms) {
    if (!t) continue;
    const q = t.toLowerCase();
    for (let i = low.indexOf(q); i >= 0; i = low.indexOf(q, i + 1)) hit.fill(true, i, i + q.length);
  }
  let out = "";
  for (let i = 0; i < text.length; i++) {
    if (hit[i] && !hit[i - 1]) out += open;
    out += text[i];
    if (hit[i] && !hit[i + 1]) out += close;
  }
  return out;
}

type Task = { id: string; parentId: string | null; done: boolean };

export function taskProgress(tasks: Task[]) {
  const kids = new Map<string, Task[]>(tasks.map((t) => [t.id, []]));
  for (const t of tasks) if (t.parentId !== null) kids.get(t.parentId)?.push(t);
  const active = new Set<string>();
  const count = (t: Task): [number, number] => {
    if (active.has(t.id)) throw new Error("cycle");
    active.add(t.id);
    const c = kids.get(t.id)!;
    const r: [number, number] = c.length
      ? c.map(count).reduce((a, b) => [a[0] + b[0], a[1] + b[1]])
      : [t.done ? 1 : 0, 1];
    active.delete(t.id);
    return r;
  };
  return tasks.map((t) => {
    const [done, total] = count(t);
    return { id: t.id, done, total, percent: Math.floor((100 * done) / total), complete: done === total };
  });
}
