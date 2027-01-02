export type PasswordProblem =
  | "too_short" | "too_long" | "missing_letter" | "missing_digit" | "contains_email" | "surrounding_space";
export type LoginState = { failures: number[]; lockedUntil: number | null };
export type ResetRecord = { userId: string; createdAt: number; usedAt: number | null; passwordChangedAt: number | null };
export type RefreshToken = {
  id: string; familyId: string; userId: string;
  status: "active" | "rotated" | "revoked";
  expiresAt: number; familyExpiresAt: number;
};
export type RotateResult =
  | { ok: true; tokens: RefreshToken[] }
  | { ok: false; error: "unknown" | "revoked" | "reused" | "expired"; tokens: RefreshToken[] };
export type User = { id: string; email: string; emailVerified: boolean; identities: { provider: string; subject: string }[] };
export type OAuthProfile = { provider: string; subject: string; email: string | null; emailVerified: boolean };
export type OAuthDecision =
  | { action: "login"; userId: string }
  | { action: "link"; userId: string }
  | { action: "create"; email: string }
  | { action: "reject"; reason: "invalid_email" | "unverified_email" | "account_unverified" };

export function normalizeEmail(input: string): string | null {
  const email = input.trim().toLowerCase();
  const parts = email.split("@");
  if (email.length > 254 || parts.length !== 2) return null;
  const [local, domain] = parts;
  if (!/^[a-z0-9._%+-]{1,64}$/.test(local)) return null;
  if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) return null;
  const labels = domain.split(".");
  if (labels.length < 2) return null;
  const ok = labels.every((l) => /^[a-z0-9-]{1,63}$/.test(l) && !l.startsWith("-") && !l.endsWith("-"));
  return ok ? email : null;
}

export function checkPassword(password: string, email: string): PasswordProblem[] {
  const out: PasswordProblem[] = [];
  const length = [...password].length;
  const local = email.split("@")[0].toLowerCase();
  if (length < 10) out.push("too_short");
  if (length > 128) out.push("too_long");
  if (!/[a-zA-Z]/.test(password)) out.push("missing_letter");
  if (!/[0-9]/.test(password)) out.push("missing_digit");
  if (local.length >= 3 && password.toLowerCase().includes(local)) out.push("contains_email");
  if (password !== password.trim()) out.push("surrounding_space");
  return out;
}

export function attemptLogin(state: LoginState, passwordCorrect: boolean, now: number) {
  const result = (outcome: "ok" | "failed" | "locked", failures: number[], lockedUntil: number | null) =>
    ({ outcome, state: { failures, lockedUntil } });
  if (state.lockedUntil !== null && now < state.lockedUntil) {
    return result("locked", [...state.failures], state.lockedUntil);
  }
  if (passwordCorrect) return result("ok", [], null);
  const previous = state.lockedUntil === null ? state.failures : [];
  const failures = [...previous.filter((t) => now - t < 900), now];
  return failures.length >= 5 ? result("locked", [], now + 900) : result("failed", failures, null);
}

export function redeemResetToken(record: ResetRecord | undefined, now: number) {
  const fail = (reason: "not_found" | "used" | "superseded" | "expired") => ({ ok: false as const, reason });
  if (!record) return fail("not_found");
  if (record.usedAt !== null) return fail("used");
  if (record.passwordChangedAt !== null && record.passwordChangedAt >= record.createdAt) return fail("superseded");
  if (now >= record.createdAt + 3600) return fail("expired");
  return { ok: true as const, userId: record.userId };
}

export function rotateRefreshToken(tokens: RefreshToken[], presentedId: string, newId: string, now: number): RotateResult {
  const copy = tokens.map((t) => ({ ...t }));
  const found = copy.find((t) => t.id === presentedId);
  if (!found) return { ok: false, error: "unknown", tokens: copy };
  if (found.status === "revoked") return { ok: false, error: "revoked", tokens: copy };
  if (found.status === "rotated") {
    for (const t of copy) if (t.familyId === found.familyId) t.status = "revoked";
    return { ok: false, error: "reused", tokens: copy };
  }
  if (now >= found.expiresAt || now >= found.familyExpiresAt) return { ok: false, error: "expired", tokens: copy };
  found.status = "rotated";
  copy.push({ ...found, id: newId, status: "active", expiresAt: Math.min(now + 1209600, found.familyExpiresAt) });
  return { ok: true, tokens: copy };
}

export function sessionStatus(session: { createdAt: number; lastSeenAt: number }, now: number) {
  const absolute = session.createdAt + 43200;
  const expiresAt = Math.min(session.lastSeenAt + 1800, absolute);
  if (now < expiresAt) return { active: true as const, expiresAt };
  return { active: false as const, reason: now >= absolute ? ("absolute" as const) : ("idle" as const) };
}

export function resolveOAuthLogin(users: User[], profile: OAuthProfile): OAuthDecision {
  const known = users.find((u) =>
    u.identities.some((i) => i.provider === profile.provider && i.subject === profile.subject));
  if (known) return { action: "login", userId: known.id };
  const email = profile.email === null ? null : normalizeEmail(profile.email);
  if (email === null) return { action: "reject", reason: "invalid_email" };
  if (!profile.emailVerified) return { action: "reject", reason: "unverified_email" };
  const match = users.find((u) => normalizeEmail(u.email) === email);
  if (!match) return { action: "create", email };
  return match.emailVerified ? { action: "link", userId: match.id } : { action: "reject", reason: "account_unverified" };
}
