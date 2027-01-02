export type Stock = Record<string, { onHand: number; reserved: number }>;
export type Line = { sku: string; quantity: number };

const isCount = (n: number) => Number.isInteger(n) && n >= 0;
const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function merge(lines: Line[]): Line[] {
  const totals = new Map<string, number>();
  for (const { sku, quantity } of lines) {
    if (!isCount(quantity) || quantity === 0) throw new RangeError("bad quantity");
    totals.set(sku, (totals.get(sku) ?? 0) + quantity);
  }
  return [...totals].map(([sku, quantity]) => ({ sku, quantity }));
}

const copy = (s: Stock): Stock =>
  Object.fromEntries(Object.entries(s).map(([k, v]) => [k, { ...v }]));

export function reserveStock(stock: Stock, lines: Line[]) {
  const next = copy(stock);
  const shortages: { sku: string; requested: number; available: number }[] = [];
  for (const { sku, quantity } of merge(lines)) {
    const e = Object.hasOwn(next, sku) ? next[sku] : undefined;
    const available = e ? e.onHand - e.reserved : 0;
    if (!e || quantity > available) shortages.push({ sku, requested: quantity, available });
    else e.reserved += quantity;
  }
  return shortages.length ? { ok: false as const, shortages } : { ok: true as const, stock: next };
}

export function settleReservation(stock: Stock, lines: Line[], action: "release" | "ship"): Stock {
  const next = copy(stock);
  for (const { sku, quantity } of merge(lines)) {
    const e = Object.hasOwn(next, sku) ? next[sku] : undefined;
    if (!e || quantity > e.reserved) throw new Error(`not reserved: ${sku}`);
    e.reserved -= quantity;
    if (action === "ship") e.onHand -= quantity;
  }
  return next;
}

const table: Record<string, [string, string | null]> = {
  "pending:reserve": ["reserved", "reserve"],
  "reserved:pay": ["paid", null],
  "paid:pick": ["picking", null],
  "picking:ship": ["shipped", "ship"],
  "shipped:deliver": ["delivered", null],
  "delivered:return": ["returned", "restock"],
  "pending:cancel": ["cancelled", null],
  "reserved:cancel": ["cancelled", "release"],
  "paid:cancel": ["cancelled", "release"],
  "picking:cancel": ["cancelled", "release"],
};

export function transitionOrder(status: string, event: string) {
  const key = `${status}:${event}`;
  if (!Object.hasOwn(table, key)) throw new Error(`invalid transition ${key}`);
  const [next, stockAction] = table[key];
  return { status: next, stockAction };
}

type PricedLine = { quantity: number; unitPriceCents: number };
type TotalOptions = {
  discountBps?: number;
  taxRateBps?: number;
  shippingCents?: number;
  freeShippingThresholdCents?: number;
};

export function calculateOrderTotal(lines: PricedLine[], options: TotalOptions = {}) {
  const { discountBps = 0, taxRateBps = 0, shippingCents = 0, freeShippingThresholdCents } = options;
  if (!isCount(discountBps) || discountBps > 10000 || !isCount(taxRateBps) || !isCount(shippingCents))
    throw new RangeError("bad option");
  let subtotalCents = 0;
  for (const l of lines) {
    if (!isCount(l.quantity) || l.quantity === 0 || !isCount(l.unitPriceCents)) throw new RangeError("bad line");
    subtotalCents += l.quantity * l.unitPriceCents;
  }
  const discountCents = Math.round((subtotalCents * discountBps) / 10000);
  const net = subtotalCents - discountCents;
  const taxCents = Math.round((net * taxRateBps) / 10000);
  const free = lines.length === 0 || (freeShippingThresholdCents !== undefined && net >= freeShippingThresholdCents);
  const ship = free ? 0 : shippingCents;
  return { subtotalCents, discountCents, taxCents, shippingCents: ship, totalCents: net + taxCents + ship };
}

type Warehouse = { id: string; priority: number; available: Record<string, number> };

export function allocateShipment(warehouses: Warehouse[], lines: Line[]) {
  const wanted = merge(lines);
  const allocations: { warehouseId: string; lines: Line[] }[] = [];
  if (!wanted.length) return { allocations, unfilled: [] as Line[] };
  const ranked = [...warehouses].sort((a, b) => a.priority - b.priority || byCode(a.id, b.id));
  const has = (w: Warehouse, sku: string) => (Object.hasOwn(w.available, sku) ? w.available[sku] : 0);
  const single = ranked.find((w) => wanted.every((l) => has(w, l.sku) >= l.quantity));
  const remaining = wanted.map((l) => ({ ...l }));
  for (const w of single ? [single] : ranked) {
    const taken: Line[] = [];
    for (const l of remaining) {
      const quantity = Math.min(l.quantity, has(w, l.sku));
      if (quantity > 0) {
        taken.push({ sku: l.sku, quantity });
        l.quantity -= quantity;
      }
    }
    if (taken.length) allocations.push({ warehouseId: w.id, lines: taken });
  }
  return { allocations, unfilled: remaining.filter((l) => l.quantity > 0) };
}

type ReorderItem = {
  sku: string;
  onHand: number;
  reserved: number;
  incoming: number;
  reorderPoint: number;
  targetLevel: number;
  packSize: number;
};

export function reorderSuggestions(items: ReorderItem[]) {
  if (items.some((i) => !isCount(i.packSize) || i.packSize === 0)) throw new RangeError("bad pack size");
  return items
    .map((i) => ({ ...i, projected: i.onHand - i.reserved + i.incoming }))
    .filter((i) => i.projected <= i.reorderPoint && i.projected < i.targetLevel)
    .sort((a, b) => a.projected - a.reorderPoint - (b.projected - b.reorderPoint) || byCode(a.sku, b.sku))
    .map((i) => ({ sku: i.sku, quantity: Math.ceil((i.targetLevel - i.projected) / i.packSize) * i.packSize }));
}

type Reservation = { id: string; sku: string; quantity: number; expiresAt: number };

export function expireReservations(reservations: Reservation[], now: number) {
  const active = reservations.filter((r) => r.expiresAt > now);
  const expired = reservations.filter((r) => r.expiresAt <= now);
  const released: Record<string, number> = {};
  for (const r of expired) released[r.sku] = (released[r.sku] ?? 0) + r.quantity;
  return { active, expired, released };
}
