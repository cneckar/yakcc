type Freq = "daily" | "weekly" | "monthly";
type Schedule = { frequency: Freq; hour: number; minute: number; weekday?: number; dayOfMonth?: number };
type Row = Record<string, unknown>;

const DAY = 86400000;
const inRange = (n: unknown, a: number, b: number) => Number.isInteger(n) && (n as number) >= a && (n as number) <= b;

export function nextRun(s: Schedule, after: string): string {
  if (!inRange(s.hour, 0, 23) || !inRange(s.minute, 0, 59)) throw new RangeError("bad time");
  if (s.frequency === "weekly" && !inRange(s.weekday, 0, 6)) throw new RangeError("bad weekday");
  if (s.frequency === "monthly" && !inRange(s.dayOfMonth, 1, 31)) throw new RangeError("bad day");
  const from = new Date(after);
  const y = from.getUTCFullYear(), m = from.getUTCMonth(), d = from.getUTCDate();
  for (let i = 0; ; i++) {
    let t: Date;
    if (s.frequency === "monthly") {
      const last = new Date(Date.UTC(y, m + i + 1, 0)).getUTCDate();
      t = new Date(Date.UTC(y, m + i, Math.min(s.dayOfMonth!, last), s.hour, s.minute));
    } else {
      t = new Date(Date.UTC(y, m, d + i, s.hour, s.minute));
      if (s.frequency === "weekly" && t.getUTCDay() !== s.weekday) continue;
    }
    if (t > from) return t.toISOString();
  }
}

export function reportPeriod(frequency: Freq, runAt: string): { start: string; end: string } {
  const r = new Date(runAt);
  const y = r.getUTCFullYear(), m = r.getUTCMonth();
  const day = Date.UTC(y, m, r.getUTCDate());
  let start: number, end: number;
  if (frequency === "daily") start = end = day - DAY;
  else if (frequency === "weekly") {
    end = day - (r.getUTCDay() || 7) * DAY;
    start = end - 6 * DAY;
  } else {
    start = Date.UTC(y, m - 1, 1);
    end = Date.UTC(y, m, 0);
  }
  const f = (n: number) => new Date(n).toISOString().slice(0, 10);
  return { start: f(start), end: f(end) };
}

export function summarize(rows: Row[], groupBy: string, sumFields: string[]) {
  const total = (list: Row[]) => ({
    count: list.length,
    sums: Object.fromEntries(sumFields.map((f) => {
      const sum = list.reduce((a, r) => a + (Number.isFinite(r[f]) ? (r[f] as number) : 0), 0);
      return [f, Math.round(sum * 100) / 100];
    })),
  });
  const map = new Map<string, Row[]>();
  for (const r of rows) {
    const v = r[groupBy];
    const key = v === undefined || v === null || v === "" ? "(none)" : String(v);
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(r);
  }
  const keys = [...map.keys()].sort((a, b) =>
    a === "(none)" ? 1 : b === "(none)" ? -1 : a < b ? -1 : 1);
  return { groups: keys.map((key) => ({ key, ...total(map.get(key)!) })), totals: total(rows) };
}

export function formatValue(value: unknown, format: "text" | "integer" | "currency" | "percent"): string {
  if (value === null || value === undefined) return "";
  if (format === "text") return String(value);
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  const digits = format === "integer" ? 0 : format === "currency" ? 2 : 1;
  const n = format === "percent" ? value * 100 : value;
  const body = Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const sign = n < 0 && /[1-9]/.test(body) ? "-" : "";
  return sign + (format === "currency" ? "$" : "") + body + (format === "percent" ? "%" : "");
}

export function toCsv(columns: { key: string; header: string }[], rows: Row[]): string {
  if (columns.length === 0) throw new RangeError("no columns");
  const cell = (v: unknown) => {
    if (v === null || v === undefined) return "";
    let s = String(v);
    if (typeof v === "string" && /^[=+\-@]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const lines = [columns.map((c) => cell(c.header)), ...rows.map((r) => columns.map((c) => cell(r[c.key])))];
  return lines.map((l) => l.join(",") + "\r\n").join("");
}

export function renderTemplate(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{\{ *([A-Za-z0-9_]+) *\}\}/g, (_, name: string) => {
    if (!Object.hasOwn(vars, name)) throw new Error(`missing variable: ${name}`);
    return String(vars[name]);
  });
}

export function parseRecipients(input: string): { valid: string[]; invalid: string[] } {
  const valid = new Set<string>();
  const invalid: string[] = [];
  for (const entry of input.split(/[,;\n]/).map((e) => e.trim()).filter(Boolean)) {
    const m = entry.match(/<([^<]*)>$/);
    const addr = m ? m[1].trim() : entry;
    if (/^[^\s<>@]+@[^\s<>@.]+(\.[^\s<>@.]+)+$/.test(addr)) valid.add(addr.toLowerCase());
    else invalid.push(entry);
  }
  return { valid: [...valid], invalid };
}
