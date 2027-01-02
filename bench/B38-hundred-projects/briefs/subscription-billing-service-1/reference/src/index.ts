import { createHmac } from "node:crypto";

const DAY = 86_400_000;

function fail(msg: string): never {
  throw new RangeError(msg);
}

function int(n: number, name: string, min = -Infinity): number {
  if (!Number.isInteger(n) || n < min) fail(`invalid ${name}`);
  return n;
}

function format(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function parseDate(s: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) fail(`invalid date ${s}`);
  const ms = Date.parse(`${s}T00:00:00Z`);
  if (Number.isNaN(ms) || format(ms) !== s) fail(`invalid date ${s}`);
  return ms;
}

// n / d rounded half up, for non-negative n
const ratio = (n: number, d: number) => Math.floor((2 * n + d) / (2 * d));

export function billingPeriod(anchor: string, interval: "month" | "year", index: number) {
  const a = new Date(parseDate(anchor));
  if (interval !== "month" && interval !== "year") fail("invalid interval");
  int(index, "index", 0);
  const step = interval === "month" ? 1 : 12;
  const at = (k: number) => {
    const y = a.getUTCFullYear();
    const m = a.getUTCMonth() + k * step;
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return format(Date.UTC(y, m, Math.min(a.getUTCDate(), last)));
  };
  return { start: at(index), end: at(index + 1) };
}

export function prorate(input: {
  oldAmount: number;
  newAmount: number;
  periodStart: string;
  periodEnd: string;
  changeDate: string;
}) {
  const oldAmount = int(input.oldAmount, "oldAmount", 0);
  const newAmount = int(input.newAmount, "newAmount", 0);
  const start = parseDate(input.periodStart);
  const end = parseDate(input.periodEnd);
  const change = parseDate(input.changeDate);
  if (end <= start || change < start || change > end) fail("invalid period");
  const total = (end - start) / DAY;
  const left = (end - change) / DAY;
  const credit = ratio(oldAmount * left, total);
  const charge = ratio(newAmount * left, total);
  return { credit, charge, net: charge - credit };
}

export function buildInvoice(
  lines: { description: string; quantity: number; unitAmount: number }[],
  options: {
    discount?: { type: "percent" | "fixed"; value: number };
    taxRateBps?: number;
    creditBalance?: number;
  } = {},
) {
  let subtotal = 0;
  for (const l of lines) {
    // "|| 0" turns -0 into 0
    subtotal += int(l.quantity, "quantity", 0) * int(l.unitAmount, "unitAmount") || 0;
  }
  const bps = int(options.taxRateBps ?? 0, "taxRateBps", 0);
  const balance = int(options.creditBalance ?? 0, "creditBalance", 0);
  let discount = 0;
  const d = options.discount;
  if (d) {
    int(d.value, "discount", 0);
    if (d.type === "percent" && d.value > 100) fail("invalid discount");
    if (subtotal > 0) {
      discount = d.type === "percent" ? ratio(subtotal * d.value, 100) : Math.min(d.value, subtotal);
    }
  }
  const taxable = subtotal - discount;
  const tax = taxable > 0 ? ratio(taxable * bps, 10000) : 0;
  const total = taxable + tax;
  const creditApplied = total > 0 ? Math.min(balance, total) : 0;
  const amountDue = total > 0 ? total - creditApplied : 0;
  const remainingCredit = total < 0 ? balance - total : balance - creditApplied;
  return { subtotal, discount, tax, total, creditApplied, amountDue, remainingCredit };
}

export function verifyWebhook(input: {
  payload: string;
  header: string;
  secret: string;
  now: number;
  toleranceSeconds?: number;
}): { ok: true; timestamp: number } | { ok: false; reason: "malformed" | "bad_signature" | "expired" } {
  const times: string[] = [];
  const signatures: string[] = [];
  const malformed = { ok: false, reason: "malformed" } as const;
  for (const part of input.header.split(",")) {
    const i = part.indexOf("=");
    if (i < 0) return malformed;
    const key = part.slice(0, i);
    if (key === "t") times.push(part.slice(i + 1));
    else if (key === "v1") signatures.push(part.slice(i + 1));
  }
  if (times.length !== 1 || !/^\d+$/.test(times[0]) || signatures.length === 0) return malformed;
  const expected = createHmac("sha256", input.secret).update(`${times[0]}.${input.payload}`).digest("hex");
  if (!signatures.includes(expected)) return { ok: false, reason: "bad_signature" };
  const timestamp = Number(times[0]);
  if (Math.abs(input.now - timestamp) > (input.toleranceSeconds ?? 300)) {
    return { ok: false, reason: "expired" };
  }
  return { ok: true, timestamp };
}

type Status = "trialing" | "active" | "past_due" | "canceled";
type Subscription = { status: Status; lastEventAt: number; processedEventIds: string[] };

export function applyEvent(sub: Subscription, event: { id: string; type: string; createdAt: number }) {
  const result = (outcome: "applied" | "duplicate" | "stale" | "ignored", changes: Partial<Subscription> = {}) => ({
    outcome,
    subscription: { ...sub, processedEventIds: [...sub.processedEventIds], ...changes },
  });
  if (sub.processedEventIds.includes(event.id)) return result("duplicate");
  const processedEventIds = [...sub.processedEventIds, event.id];
  if (event.createdAt < sub.lastEventAt) return result("stale", { processedEventIds });
  const next: Status | undefined =
    event.type === "payment_succeeded" ? "active"
    : event.type === "payment_failed" ? "past_due"
    : event.type === "subscription_canceled" ? "canceled"
    : undefined;
  if (!next || sub.status === "canceled") return result("ignored", { processedEventIds });
  return result("applied", { status: next, lastEventAt: event.createdAt, processedEventIds });
}

export function dunningStep(firstFailureDate: string, failedRetries: number, schedule: number[] = [3, 5, 7]) {
  const start = parseDate(firstFailureDate);
  int(failedRetries, "failedRetries", 0);
  for (const gap of schedule) int(gap, "gap", 1);
  const days = schedule.slice(0, failedRetries + 1).reduce((a, b) => a + b, 0);
  const action: "retry" | "cancel" = failedRetries < schedule.length ? "retry" : "cancel";
  return { action, date: format(start + days * DAY) };
}
