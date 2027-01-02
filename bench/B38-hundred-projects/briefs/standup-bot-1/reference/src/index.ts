export type Update = { yesterday: string[]; today: string[]; blockers: string[] };
export type Member = { id: string; utcOffsetMinutes: number; promptAt: string; workdays: number[]; away?: { from: string; to: string }[] };
export type Submission = { memberId: string; date: string; sentAt: number; text: string };
export type Collected = { memberId: string; sentAt: number; late: boolean; update: Update };

export function parseUpdate(text: string): Update {
  const out: Update = { yesterday: [], today: [], blockers: [] };
  let section: keyof Update | undefined;
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    const m = /^(yesterday|today|blockers?)\s*:(.*)$/i.exec(line);
    if (m) {
      const key = m[1]!.toLowerCase();
      section = key === "yesterday" || key === "today" ? key : "blockers";
      line = m[2]!.trim();
    }
    if (!section) continue;
    line = line.replace(/^[-*•](\s+|$)/, "").trim();
    if (!line || (section === "blockers" && /^(none|no|n\/a|nothing)$/i.test(line))) continue;
    out[section].push(line);
  }
  return out;
}

export function localDateTime(instant: number, utcOffsetMinutes: number) {
  if (!Number.isFinite(instant) || !Number.isInteger(utcOffsetMinutes) || utcOffsetMinutes < -720 || utcOffsetMinutes > 840)
    throw new RangeError("invalid instant or offset");
  const d = new Date(instant + utcOffsetMinutes * 60000);
  const iso = d.toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16), weekday: d.getUTCDay() };
}

export function membersToPrompt(members: Member[], now: number, submitted: { memberId: string; date: string }[]): string[] {
  return members.filter((m) => {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(m.promptAt)) throw new RangeError("invalid promptAt");
    const { date, time, weekday } = localDateTime(now, m.utcOffsetMinutes);
    return m.workdays.includes(weekday) && time >= m.promptAt
      && !(m.away ?? []).some((r) => date >= r.from && date <= r.to)
      && !submitted.some((s) => s.memberId === m.id && s.date === date);
  }).map((m) => m.id);
}

export function collectUpdates(submissions: Submission[], date: string, deadline: number): Collected[] {
  const latest = new Map<string, Collected>();
  for (const s of submissions) {
    if (s.date !== date) continue;
    const update = parseUpdate(s.text);
    if (!update.yesterday.length && !update.today.length && !update.blockers.length) continue;
    const prev = latest.get(s.memberId);
    if (!prev || s.sentAt >= prev.sentAt)
      latest.set(s.memberId, { memberId: s.memberId, sentAt: s.sentAt, late: s.sentAt > deadline, update });
  }
  return [...latest.values()].sort((a, b) => a.sentAt - b.sentAt || (a.memberId < b.memberId ? -1 : 1));
}

function toTime(date: string): number {
  const t = /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(`${date}T00:00:00Z`) : NaN;
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== date) throw new RangeError("invalid date");
  return t;
}

export function submissionStreak(submittedDates: string[], asOf: string, workdays: number[]): number {
  if (!workdays.length) throw new RangeError("no workdays");
  const done = new Set(submittedDates.map(toTime));
  const start = toTime(asOf);
  const earliest = Math.min(...done);
  let count = 0;
  for (let t = start; t >= earliest; t -= 86400000) {
    if (!workdays.includes(new Date(t).getUTCDay())) continue;
    if (done.has(t)) count++;
    else if (t !== start) break;
  }
  return count;
}

export function formatSummary(date: string, members: { id: string; name: string }[], updates: Collected[], awayIds: string[]): string {
  const byId = new Map(updates.map((u) => [u.memberId, u]));
  const away = new Set(awayIds);
  const submitted = members.filter((m) => byId.has(m.id));
  const missing = members.filter((m) => !byId.has(m.id) && !away.has(m.id));
  const gone = members.filter((m) => !byId.has(m.id) && away.has(m.id));
  const lines = [`Standup for ${date}`, `Submitted: ${submitted.length}/${submitted.length + missing.length}`];
  for (const m of submitted) {
    const { late, update } = byId.get(m.id)!;
    lines.push("", m.name + (late ? " (late)" : ""));
    for (const [title, items] of [["Yesterday:", update.yesterday], ["Today:", update.today], ["Blockers:", update.blockers]] as const)
      if (items.length) lines.push(title, ...items.map((i) => `  - ${i}`));
  }
  const blocked = submitted.filter((m) => byId.get(m.id)!.update.blockers.length);
  const footer = ([["Blocked", blocked], ["Missing", missing], ["Away", gone]] as const)
    .filter(([, list]) => list.length)
    .map(([label, list]) => `${label}: ${list.map((m) => m.name).join(", ")}`);
  if (footer.length) lines.push("", ...footer);
  return lines.join("\n");
}

export function splitMessage(text: string, maxLength: number): string[] {
  if (!Number.isInteger(maxLength) || maxLength < 1) throw new RangeError("invalid maxLength");
  const chunks: string[] = [];
  let current: string | undefined;
  for (let line of text.split("\n")) {
    if (current !== undefined && current.length + 1 + line.length <= maxLength) {
      current += "\n" + line;
      continue;
    }
    if (current !== undefined) chunks.push(current);
    while (line.length > maxLength) {
      chunks.push(line.slice(0, maxLength));
      line = line.slice(maxLength);
    }
    current = line;
  }
  if (current !== undefined) chunks.push(current);
  return chunks.filter((c) => c !== "");
}
