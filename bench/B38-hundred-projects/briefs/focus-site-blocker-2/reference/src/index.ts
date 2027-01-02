const MIN = 60000;
const DAY = 86400000;

export type Session = { site: string; start: number; end: number };
type Ev = { at: number; type: "activate" | "blur" | "focus" | "idle" | "active"; site?: string | null };

export function buildSessions(events: Ev[], endAt: number): Session[] {
  let site: string | null = null, focused = true, idle = false, since = 0;
  const out: Session[] = [];
  const close = (at: number) => {
    if (site === null || !focused || idle || at <= since) return;
    const last = out[out.length - 1];
    if (last && last.site === site && last.end === since) last.end = at;
    else out.push({ site, start: since, end: at });
  };
  for (const e of [...events].sort((a, b) => a.at - b.at)) {
    if (e.at > endAt) break;
    close(e.at);
    since = e.at;
    if (e.type === "activate") site = e.site ?? null;
    else if (e.type === "blur") focused = false;
    else if (e.type === "focus") focused = true;
    else idle = e.type === "idle";
  }
  close(endAt);
  return out;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function dailyTotals(sessions: Session[], utcOffsetMinutes: number) {
  const map = new Map<string, { day: string; site: string; ms: number }>();
  const off = utcOffsetMinutes * MIN;
  for (const s of sessions) {
    let t = s.start + off;
    const end = s.end + off;
    while (t < end) {
      const next = Math.min(end, (Math.floor(t / DAY) + 1) * DAY);
      const day = new Date(t).toISOString().slice(0, 10);
      const key = day + " " + s.site;
      const row = map.get(key) ?? { day, site: s.site, ms: 0 };
      row.ms += next - t;
      map.set(key, row);
      t = next;
    }
  }
  return [...map.values()].sort((a, b) => cmp(a.day, b.day) || b.ms - a.ms || cmp(a.site, b.site));
}

export function parseBlockList(text: string) {
  const entries = new Set<string>();
  const errors: { line: number; text: string }[] = [];
  text.split("\n").forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    let s = line.replace(/\s#.*$/, "").trim().toLowerCase();
    const bang = s.startsWith("!") ? "!" : "";
    s = s.slice(bang.length).replace(/^https?:\/\//, "").split(/[/?#]/)[0].replace(/:\d+$/, "").replace(/^www\./, "");
    const labels = s.split(".");
    if (labels.length >= 2 && labels.every((l) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(l))) entries.add(bang + s);
    else errors.push({ line: i + 1, text: line });
  });
  return { entries: [...entries], errors };
}

type Config = { focusMinutes: number; shortBreakMinutes: number; longBreakMinutes: number; longBreakEvery: number; cycles: number };

export function focusPhase(startedAt: number, now: number, config: Config) {
  const values = [config.focusMinutes, config.shortBreakMinutes, config.longBreakMinutes, config.longBreakEvery, config.cycles];
  if (values.some((v) => !Number.isInteger(v) || v <= 0) || now < startedAt) throw new RangeError("invalid");
  let end = startedAt;
  for (let cycle = 1; cycle <= config.cycles; cycle++) {
    end += config.focusMinutes * MIN;
    if (now < end) return { phase: "focus", cycle, remainingMs: end - now, blocking: true };
    if (cycle === config.cycles) break;
    const long = cycle % config.longBreakEvery === 0;
    end += (long ? config.longBreakMinutes : config.shortBreakMinutes) * MIN;
    if (now < end) return { phase: long ? "longBreak" : "shortBreak", cycle, remainingMs: end - now, blocking: false };
  }
  return { phase: "done", cycle: config.cycles, remainingMs: 0, blocking: false };
}

type Snooze = { site: string; grantedAt: number; minutes: number };

export function requestSnooze(
  history: Snooze[],
  request: { site: string; minutes: number; at: number },
  policy: { maxPerDay: number; maxMinutes: number; cooldownMinutes: number },
  utcOffsetMinutes: number,
) {
  const { site, minutes, at } = request;
  if (!Number.isInteger(minutes) || minutes <= 0) throw new RangeError("minutes");
  const no = (reason: string, retryAt: number | null) => ({ granted: false, reason, retryAt });
  if (minutes > policy.maxMinutes) return no("too-long", null);
  const past = history.filter((h) => h.grantedAt <= at);
  const end = Math.max(-Infinity, ...past.filter((h) => h.site === site).map((h) => h.grantedAt + h.minutes * MIN));
  if (at < end) return no("active", end);
  const cool = end + policy.cooldownMinutes * MIN;
  if (at < cool) return no("cooldown", cool);
  const off = utcOffsetMinutes * MIN;
  const day = (t: number) => Math.floor((t + off) / DAY);
  if (past.filter((h) => day(h.grantedAt) === day(at)).length >= policy.maxPerDay) {
    return no("quota", (day(at) + 1) * DAY - off);
  }
  return { granted: true, until: at + minutes * MIN };
}

type Settings = { blocked: string[]; limits: Record<string, number>; windows: { days: number[]; start: number; end: number }[] };

function coverage(windows: Settings["windows"]): Set<number> {
  const set = new Set<number>();
  for (const w of windows) {
    const len = w.end >= w.start ? w.end - w.start : 1440 - w.start + w.end;
    for (const d of w.days) for (let i = 0; i < len; i++) set.add((d * 1440 + w.start + i) % 10080);
  }
  return set;
}

export function findWeakenings(before: Settings, after: Settings): string[] {
  const out = [...new Set(before.blocked)].filter((s) => !after.blocked.includes(s)).sort().map((s) => "unblocked:" + s);
  for (const site of Object.keys(before.limits).sort()) {
    if (!Object.hasOwn(after.limits, site)) out.push("limit-removed:" + site);
    else if (after.limits[site] > before.limits[site]) out.push("limit-raised:" + site);
  }
  const next = coverage(after.windows);
  if ([...coverage(before.windows)].some((m) => !next.has(m))) out.push("schedule-reduced");
  return out;
}

export function formatBadge(remainingMs: number): string {
  if (!Number.isFinite(remainingMs)) throw new RangeError("remainingMs");
  if (remainingMs <= 0) return "0";
  if (remainingMs < MIN) return "<1m";
  const total = Math.ceil(remainingMs / MIN);
  if (total < 60) return `${total}m`;
  const h = Math.floor(total / 60), m = total % 60;
  return h >= 10 || m === 0 ? `${h}h` : `${h}h${String(m).padStart(2, "0")}`;
}
