export type Item = { sku: string | null; category: string | null };
export type Rule = { account: string; sku?: string; category?: string };
export type StoreRecord = { id: string; version: number; status: "paid" | "pending" | "cancelled"; amount: number };
export type LedgerEntry = { sourceId: string; version: number; amount: number; voided: boolean };
export type Action =
  | { id: string; action: "create" | "update" | "void" }
  | { id: string; action: "skip"; reason: "stale" | "unchanged" | "not-paid" };

function safe(n: bigint): number {
  const r = Number(n);
  if (!Number.isSafeInteger(r)) throw new RangeError("unsafe result");
  return r;
}

export function parseAmount(text: string, decimals: number): number {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m) throw new RangeError("invalid amount");
  const frac = m[3] ?? "";
  if (/[1-9]/.test(frac.slice(decimals))) throw new RangeError("too precise");
  const n = BigInt(m[2] + frac.slice(0, decimals).padEnd(decimals, "0"));
  return safe(m[1] ? -n : n);
}

export function allocate(total: number, weights: number[]): number[] {
  if (!Number.isSafeInteger(total) || weights.some((w) => !Number.isSafeInteger(w) || w < 0))
    throw new RangeError("invalid input");
  const sum = weights.reduce((a, w) => a + BigInt(w), 0n);
  if (sum === 0n) throw new RangeError("no weight");
  const abs = BigInt(Math.abs(total));
  const shares = weights.map((w) => (abs * BigInt(w)) / sum);
  const rems = weights.map((w, i) => ({ i, r: (abs * BigInt(w)) % sum }));
  rems.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  const left = Number(abs - shares.reduce((a, s) => a + s, 0n));
  for (let k = 0; k < left; k++) shares[rems[k].i] += 1n;
  return shares.map((s) => Number(total < 0 ? -s : s));
}

export function convertAmount(amount: number, rate: string, fromDecimals: number, toDecimals: number): number {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(rate);
  if (!Number.isSafeInteger(amount) || !m) throw new RangeError("invalid input");
  const frac = m[2] ?? "";
  const r = BigInt(m[1] + frac);
  if (r === 0n) throw new RangeError("zero rate");
  const num = BigInt(Math.abs(amount)) * r * 10n ** BigInt(toDecimals);
  const den = 10n ** BigInt(frac.length + fromDecimals);
  const q = (num * 2n + den) / (den * 2n);
  return safe(amount < 0 ? -q : q);
}

export function resolveAccount(item: Item, rules: Rule[], fallback: string): string {
  let best: { score: number[]; account: string } | undefined;
  for (const rule of rules) {
    let kind = 0;
    let len = 0;
    if (rule.sku !== undefined) {
      if (item.sku === null) continue;
      const sku = item.sku.toLowerCase();
      const pat = rule.sku.toLowerCase();
      if (pat.endsWith("*")) {
        if (!sku.startsWith(pat.slice(0, -1))) continue;
        kind = 1;
        len = pat.length - 1;
      } else {
        if (sku !== pat) continue;
        kind = 2;
      }
    }
    if (rule.category !== undefined && item.category?.toLowerCase() !== rule.category.toLowerCase()) continue;
    const score = [kind, len, rule.category === undefined ? 0 : 1];
    const diff = best ? score.map((s, i) => s - best!.score[i]).find((d) => d !== 0) : 1;
    if (diff !== undefined && diff > 0) best = { score, account: rule.account };
  }
  return best ? best.account : fallback;
}

export function bookingDate(instant: string, offsetMinutes: number, lockedThrough: string | null) {
  const m = /^([1-9]\d{3})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d{3})?(?:Z|([+-])(\d\d):(\d\d))$/.exec(instant);
  if (!m) throw new RangeError("invalid instant");
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
  const oh = Number(m[8] ?? 0);
  const om = Number(m[9] ?? 0);
  const day = new Date(Date.UTC(y, mo - 1, d));
  if (day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d || h > 23 || mi > 59 || s > 59 || oh > 23 || om > 59)
    throw new RangeError("invalid instant");
  const own = (m[7] === "-" ? -1 : 1) * (oh * 60 + om);
  const local = Date.UTC(y, mo - 1, d, h, mi, s) + (offsetMinutes - own) * 60000;
  const date = new Date(local).toISOString().slice(0, 10);
  if (lockedThrough !== null && date <= lockedThrough) {
    const next = new Date(Date.parse(lockedThrough + "T00:00:00Z") + 86400000);
    return { date: next.toISOString().slice(0, 10), shifted: true };
  }
  return { date, shifted: false };
}

export function planSync(records: StoreRecord[], ledger: LedgerEntry[]): Action[] {
  const latest = new Map<string, StoreRecord>();
  for (const r of records) {
    const prev = latest.get(r.id);
    if (!prev || r.version >= prev.version) latest.set(r.id, r);
  }
  const entries = new Map(ledger.map((e) => [e.sourceId, e]));
  return [...latest.values()].map(({ id, version, status, amount }): Action => {
    const e = entries.get(id);
    if (e && version <= e.version) return { id, action: "skip", reason: "stale" };
    const live = e && !e.voided;
    if (live && status === "cancelled") return { id, action: "void" };
    if (status !== "paid") return { id, action: "skip", reason: "not-paid" };
    if (!live) return { id, action: "create" };
    return amount === e.amount ? { id, action: "skip", reason: "unchanged" } : { id, action: "update" };
  });
}
