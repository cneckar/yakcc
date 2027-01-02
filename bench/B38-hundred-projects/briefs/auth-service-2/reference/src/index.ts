type Identity = { provider: string; subject: string };

export function safeReturnPath(raw: string | undefined, fallback: string): string {
  if (typeof raw !== "string" || !raw.startsWith("/") || raw[1] === "/") return fallback;
  return /[\\\x00-\x20\x7f]/.test(raw) ? fallback : raw;
}

function loopback(uri: string) {
  const m = /^http:\/\/(127\.0\.0\.1|\[::1\])(?::(\d+))?((?:[/?][\s\S]*)?)$/.exec(uri);
  if (!m) return null;
  if (m[2] !== undefined && (Number(m[2]) < 1 || Number(m[2]) > 65535)) return null;
  return { host: m[1], rest: m[3] };
}

export function matchRedirectUri(registered: string[], requested: string): boolean {
  if (requested.includes("#")) return false;
  if (registered.includes(requested)) return true;
  const a = loopback(requested);
  return !!a && registered.some((r) => {
    const b = loopback(r);
    return !!b && b.host === a.host && b.rest === a.rest;
  });
}

export function resolveScopes(requested: string | undefined, allowed: string[], defaults: string[]) {
  const names = [...new Set((requested ?? "").split(" ").filter(Boolean))];
  if (names.length === 0) return { ok: true as const, scopes: [...defaults] };
  const invalid = names.filter((n) => !allowed.includes(n));
  return invalid.length ? { ok: false as const, invalid } : { ok: true as const, scopes: names };
}

export function checkCallback(
  params: { state?: string; code?: string; error?: string },
  pending: { state: string; provider: string; createdAt: number } | null,
  provider: string,
  now: number,
  ttlMs: number,
) {
  const fail = (reason: string) => ({ ok: false as const, reason });
  if (!pending || !params.state || params.state !== pending.state) return fail("state_mismatch");
  if (pending.provider !== provider) return fail("provider_mismatch");
  if (now - pending.createdAt >= ttlMs) return fail("expired");
  if (params.error) return fail(params.error === "access_denied" ? "access_denied" : "provider_error");
  if (!params.code) return fail("missing_code");
  return { ok: true as const, code: params.code };
}

export function resolveIdentity(
  identity: { provider: string; subject: string; email: string | null; emailVerified: boolean },
  users: { id: string; email: string; emailVerified: boolean; identities: Identity[] }[],
) {
  const known = users.find((u) =>
    u.identities.some((i) => i.provider === identity.provider && i.subject === identity.subject));
  if (known) return { action: "login", userId: known.id };
  const norm = (s: string) => s.trim().toLowerCase();
  const email = norm(identity.email ?? "");
  if (!email) return { action: "reject", reason: "email_required" };
  const user = users.find((u) => norm(u.email) === email);
  if (!user) return { action: "create" };
  if (identity.emailVerified && user.emailVerified && !user.identities.some((i) => i.provider === identity.provider))
    return { action: "link", userId: user.id };
  return { action: "reject", reason: "email_conflict" };
}

export function unlinkProvider(account: { hasPassword: boolean; identities: Identity[] }, provider: string) {
  const rest = account.identities.filter((i) => i.provider !== provider);
  if (rest.length === account.identities.length) return { ok: false, reason: "not_linked" };
  if (!account.hasPassword && rest.length === 0) return { ok: false, reason: "last_method" };
  return { ok: true, identities: rest };
}

export function limitSessions(
  sessions: { id: string; createdAt: number; lastSeenAt: number; expiresAt: number }[],
  now: number,
  max: number,
) {
  if (!Number.isInteger(max) || max < 0) throw new RangeError("max must be a non-negative integer");
  const kept = new Set(
    sessions
      .filter((s) => s.expiresAt > now)
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt || b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1))
      .slice(0, max)
      .map((s) => s.id),
  );
  const ids = sessions.map((s) => s.id);
  return { keep: ids.filter((i) => kept.has(i)), evict: ids.filter((i) => !kept.has(i)) };
}
