export interface CosmeticRule {
  selector: string;
  include: string[];
  exclude: string[];
  exception: boolean;
}

const covered = (host: string, d: string) => host === d || host.endsWith("." + d);

export function normalizeSite(input: string): string | null {
  let s = input.trim().toLowerCase();
  const i = s.indexOf("://");
  if (i >= 0) {
    const scheme = s.slice(0, i);
    if (scheme !== "http" && scheme !== "https") return null;
    s = s.slice(i + 3);
  }
  s = s.split(/[/?#]/)[0];
  s = s.slice(s.lastIndexOf("@") + 1).replace(/:\d+$/, "").replace(/\.$/, "");
  if (s.startsWith("www.") && s.slice(4).includes(".")) s = s.slice(4);
  const label = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;
  return s.split(".").every((l) => label.test(l)) ? s : null;
}

export function isSiteAllowed(allowlist: readonly string[], site: string): boolean {
  const s = normalizeSite(site);
  return s !== null && allowlist.some((d) => covered(s, d));
}

export function setSiteAllowed(allowlist: readonly string[], site: string, allowed: boolean): string[] {
  const s = normalizeSite(site);
  if (s === null) throw new Error("invalid site");
  let out = [...allowlist];
  if (!allowed) out = out.filter((d) => !covered(s, d) && !covered(d, s));
  else if (!out.some((d) => covered(s, d))) out = [...out.filter((d) => !covered(d, s)), s];
  return [...new Set(out)].sort();
}

export function parseCosmeticRule(line: string): CosmeticRule | null {
  const s = line.trim();
  if (!s || s.startsWith("!")) return null;
  const m = /##|#@#/.exec(s);
  if (!m) return null;
  const selector = s.slice(m.index + m[0].length).trim();
  if (!selector) return null;
  const prefix = s.slice(0, m.index);
  const include = new Set<string>();
  const exclude = new Set<string>();
  if (prefix !== "") {
    for (const raw of prefix.split(",")) {
      let d = raw.trim().toLowerCase();
      const neg = d.startsWith("~");
      if (neg) d = d.slice(1);
      if (!/^[a-z0-9.-]+$/.test(d)) return null;
      (neg ? exclude : include).add(d);
    }
  }
  return { selector, include: [...include], exclude: [...exclude], exception: m[0] === "#@#" };
}

export function selectorsForHost(rules: readonly CosmeticRule[], host: string): string[] {
  const active = rules.filter(
    (r) =>
      (r.include.length === 0 || r.include.some((d) => covered(host, d))) &&
      !r.exclude.some((d) => covered(host, d)),
  );
  const excepted = new Set(active.filter((r) => r.exception).map((r) => r.selector));
  return [...new Set(active.filter((r) => !r.exception && !excepted.has(r.selector)).map((r) => r.selector))];
}

export function buildStylesheet(selectors: readonly string[], chunkSize: number): string {
  if (!Number.isInteger(chunkSize) || chunkSize < 1) throw new RangeError("chunkSize");
  const out: string[] = [];
  for (let i = 0; i < selectors.length; i += chunkSize) {
    out.push(selectors.slice(i, i + chunkSize).join(",\n") + " { display: none !important; }");
  }
  return out.join("\n");
}

export function parseListMetadata(text: string): { title: string | null; version: string | null; expiresHours: number } {
  let title: string | null = null;
  let version: string | null = null;
  let expires: number | null = null;
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (s === "" || s.startsWith("[")) continue;
    if (!s.startsWith("!")) break;
    const c = s.indexOf(":");
    if (c < 0) continue;
    const key = s.slice(1, c).trim().toLowerCase();
    const value = s.slice(c + 1).trim();
    if (!value) continue;
    if (key === "title") title ??= value;
    else if (key === "version") version ??= value;
    else if (key === "expires") {
      const m = /^(\d+)\s*(days|day|d|hours|hour|h)(\s|$)/i.exec(value);
      if (m && Number(m[1]) > 0) {
        const hours = Number(m[1]) * (m[2][0].toLowerCase() === "d" ? 24 : 1);
        expires ??= Math.min(336, hours);
      }
    }
  }
  return { title, version, expiresHours: expires ?? 120 };
}

export function isListDue(lastUpdatedMs: number | null, expiresHours: number, nowMs: number): boolean {
  if (lastUpdatedMs === null || lastUpdatedMs > nowMs) return true;
  return nowMs - lastUpdatedMs >= expiresHours * 3_600_000;
}

export function formatBadge(count: number): string {
  if (!Number.isInteger(count) || count < 0) throw new RangeError("count");
  if (count === 0) return "";
  if (count < 1000) return String(count);
  const unit = count < 1_000_000 ? 1000 : 1_000_000;
  const suffix = unit === 1000 ? "k" : "m";
  const value = count < unit * 10 ? Math.floor(count / (unit / 10)) / 10 : Math.floor(count / unit);
  return `${value}${suffix}`;
}
