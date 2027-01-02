export interface Member {
  id: string; utcOffsetMinutes: number; workdays: number[]; promptAt: string;
  timeOff: { start: string; end: string }[];
}
export interface Status { prompted: boolean; remindersSent: number; lastSentMs: number | null; submitted: boolean }
export interface Config { reminderIntervalMinutes: number; maxReminders: number; cutoffAfterMinutes: number }

export function toLocal(instantMs: number, utcOffsetMinutes: number) {
  if (!Number.isFinite(instantMs)) throw new RangeError("instant");
  if (!Number.isInteger(utcOffsetMinutes) || utcOffsetMinutes < -720 || utcOffsetMinutes > 840) throw new RangeError("offset");
  const d = new Date(instantMs + utcOffsetMinutes * 60000);
  const iso = d.toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16), weekday: d.getUTCDay() };
}

function parseDate(date: string): Date {
  const d = new Date(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date) {
    throw new RangeError("date");
  }
  return d;
}

export function isExpected(member: Member, date: string, holidays: string[]): boolean {
  const day = parseDate(date).getUTCDay();
  if (member.timeOff.some((r) => r.start > r.end)) throw new RangeError("range");
  return member.workdays.includes(day) && !holidays.includes(date) &&
    !member.timeOff.some((r) => date >= r.start && date <= r.end);
}

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));

export function nextAction(member: Member, nowMs: number, status: Status, config: Config, holidays: string[]): "prompt" | "remind" | "none" {
  const local = toLocal(nowMs, member.utcOffsetMinutes);
  const since = minutes(local.time) - minutes(member.promptAt);
  if (!isExpected(member, local.date, holidays) || status.submitted || since < 0 || since >= config.cutoffAfterMinutes) return "none";
  if (!status.prompted) return "prompt";
  const due = nowMs - status.lastSentMs! >= config.reminderIntervalMinutes * 60000;
  return status.remindersSent < config.maxReminders && due ? "remind" : "none";
}

export function assignSubmission(member: Member, submittedMs: number, graceMinutes: number, holidays: string[]) {
  const local = toLocal(submittedMs, member.utcOffsetMinutes);
  if (isExpected(member, local.date, holidays)) {
    return { date: local.date, late: minutes(local.time) - minutes(member.promptAt) > graceMinutes };
  }
  const d = parseDate(local.date);
  for (let i = 0; i < 366; i++) {
    d.setUTCDate(d.getUTCDate() + 1);
    const date = d.toISOString().slice(0, 10);
    if (isExpected(member, date, holidays)) return { date, late: false };
  }
  return null;
}

export function streaks(expectedDates: string[], submissions: { date: string; late: boolean }[], today: string) {
  let current = 0, longest = 0;
  for (const date of [...new Set(expectedDates)].sort()) {
    if (date > today) break;
    const own = submissions.filter((s) => s.date === date);
    if (date === today && own.length === 0) continue;
    current = own.some((s) => !s.late) ? current + 1 : 0;
    longest = Math.max(longest, current);
  }
  return { current, longest };
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function openBlockers(reports: { date: string; memberId: string; blockers: string[] }[]) {
  const members = new Map<string, Map<string, Map<string, string>>>();
  for (const r of reports) {
    const dates = members.get(r.memberId) ?? new Map<string, Map<string, string>>();
    members.set(r.memberId, dates);
    const day = dates.get(r.date) ?? new Map<string, string>();
    dates.set(r.date, day);
    for (const raw of r.blockers) {
      const text = raw.trim().replace(/\s+/g, " ");
      const key = text.toLowerCase();
      if (!["", "none", "n/a"].includes(key) && !day.has(key)) day.set(key, text);
    }
  }
  const out: { memberId: string; text: string; since: string; days: number }[] = [];
  for (const [memberId, dates] of members) {
    const order = [...dates.keys()].sort().reverse();
    for (const [key, text] of dates.get(order[0]!)!) {
      let days = 0;
      while (days < order.length && dates.get(order[days]!)!.has(key)) days++;
      out.push({ memberId, text, since: order[days - 1]!, days });
    }
  }
  return out.sort((a, b) =>
    b.days - a.days || cmp(a.since, b.since) || cmp(a.memberId, b.memberId) || cmp(a.text.toLowerCase(), b.text.toLowerCase()));
}
