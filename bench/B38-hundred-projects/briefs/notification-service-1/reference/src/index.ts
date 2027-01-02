export type Channel = "email" | "sms" | "push";

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function renderTemplate(template: string, variables: Record<string, string | number>, channel: Channel): string {
  const missing = new Set<string>();
  const out = template.replace(/\{\{ *([A-Za-z_][A-Za-z0-9_]*) *\}\}/g, (m, name: string) => {
    if (!Object.hasOwn(variables, name)) {
      missing.add(name);
      return m;
    }
    const v = String(variables[name]);
    return channel === "email" ? v.replace(/[&<>"']/g, (c) => ESC[c]) : v;
  });
  if (missing.size) throw new Error(`Missing variables: ${[...missing].join(", ")}`);
  return out;
}

const EXTENDED = "^{}\\[~]|€\f";
const OTHER = "£¥èéùìòÇØøÅåΔΦΓΛΩΠΨΣΘΞÆæßÉ¤¡ÄÖÑÜ§¿äöñüà";
const isBasic = (c: string) =>
  c === "\n" || c === "\r" || OTHER.includes(c) || (c >= " " && c <= "~" && c !== "`" && !EXTENDED.includes(c));

export function smsInfo(text: string): { encoding: "GSM-7" | "UCS-2"; length: number; segments: number } {
  const chars = [...text];
  const gsm = chars.every((c) => isBasic(c) || EXTENDED.includes(c));
  const sizes = chars.map((c) => (gsm ? (EXTENDED.includes(c) ? 2 : 1) : c.length));
  const length = sizes.reduce((a, b) => a + b, 0);
  const [single, multi] = gsm ? [160, 153] : [70, 67];
  let segments = length === 0 ? 0 : 1;
  if (length > single) {
    let used = 0;
    for (const s of sizes) {
      if (used + s > multi) {
        segments++;
        used = 0;
      }
      used += s;
    }
  }
  return { encoding: gsm ? "GSM-7" : "UCS-2", length, segments };
}

export function normalizeRecipient(channel: Channel, raw: string): string | null {
  const v = raw.trim();
  if (channel === "email") {
    const parts = v.split("@");
    if (v.length > 254 || parts.length !== 2) return null;
    const [local, domain] = parts;
    if (local.length < 1 || local.length > 64 || /\s/.test(local)) return null;
    const labels = domain.split(".");
    if (labels.length < 2 || !labels.every((l) => /^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?$/.test(l))) return null;
    return `${local}@${domain.toLowerCase()}`;
  }
  if (channel === "sms") {
    const n = v.replace(/[ \-.()]/g, "").replace(/^00/, "+");
    return /^\+[1-9][0-9]{7,14}$/.test(n) ? n : null;
  }
  return /^[A-Za-z0-9_:-]{16,255}$/.test(v) ? v : null;
}

type ChannelSettings = Partial<Record<Channel, boolean>>;
export interface Preferences {
  channels: ChannelSettings;
  categories?: Record<string, ChannelSettings>;
  unsubscribedAll?: boolean;
}

export function selectChannels(
  preferences: Preferences,
  notification: { category: string; channels: Channel[]; critical?: boolean },
): Channel[] {
  const defaults = { email: true, push: true, sms: false };
  const category =
    preferences.categories && Object.hasOwn(preferences.categories, notification.category)
      ? preferences.categories[notification.category]
      : undefined;
  return [...new Set(notification.channels)].filter((c) => {
    if (notification.critical) return preferences.channels[c] !== false;
    if (preferences.unsubscribedAll) return false;
    return category?.[c] ?? preferences.channels[c] ?? defaults[c];
  });
}

function minutes(s: string): number {
  const m = /^([01][0-9]|2[0-3]):([0-5][0-9])$/.exec(s);
  if (!m) throw new RangeError(`Invalid time: ${s}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

export function deferForQuietHours(
  now: number,
  quietHours: { start: string; end: string; utcOffsetMinutes: number } | null,
  critical: boolean,
): number {
  if (!quietHours) return now;
  const s = minutes(quietHours.start) * 60_000;
  const e = minutes(quietHours.end) * 60_000;
  if (critical || s === e) return now;
  const day = 86_400_000;
  const local = now + quietHours.utcOffsetMinutes * 60_000;
  const tod = ((local % day) + day) % day;
  const quiet = s < e ? tod >= s && tod < e : tod >= s || tod < e;
  return quiet ? now + ((e - tod + day) % day) : now;
}

export function checkRateLimit(
  sentAt: number[],
  now: number,
  limits: { max: number; windowMs: number }[],
): { allowed: boolean; retryAt: number | null } {
  const positive = (n: number) => Number.isInteger(n) && n > 0;
  if (!limits.every((l) => positive(l.max) && positive(l.windowMs))) throw new RangeError("Invalid limit");
  let retryAt: number | null = null;
  for (const { max, windowMs } of limits) {
    const counted = sentAt.filter((t) => t <= now && t > now - windowMs).sort((a, b) => a - b);
    if (counted.length >= max) retryAt = Math.max(retryAt ?? 0, counted[counted.length - max] + windowMs);
  }
  return { allowed: retryAt === null, retryAt };
}

export function nextAttempt(
  failure: { attempt: number; status: number | null; retryAfterMs?: number },
  policy: { maxAttempts: number; baseDelayMs: number; maxDelayMs: number },
): { retry: true; delayMs: number } | { retry: false; reason: "permanent" | "exhausted" } {
  const { attempt, status, retryAfterMs } = failure;
  if (!Number.isInteger(attempt) || attempt < 1) throw new RangeError("Invalid attempt");
  const retryable = status === null || status === 408 || status === 429 || (status >= 500 && status <= 599);
  if (!retryable) return { retry: false, reason: "permanent" };
  if (attempt >= policy.maxAttempts) return { retry: false, reason: "exhausted" };
  const delay = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (attempt - 1));
  return { retry: true, delayMs: Math.max(delay, retryAfterMs ?? 0) };
}
