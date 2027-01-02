export type Currency = "USD" | "EUR" | "GBP" | "JPY";
export interface Price { amount: number; currency: Currency }
export interface Observation extends Price { time: number }
export type Source = "jsonld" | "meta" | "microdata" | "selector";
export interface Candidate { source: Source; text: string }
export interface SelectedPrice extends Price { source: Source }
export interface Stats { current: number; lowest: number; highest: number; average: number; changePercent: number }
export interface AlertRule { targetPrice?: number; dropPercent?: number; lowestEver?: boolean }
export type AlertReason = "target" | "drop" | "lowest";

const SYMBOLS: Record<Currency, string> = { USD: "$", EUR: "€", GBP: "£", JPY: "¥" };
const MARKER = /[$€£¥]|(?<!\p{L})(?:USD|EUR|GBP|JPY)(?!\p{L})/gu;

export function parsePrice(text: string, defaultCurrency?: Currency): Price | null {
  const found = new Set<Currency>();
  for (const [m] of text.matchAll(MARKER)) {
    found.add((Object.keys(SYMBOLS) as Currency[]).find((c) => c === m || SYMBOLS[c] === m)!);
  }
  if (found.size > 1) return null;
  const currency = [...found][0] ?? defaultCurrency;
  if (!currency) return null;
  const numbers = [...text.matchAll(/\d(?:(?:[.,]|\s)?\d)*/g)];
  if (numbers.length !== 1) return null;
  const before = text.slice(0, numbers[0].index).replace(MARKER, " ").trimEnd();
  if (/[-−]$/.test(before)) return null;
  let body = numbers[0][0].replace(/\s/g, " ");
  let fraction = "";
  let decimalSep = "";
  const dec = /^(.*)([.,])(\d{1,2})$/.exec(body);
  if (dec) [, body, decimalSep, fraction] = dec;
  const seps = new Set<string>(body.match(/\D/g));
  if (seps.size > 1 || seps.has(decimalSep)) return null;
  if (seps.size === 1) {
    const [first, ...rest] = body.split([...seps][0]);
    if (first.length > 3 || rest.some((g) => g.length !== 3)) return null;
  }
  if (currency === "JPY" && fraction) return null;
  const whole = Number(body.replace(/\D/g, ""));
  return { amount: currency === "JPY" ? whole : whole * 100 + Number(fraction.padEnd(2, "0")), currency };
}

export function selectPrice(candidates: Candidate[], defaultCurrency?: Currency): SelectedPrice | null {
  const parsed = candidates.flatMap((c) => {
    const p = parsePrice(c.text, defaultCurrency);
    return p && p.amount > 0 ? [{ ...p, source: c.source }] : [];
  });
  for (const source of ["jsonld", "meta", "microdata", "selector"]) {
    const group = parsed.filter((p) => p.source === source);
    if (!group.length) continue;
    const count = (p: Price) => group.filter((q) => q.amount === p.amount && q.currency === p.currency).length;
    return group.reduce((best, p) => (count(p) > count(best) ? p : best));
  }
  return null;
}

export function productKey(url: string): string {
  const u = new URL(url);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new TypeError("unsupported protocol");
  const name = (s: string) => s.split("=")[0];
  const params = u.search.slice(1).split("&")
    .filter((s) => s && !/^(gclid$|fbclid$|ref$|utm_)/i.test(name(s)))
    .sort((a, b) => (name(a) < name(b) ? -1 : name(a) > name(b) ? 1 : 0));
  const path = u.pathname.replace(/\/+$/, "") || "/";
  return u.host.replace(/^www\./, "") + path + (params.length ? "?" + params.join("&") : "");
}

export function addObservation(history: Observation[], observation: Observation): Observation[] {
  if (!Number.isInteger(observation.amount) || observation.amount < 0) throw new RangeError("bad amount");
  if (history.length && history[0].currency !== observation.currency) throw new Error("currency mismatch");
  const all = [...history.filter((o) => o.time !== observation.time), observation].sort((a, b) => a.time - b.time);
  return all.filter((o, i) => all[i - 1]?.amount !== o.amount || all[i + 1]?.amount !== o.amount);
}

export function historyStats(history: Observation[], now: number, windowDays: number): Stats | null {
  if (!(windowDays > 0)) throw new RangeError("bad window");
  const a = history.filter((o) => o.time >= now - windowDays * 86_400_000 && o.time <= now).map((o) => o.amount);
  if (!a.length) return null;
  const first = a[0];
  const current = a[a.length - 1];
  const tenths = first ? ((current - first) * 1000) / first : 0;
  return {
    current,
    lowest: Math.min(...a),
    highest: Math.max(...a),
    average: Math.round(a.reduce((s, x) => s + x, 0) / a.length),
    changePercent: (Math.sign(tenths) * Math.round(Math.abs(tenths))) / 10 || 0,
  };
}

export function checkAlerts(history: Observation[], rule: AlertRule): AlertReason[] {
  const out: AlertReason[] = [];
  if (!history.length) return out;
  const latest = history[history.length - 1].amount;
  const earlier = history.slice(0, -1).map((o) => o.amount);
  const prev = earlier[earlier.length - 1];
  const t = rule.targetPrice;
  if (t !== undefined && latest <= t && (prev === undefined || prev > t)) out.push("target");
  if (rule.dropPercent !== undefined && prev !== undefined && latest < prev && (prev - latest) * 100 >= rule.dropPercent * prev) out.push("drop");
  if (rule.lowestEver && earlier.length && earlier.every((x) => latest < x)) out.push("lowest");
  return out;
}

export function formatPrice({ amount, currency }: Price): string {
  if (!Number.isInteger(amount)) throw new RangeError("bad amount");
  const digits = currency === "JPY" ? 0 : 2;
  const n = (Math.abs(amount) / 10 ** digits).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return (amount < 0 ? "-" : "") + SYMBOLS[currency] + n;
}
