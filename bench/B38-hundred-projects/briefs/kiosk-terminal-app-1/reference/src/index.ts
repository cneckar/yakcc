export function formatMoney(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new RangeError("cents");
  const a = Math.abs(cents);
  const whole = String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${cents < 0 ? "-" : ""}$${whole}.${String(a % 100).padStart(2, "0")}`;
}

type Line = { unitPrice: number; quantity: number; taxRateBp: number };
type Totals = { subtotal: number; discount: number; tax: number; total: number };

function int(n: number, min: number, max = Number.MAX_SAFE_INTEGER): void {
  if (!Number.isInteger(n) || n < min || n > max) throw new RangeError(String(n));
}
const part = (n: number, bp: number) => Math.floor((n * bp + 5000) / 10000);

export function computeTotals(lines: Line[], discountBp = 0): Totals {
  int(discountBp, 0, 10000);
  const groups = new Map<number, number>();
  for (const l of lines) {
    int(l.unitPrice, 0);
    int(l.quantity, 1);
    int(l.taxRateBp, 0);
    groups.set(l.taxRateBp, (groups.get(l.taxRateBp) ?? 0) + l.unitPrice * l.quantity);
  }
  let subtotal = 0, discount = 0, tax = 0;
  for (const [rate, gross] of groups) {
    const d = part(gross, discountBp);
    subtotal += gross;
    discount += d;
    tax += part(gross - d, rate);
  }
  return { subtotal, discount, tax, total: subtotal - discount + tax };
}

type Receipt = { header: string[]; items: { name: string; quantity: number; amount: number }[]; totals: Totals };

function wrap(text: string, w: number): string[] {
  const out: string[] = [];
  let cur = "";
  for (let word of text.split(/\s+/).filter(Boolean)) {
    if (word.length > w) {
      if (cur) out.push(cur);
      while (word.length > w) {
        out.push(word.slice(0, w));
        word = word.slice(w);
      }
      cur = word;
    } else if (!cur) cur = word;
    else if (cur.length + 1 + word.length <= w) cur += " " + word;
    else {
      out.push(cur);
      cur = word;
    }
  }
  if (cur) out.push(cur);
  return out;
}

export function renderReceipt(receipt: Receipt, width: number): string[] {
  int(width, 20);
  const row = (l: string, r: string) => l + r.padStart(width - l.length);
  const sep = "-".repeat(width);
  const out = receipt.header.map((h) => {
    const t = h.trim().slice(0, width).trimEnd();
    return t ? " ".repeat(Math.floor((width - t.length) / 2)) + t : "";
  });
  out.push(sep);
  for (const it of receipt.items) {
    const amount = formatMoney(it.amount);
    const label = it.quantity === 1 ? it.name : `${it.quantity} x ${it.name}`;
    const [first, ...rest] = wrap(label, width - amount.length - 1);
    out.push(row(first, amount), ...rest);
  }
  const t = receipt.totals;
  out.push(sep, row("Subtotal", formatMoney(t.subtotal)));
  if (t.discount > 0) out.push(row("Discount", formatMoney(-t.discount)));
  out.push(row("Tax", formatMoney(t.tax)), row("TOTAL", formatMoney(t.total)));
  return out;
}

export function parseTrack2(track: string, now: { year: number; month: number }) {
  const fail = (error: "format" | "luhn" | "expired") => ({ ok: false as const, error });
  const m = /^;(\d{12,19})=(\d{2})(\d{2})\d{3}\d*\?$/.exec(track.trim());
  if (!m) return fail("format");
  const [, pan, yy, mm] = m;
  const expiryYear = 2000 + Number(yy);
  const expiryMonth = Number(mm);
  if (expiryMonth < 1 || expiryMonth > 12) return fail("format");
  let sum = 0;
  [...pan].reverse().forEach((c, i) => {
    let d = Number(c) * (i % 2 ? 2 : 1);
    if (d > 9) d -= 9;
    sum += d;
  });
  if (sum % 10) return fail("luhn");
  if (expiryYear * 12 + expiryMonth < now.year * 12 + now.month) return fail("expired");
  const last4 = pan.slice(-4);
  return { ok: true as const, maskedPan: last4.padStart(pan.length, "*"), last4, expiryMonth, expiryYear };
}

type Screen = "idle" | "cart" | "payment" | "printing" | "done";
type State = { screen: Screen; items: number; lastActivity: number };

export function stepSession(state: State, event: { type: string; at: number }): State {
  const { screen, items } = state;
  const { type, at } = event;
  const to = (s: Screen, n = items): State => ({ screen: s, items: s === "idle" ? 0 : n, lastActivity: at });
  if (type === "tick") {
    const quiet = at - state.lastActivity;
    if (screen === "cart" && quiet >= 60000) return to("idle");
    if (screen === "payment" && quiet >= 120000) return to("cart");
    if (screen === "done" && quiet >= 10000) return to("idle");
    return state;
  }
  if (screen === "idle" && type === "start") return to("cart", 0);
  if (screen === "cart") {
    if (type === "add") return to("cart", items + 1);
    if (type === "remove" && items > 0) return to("cart", items - 1);
    if (type === "checkout" && items > 0) return to("payment");
    if (type === "cancel") return to("idle");
  }
  if (screen === "payment") {
    if (type === "paymentApproved") return to("printing");
    if (type === "paymentDeclined" || type === "cancel") return to("cart");
  }
  if (screen === "printing" && type === "printed") return to("done");
  return state;
}

const FLAGS: [string, number][] = [
  ["paperOut", 4], ["coverOpen", 2], ["cutterError", 16], ["overheated", 32], ["offline", 1], ["paperLow", 8],
];

export function decodePrinterStatus(status: number) {
  int(status, 0, 255);
  const problems = FLAGS.filter(([, bit]) => status & bit).map(([name]) => name);
  return { canPrint: problems.every((p) => p === "paperLow"), problems };
}
