export type TaxMode = "inclusive" | "exclusive";
export interface Order {
  number: string; createdAt: string; currency: string; pricesIncludeTax: boolean; gateway: string;
  lines: { sku: string; quantity: number; unitPrice: number; taxRateBps: number }[];
  discount: number;
  shipping: { amount: number; taxRateBps: number } | null;
}
export interface Settings {
  utcOffsetMinutes: number; salesAccount: string; salesAccountsBySkuPrefix: Record<string, string>;
  shippingAccount: string; taxAccount: string; clearingAccounts: Record<string, string>;
}
export interface EntryLine { account: string; debit: number; credit: number }
export interface JournalEntry { reference: string; date: string; currency: string; lines: EntryLine[] }
export interface Refund { id: string; createdAt: string; amount: number }
export interface StoreEvent { key: string; updatedAt: string; status: "pending" | "paid" | "cancelled" }
export interface SyncRecord { updatedAt: string; voided: boolean }

export function parseAmount(text: string, decimals: number): number {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  const frac = m?.[3] ?? "";
  if (!m || /[^0]/.test(frac.slice(decimals))) throw new RangeError(`bad amount: ${text}`);
  const n = Number(m[2] + frac.slice(0, decimals).padEnd(decimals, "0"));
  return m[1] && n !== 0 ? -n : n;
}

export function allocate(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!Number.isInteger(total) || weights.some((w) => !Number.isInteger(w) || w < 0) || sum === 0) {
    throw new RangeError("invalid allocation");
  }
  const abs = Math.abs(total);
  const shares = weights.map((w) => Math.floor((abs * w) / sum));
  const rest = weights.map((w, i) => ({ i, r: (abs * w) % sum })).sort((a, b) => b.r - a.r || a.i - b.i);
  const left = abs - shares.reduce((a, b) => a + b, 0);
  for (let k = 0; k < left; k++) shares[rest[k].i]++;
  return shares.map((s) => (total < 0 && s !== 0 ? -s : s));
}

function roundDiv(n: number, d: number): number {
  const q = Math.floor((2 * Math.abs(n) + d) / (2 * d));
  return n < 0 && q !== 0 ? -q : q;
}

export function splitTax(amount: number, rateBps: number, mode: TaxMode) {
  if (!Number.isInteger(amount) || !Number.isInteger(rateBps) || rateBps < 0) throw new RangeError("invalid tax input");
  const a = amount === 0 ? 0 : amount;
  if (mode === "exclusive") {
    const tax = roundDiv(a * rateBps, 10000);
    return { net: a, tax, gross: a + tax };
  }
  const tax = roundDiv(a * rateBps, 10000 + rateBps);
  return { net: a - tax, tax, gross: a };
}

function booksDate(ts: string, offset: number): string {
  return new Date(Date.parse(ts) + offset * 60000).toISOString().slice(0, 10);
}

function byCode(a: [string, number], b: [string, number]): number {
  return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
}

export function buildOrderEntry(order: Order, settings: Settings): JournalEntry {
  const amounts = order.lines.map((l) => l.quantity * l.unitPrice);
  if (order.discount < 0 || order.discount > amounts.reduce((a, b) => a + b, 0)) throw new RangeError("invalid discount");
  const off = order.discount ? allocate(order.discount, amounts) : amounts.map(() => 0);
  if (!Object.hasOwn(settings.clearingAccounts, order.gateway)) throw new Error(`unknown gateway: ${order.gateway}`);
  const mode = order.pricesIncludeTax ? "inclusive" : "exclusive";
  const credits = new Map<string, number>();
  let total = 0;
  const add = (account: string, n: number) => credits.set(account, (credits.get(account) ?? 0) + n);
  const post = (account: string, amount: number, rate: number) => {
    const s = splitTax(amount, rate, mode);
    add(account, s.net);
    add(settings.taxAccount, s.tax);
    total += s.gross;
  };
  order.lines.forEach((l, i) => {
    const prefix = Object.keys(settings.salesAccountsBySkuPrefix)
      .filter((p) => l.sku.startsWith(p))
      .sort((a, b) => b.length - a.length)[0];
    const account = prefix === undefined ? settings.salesAccount : settings.salesAccountsBySkuPrefix[prefix];
    post(account, amounts[i] - off[i], l.taxRateBps);
  });
  if (order.shipping) post(settings.shippingAccount, order.shipping.amount, order.shipping.taxRateBps);
  const lines: EntryLine[] = total ? [{ account: settings.clearingAccounts[order.gateway], debit: total, credit: 0 }] : [];
  for (const [account, n] of [...credits].sort(byCode)) if (n) lines.push({ account, debit: 0, credit: n });
  return {
    reference: `ORDER-${order.number}`,
    date: booksDate(order.createdAt, settings.utcOffsetMinutes),
    currency: order.currency,
    lines,
  };
}

export function buildRefundEntry(
  orderEntry: JournalEntry, refund: Refund, previousRefunds: JournalEntry[], utcOffsetMinutes: number,
): JournalEntry {
  const remaining = new Map<string, number>();
  for (const l of orderEntry.lines) if (l.credit) remaining.set(l.account, l.credit);
  for (const e of previousRefunds) {
    for (const l of e.lines) if (l.debit) remaining.set(l.account, remaining.get(l.account)! - l.debit);
  }
  const accounts = [...remaining].sort(byCode);
  const available = accounts.reduce((a, [, n]) => a + n, 0);
  if (!Number.isInteger(refund.amount) || refund.amount <= 0 || refund.amount > available) {
    throw new RangeError("invalid refund amount");
  }
  const shares = allocate(refund.amount, accounts.map(([, n]) => n));
  const lines: EntryLine[] = accounts.map(([account], i) => ({ account, debit: shares[i], credit: 0 })).filter((l) => l.debit);
  lines.push({ account: orderEntry.lines.find((l) => l.debit)!.account, debit: 0, credit: refund.amount });
  return {
    reference: `REFUND-${refund.id}`,
    date: booksDate(refund.createdAt, utcOffsetMinutes),
    currency: orderEntry.currency,
    lines,
  };
}

export function planSync(events: StoreEvent[], synced: Record<string, SyncRecord>) {
  const latest = new Map<string, StoreEvent>();
  for (const e of events) {
    const seen = latest.get(e.key);
    if (!seen || Date.parse(e.updatedAt) >= Date.parse(seen.updatedAt)) latest.set(e.key, e);
  }
  const plan = { create: [] as string[], update: [] as string[], void: [] as string[], skip: [] as string[] };
  for (const [key, e] of latest) {
    const rec = Object.hasOwn(synced, key) ? synced[key] : undefined;
    let action: keyof typeof plan = "skip";
    if (!rec?.voided) {
      if (e.status === "cancelled" && rec) action = "void";
      else if (e.status === "paid") {
        if (!rec) action = "create";
        else if (Date.parse(e.updatedAt) > Date.parse(rec.updatedAt)) action = "update";
      }
    }
    plan[action].push(key);
  }
  return plan;
}
