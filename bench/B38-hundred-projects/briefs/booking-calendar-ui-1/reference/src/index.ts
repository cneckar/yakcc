export type Slot = { start: string; end: string };

const MIN = 60_000;
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (t: number) => new Date(t).toISOString().slice(0, 19) + "Z";

function ms(s: string): number {
  const t = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(s) ? Date.parse(s) : NaN;
  if (Number.isNaN(t) || iso(t) !== s) throw new RangeError(`bad instant: ${s}`);
  return t;
}

function span(s: Slot): [number, number] {
  const a = ms(s.start), b = ms(s.end);
  if (b <= a) throw new RangeError("end must be after start");
  return [a, b];
}

function formatter(timeZone: string) {
  if (typeof timeZone !== "string" || !timeZone) throw new RangeError("bad zone");
  return new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
}

function offsetAt(t: number, timeZone: string): number {
  const p: Record<string, number> = {};
  for (const x of formatter(timeZone).formatToParts(t)) p[x.type] = Number(x.value);
  return (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - t) / MIN;
}

export function toLocal(instant: string, timeZone: string) {
  const t = ms(instant);
  const offsetMinutes = Math.round(offsetAt(t, timeZone));
  const local = iso(t + offsetMinutes * MIN);
  return { date: local.slice(0, 10), time: local.slice(11, 16), offsetMinutes };
}

export function toInstant(date: string, time: string, timeZone: string): string {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new RangeError("bad time");
  const wall = ms(`${date}T${time}:00Z`);
  const before = offsetAt(wall - 86_400_000, timeZone);
  const after = offsetAt(wall + 86_400_000, timeZone);
  const valid = [before, after]
    .map((o) => wall - o * MIN)
    .filter((t) => t + offsetAt(t, timeZone) * MIN === wall);
  return iso(valid.length ? Math.min(...valid) : wall - before * MIN);
}

function count(n: number, min: number) {
  if (!Number.isInteger(n) || n < min) throw new RangeError("bad number");
  return n;
}

export function generateSlots(o: {
  date: string; timeZone: string; open: string; close: string; durationMinutes: number; stepMinutes?: number;
}): Slot[] {
  const a = ms(toInstant(o.date, o.open, o.timeZone));
  const b = ms(toInstant(o.date, o.close, o.timeZone));
  if (o.close <= o.open) throw new RangeError("close must be after open");
  const d = count(o.durationMinutes, 1) * MIN;
  const step = count(o.stepMinutes ?? o.durationMinutes, 1) * MIN;
  const out: Slot[] = [];
  for (let t = a; t + d <= b; t += step) out.push({ start: iso(t), end: iso(t + d) });
  return out;
}

const overlaps = (a: number, b: number, busy: [number, number][], buf: number) =>
  busy.some(([x, y]) => a < y + buf && b > x - buf);

export function availableSlots(
  slots: Slot[], busy: Slot[], rules: { now: string; minNoticeMinutes?: number; bufferMinutes?: number },
): Slot[] {
  const earliest = ms(rules.now) + count(rules.minNoticeMinutes ?? 0, 0) * MIN;
  const buf = count(rules.bufferMinutes ?? 0, 0) * MIN;
  const taken = busy.map(span);
  return slots.filter((s) => {
    const [a, b] = span(s);
    return a >= earliest && !overlaps(a, b, taken, buf);
  });
}

export function groupByDay(slots: Slot[], timeZone: string) {
  formatter(timeZone);
  slots.forEach(span);
  const sorted = [...slots].sort((x, y) => ms(x.start) - ms(y.start) || ms(x.end) - ms(y.end));
  const days = new Map<string, Slot[]>();
  for (const s of sorted) {
    const { date } = toLocal(s.start, timeZone);
    if (!days.has(date)) days.set(date, []);
    days.get(date)!.push(s);
  }
  return [...days].sort(([a], [b]) => a.localeCompare(b)).map(([date, slots]) => ({ date, slots }));
}

const offsetLabel = (m: number) =>
  `UTC${m < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(m) / 60))}:${pad(Math.abs(m) % 60)}`;

export function formatSlot(slot: Slot, timeZone: string): string {
  span(slot);
  const a = toLocal(slot.start, timeZone), b = toLocal(slot.end, timeZone);
  const days = (Date.parse(b.date) - Date.parse(a.date)) / 86_400_000;
  const end = b.time + (days > 0 ? `+${days}` : "");
  return a.offsetMinutes === b.offsetMinutes
    ? `${a.date} ${a.time}–${end} ${offsetLabel(a.offsetMinutes)}`
    : `${a.date} ${a.time} ${offsetLabel(a.offsetMinutes)}–${end} ${offsetLabel(b.offsetMinutes)}`;
}

export function checkReschedule(
  booking: Slot, newStart: string,
  rules: { now: string; busy: Slot[]; cutoffMinutes?: number; minNoticeMinutes?: number; bufferMinutes?: number },
) {
  const [a, b] = span(booking);
  const start = ms(newStart), now = ms(rules.now);
  const cutoff = count(rules.cutoffMinutes ?? 0, 0) * MIN;
  const notice = count(rules.minNoticeMinutes ?? 0, 0) * MIN;
  const buf = count(rules.bufferMinutes ?? 0, 0) * MIN;
  const taken = rules.busy.map(span).filter(([x, y]) => x !== a || y !== b);
  const no = (reason: "too-late" | "unchanged" | "too-soon" | "conflict") => ({ ok: false as const, reason });
  if (a - now < cutoff) return no("too-late");
  if (start === a) return no("unchanged");
  if (start < now + notice) return no("too-soon");
  const end = start + (b - a);
  if (overlaps(start, end, taken, buf)) return no("conflict");
  return { ok: true as const, slot: { start: iso(start), end: iso(end) } };
}
