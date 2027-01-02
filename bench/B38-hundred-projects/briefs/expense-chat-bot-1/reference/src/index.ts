export type Period = "today" | "yesterday" | "week" | "month";
export type CategoryRule = { category: string; keywords: string[] };
export type Expense = { id: number; userId: string; amountCents: number; category: string; date: string; description: string };
export type Summary = { totalCents: number; count: number; byCategory: { category: string; totalCents: number; count: number }[] };
export type Command =
  | { type: "help" }
  | { type: "undo" }
  | { type: "report"; period: Period }
  | { type: "expense"; amountCents: number; description: string; category: string | null; date: string }
  | { type: "unknown" };

export function parseAmount(text: string): number | null {
  const m = /^\$?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!m) return null;
  const cents = Number(m[1].replaceAll(",", "")) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return cents > 0 ? cents : null;
}

export function categorize(description: string, rules: CategoryRule[]): string {
  const words: string[] = description.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  let best = "other";
  let bestScore = 0;
  for (const rule of rules) {
    const keys = new Set(rule.keywords.map((k) => k.toLowerCase()));
    const score = words.filter((w) => keys.has(w)).length;
    if (score > bestScore) [best, bestScore] = [rule.category, score];
  }
  return best;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const toDate = (s: string) => new Date(`${s}T00:00:00Z`);

function addDays(s: string, n: number): string {
  const d = toDate(s);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
}

function isDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = toDate(s);
  return !Number.isNaN(d.getTime()) && iso(d) === s;
}

const isPeriod = (s: string): s is Period => ["today", "yesterday", "week", "month"].includes(s);

export function parseMessage(text: string, today: string): Command {
  const tokens = text.split(/\s+/).filter(Boolean);
  const lower = tokens.map((t) => t.toLowerCase());
  if (tokens.length === 1 && lower[0] === "help") return { type: "help" };
  if (tokens.length === 1 && lower[0] === "undo") return { type: "undo" };
  if (lower[0] === "report") {
    if (tokens.length === 1) return { type: "report", period: "month" };
    if (tokens.length === 2 && isPeriod(lower[1])) return { type: "report", period: lower[1] };
  }
  let amountCents: number | null = null;
  let category: string | null = null;
  let date = today;
  const rest: string[] = [];
  for (const [i, token] of tokens.entries()) {
    if (token.length > 1 && token.startsWith("#")) category = lower[i].slice(1);
    else if (lower[i] === "yesterday") date = addDays(today, -1);
    else if (isDate(token)) date = token;
    else if (amountCents === null && parseAmount(token) !== null) amountCents = parseAmount(token);
    else rest.push(token);
  }
  if (amountCents === null) return { type: "unknown" };
  return { type: "expense", amountCents, description: rest.join(" "), category, date };
}

export function periodRange(period: Period, today: string): { from: string; to: string } {
  if (period === "today") return { from: today, to: today };
  if (period === "yesterday") {
    const y = addDays(today, -1);
    return { from: y, to: y };
  }
  if (period === "month") return { from: `${today.slice(0, 8)}01`, to: today };
  return { from: addDays(today, -((toDate(today).getUTCDay() + 6) % 7)), to: today };
}

export function summarize(expenses: Expense[], userId: string, from: string, to: string): Summary {
  const groups = new Map<string, Summary["byCategory"][number]>();
  let totalCents = 0;
  let count = 0;
  for (const e of expenses) {
    if (e.userId !== userId || e.date < from || e.date > to) continue;
    const g = groups.get(e.category) ?? { category: e.category, totalCents: 0, count: 0 };
    g.totalCents += e.amountCents;
    g.count++;
    groups.set(e.category, g);
    totalCents += e.amountCents;
    count++;
  }
  const byCategory = [...groups.values()].sort(
    (a, b) => b.totalCents - a.totalCents || (a.category < b.category ? -1 : 1),
  );
  return { totalCents, count, byCategory };
}

function money(cents: number): string {
  const dollars = String(Math.floor(cents / 100)).replace(/\B(?=(\d{3})+$)/g, ",");
  return `$${dollars}.${String(cents % 100).padStart(2, "0")}`;
}

export function formatReport(title: string, summary: Summary): string {
  const { totalCents, count, byCategory } = summary;
  if (count === 0) return `${title}: no expenses`;
  const lines = byCategory.map((c) => {
    const p = Math.floor((200 * c.totalCents + totalCents) / (2 * totalCents));
    return `- ${c.category}: ${money(c.totalCents)} (${p}%)`;
  });
  const noun = count === 1 ? "expense" : "expenses";
  return [`${title}: ${money(totalCents)} (${count} ${noun})`, ...lines].join("\n");
}

export function undoLast(expenses: Expense[], userId: string): { expenses: Expense[]; removed: Expense | null } {
  let removed: Expense | null = null;
  for (const e of expenses) {
    if (e.userId === userId && (removed === null || e.id > removed.id)) removed = e;
  }
  return { expenses: expenses.filter((e) => e !== removed), removed };
}
