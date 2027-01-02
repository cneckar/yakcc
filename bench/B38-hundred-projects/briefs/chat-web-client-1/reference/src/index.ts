export type Attachment = { name: string; size: number; mimeType: string };
export type Message = {
  id: string; clientId?: string; senderId: string; text: string; sentAt: number;
  status: "pending" | "sent" | "failed"; attachments?: Attachment[];
};

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const order = (a: Message, b: Message) => a.sentAt - b.sentAt || cmp(a.id, b.id);

export function mergeMessages(existing: Message[], incoming: Message[]): Message[] {
  const out = [...existing];
  for (const m of incoming) {
    const i = out.findIndex(o => o.id === m.id || (m.clientId !== undefined && o.clientId === m.clientId));
    if (i < 0) out.push(m);
    else if (out[i].status !== "sent" || m.status === "sent") out[i] = m;
  }
  return out.sort(order);
}

export function unreadInfo(messages: Message[], currentUserId: string, lastReadAt: number | null) {
  const unread = messages
    .filter(m => m.senderId !== currentUserId && m.status === "sent" && (lastReadAt === null || m.sentAt > lastReadAt))
    .sort(order);
  return { count: unread.length, firstUnreadId: unread[0]?.id ?? null };
}

function checkCount(n: number) {
  if (!Number.isInteger(n) || n < 0) throw new RangeError("expected a non-negative integer");
}

export function formatBadge(count: number): string {
  checkCount(count);
  return count === 0 ? "" : count > 99 ? "99+" : String(count);
}

export function typingLabel(
  events: { userId: string; isTyping: boolean; at: number }[],
  now: number, currentUserId: string, names: Record<string, string>,
): string {
  const latest = new Map<string, { isTyping: boolean; at: number }>();
  for (const e of events) {
    const p = latest.get(e.userId);
    if (!p || e.at >= p.at) latest.set(e.userId, e);
  }
  const who = [...latest]
    .filter(([id, e]) => id !== currentUserId && e.isTyping && now - e.at < 5000)
    .map(([id]) => (Object.hasOwn(names, id) ? names[id] : "Someone"))
    .sort(cmp);
  if (who.length === 0) return "";
  if (who.length === 1) return `${who[0]} is typing…`;
  if (who.length > 3) return "Several people are typing…";
  return `${who.slice(0, -1).join(", ")} and ${who[who.length - 1]} are typing…`;
}

export function groupMessages(messages: Message[], utcOffsetMinutes: number) {
  const groups: { day: string; senderId: string; messageIds: string[] }[] = [];
  let prev: Message | undefined;
  for (const m of messages) {
    const day = new Date(m.sentAt + utcOffsetMinutes * 60000).toISOString().slice(0, 10);
    const g = groups[groups.length - 1];
    if (g && prev && g.senderId === m.senderId && g.day === day && m.sentAt - prev.sentAt <= 300000) g.messageIds.push(m.id);
    else groups.push({ day, senderId: m.senderId, messageIds: [m.id] });
    prev = m;
  }
  return groups;
}

export function formatFileSize(bytes: number): string {
  checkCount(bytes);
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let v = bytes / 1024, i = 0;
  while (i < 2 && Math.round(v * 10) / 10 >= 1024) { v /= 1024; i++; }
  return `${Math.round(v * 10) / 10} ${units[i]}`;
}

export function validateAttachments(
  files: Attachment[],
  limits: { maxFiles: number; maxSizeBytes: number; allowedTypes: string[] },
) {
  const accepted: Attachment[] = [];
  const rejected: { name: string; reason: "type" | "empty" | "size" | "count" }[] = [];
  for (const f of files) {
    const type = f.mimeType.toLowerCase();
    const ok = limits.allowedTypes.some(a => {
      const p = a.toLowerCase();
      return p.endsWith("/*") ? type.startsWith(p.slice(0, -1)) : p === type;
    });
    const reason = !ok ? "type" : f.size === 0 ? "empty" : f.size > limits.maxSizeBytes ? "size"
      : accepted.length >= limits.maxFiles ? "count" : null;
    if (reason) rejected.push({ name: f.name, reason });
    else accepted.push(f);
  }
  return { accepted, rejected };
}

function preview(m: Message | undefined): string {
  if (!m) return "";
  let s = m.text.replace(/\s+/g, " ").trim();
  const a = m.attachments ?? [];
  if (!s && a.length) s = a.length === 1 ? `📎 ${a[0].name}` : `📎 ${a.length} attachments`;
  const chars = [...s];
  return chars.length > 40 ? chars.slice(0, 39).join("") + "…" : s;
}

export function summarizeConversations(
  conversations: { id: string; title: string; pinned: boolean; messages: Message[] }[],
) {
  return conversations
    .map(c => {
      const last = [...c.messages].sort(order).pop();
      return { c, summary: { id: c.id, preview: preview(last), lastActivityAt: last ? last.sentAt : null } };
    })
    .sort((x, y) =>
      Number(y.c.pinned) - Number(x.c.pinned) ||
      // NaN (neither has messages) is falsy, so the title decides.
      (y.summary.lastActivityAt ?? -Infinity) - (x.summary.lastActivityAt ?? -Infinity) ||
      cmp(x.c.title, y.c.title) || cmp(x.c.id, y.c.id))
    .map(x => x.summary);
}
