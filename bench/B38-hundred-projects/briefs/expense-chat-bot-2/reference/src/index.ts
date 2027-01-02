export type Command =
  | { type: "add"; user: string; amountCents: number; category: string; date: string }
  | { type: "delete"; user: string; id: number }
  | { type: "recategorize"; user: string; id: number; category: string }
  | { type: "undo"; user: string };
export type Expense = { id: number; user: string; amountCents: number; category: string; date: string };

const DAY = 86400000;
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

function fmt(t: number): string {
  return new Date(t).toISOString().slice(0, 10);
}
function parse(s: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m || +m[1]! < 1900 || +m[1]! > 2999) return null;
  const t = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!);
  return fmt(t) === s ? t : null;
}
function need(s: string): number {
  const t = parse(s);
  if (t === null) throw new RangeError("bad date");
  return t;
}
const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

export function resolveDate(phrase: string, today: string): string | null {
  const now = need(today);
  const p = norm(phrase);
  if (p === "today") return today;
  if (p === "yesterday") return fmt(now - DAY);
  const ago = /^(\d+) days? ago$/.exec(p);
  if (ago) return fmt(now - Number(ago[1]) * DAY);
  const w = /^(last )?([a-z]+day)$/.exec(p);
  if (w && WEEKDAYS.includes(w[2]!)) {
    let back = (new Date(now).getUTCDay() - WEEKDAYS.indexOf(w[2]!) + 7) % 7;
    if (w[1] && back === 0) back = 7;
    return fmt(now - back * DAY);
  }
  return parse(p) === null ? null : p;
}

export function applyCommands(commands: Command[]): Expense[] {
  const live = new Map<number, Expense>();
  const history = new Map<string, Array<() => void>>();
  let next = 1;
  for (const c of commands) {
    let stack = history.get(c.user);
    if (!stack) history.set(c.user, (stack = []));
    if (c.type === "add") {
      const id = next++;
      live.set(id, { id, user: c.user, amountCents: c.amountCents, category: c.category, date: c.date });
      stack.push(() => live.delete(id));
    } else if (c.type === "undo") {
      stack.pop()?.();
    } else {
      const e = live.get(c.id);
      if (!e || e.user !== c.user) continue;
      if (c.type === "delete") live.delete(c.id);
      else live.set(c.id, { ...e, category: c.category });
      stack.push(() => live.set(e.id, e));
    }
  }
  return [...live.values()].sort((a, b) => a.id - b.id);
}

export function splitAmount(totalCents: number, participants: { name: string; weight?: number }[]) {
  const weights = participants.map((p) => p.weight ?? 1);
  if (
    !Number.isInteger(totalCents) || totalCents < 0 || participants.length === 0 ||
    new Set(participants.map((p) => p.name)).size !== participants.length ||
    weights.some((w) => !Number.isInteger(w) || w <= 0)
  ) throw new RangeError("bad split");
  const sum = weights.reduce((a, b) => a + b, 0);
  const out = participants.map((p, i) => ({ name: p.name, cents: Math.floor((totalCents * weights[i]!) / sum) }));
  const order = weights.map((w, i) => ({ i, r: (totalCents * w) % sum })).sort((a, b) => b.r - a.r || a.i - b.i);
  const left = totalCents - out.reduce((a, b) => a + b.cents, 0);
  for (let k = 0; k < left; k++) out[order[k]!.i]!.cents++;
  return out;
}

export function budgetStatus(
  expenses: { amountCents: number; category: string; date: string }[],
  budgets: Record<string, number>,
  month: string,
) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new RangeError("bad month");
  return Object.keys(budgets).sort().map((category) => {
    const limitCents = budgets[category]!;
    if (!Number.isInteger(limitCents) || limitCents <= 0) throw new RangeError("bad limit");
    const spentCents = expenses
      .filter((e) => e.category === category && e.date.startsWith(month + "-"))
      .reduce((a, e) => a + e.amountCents, 0);
    const status: "ok" | "warning" | "over" =
      spentCents > limitCents ? "over" : spentCents * 100 >= limitCents * 80 ? "warning" : "ok";
    return {
      category,
      spentCents,
      limitCents,
      remainingCents: limitCents - spentCents,
      percentUsed: Math.floor((spentCents * 100) / limitCents),
      status,
    };
  });
}

export function expandRecurring(
  rule: { amountCents: number; category: string; frequency: "weekly" | "monthly"; startDate: string; endDate?: string },
  from: string,
  to: string,
) {
  const start = need(rule.startDate);
  const end = rule.endDate === undefined ? Infinity : need(rule.endDate);
  const lo = need(from);
  const hi = Math.min(need(to), end);
  const s = new Date(start);
  const out: { amountCents: number; category: string; date: string }[] = [];
  for (let k = 0; ; k++) {
    let t: number;
    if (rule.frequency === "weekly") t = start + k * 7 * DAY;
    else {
      const y = s.getUTCFullYear();
      const m = s.getUTCMonth() + k;
      const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
      t = Date.UTC(y, m, Math.min(s.getUTCDate(), last));
    }
    if (t > hi) return out;
    if (t >= lo) out.push({ amountCents: rule.amountCents, category: rule.category, date: fmt(t) });
  }
}

export function findDuplicates(
  messages: { id: string; user: string; text: string; timestamp: number }[],
  windowMs: number,
): string[] {
  if (windowMs < 0) throw new RangeError("bad window");
  const originals = new Map<string, number>();
  const out: string[] = [];
  for (const m of messages) {
    const key = JSON.stringify([m.user, norm(m.text)]);
    const t = originals.get(key);
    if (t !== undefined && m.timestamp - t <= windowMs) out.push(m.id);
    else originals.set(key, m.timestamp);
  }
  return out;
}

export function toCsv(
  expenses: { id: number; date: string; category: string; amountCents: number; note: string }[],
): string {
  const field = (v: string) => {
    if (/^[=+\-@]/.test(v)) v = "'" + v;
    return /[,"\r\n]|^ | $/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  };
  const money = (c: number) => {
    const a = Math.abs(c);
    return `${c < 0 ? "-" : ""}${Math.floor(a / 100)}.${String(a % 100).padStart(2, "0")}`;
  };
  const rows = [...expenses]
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id))
    .map((e) => [e.id, e.date, field(e.category), money(e.amountCents), field(e.note)].join(","));
  return ["id,date,category,amount,note", ...rows].join("\n");
}
