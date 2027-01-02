export interface SiteConfig { enabled: boolean; mode: "all-except" | "only"; sites: string[] }
export interface Theme { invert: boolean; brightness: number; contrast: number; grayscale: number; sepia: number }
export interface Override { pattern: string; theme: Partial<Theme> }
export interface UserStyle { id: string; patterns: string[]; css: string; enabled: boolean; priority?: number }

const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/i;

function parsePattern(p: string) {
  const slash = p.indexOf("/");
  let host = slash < 0 ? p : p.slice(0, slash);
  const path = slash < 0 ? "" : p.slice(slash).replace(/\/+$/, "");
  const wild = host.startsWith("*.");
  if (wild) host = host.slice(2);
  if (/[\s?#*]/.test(path) || p.includes("://") || !HOST.test(host)) throw new Error(`invalid pattern: ${p}`);
  return { host: host.toLowerCase(), wild, path };
}

function parseUrl(url: string): URL | null {
  try {
    const u = new URL(url);
    return (u.protocol === "http:" || u.protocol === "https:") && HOST.test(u.hostname) ? u : null;
  } catch {
    return null;
  }
}

export function matchesPattern(pattern: string, url: string): boolean {
  const p = parsePattern(pattern);
  const u = parseUrl(url);
  if (!u) return false;
  const h = u.hostname.toLowerCase();
  const hostOk = p.wild ? h.endsWith("." + p.host) : h === p.host;
  return hostOk && (p.path === "" || u.pathname === p.path || u.pathname.startsWith(p.path + "/"));
}

export function isDarkModeEnabled(config: SiteConfig, url: string): boolean {
  if (!config.enabled || !parseUrl(url)) return false;
  const hit = config.sites.some((s) => matchesPattern(s, url));
  return config.mode === "only" ? hit : !hit;
}

export function toggleSite(config: SiteConfig, url: string): SiteConfig {
  const u = parseUrl(url);
  let sites = [...config.sites];
  if (u) {
    const rest = sites.filter((s) => !matchesPattern(s, url));
    sites = rest.length < sites.length ? rest : [...sites, u.hostname.toLowerCase()];
  }
  return { ...config, sites };
}

function rank(pattern: string): number[] {
  const p = parsePattern(pattern);
  return [p.wild ? 0 : 1, p.host.split(".").length, p.path.split("/").length - 1];
}

export function resolveTheme(base: Theme, overrides: Override[], url: string): Theme {
  return overrides
    .filter((o) => matchesPattern(o.pattern, url))
    .sort((a, b) => {
      const x = rank(a.pattern), y = rank(b.pattern);
      return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
    })
    .reduce<Theme>((t, o) => ({ ...t, ...o.theme }), { ...base });
}

export function buildFilter(theme: Theme): string {
  const parts = theme.invert ? ["invert(100%) hue-rotate(180deg)"] : [];
  const ranges = [["brightness", 200, 100], ["contrast", 200, 100], ["grayscale", 100, 0], ["sepia", 100, 0]] as const;
  for (const [key, max, neutral] of ranges) {
    const v = theme[key];
    if (!Number.isFinite(v)) throw new RangeError(`bad ${key}`);
    const n = Math.round(Math.min(max, Math.max(0, v)));
    if (n !== neutral) parts.push(`${key}(${n}%)`);
  }
  return parts.join(" ") || "none";
}

function minutes(t: string): number {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(t);
  if (!m) throw new Error(`bad time: ${t}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

export function isScheduleActive(schedule: { start: string; end: string }, minuteOfDay: number): boolean {
  const s = minutes(schedule.start), e = minutes(schedule.end);
  if (!Number.isInteger(minuteOfDay) || minuteOfDay < 0 || minuteOfDay > 1439) throw new RangeError("bad minute");
  return s <= e ? minuteOfDay >= s && minuteOfDay < e : minuteOfDay >= s || minuteOfDay < e;
}

export function composeUserCss(styles: UserStyle[], url: string): string {
  if (!parseUrl(url)) return "";
  return styles
    .filter((s) => s.enabled && s.css.trim() && (!s.patterns.length || s.patterns.some((p) => matchesPattern(p, url))))
    .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0))
    .map((s) => `/* ${s.id} */\n${s.css.trim()}`)
    .join("\n\n");
}
