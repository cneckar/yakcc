type Status = "confirmed" | "cancelled";
type Hold = { slotId: string; customerId: string; expiresAt: number };
type Slot = { id: string; start: number; remaining: number };

const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function findConflicts(
  candidate: { start: number; end: number },
  bookings: { id: string; start: number; end: number; status: Status }[],
  buffer: number,
  ignoreId?: string,
): string[] {
  if (candidate.end <= candidate.start || buffer < 0) throw new RangeError("invalid input");
  return bookings
    .filter((b) => b.status === "confirmed" && b.id !== ignoreId &&
      candidate.start < b.end + buffer && b.start < candidate.end + buffer)
    .sort((a, b) => a.start - b.start || byId(a.id, b.id))
    .map((b) => b.id);
}

export function checkReschedule(
  booking: { start: number; status: Status; rescheduleCount: number },
  newStart: number,
  now: number,
  policy: { minNotice: number; maxReschedules: number; maxAdvance: number },
) {
  const no = (reason: string) => ({ ok: false as const, reason });
  if (booking.status === "cancelled") return no("cancelled");
  if (now >= booking.start) return no("already-started");
  if (booking.start - now < policy.minNotice) return no("too-late");
  if (booking.rescheduleCount >= policy.maxReschedules) return no("limit-reached");
  if (newStart === booking.start) return no("same-time");
  if (newStart - now < policy.minNotice) return no("too-soon");
  if (newStart - now > policy.maxAdvance) return no("too-far");
  return { ok: true as const };
}

export function placeHold(holds: Hold[], request: { slotId: string; customerId: string }, now: number, ttl: number) {
  if (ttl <= 0) throw new RangeError("ttl must be positive");
  const others = holds.filter((h) => h.expiresAt > now && h.customerId !== request.customerId);
  const blocking = others.find((h) => h.slotId === request.slotId);
  if (blocking) return { ok: false as const, heldUntil: blocking.expiresAt };
  const { slotId, customerId } = request;
  return { ok: true as const, holds: [...others, { slotId, customerId, expiresAt: now + ttl }] };
}

export function diffSlots(previous: Slot[], next: Slot[]) {
  const index = (s: Slot[]) => new Map(s.filter((x) => x.remaining > 0).map((x) => [x.id, x]));
  const a = index(previous);
  const b = index(next);
  const ids = (s: Slot[]) => s.sort((x, y) => x.start - y.start || byId(x.id, y.id)).map((x) => x.id);
  return {
    added: ids([...b.values()].filter((x) => !a.has(x.id))),
    removed: ids([...a.values()].filter((x) => !b.has(x.id))),
    changed: ids([...b.values()].filter((x) => {
      const old = a.get(x.id);
      return old && (old.start !== x.start || old.remaining !== x.remaining);
    })),
  };
}

export function suggestAlternatives(requestedStart: number, freeStarts: number[], limit: number, now: number): number[] {
  if (!Number.isInteger(limit) || limit < 0) throw new RangeError("invalid limit");
  return [...new Set(freeStarts)]
    .filter((s) => s > now && s !== requestedStart)
    .sort((a, b) => Math.abs(a - requestedStart) - Math.abs(b - requestedStart) || a - b)
    .slice(0, limit)
    .sort((a, b) => a - b);
}

export function formatTimeUntil(start: number, now: number): string {
  const d = start - now;
  if (d <= 0) return "now";
  const days = Math.floor(d / 1440);
  const h = Math.floor((d % 1440) / 60);
  const m = d % 60;
  if (days) return h ? `in ${days}d ${h}h` : `in ${days}d`;
  if (h) return m ? `in ${h}h ${m}m` : `in ${h}h`;
  return `in ${m}m`;
}
