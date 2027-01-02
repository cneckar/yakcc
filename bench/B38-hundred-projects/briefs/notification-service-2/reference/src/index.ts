export type Channel = "email" | "sms" | "push";

export function normalizeRecipient(channel: Channel, raw: string, defaultCountryCode?: string): string | null {
  const s = raw.trim();
  if (channel === "push") return /^[A-Za-z0-9_:-]{32,4096}$/.test(s) ? s : null;
  if (channel === "email") {
    const parts = s.split("@");
    if (parts.length !== 2 || s.length > 254) return null;
    const [local, domain] = parts;
    if (local.length < 1 || local.length > 64 || /\s/.test(local)) return null;
    const labels = domain.split(".");
    if (labels.length < 2 || !labels.every((l) => /^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?$/.test(l))) return null;
    if (!/^[A-Za-z]{2,}$/.test(labels[labels.length - 1])) return null;
    return `${local}@${domain.toLowerCase()}`;
  }
  let n = s.replace(/[ .()-]/g, "");
  if (n.startsWith("00")) n = "+" + n.slice(2);
  else if (!n.startsWith("+")) {
    if (!defaultCountryCode) return null;
    n = "+" + defaultCountryCode + n.replace(/^0/, "");
  }
  return /^\+[1-9][0-9]{7,14}$/.test(n) ? n : null;
}

const BASIC = new Set(
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 \n\r!\"#$%&'()*+,-./:;<=>?@_£¥èéùìòÇØøÅåΔΦΓΛΩΠΨΣΘΞÆæßÉ¤¡ÄÖÑÜ§¿äöñüà",
);
const EXT = new Set("^{}\\[~]|€\f");

export function smsSegments(text: string) {
  const chars = [...text];
  const gsm = chars.every((c) => BASIC.has(c) || EXT.has(c));
  const costs = chars.map((c) => (gsm ? (EXT.has(c) ? 2 : 1) : c.length));
  const units = costs.reduce((a, b) => a + b, 0);
  const encoding = gsm ? "GSM-7" : "UCS-2";
  const single = gsm ? 160 : 70;
  if (units <= single) return { encoding, units, segments: units ? 1 : 0, perSegment: single };
  const perSegment = gsm ? 153 : 67;
  let segments = 1;
  let used = 0;
  for (const c of costs) {
    if (used + c > perSegment) {
      segments++;
      used = 0;
    }
    used += c;
  }
  return { encoding, units, segments, perSegment };
}

export interface QuietHours { start: string; end: string; utcOffsetMinutes: number }

function minutes(t: string): number {
  const m = /^([01][0-9]|2[0-3]):([0-5][0-9])$/.exec(t);
  if (!m || t.length !== 5) throw new RangeError("bad time");
  return Number(m[1]) * 60 + Number(m[2]);
}

export function nextSendTime(nowMs: number, quietHours: QuietHours | null, priority: "normal" | "critical"): number {
  if (!quietHours) return nowMs;
  const s = minutes(quietHours.start) * 60000;
  const e = minutes(quietHours.end) * 60000;
  const off = quietHours.utcOffsetMinutes;
  if (!Number.isInteger(off) || off < -720 || off > 840) throw new RangeError("bad offset");
  if (priority === "critical" || s === e) return nowMs;
  const day = 86400000;
  const tod = (((nowMs + off * 60000) % day) + day) % day;
  const inside = s < e ? tod >= s && tod < e : tod >= s || tod < e;
  return inside ? nowMs + ((e - tod + day) % day) : nowMs;
}

export function retryDecision(
  attempt: number,
  failure: { status?: number; retryAfterSeconds?: number },
  nowMs: number,
  policy: { maxAttempts: number; baseDelayMs: number; maxDelayMs: number },
) {
  if (!Number.isInteger(attempt) || attempt < 1) throw new RangeError("bad attempt");
  const s = failure.status;
  if (!(s === undefined || s === 408 || s === 429 || (s >= 500 && s <= 599)))
    return { action: "give_up", reason: "permanent" };
  if (attempt >= policy.maxAttempts) return { action: "give_up", reason: "exhausted" };
  let delay = Math.min(policy.baseDelayMs * 2 ** (attempt - 1), policy.maxDelayMs);
  if (failure.retryAfterSeconds !== undefined) delay = Math.max(delay, failure.retryAfterSeconds * 1000);
  return { action: "retry", atMs: nowMs + delay };
}

type Status = "queued" | "sent" | "delivered" | "opened" | "bounced" | "failed";
const RANK: Record<string, number> = { queued: 0, sent: 1, delivered: 2, opened: 3 };

export function applyDeliveryEvent(
  record: { status: Status; atMs: number; seenEventIds: string[] },
  event: { id: string; type: Exclude<Status, "queued">; atMs: number },
) {
  const { status, atMs, seenEventIds } = record;
  if (seenEventIds.includes(event.id)) return { status, atMs, seenEventIds: [...seenEventIds] };
  const t = event.type;
  let change = false;
  if (status !== "bounced" && status !== "failed") {
    change = t === "bounced" || t === "failed" ? RANK[status] <= 1 : RANK[t] > RANK[status];
  }
  return {
    status: change ? t : status,
    atMs: change ? event.atMs : atMs,
    seenEventIds: [...seenEventIds, event.id],
  };
}

interface Note { id: string; userId: string; channel: string; category: string; createdAtMs: number }

const cmp = (a: string | number, b: string | number) => (a < b ? -1 : a > b ? 1 : 0);

export function buildDigests(notifications: Note[], windowMs: number, maxItems: number) {
  for (const v of [windowMs, maxItems]) if (!Number.isInteger(v) || v < 1) throw new RangeError("bad limit");
  const seen = new Set<string>();
  const unique = notifications.filter((n) => !seen.has(n.id) && !!seen.add(n.id));
  unique.sort((a, b) => cmp(a.createdAtMs, b.createdAtMs) || cmp(a.id, b.id));
  const open = new Map<string, { first: Note; items: Note[] }>();
  const all: { first: Note; items: Note[] }[] = [];
  for (const n of unique) {
    const key = JSON.stringify([n.userId, n.channel, n.category]);
    let d = open.get(key);
    if (!d || n.createdAtMs >= d.first.createdAtMs + windowMs || d.items.length >= maxItems) {
      d = { first: n, items: [] };
      open.set(key, d);
      all.push(d);
    }
    d.items.push(n);
  }
  return all
    .map(({ first, items }) => ({
      first,
      out: {
        userId: first.userId,
        channel: first.channel,
        category: first.category,
        itemIds: items.map((i) => i.id),
        sendAtMs: items.length === maxItems ? items[items.length - 1].createdAtMs : first.createdAtMs + windowMs,
      },
    }))
    .sort(
      (a, b) =>
        cmp(a.out.sendAtMs, b.out.sendAtMs) ||
        cmp(a.out.userId, b.out.userId) ||
        cmp(a.out.channel, b.out.channel) ||
        cmp(a.out.category, b.out.category) ||
        cmp(a.first.createdAtMs, b.first.createdAtMs) ||
        cmp(a.first.id, b.first.id),
    )
    .map((x) => x.out);
}
