export type Segment =
  | { type: "text"; text: string }
  | { type: "link"; url: string }
  | { type: "mention"; username: string };

export function tokenizeMessage(text: string, usernames: string[]): Segment[] {
  const out: Segment[] = [];
  let done = 0;
  const re = /(?<=^|[\s(])(?:(https?:\/\/)(\S*)|@([A-Za-z0-9_]+))/g;
  for (const m of text.matchAll(re)) {
    let seg: Segment;
    let len: number;
    if (m[1]) {
      const rest = m[2].replace(/[.,!?;:)]+$/, "");
      if (!rest) continue;
      seg = { type: "link", url: m[1] + rest };
      len = m[1].length + rest.length;
    } else {
      const name = usernames.find((u) => u.toLowerCase() === m[3].toLowerCase());
      if (name === undefined) continue;
      seg = { type: "mention", username: name };
      len = m[0].length;
    }
    if (m.index > done) out.push({ type: "text", text: text.slice(done, m.index) });
    out.push(seg);
    done = m.index + len;
  }
  if (done < text.length) out.push({ type: "text", text: text.slice(done) });
  return out;
}

export function findMentionQuery(text: string, cursor: number) {
  if (!Number.isInteger(cursor) || cursor < 0 || cursor > text.length) throw new RangeError("cursor");
  const m = /(?<=^|[\s(])@([A-Za-z0-9_]*)$/.exec(text.slice(0, cursor));
  return m ? { start: m.index, query: m[1] } : null;
}

export type Member = { username: string; displayName: string };

export function suggestMentions(members: Member[], query: string, limit: number): Member[] {
  if (!Number.isInteger(limit) || limit < 0) throw new RangeError("limit");
  const q = query.toLowerCase();
  const rank = (m: Member) =>
    m.username.toLowerCase().startsWith(q) ? 0 :
    m.displayName.toLowerCase().split(/\s+/).some((w) => w && w.startsWith(q)) ? 1 : 2;
  const key = (m: Member) => m.username.toLowerCase();
  return members
    .filter((m) => rank(m) < 2)
    .sort((a, b) => rank(a) - rank(b) || (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))
    .slice(0, limit);
}

export type OutboxItem = {
  clientId: string;
  text: string;
  status: "sending" | "queued" | "failed";
  attempts: number;
  retryAt: number | null;
};
export type OutboxEvent =
  | { type: "send"; clientId: string; text: string }
  | { type: "ack"; clientId: string }
  | { type: "fail"; clientId: string; now: number }
  | { type: "retry"; clientId: string }
  | { type: "tick"; now: number };

export function applyOutboxEvent(outbox: OutboxItem[], e: OutboxEvent): OutboxItem[] {
  switch (e.type) {
    case "send":
      return outbox.some((i) => i.clientId === e.clientId)
        ? [...outbox]
        : [...outbox, { clientId: e.clientId, text: e.text, status: "sending", attempts: 1, retryAt: null }];
    case "ack":
      return outbox.filter((i) => i.clientId !== e.clientId);
    case "fail":
      return outbox.map((i) => {
        if (i.clientId !== e.clientId || i.status !== "sending") return i;
        return i.attempts < 5
          ? { ...i, status: "queued", retryAt: e.now + Math.min(1000 * 2 ** (i.attempts - 1), 5000) }
          : { ...i, status: "failed", retryAt: null };
      });
    case "tick":
      return outbox.map((i) =>
        i.status === "queued" && i.retryAt! <= e.now
          ? { ...i, status: "sending", attempts: i.attempts + 1, retryAt: null }
          : i);
    case "retry":
      return outbox.map((i) =>
        i.clientId === e.clientId && i.status === "failed"
          ? { ...i, status: "sending", attempts: 1, retryAt: null }
          : i);
  }
}

export type FileInfo = { name: string; size: number; type: string };
export type Rules = { maxFiles: number; maxFileBytes: number; maxTotalBytes: number; allowedTypes: string[] };
export type Reason = "empty" | "type" | "too-large" | "duplicate" | "too-many" | "total-too-large";

export function validateAttachments(files: FileInfo[], existing: FileInfo[], rules: Rules) {
  const accepted: FileInfo[] = [];
  const rejected: { name: string; reason: Reason }[] = [];
  const allowed = (type: string) => rules.allowedTypes.some((a) => {
    const p = a.toLowerCase(), t = type.toLowerCase();
    return p.endsWith("/*") ? t.startsWith(p.slice(0, -1)) : p === t;
  });
  for (const f of files) {
    const held = [...existing, ...accepted];
    const reason: Reason | null =
      f.size === 0 ? "empty" :
      !allowed(f.type) ? "type" :
      f.size > rules.maxFileBytes ? "too-large" :
      held.some((h) => h.name === f.name && h.size === f.size) ? "duplicate" :
      held.length >= rules.maxFiles ? "too-many" :
      held.reduce((s, h) => s + h.size, f.size) > rules.maxTotalBytes ? "total-too-large" : null;
    if (reason) rejected.push({ name: f.name, reason });
    else accepted.push(f);
  }
  return { accepted, rejected };
}

export type ReactionEvent = { userId: string; emoji: string; action: "add" | "remove" };

export function summarizeReactions(events: ReactionEvent[], currentUserId: string) {
  const held = new Map<string, Set<string>>();
  for (const e of events) {
    const users = held.get(e.emoji) ?? new Set<string>();
    if (e.action === "add") users.add(e.userId);
    else users.delete(e.userId);
    // Deleting empty entries makes Map order equal the latest 0-to-1 order.
    if (users.size) held.set(e.emoji, users);
    else held.delete(e.emoji);
  }
  return [...held]
    .map(([emoji, u]) => ({ emoji, count: u.size, mine: u.has(currentUserId) }))
    .sort((a, b) => b.count - a.count);
}

export type LastMessage = {
  senderId: string;
  senderName: string;
  text: string;
  attachments: { type: string }[];
  deleted?: boolean;
};

function body(m: LastMessage): string {
  if (m.deleted) return "Message deleted";
  const text = m.text.replace(/\s+/g, " ").trim();
  if (text) return text;
  const n = m.attachments.length;
  if (n === 0) return "(empty message)";
  if (n > 1) return `📎 ${n} attachments`;
  return m.attachments[0].type.startsWith("image/") ? "📷 Photo" : "📎 File";
}

export function conversationPreview(message: LastMessage | null, currentUserId: string, maxLength: number): string {
  if (!Number.isInteger(maxLength) || maxLength < 1) throw new RangeError("maxLength");
  let full = "No messages yet";
  if (message) {
    const who = message.senderId === currentUserId ? "You" : message.senderName.trim().split(/\s+/)[0];
    full = `${who}: ${body(message)}`;
  }
  const chars = Array.from(full);
  return chars.length <= maxLength ? full : chars.slice(0, maxLength - 1).join("").trimEnd() + "…";
}
