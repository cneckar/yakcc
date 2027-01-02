export interface Entry {
  id: string; title: string; url: string; username: string; password: string;
  updatedAt: number; deleted?: boolean;
}
export type Issue = "weak" | "reused" | "old" | "insecure-url";

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function hostOf(url: string): string {
  let s = url.toLowerCase();
  const i = s.indexOf("://");
  if (i >= 0) s = s.slice(i + 3);
  s = s.split(/[/?#]/)[0];
  s = s.slice(s.lastIndexOf("@") + 1);
  return s.replace(/:\d+$/, "").replace(/^www\./, "");
}

export function generatePassword(
  o: { length: number; lowercase: boolean; uppercase: boolean; digits: boolean; symbols: boolean; excludeAmbiguous?: boolean },
  randomInt: (max: number) => number,
): string {
  const sets = [
    o.lowercase ? "abcdefghijklmnopqrstuvwxyz" : "",
    o.uppercase ? "ABCDEFGHIJKLMNOPQRSTUVWXYZ" : "",
    o.digits ? "0123456789" : "",
    o.symbols ? "!@#$%^&*-_=+?" : "",
  ].filter(Boolean).map((s) => (o.excludeAmbiguous ? s.replace(/[Il1O0o]/g, "") : s));
  if (!sets.length || !Number.isInteger(o.length) || o.length < sets.length || o.length > 128) {
    throw new RangeError("invalid options");
  }
  const pick = (s: string) => s[randomInt(s.length)];
  const out = sets.map((s) => pick(s));
  const pool = sets.join("");
  while (out.length < o.length) out.push(pick(pool));
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out.join("");
}

export function lockStatus(
  s: { unlockedAt: number | null; lastActivityAt: number | null; manuallyLocked: boolean },
  c: { idleTimeoutMs: number; maxSessionMs: number },
  now: number,
) {
  const locked = (reason: "never-unlocked" | "manual" | "session-expired" | "idle") =>
    ({ locked: true, reason, msUntilLock: 0 });
  if (s.unlockedAt === null) return locked("never-unlocked");
  if (s.manuallyLocked) return locked("manual");
  const left: number[] = [];
  if (c.maxSessionMs) {
    const r = c.maxSessionMs - (now - s.unlockedAt);
    if (r <= 0) return locked("session-expired");
    left.push(r);
  }
  if (c.idleTimeoutMs) {
    const last = Math.max(s.unlockedAt, s.lastActivityAt ?? s.unlockedAt);
    const r = c.idleTimeoutMs - (now - last);
    if (r <= 0) return locked("idle");
    left.push(r);
  }
  return { locked: false, reason: null, msUntilLock: left.length ? Math.min(...left) : null };
}

export function searchEntries(entries: Entry[], query: string): Entry[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const scored: { e: Entry; score: number }[] = [];
  for (const e of entries) {
    if (e.deleted) continue;
    const title = e.title.toLowerCase();
    let score = 0;
    const all = terms.every((t) => {
      const n = title.startsWith(t) ? 3 : title.includes(t) ? 2
        : e.username.toLowerCase().includes(t) || hostOf(e.url).includes(t) ? 1 : 0;
      score += n;
      return n > 0;
    });
    if (all) scored.push({ e, score });
  }
  return scored.sort((a, b) =>
    b.score - a.score || cmp(a.e.title.toLowerCase(), b.e.title.toLowerCase()) || cmp(a.e.id, b.e.id),
  ).map((x) => x.e);
}

export function auditVault(entries: Entry[], now: number, maxAgeDays: number) {
  const live = entries.filter((e) => !e.deleted);
  return live.map((e) => {
    const p = e.password;
    const kinds = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^a-zA-Z0-9]/].filter((r) => r.test(p)).length;
    const issues: Issue[] = [];
    if (p.length < 8 || (p.length < 16 && kinds < 3)) issues.push("weak");
    if (live.some((o) => o !== e && o.password === p)) issues.push("reused");
    if (now - e.updatedAt > maxAgeDays * 86_400_000) issues.push("old");
    if (/^http:\/\//i.test(e.url) && !["localhost", "127.0.0.1"].includes(hostOf(e.url))) issues.push("insecure-url");
    return { id: e.id, issues };
  }).filter((r) => r.issues.length);
}

function records(text: string): string[][] {
  const s = text.replace(/^\uFEFF/, "");
  const out: string[][] = [];
  let i = 0;
  while (i < s.length) {
    const blank = /^\r?\n/.exec(s.slice(i, i + 2));
    if (blank) { i += blank[0].length; continue; }
    const row: string[] = [];
    for (;;) {
      let f = "";
      if (s[i] === '"') {
        i++;
        for (;;) {
          if (i >= s.length) throw new Error("unterminated quote");
          if (s[i] === '"') {
            if (s[i + 1] === '"') { f += '"'; i += 2; continue; }
            i++;
            break;
          }
          f += s[i++];
        }
      }
      while (i < s.length && s[i] !== "," && s[i] !== "\n" && !s.startsWith("\r\n", i)) f += s[i++];
      row.push(f);
      if (s[i] === ",") { i++; continue; }
      i += s[i] === "\r" ? 2 : 1;
      break;
    }
    out.push(row);
  }
  return out;
}

export function parseImportCsv(text: string) {
  const [header, ...rows] = records(text);
  if (!header) throw new Error("no header");
  const names = header.map((h) => h.trim().toLowerCase());
  const col = (...a: string[]) => names.findIndex((n) => a.includes(n));
  const t = col("name", "title"), u = col("url", "login_uri");
  const n = col("username", "login_username"), p = col("password", "login_password");
  if (u < 0 || p < 0) throw new Error("missing column");
  const entries: { title: string; url: string; username: string; password: string }[] = [];
  const skipped: number[] = [];
  rows.forEach((r, i) => {
    const url = r[u] ?? "", password = r[p] ?? "";
    if (!password) { skipped.push(i + 1); return; }
    entries.push({ title: r[t] || hostOf(url), url, username: r[n] ?? "", password });
  });
  return { entries, skipped };
}

export function mergeVaults(local: Entry[], remote: Entry[]) {
  const map = new Map(local.map((e) => [e.id, e]));
  const conflicts: string[] = [];
  for (const r of remote) {
    const l = map.get(r.id);
    if (!l || r.updatedAt > l.updatedAt) map.set(r.id, r);
    else if (r.updatedAt === l.updatedAt) {
      if (r.deleted && !l.deleted) map.set(r.id, r);
      else if (!r.deleted && !l.deleted &&
        (["title", "url", "username", "password"] as const).some((k) => l[k] !== r[k])) conflicts.push(r.id);
    }
  }
  return { entries: [...map.values()].sort((a, b) => cmp(a.id, b.id)), conflicts: conflicts.sort(cmp) };
}
