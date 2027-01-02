type Line = { sku: string; quantity: number };
type PricedLine = Line & { unitPriceCents: number };
type Variant = { id: string; options: Record<string, string>; stock: number };
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const posInt = (n: number) => Number.isInteger(n) && n > 0;

export function optionStates(variants: Variant[], selection: Record<string, string>) {
  const names = variants.length ? Object.keys(variants[0].options) : [];
  const chosen = Object.keys(selection);
  if (chosen.some((k) => !names.includes(k))) throw new RangeError("unknown option");
  const options: Record<string, { value: string; status: string }[]> = {};
  for (const n of names) {
    options[n] = [...new Set(variants.map((v) => v.options[n]))].map((value) => {
      const m = variants.filter((v) => v.options[n] === value && chosen.every((k) => k === n || v.options[k] === selection[k]));
      return { value, status: !m.length ? "unavailable" : m.some((v) => v.stock > 0) ? "available" : "soldOut" };
    });
  }
  const exact = names.length && chosen.length === names.length
    ? variants.find((v) => names.every((n) => v.options[n] === selection[n])) : undefined;
  return { variantId: exact?.id ?? null, options };
}

export function mergeCarts(saved: Line[], guest: Line[], stock: Record<string, number>) {
  const total = new Map<string, number>();
  for (const l of [...saved, ...guest]) {
    if (!posInt(l.quantity)) throw new RangeError("quantity");
    total.set(l.sku, (total.get(l.sku) ?? 0) + l.quantity);
  }
  const lines: Line[] = [];
  const adjustments: { sku: string; requested: number; granted: number }[] = [];
  for (const [sku, requested] of total) {
    const granted = Math.min(requested, has(stock, sku) ? stock[sku] : 0);
    if (granted < requested) adjustments.push({ sku, requested, granted });
    if (granted > 0) lines.push({ sku, quantity: granted });
  }
  return { lines, adjustments };
}

export function revalidateCart(input: PricedLine[], catalog: Record<string, { priceCents: number; stock: number; active: boolean }>) {
  const lines: PricedLine[] = [];
  const issues: object[] = [];
  for (const { sku, quantity, unitPriceCents } of input) {
    const p = has(catalog, sku) ? catalog[sku] : undefined;
    if (!p || !p.active) { issues.push({ sku, type: "removed" }); continue; }
    if (p.stock === 0) { issues.push({ sku, type: "outOfStock" }); continue; }
    const q = Math.min(quantity, p.stock);
    if (q < quantity) issues.push({ sku, type: "quantityReduced", from: quantity, to: q });
    if (p.priceCents !== unitPriceCents) issues.push({ sku, type: "priceChanged", from: unitPriceCents, to: p.priceCents });
    lines.push({ sku, quantity: q, unitPriceCents: p.priceCents });
  }
  return { lines, issues, canCheckout: issues.length === 0 && lines.length > 0 };
}

const FIELDS = ["name", "line1", "line2", "city", "region", "postalCode", "country"] as const;

function postal(country: string, raw: string): string | null {
  const s = raw.toUpperCase();
  if (country === "US") {
    const m = /^(\d{5})(?:-?(\d{4}))?$/.exec(s);
    return m ? (m[2] ? `${m[1]}-${m[2]}` : m[1]) : null;
  }
  if (country === "CA") {
    const m = /^([A-Z]\d[A-Z]) ?(\d[A-Z]\d)$/.exec(s);
    return m ? `${m[1]} ${m[2]}` : null;
  }
  const c = s.replace(/ /g, "");
  return /^(?=.{5,7}$)[A-Z][A-Z0-9]*\d[A-Z]{2}$/.test(c) ? `${c.slice(0, -3)} ${c.slice(-3)}` : null;
}

export function validateAddress(input: Partial<Record<(typeof FIELDS)[number], string>>) {
  const a: Record<string, string> = {};
  for (const f of FIELDS) a[f] = (input[f] ?? "").trim().replace(/\s+/g, " ");
  const errors: Record<string, "required" | "invalid"> = {};
  a.country = a.country.toUpperCase();
  const known = ["US", "CA", "GB"].includes(a.country);
  for (const f of ["name", "line1", "city", "postalCode", "country"]) if (!a[f]) errors[f] = "required";
  if (a.country && !known) errors.country = "invalid";
  if (a.country === "US" || a.country === "CA") {
    a.region = a.region.toUpperCase();
    if (!a.region) errors.region = "required";
    else if (!/^[A-Z]{2}$/.test(a.region)) errors.region = "invalid";
  }
  if (known && a.postalCode) {
    const p = postal(a.country, a.postalCode);
    if (p === null) errors.postalCode = "invalid";
    else a.postalCode = p;
  }
  if (Object.keys(errors).length) return { ok: false as const, errors };
  for (const f of FIELDS) if (!a[f]) delete a[f];
  return { ok: true as const, address: a };
}

export function checkCard(number: string, expMonth: number, expYear: number, now: { year: number; month: number }) {
  const d = number.replace(/[ -]/g, "");
  const digits = /^\d+$/.test(d);
  let brand = "unknown";
  if (digits) {
    const four = Number(d.slice(0, 4));
    if (d.startsWith("4")) brand = "visa";
    else if (/^5[1-5]/.test(d) || (d.length >= 4 && four >= 2221 && four <= 2720)) brand = "mastercard";
    else if (/^3[47]/.test(d)) brand = "amex";
  }
  const lengths: Record<string, number[]> = { visa: [13, 16, 19], mastercard: [16], amex: [15], unknown: [12, 13, 14, 15, 16, 17, 18, 19] };
  const sum = digits ? [...d].reverse().reduce((s, c, i) => {
    const n = Number(c) * (i % 2 ? 2 : 1);
    return s + (n > 9 ? n - 9 : n);
  }, 0) : 1;
  const errors: string[] = [];
  if (!digits || !lengths[brand].includes(d.length) || sum % 10) errors.push("number");
  const year = expYear >= 0 && expYear <= 99 ? expYear + 2000 : expYear;
  if (!Number.isInteger(expMonth) || expMonth < 1 || expMonth > 12 || !Number.isInteger(expYear)) errors.push("expiryInvalid");
  else if (year < now.year || (year === now.year && expMonth < now.month)) errors.push("expired");
  return { brand, valid: errors.length === 0, errors };
}

export function allocateDiscount(lineTotals: number[], discountCents: number): number[] {
  if ([...lineTotals, discountCents].some((n) => !Number.isInteger(n) || n < 0)) throw new RangeError("amount");
  const sum = lineTotals.reduce((a, b) => a + b, 0);
  if (sum === 0) return lineTotals.map(() => 0);
  const d = Math.min(discountCents, sum);
  const out = lineTotals.map((t) => Math.floor((d * t) / sum));
  const order = lineTotals.map((t, i) => ({ i, r: (d * t) % sum })).sort((a, b) => b.r - a.r || a.i - b.i);
  const left = d - out.reduce((a, b) => a + b, 0);
  for (let k = 0; k < left; k++) out[order[k].i]++;
  return out;
}

type Order = { status: string; totalCents: number; paidCents: number; refundedCents: number };
type Event = { type: "pay" | "refund"; amountCents: number } | { type: "ship" | "deliver" | "cancel" };
const FROM: Record<string, string[]> = {
  pay: ["pending"], ship: ["paid"], deliver: ["shipped"], cancel: ["pending", "paid"], refund: ["paid", "shipped", "delivered"],
};

export function applyOrderEvent(order: Order, event: Event): Order {
  if (!FROM[event.type].includes(order.status)) {
    const e = new Error(`cannot ${event.type} from ${order.status}`);
    e.name = "InvalidTransitionError";
    throw e;
  }
  const o = { ...order };
  if (event.type === "ship") o.status = "shipped";
  else if (event.type === "deliver") o.status = "delivered";
  else if (event.type === "cancel") { o.status = "cancelled"; o.refundedCents = o.paidCents; }
  else {
    const n = event.amountCents;
    if (!posInt(n)) throw new RangeError("amount");
    if (event.type === "pay") {
      o.paidCents += n;
      if (o.paidCents > o.totalCents) throw new RangeError("overpayment");
      if (o.paidCents === o.totalCents) o.status = "paid";
    } else {
      o.refundedCents += n;
      if (o.refundedCents > o.paidCents) throw new RangeError("over-refund");
      if (o.refundedCents === o.paidCents) o.status = "refunded";
    }
  }
  return o;
}
