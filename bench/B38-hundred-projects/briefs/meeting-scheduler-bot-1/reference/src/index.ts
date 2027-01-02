export type Interval = { start: number; end: number };
export type WorkingHours = { offsetMinutes: number; startMinute: number; endMinute: number; days: number[] };
export type Event = { id: string; title: string; start: number; end: number; attendees: string[] };
type Part = "morning" | "afternoon" | null;

const DAY = 1440;
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const weekday = (d: number) => (((d + 4) % 7) + 7) % 7;
const pad = (n: number) => String(n).padStart(2, "0");

export function parseRequest(text: string) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean).map((w) => w.replace(/[,.!?;:]+$/, ""));
  const attendees = [...new Set(words.filter((w) => /^@[a-z0-9_.-]+$/.test(w)).map((w) => w.slice(1)))];
  let duration: number | null = null;
  for (let i = 0; i < words.length && duration === null; i++) {
    const combined = /^(\d+)h(\d+)m$/.exec(words[i]);
    if (combined) {
      duration = Number(combined[1]) * 60 + Number(combined[2]);
      break;
    }
    const s = /^\d+$/.test(words[i]) ? `${words[i]}${words[i + 1] ?? ""}` : words[i];
    const m = /^(\d+)(?:(h|hr|hrs|hour|hours)|(m|min|mins|minute|minutes))$/.exec(s);
    if (m) duration = Number(m[1]) * (m[2] ? 60 : 1);
  }
  const durationMinutes = duration ?? 30;
  if (!attendees.length) throw new Error("no attendees");
  if (durationMinutes <= 0 || durationMinutes > 480) throw new Error("invalid duration");
  const day = words.find((w) => w === "today" || w === "tomorrow" || WEEKDAYS.includes(w)) ?? null;
  const part = (words.find((w) => w === "morning" || w === "afternoon") ?? null) as Part;
  return { durationMinutes, attendees, day, part };
}

export function resolveWindow(day: string | null, part: Part, now: number, offsetMinutes: number): Interval[] {
  const today = Math.floor((now + offsetMinutes) / DAY);
  let dates: number[];
  if (day === null) dates = Array.from({ length: 7 }, (_, i) => today + i);
  else if (day === "today") dates = [today];
  else if (day === "tomorrow") dates = [today + 1];
  else dates = [today + ((WEEKDAYS.indexOf(day) - weekday(today) + 7) % 7)];
  return dates
    .map((d) => {
      const base = d * DAY - offsetMinutes;
      return {
        start: Math.max(now, base + (part === "afternoon" ? 720 : 0)),
        end: base + (part === "morning" ? 720 : DAY),
      };
    })
    .filter((i) => i.end > i.start);
}

export function mergeIntervals(intervals: Interval[]): Interval[] {
  if (intervals.some((i) => i.end < i.start)) throw new RangeError("end before start");
  const out: Interval[] = [];
  for (const i of intervals.filter((i) => i.end > i.start).sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1];
    if (last && i.start <= last.end) last.end = Math.max(last.end, i.end);
    else out.push({ start: i.start, end: i.end });
  }
  return out;
}

function intersect(a: Interval[], b: Interval[]): Interval[] {
  const parts = a.flatMap((x) => b.map((y) => ({ start: Math.max(x.start, y.start), end: Math.min(x.end, y.end) })));
  return mergeIntervals(parts.filter((i) => i.end > i.start));
}

export function workingIntervals(window: Interval, hours: WorkingHours): Interval[] {
  const { offsetMinutes: off, startMinute: s, endMinute: e, days } = hours;
  if (!(s >= 0 && s < e && e <= DAY)) throw new RangeError("bad working hours");
  const all: Interval[] = [];
  for (let d = Math.floor((window.start + off) / DAY); d * DAY - off < window.end; d++) {
    if (days.includes(weekday(d))) all.push({ start: d * DAY + s - off, end: d * DAY + e - off });
  }
  return intersect(all, [window]);
}

export function findCommonFree(
  window: Interval,
  people: { hours: WorkingHours; busy: Interval[] }[],
  minDuration: number,
): Interval[] {
  if (!people.length) throw new RangeError("no people");
  let free = [window];
  for (const p of people) free = intersect(free, workingIntervals(window, p.hours));
  const gaps: Interval[] = [];
  let cursor = window.start;
  for (const b of mergeIntervals(people.flatMap((p) => p.busy))) {
    if (b.start > cursor) gaps.push({ start: cursor, end: b.start });
    cursor = Math.max(cursor, b.end);
  }
  if (window.end > cursor) gaps.push({ start: cursor, end: window.end });
  return intersect(free, gaps).filter((i) => i.end - i.start >= minDuration);
}

export function proposeSlots(
  free: Interval[],
  options: { duration: number; step: number; limit: number; offsetMinutes: number; preferredMinute?: number },
): Interval[] {
  const { duration, step, limit, offsetMinutes: off, preferredMinute } = options;
  if (![duration, step, limit].every((n) => Number.isInteger(n) && n > 0)) throw new RangeError("bad options");
  const candidates: Interval[] = [];
  for (const f of free) {
    for (let t = Math.ceil((f.start + off) / step) * step - off; t + duration <= f.end; t += step) {
      candidates.push({ start: t, end: t + duration });
    }
  }
  const score = (i: Interval) =>
    preferredMinute === undefined ? 0 : Math.abs(((((i.start + off) % DAY) + DAY) % DAY) - preferredMinute);
  candidates.sort((a, b) => score(a) - score(b) || a.start - b.start);
  const taken: Interval[] = [];
  for (const c of candidates) {
    if (taken.length === limit) break;
    if (taken.every((t) => c.end <= t.start || c.start >= t.end)) taken.push(c);
  }
  return taken;
}

export function bookMeeting(events: Event[], request: Event) {
  if (request.end <= request.start) throw new RangeError("empty meeting");
  const none: string[] = [];
  if (events.some((e) => e.id === request.id)) return { status: "duplicate", events, conflicts: none };
  const overlapping = events.filter((e) => e.start < request.end && request.start < e.end);
  const busy = request.attendees.filter((a) => overlapping.some((e) => e.attendees.includes(a)));
  if (busy.length) return { status: "conflict", events, conflicts: [...new Set(busy)].sort() };
  return { status: "booked", events: [...events, request], conflicts: none };
}

export function formatSlot(slot: Interval, offsetMinutes: number): string {
  const start = slot.start + offsetMinutes;
  const end = slot.end + offsetMinutes;
  const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const date = (d: number) => `${names[weekday(d)]} ${new Date(d * DAY * 60000).toISOString().slice(0, 10)}`;
  const time = (m: number) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
  const d1 = Math.floor(start / DAY);
  const zone = `(UTC${offsetMinutes < 0 ? "-" : "+"}${time(Math.abs(offsetMinutes))})`;
  const head = `${date(d1)} ${time(start - d1 * DAY)}`;
  if (end - d1 * DAY <= DAY) return `${head}-${time(end - d1 * DAY)} ${zone}`;
  const d2 = Math.floor(end / DAY);
  return `${head} - ${date(d2)} ${time(end - d2 * DAY)} ${zone}`;
}
