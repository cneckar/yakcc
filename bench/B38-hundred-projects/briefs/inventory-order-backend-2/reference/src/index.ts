export type Lot = { lotId: string; quantity: number; expiresOn: string | null; receivedOn: string };
export type Reservation = { id: string; sku: string; quantity: number; status: "held" | "confirmed"; expiresAt: number };
export type Backorder = { orderId: string; sku: string; quantity: number; priority: number; placedAt: number };
export type OrderLine = { ordered: number; shipped: number; cancelled: number; returned: number };
export type StockItem = { sku: string; onHand: number; reserved: number; incoming: number; reorderPoint: number; targetLevel: number; packSize: number };

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const count = (n: number) => Number.isInteger(n) && n >= 0;
function check(ok: boolean, msg: string): void {
  if (!ok) throw new RangeError(msg);
}

export function pickLots(lots: Lot[], quantity: number, today: string) {
  check(count(quantity) && quantity > 0, "quantity");
  check(lots.every((l) => count(l.quantity)), "lot quantity");
  check(new Set(lots.map((l) => l.lotId)).size === lots.length, "duplicate lot");
  const usable = lots
    .filter((l) => l.quantity > 0 && (l.expiresOn === null || l.expiresOn > today))
    .sort((a, b) =>
      cmp(a.expiresOn ?? "~", b.expiresOn ?? "~") || cmp(a.receivedOn, b.receivedOn) || cmp(a.lotId, b.lotId));
  const picks: { lotId: string; quantity: number }[] = [];
  let left = quantity;
  for (const l of usable) {
    if (left === 0) break;
    const take = Math.min(left, l.quantity);
    picks.push({ lotId: l.lotId, quantity: take });
    left -= take;
  }
  return { picks, shortfall: left };
}

export function releaseExpired(reservations: Reservation[], now: number) {
  const active: Reservation[] = [];
  const expiredIds: string[] = [];
  const released: Record<string, number> = {};
  for (const r of reservations) {
    if (r.status === "held" && r.expiresAt <= now) {
      expiredIds.push(r.id);
      released[r.sku] = (released[r.sku] ?? 0) + r.quantity;
    } else active.push(r);
  }
  return { active, expiredIds, released };
}

export function fillBackorders(backorders: Backorder[], incoming: Record<string, number>) {
  check(backorders.every((b) => count(b.quantity) && b.quantity > 0), "backorder quantity");
  check(Object.values(incoming).every(count), "incoming");
  const leftover: Record<string, number> = { ...incoming };
  const fills: { orderId: string; sku: string; quantity: number }[] = [];
  const remaining: Backorder[] = [];
  const queue = [...backorders].sort((a, b) =>
    b.priority - a.priority || a.placedAt - b.placedAt || cmp(a.orderId, b.orderId) || cmp(a.sku, b.sku));
  for (const b of queue) {
    const take = Math.min(b.quantity, leftover[b.sku] ?? 0);
    if (take > 0) {
      leftover[b.sku]! -= take;
      fills.push({ orderId: b.orderId, sku: b.sku, quantity: take });
    }
    if (take < b.quantity) remaining.push({ ...b, quantity: b.quantity - take });
  }
  return { fills, remaining, leftover };
}

export function orderStatus(lines: OrderLine[]) {
  check(lines.length > 0, "no lines");
  const t = { ordered: 0, shipped: 0, cancelled: 0, returned: 0 };
  for (const l of lines) {
    check([l.ordered, l.shipped, l.cancelled, l.returned].every(count), "line value");
    check(l.ordered >= 1 && l.shipped + l.cancelled <= l.ordered && l.returned <= l.shipped, "line totals");
    t.ordered += l.ordered;
    t.shipped += l.shipped;
    t.cancelled += l.cancelled;
    t.returned += l.returned;
  }
  const done = t.shipped + t.cancelled === t.ordered;
  if (t.cancelled === t.ordered) return "cancelled";
  if (done && t.shipped > 0 && t.returned === t.shipped) return "returned";
  if (done) return "fulfilled";
  return t.shipped > 0 ? "partially_shipped" : "open";
}

export function reorderPlan(items: StockItem[]) {
  for (const i of items) {
    check(count(i.packSize) && i.packSize > 0, "packSize");
    check(i.targetLevel >= i.reorderPoint, "targetLevel");
  }
  return items
    .map((i) => {
      const projected = i.onHand - i.reserved + i.incoming;
      const orderQuantity = Math.ceil((i.targetLevel - projected) / i.packSize) * i.packSize;
      return { i, projected, orderQuantity };
    })
    .filter((x) => x.projected <= x.i.reorderPoint && x.orderQuantity > 0)
    .sort((a, b) => a.projected - a.i.reorderPoint - (b.projected - b.i.reorderPoint) || cmp(a.i.sku, b.i.sku))
    .map((x) => ({ sku: x.i.sku, projected: x.projected, orderQuantity: x.orderQuantity }));
}

export function reconcileCount(expected: Record<string, number>, scans: { sku: string; quantity: number }[], tolerance: number) {
  check(count(tolerance), "tolerance");
  const totals = new Map<string, number>();
  for (const s of scans) totals.set(s.sku, (totals.get(s.sku) ?? 0) + s.quantity);
  check([...totals.values()].every((v) => v >= 0), "negative count");
  let netVariance = 0;
  const skus = [...new Set([...Object.keys(expected), ...totals.keys()])].sort(cmp);
  const lines = skus.map((sku) => {
    const exp = Object.hasOwn(expected, sku) ? expected[sku]! : 0;
    const counted = totals.get(sku) ?? null;
    if (counted === null) return { sku, expected: exp, counted, variance: null, action: "uncounted" as const };
    const variance = counted - exp;
    netVariance += variance;
    const action = variance === 0 ? ("match" as const) : Math.abs(variance) <= tolerance ? ("adjust" as const) : ("recount" as const);
    return { sku, expected: exp, counted, variance, action };
  });
  return { lines, netVariance };
}
