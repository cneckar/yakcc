export interface Site { scheme: "http" | "https"; host: string; port: number | null }
export interface Credential { id: string; url: string; username: string; password: string; lastUsed: number }
export interface FormField { id: string; type: string; name?: string; autocomplete?: string; visible?: boolean }
export interface FormAnalysis {
  kind: "login" | "signup" | "password-change" | "username-only" | "none";
  usernameId: string | null;
  passwordId: string | null;
  newPasswordId: string | null;
}
export type SaveDecision = { action: "none" } | { action: "add" } | { action: "update"; id: string };
export interface GenerateOptions {
  length: number; lowercase: boolean; uppercase: boolean; digits: boolean; symbols: boolean;
  excludeAmbiguous?: boolean;
}

export function parseSite(url: string): Site | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  return {
    scheme: u.protocol === "http:" ? "http" : "https",
    host: u.hostname.replace(/\.$/, "").replace(/^www\./, ""),
    port: u.port === "" ? null : Number(u.port),
  };
}

export function matchCredentials(credentials: Credential[], pageUrl: string): Credential[] {
  const page = parseSite(pageUrl);
  if (!page) return [];
  const found = credentials.flatMap((c) => {
    const s = parseSite(c.url);
    if (!s || s.port !== page.port) return [];
    if (s.scheme !== page.scheme && s.scheme !== "http") return [];
    const exact = s.host === page.host;
    if (!exact && !(s.host.includes(".") && page.host.endsWith("." + s.host))) return [];
    return [{ c, exact: Number(exact), len: s.host.length, same: Number(s.scheme === page.scheme) }];
  });
  found.sort((a, b) =>
    b.exact - a.exact || b.len - a.len || b.same - a.same || b.c.lastUsed - a.c.lastUsed ||
    (a.c.id < b.c.id ? -1 : a.c.id > b.c.id ? 1 : 0));
  return found.map((f) => f.c);
}

export function analyzeForm(fields: FormField[]): FormAnalysis {
  const visible = fields.filter((f) => f.visible !== false);
  const type = (f: FormField) => f.type.toLowerCase();
  const has = (f: FormField, t: string) => (f.autocomplete ?? "").toLowerCase().split(/\s+/).includes(t);
  const isText = (f: FormField) => ["text", "email", "tel"].includes(type(f));
  const passwords = visible.filter((f) => type(f) === "password");
  const marked = visible.find((f) => isText(f) && has(f, "username"));
  const result: FormAnalysis = { kind: "none", usernameId: marked?.id ?? null, passwordId: null, newPasswordId: null };
  if (passwords.length === 0) {
    if (marked) result.kind = "username-only";
    return result;
  }
  let current = passwords.find((f) => has(f, "current-password") && !has(f, "new-password"));
  let next = passwords.find((f) => has(f, "new-password"));
  if (!current && !next) {
    if (passwords.length === 1) current = passwords[0];
    else if (passwords.length === 2) next = passwords[0];
    else [current, next] = passwords;
  }
  result.kind = current && next ? "password-change" : next ? "signup" : "login";
  result.passwordId = current?.id ?? null;
  result.newPasswordId = next?.id ?? null;
  if (!marked) {
    const before = visible.slice(0, visible.indexOf(passwords[0])).filter(isText);
    const hinted = before.filter((f) => type(f) === "email" || /user|email|login/i.test(f.name ?? ""));
    result.usernameId = (hinted.at(-1) ?? before.at(-1))?.id ?? null;
  }
  return result;
}

export function decideSave(
  credentials: Credential[],
  submission: { url: string; username: string; password: string },
): SaveDecision {
  if (submission.password === "" || !parseSite(submission.url)) return { action: "none" };
  const norm = (s: string) => s.trim().toLowerCase();
  const name = norm(submission.username);
  let candidates = matchCredentials(credentials, submission.url);
  if (name !== "") candidates = candidates.filter((c) => norm(c.username) === name);
  if (candidates.some((c) => c.password === submission.password)) return { action: "none" };
  const update = name !== "" ? candidates.length > 0 : candidates.length === 1;
  return update ? { action: "update", id: candidates[0].id } : { action: "add" };
}

export function generatePassword(options: GenerateOptions, randomInt: (max: number) => number): string {
  let sets = [
    options.lowercase ? "abcdefghijklmnopqrstuvwxyz" : "",
    options.uppercase ? "ABCDEFGHIJKLMNOPQRSTUVWXYZ" : "",
    options.digits ? "0123456789" : "",
    options.symbols ? "!@#$%^&*-_=+?" : "",
  ].filter(Boolean);
  if (options.excludeAmbiguous) sets = sets.map((s) => s.replace(/[Il1O0o]/g, ""));
  const { length } = options;
  if (!sets.length || !Number.isInteger(length) || length < sets.length || length > 128) {
    throw new RangeError("invalid options");
  }
  let out = "";
  while (out.length < length) {
    const missing = sets.filter((s) => ![...out].some((ch) => s.includes(ch)));
    const pool = (length - out.length === missing.length ? missing : sets).join("");
    out += pool[randomInt(pool.length)];
  }
  return out;
}

export function auditPasswords(credentials: Credential[]): { id: string; issues: ("weak" | "reused")[] }[] {
  const used = credentials.filter((c) => c.password !== "");
  return used.flatMap((c) => {
    const issues: ("weak" | "reused")[] = [];
    const len = [...c.password].length;
    const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^a-zA-Z0-9]/].filter((r) => r.test(c.password)).length;
    if (len < 8 || (len < 16 && classes < 3)) issues.push("weak");
    const host = parseSite(c.url)?.host;
    if (used.some((o) => o !== c && o.password === c.password &&
      (host === undefined || parseSite(o.url)?.host !== host))) issues.push("reused");
    return issues.length ? [{ id: c.id, issues }] : [];
  });
}
