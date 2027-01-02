export type Window = { days: number[]; start: string; end: string };
export type Moment = { day: number; time: string };
export type TabEvent = { at: number; url: string | null };
export type Session = { site: string; start: number; end: number };
export type AccessRequest = {
  url: string; now: Moment; blockList: string[]; schedule: Window[];
  limits: Record<string, number>; usedToday: Record<string, number>;
};
export type AccessResult =
  | { blocked: true; reason: "schedule" | "limit"; rule: string }
  | { blocked: false; remainingMs: number | null };

function split(input: string): { host: string; path: string } | null {
  let s = input.trim();
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(s);
  if (scheme) {
    if (!/^https?$/i.test(scheme[1])) return null;
    s = s.slice(scheme[0].length);
  }
  const auth = /^[^/?#]*/.exec(s)![0];
  const path = /^[^?#]*/.exec(s.slice(auth.length))![0] || "/";
  const host = auth.slice(auth.lastIndexOf("@") + 1).replace(/:\d+$/, "")
    .toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
  const labels = host.split(".");
  const ok = labels.length >= 2 && labels.every((l) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l));
  return ok ? { host, path } : null;
}

export function parseSite(input: string): string | null {
  return split(input)?.host ?? null;
}

const covers = (parent: string, host: string) => host === parent || host.endsWith("." + parent);
const labelCount = (host: string) => host.split(".").length;

export function matchSite(url: string, patterns: string[]): string | null {
  const u = split(url);
  if (!u) return null;
  let best: { raw: string; allow: boolean; labels: number; len: number } | null = null;
  for (const raw of patterns) {
    let s = raw.trim();
    const allow = s.startsWith("!");
    if (allow) s = s.slice(1);
    const p = split(s);
    if (!p || !covers(p.host, u.host)) continue;
    const path = p.path.replace(/\/+$/, "");
    if (u.path !== path && !u.path.startsWith(path + "/")) continue;
    const c = { raw, allow, labels: labelCount(p.host), len: path.length };
    const diff = best ? c.labels - best.labels || c.len - best.len || Number(c.allow) - Number(best.allow) : 1;
    if (diff > 0) best = c;
  }
  return best && !best.allow ? best.raw : null;
}

function minutes(time: string, isEnd = false): number {
  if (isEnd && time === "24:00") return 1440;
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!m) throw new RangeError("bad time: " + time);
  return Number(m[1]) * 60 + Number(m[2]);
}

function checkDay(d: number): void {
  if (!Number.isInteger(d) || d < 0 || d > 6) throw new RangeError("bad day: " + d);
}

export function isScheduleActive(windows: Window[], at: Moment): boolean {
  checkDay(at.day);
  const t = minutes(at.time);
  const parsed = windows.map((w) => {
    w.days.forEach(checkDay);
    return { days: w.days, start: minutes(w.start), end: minutes(w.end, true) };
  });
  const prev = (at.day + 6) % 7;
  return parsed.some(({ days, start, end }) => {
    if (end >= start) return days.includes(at.day) && t >= start && t < end;
    return (days.includes(at.day) && t >= start) || (days.includes(prev) && t < end);
  });
}

export function buildSessions(events: TabEvent[], endAt: number, maxGapMs: number): Session[] {
  if (!(maxGapMs > 0)) throw new RangeError("maxGapMs must be positive");
  const sorted = events.filter((e) => e.at < endAt).sort((a, b) => a.at - b.at);
  const out: Session[] = [];
  sorted.forEach((e, i) => {
    const end = Math.min(sorted[i + 1]?.at ?? endAt, e.at + maxGapMs);
    const site = e.url === null ? null : parseSite(e.url);
    if (site === null || end <= e.at) return;
    const last = out[out.length - 1];
    if (last && last.site === site && last.end === e.at) last.end = end;
    else out.push({ site, start: e.at, end });
  });
  return out;
}

export function dailyTotals(sessions: Session[], utcOffsetMinutes: number): Record<string, Record<string, number>> {
  const DAY = 86_400_000;
  const out: Record<string, Record<string, number>> = {};
  for (const s of sessions) {
    let t = s.start + utcOffsetMinutes * 60_000;
    const end = s.end + utcOffsetMinutes * 60_000;
    while (t < end) {
      const next = Math.min(end, (Math.floor(t / DAY) + 1) * DAY);
      const day = (out[new Date(t).toISOString().slice(0, 10)] ??= {});
      day[s.site] = (day[s.site] ?? 0) + next - t;
      t = next;
    }
  }
  return out;
}

export function checkAccess(r: AccessRequest): AccessResult {
  const host = parseSite(r.url);
  if (host === null) return { blocked: false, remainingMs: null };
  if (isScheduleActive(r.schedule, r.now)) {
    const rule = matchSite(r.url, r.blockList);
    if (rule !== null) return { blocked: true, reason: "schedule", rule };
  }
  const left = Object.entries(r.limits)
    .filter(([site]) => covers(site, host))
    .map(([site, min]) => {
      const used = Object.entries(r.usedToday).reduce((a, [h, ms]) => (covers(site, h) ? a + ms : a), 0);
      return { site, ms: min * 60_000 - used };
    });
  const over = left.filter((l) => l.ms <= 0).sort((a, b) => labelCount(b.site) - labelCount(a.site))[0];
  if (over) return { blocked: true, reason: "limit", rule: over.site };
  return { blocked: false, remainingMs: left.length ? Math.min(...left.map((l) => l.ms)) : null };
}

function durationLabel(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h` + (m % 60 ? ` ${m % 60}m` : "");
}

export function topSites(usage: Record<string, number>, count: number): { site: string; ms: number; label: string }[] {
  if (!Number.isInteger(count) || count < 1) throw new RangeError("count must be a positive integer");
  const all = Object.entries(usage).filter(([, ms]) => ms > 0)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const rows = all.slice(0, count);
  if (all.length > count) rows.push(["other", all.slice(count).reduce((a, [, ms]) => a + ms, 0)]);
  return rows.map(([site, ms]) => ({ site, ms, label: durationLabel(ms) }));
}
