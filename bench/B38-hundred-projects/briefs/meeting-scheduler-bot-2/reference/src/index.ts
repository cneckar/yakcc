export type Slot = { start: number; end: number };
export type Person = { handle: string; email: string; aliases?: string[] };
export type Room = { id: string; capacity: number; busy: Slot[] };
export type Reply = { type: "select"; index: number } | { type: "cancel" } | { type: "more" } | { type: "unknown" };

export function parseDuration(text: string): number | null {
  const s = text.trim().toLowerCase();
  const H = "(?:hours|hour|hrs|hr|h)", M = "(?:minutes|minute|mins|min|m)";
  let m: RegExpExecArray | null;
  let v: number;
  if ((m = new RegExp(`^(\\d+)\\s*${M}$`).exec(s))) v = Number(m[1]);
  else if ((m = new RegExp(`^(\\d+(?:\\.\\d+)?)\\s*${H}$`).exec(s))) {
    const [whole, frac = ""] = m[1].split(".");
    v = (Number(whole + frac) * 60) / 10 ** frac.length;
  }
  else if ((m = new RegExp(`^(\\d+)\\s*${H}\\s*(\\d+)\\s*${M}?$`).exec(s))) {
    if (Number(m[2]) > 59) return null;
    v = Number(m[1]) * 60 + Number(m[2]);
  } else return null;
  return Number.isInteger(v) && v >= 1 && v <= 480 ? v : null;
}

const strip = (t: string) => t.replace(/[,;:!?.]+$/, "");

export function parseRequest(text: string) {
  const q = /"([^"]*)"/.exec(text);
  const title = q?.[1].trim() || "Meeting";
  const rest = q ? text.replace(q[0], () => " ") : text;
  const tokens = rest.split(/\s+/).filter(Boolean);
  const attendees: string[] = [];
  for (const t of tokens) {
    const m = /^@([A-Za-z0-9._-]+)$/.exec(strip(t));
    if (m && !attendees.includes(m[1].toLowerCase())) attendees.push(m[1].toLowerCase());
  }
  let durationMinutes: number | null = null;
  for (let i = 0; i < tokens.length && durationMinutes === null; i++) {
    if (tokens[i].toLowerCase() !== "for") continue;
    for (let n = 4; n >= 1 && durationMinutes === null; n--) {
      const run = tokens.slice(i + 1, i + 1 + n);
      if (run.length !== n) continue;
      run[n - 1] = strip(run[n - 1]);
      durationMinutes = parseDuration(run.join(" "));
    }
  }
  return { attendees, durationMinutes: durationMinutes ?? 30, title };
}

export function resolveAttendees(handles: string[], directory: Person[], requesterHandle: string) {
  const find = (name: string): string | null => {
    const n = name.toLowerCase();
    const h = directory.find((p) => p.handle.toLowerCase() === n);
    if (h) return h.email;
    const a = directory.filter((p) => p.aliases?.some((x) => x.toLowerCase() === n));
    return new Set(a.map((p) => p.email.toLowerCase())).size === 1 ? a[0].email : null;
  };
  const me = find(requesterHandle);
  if (me === null) throw new Error("unknown requester");
  const emails = [me];
  const unknown: string[] = [];
  for (const name of handles) {
    const e = find(name);
    if (e === null) {
      if (!unknown.includes(name.toLowerCase())) unknown.push(name.toLowerCase());
    } else if (!emails.some((x) => x.toLowerCase() === e.toLowerCase())) emails.push(e);
  }
  return { emails, unknown };
}

const mod = (a: number, b: number) => ((a % b) + b) % b;
const overlaps = (a: Slot, b: Slot) => a.start < b.end && b.start < a.end;

export function rankSlots(
  slots: Slot[],
  o: { utcOffsetMinutes: number; preferredStartMinute: number; preferredEndMinute: number; limit: number },
): Slot[] {
  if (!Number.isInteger(o.limit) || o.limit < 1) throw new RangeError("limit");
  if (slots.some((s) => s.end <= s.start)) throw new RangeError("slot");
  const scored = slots.map((s) => {
    let out = 0;
    for (let t = s.start; t < s.end; t++) {
      const x = mod(t + o.utcOffsetMinutes, 1440);
      if (x < o.preferredStartMinute || x >= o.preferredEndMinute) out++;
    }
    return { s, out, odd: mod(s.start + o.utcOffsetMinutes, 30) === 0 ? 0 : 1 };
  });
  scored.sort((a, b) => a.out - b.out || a.odd - b.odd || a.s.start - b.s.start);
  const kept: Slot[] = [];
  for (const { s } of scored) {
    if (kept.length === o.limit) break;
    if (!kept.some((k) => overlaps(k, s))) kept.push(s);
  }
  return kept;
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n: number) => String(n).padStart(2, "0");
const hm = (n: number) => `${pad(Math.floor(n / 60))}:${pad(n % 60)}`;
const day = (t: number) => {
  const d = new Date(t * 60000);
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
};

export function formatSlot(slot: Slot, utcOffsetMinutes: number): string {
  const s = slot.start + utcOffsetMinutes, e = slot.end + utcOffsetMinutes;
  const zone = `(UTC${utcOffsetMinutes < 0 ? "-" : "+"}${hm(Math.abs(utcOffsetMinutes))})`;
  const midnight = s - mod(s, 1440) + 1440;
  if (e <= midnight) return `${day(s)}, ${hm(mod(s, 1440))}-${e === midnight ? "24:00" : hm(mod(e, 1440))} ${zone}`;
  return `${day(s)}, ${hm(mod(s, 1440))} - ${day(e)}, ${hm(mod(e, 1440))} ${zone}`;
}

export function parseReply(text: string, optionCount: number): Reply {
  const s = text.toLowerCase().trim().replace(/[.!]+$/, "").trim().replace(/\s+/g, " ");
  if (["cancel", "no", "stop", "never mind", "nevermind"].includes(s)) return { type: "cancel" };
  if (["more", "other", "others", "next"].includes(s)) return { type: "more" };
  let n = 0;
  let m: RegExpExecArray | null;
  if ((m = /^(?:#|option |book )?(\d+)$/.exec(s))) n = Number(m[1]);
  else if ((m = /^(?:the )?(first|second|third|fourth|fifth)(?: one)?$/.exec(s)))
    n = ["first", "second", "third", "fourth", "fifth"].indexOf(m[1]) + 1;
  else if ((s === "yes" || s === "ok") && optionCount === 1) n = 1;
  return n >= 1 && n <= optionCount ? { type: "select", index: n - 1 } : { type: "unknown" };
}

export function pickRoom(rooms: Room[], attendeeCount: number, slot: Slot): string | null {
  if (!Number.isInteger(attendeeCount) || attendeeCount < 1) throw new RangeError("attendeeCount");
  if (slot.end <= slot.start) throw new RangeError("slot");
  const ok = rooms.filter((r) => r.capacity >= attendeeCount && !r.busy.some((b) => overlaps(b, slot)));
  ok.sort((a, b) => a.capacity - b.capacity || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return ok[0]?.id ?? null;
}
