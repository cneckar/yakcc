export type Tier = { upTo: number | null; unitAmount: number; flatAmount: number };
export type Coupon = { type: "percent"; percent: number } | { type: "fixed"; amount: number };
export type Grant = { id: string; remaining: number; expiresAt: number | null; createdAt: number };
export type SubRecord = { status: "active" | "past_due" | "canceled"; updatedAt: number; seenEventIds: string[] };

const natural = (n: number) => Number.isInteger(n) && n >= 0;
function check(ok: boolean, msg: string): void {
  if (!ok) throw new RangeError(msg);
}
function increasing(values: (number | null)[]): boolean {
  let prev = 0;
  for (const v of values) {
    if (v === null || !Number.isInteger(v) || v <= prev) return false;
    prev = v;
  }
  return true;
}

export function priceUsage(quantity: number, tiers: Tier[], mode: "graduated" | "volume") {
  check(natural(quantity), "quantity");
  check(tiers.length > 0 && tiers[tiers.length - 1].upTo === null, "tiers");
  check(increasing(tiers.slice(0, -1).map((t) => t.upTo)), "bounds");
  const breakdown: { tier: number; quantity: number; amount: number }[] = [];
  let floor = 0;
  for (let i = 0; i < tiers.length && quantity > floor; i++) {
    const t = tiers[i];
    const top = t.upTo ?? Infinity;
    if (mode === "graduated" || quantity <= top) {
      const units = mode === "volume" ? quantity : Math.min(quantity, top) - floor;
      breakdown.push({ tier: i, quantity: units, amount: units * t.unitAmount + t.flatAmount });
    }
    floor = top;
  }
  return { total: breakdown.reduce((s, b) => s + b.amount, 0), breakdown };
}

export function applyDiscounts(lines: number[], coupons: Coupon[]) {
  check(lines.every(natural), "line");
  for (const c of coupons) {
    if (c.type === "percent") check(Number.isInteger(c.percent) && c.percent >= 1 && c.percent <= 100, "percent");
    else check(Number.isInteger(c.amount) && c.amount > 0, "amount");
  }
  const current = [...lines];
  const couponAmounts = coupons.map((c) => {
    const subtotal = current.reduce((a, b) => a + b, 0);
    if (subtotal === 0) return 0;
    const value = c.type === "percent" ? Math.floor((subtotal * c.percent + 50) / 100) : Math.min(c.amount, subtotal);
    const shares = current.map((l) => Math.floor((value * l) / subtotal));
    let left = value - shares.reduce((a, b) => a + b, 0);
    const order = current.map((l, i) => ({ i, rem: (value * l) % subtotal })).sort((a, b) => b.rem - a.rem || a.i - b.i);
    for (const { i } of order) {
      if (left-- <= 0) break;
      shares[i]++;
    }
    shares.forEach((s, i) => (current[i] -= s));
    return value;
  });
  return { lines: current, couponAmounts, total: current.reduce((a, b) => a + b, 0) };
}

export function applyCredit(amountDue: number, grants: Grant[], at: number) {
  check(natural(amountDue), "amountDue");
  const out = grants.map((g) => ({ ...g }));
  const usable = out
    .filter((g) => g.remaining > 0 && (g.expiresAt === null || at < g.expiresAt))
    .sort((a, b) => {
      const x = a.expiresAt ?? Infinity;
      const y = b.expiresAt ?? Infinity;
      if (x !== y) return x < y ? -1 : 1;
      return a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    });
  const applied: { id: string; amount: number }[] = [];
  let due = amountDue;
  for (const g of usable) {
    const amount = Math.min(due, g.remaining);
    if (amount === 0) break;
    g.remaining -= amount;
    due -= amount;
    applied.push({ id: g.id, amount });
  }
  return { amountDue: due, applied, grants: out };
}

export function dunningStatus(
  failedAt: number,
  retryDays: number[],
  graceDays: number,
  attempts: { at: number; succeeded: boolean }[],
  now: number,
) {
  check(increasing(retryDays), "retryDays");
  check(natural(graceDays), "graceDays");
  const counted = attempts.filter((a) => a.at <= now);
  const attemptsUsed = counted.length;
  const status: "retrying" | "recovered" | "exhausted" = counted.some((a) => a.succeeded)
    ? "recovered"
    : attemptsUsed >= retryDays.length
      ? "exhausted"
      : "retrying";
  return {
    status,
    attemptsUsed,
    nextRetryAt: status === "retrying" ? failedAt + retryDays[attemptsUsed] * 86400 : null,
    accessAllowed: status === "recovered" || (status === "retrying" && now < failedAt + graceDays * 86400),
  };
}

const TYPES = new Map<string, SubRecord["status"]>([
  ["payment.succeeded", "active"],
  ["payment.failed", "past_due"],
  ["subscription.canceled", "canceled"],
]);

export function applyWebhookEvents(record: SubRecord, events: { id: string; type: string; createdAt: number }[]) {
  const next: SubRecord = { ...record, seenEventIds: [...record.seenEventIds] };
  const outcomes = events.map((e) => {
    const done = (outcome: "applied" | "duplicate" | "unknown" | "terminal" | "stale") => ({ id: e.id, outcome });
    if (next.seenEventIds.includes(e.id)) return done("duplicate");
    next.seenEventIds.push(e.id);
    const status = TYPES.get(e.type);
    if (!status) return done("unknown");
    if (next.status === "canceled") return done("terminal");
    if (e.createdAt < next.updatedAt) return done("stale");
    next.status = status;
    next.updatedAt = e.createdAt;
    return done("applied");
  });
  return { record: next, outcomes };
}

export function nextInvoiceNumber(last: string | null, prefix: string, year: number): string {
  check(/^[A-Z]+$/.test(prefix), "prefix");
  check(Number.isInteger(year) && year >= 1000 && year <= 9999, "year");
  let seq = 1;
  if (last !== null) {
    const m = /^([A-Z]+)-(\d{4})-(\d{4,})$/.exec(last);
    check(m !== null && m[1] === prefix && Number(m[2]) <= year, "last");
    if (Number(m![2]) === year) seq = Number(m![3]) + 1;
  }
  return `${prefix}-${year}-${String(seq).padStart(4, "0")}`;
}
