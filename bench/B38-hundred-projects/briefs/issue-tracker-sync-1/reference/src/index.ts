const lookup = <T>(table: Record<string, T>, name: string): { v: T } | undefined => {
  const key = Object.keys(table).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : { v: table[key] };
};

export function mapStatus(status: string, table: Record<string, string>, fallback?: string): string {
  const hit = lookup(table, status.trim());
  if (hit) return hit.v;
  if (fallback !== undefined) return fallback;
  throw new Error(`Unmapped status: ${status}`);
}

export function mapLabels(labels: string[], rules: Record<string, string | null>): string[] {
  const out = new Map<string, string>();
  for (const raw of labels) {
    const label = raw.trim();
    if (!label) continue;
    const hit = lookup(rules, label);
    const next = hit ? hit.v : label;
    if (next !== null && !out.has(next.toLowerCase())) out.set(next.toLowerCase(), next);
  }
  return [...out.values()];
}

export function translateMentions(text: string, users: Record<string, string>): string {
  return text.replace(/(`[^`]*`)|(?<![A-Za-z0-9_])@([A-Za-z0-9_-]+)/g, (all, code, name) => {
    if (code) return all;
    const hit = lookup(users, name);
    return hit ? `@${hit.v}` : all;
  });
}

type Source = { id: string; author: string; body: string; deleted?: boolean };

export function formatMirroredBody(c: { source: string; id: string; author: string; body: string }): string {
  for (const part of [c.source, c.id]) {
    if (!/^[A-Za-z0-9_-]+$/.test(part)) throw new Error(`Invalid marker part: ${part}`);
  }
  return `**${c.author}** wrote:\n\n${c.body}\n\n<!-- mirror:${c.source}:${c.id} -->`;
}

export function parseMirrorMarker(body: string): { source: string; id: string } | null {
  const m = /(?:^|\n)<!-- mirror:([A-Za-z0-9_-]+):([A-Za-z0-9_-]+) -->$/.exec(body.trimEnd());
  return m ? { source: m[1], id: m[2] } : null;
}

export function planCommentSync(
  sourceComments: Source[],
  targetComments: { id: string; body: string }[],
  sourceName: string,
  targetName: string,
) {
  const live = new Set(sourceComments.filter((c) => !c.deleted).map((c) => c.id));
  const copies = new Map<string, { id: string; body: string }>();
  const remove: string[] = [];
  for (const t of targetComments) {
    const m = parseMirrorMarker(t.body);
    if (m?.source !== sourceName) continue;
    if (!live.has(m.id) || copies.has(m.id)) remove.push(t.id);
    else copies.set(m.id, t);
  }
  const create: { sourceId: string; body: string }[] = [];
  const update: { targetId: string; body: string }[] = [];
  const norm = (s: string) => s.replace(/\r\n/g, "\n");
  for (const c of sourceComments) {
    if (c.deleted || parseMirrorMarker(c.body)?.source === targetName) continue;
    const body = formatMirroredBody({ source: sourceName, id: c.id, author: c.author, body: c.body });
    const copy = copies.get(c.id);
    if (!copy) create.push({ sourceId: c.id, body });
    else if (norm(copy.body) !== norm(body)) update.push({ targetId: copy.id, body });
  }
  return { create, update, delete: remove };
}

type Issue = { title: string; status: string; assignee: string | null; labels: string[] };
type Side = Issue & { updatedAt: number };

export function mergeIssue(base: Issue, left: Side, right: Side) {
  const conflicts: string[] = [];
  const pick = <K extends "title" | "status" | "assignee">(k: K): Issue[K] => {
    if (left[k] === base[k]) return right[k];
    if (right[k] === base[k] || left[k] === right[k]) return left[k];
    conflicts.push(k);
    return right.updatedAt > left.updatedAt ? right[k] : left[k];
  };
  const title = pick("title");
  const status = pick("status");
  const assignee = pick("assignee");
  const [b, l, r] = [base, left, right].map((i) => new Set(i.labels));
  const labels = [...new Set([...l, ...r])]
    .filter((x) => (b.has(x) ? l.has(x) && r.has(x) : true))
    .sort();
  const merged: Issue = { title, status, assignee, labels };
  const diff = (side: Issue) => {
    const out: Partial<Issue> = {};
    if (side.title !== title) out.title = title;
    if (side.status !== status) out.status = status;
    if (side.assignee !== assignee) out.assignee = assignee;
    const have = new Set(side.labels);
    if (have.size !== labels.length || !labels.every((x) => have.has(x))) out.labels = labels;
    return out;
  };
  return { merged, conflicts, changesForLeft: diff(left), changesForRight: diff(right) };
}
