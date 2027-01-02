type State = "approved" | "changes_requested" | "commented" | "dismissed";
export interface Review { user: string; state: State; commitSha: string; submittedAt: number }
export interface Comment { id: number; replyTo: number | null; user: string; createdAt: number; resolved?: boolean }
export interface Widget { id: string; anchor: string; content: string }
type Piece = { type: "text"; value: string } | { type: "link"; value: string; href: string };

const low = (s: string) => s.toLowerCase();
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function summarizeReviews(reviews: Review[], o: { author: string; headSha: string; requiredApprovals: number }) {
  if (!Number.isInteger(o.requiredApprovals) || o.requiredApprovals < 0) throw new RangeError("requiredApprovals");
  const users = new Map<string, { user: string; v?: Review }>();
  for (const r of [...reviews].sort((a, b) => a.submittedAt - b.submittedAt)) {
    const k = low(r.user);
    if (k === low(o.author)) continue;
    const u = users.get(k) ?? { user: r.user };
    u.user = r.user;
    if (r.state === "approved" || r.state === "changes_requested") u.v = r;
    if (r.state === "dismissed") delete u.v;
    users.set(k, u);
  }
  const approved: string[] = [], stale: string[] = [], changesRequested: string[] = [], commented: string[] = [];
  for (const [, u] of [...users].sort((a, b) => cmp(a[0], b[0]))) {
    const list = !u.v ? commented
      : u.v.state === "changes_requested" ? changesRequested
      : u.v.commitSha === o.headSha ? approved : stale;
    list.push(u.user);
  }
  const status = changesRequested.length ? "changes_requested"
    : approved.length >= o.requiredApprovals ? "approved" : "pending";
  return { status, approved, stale, changesRequested, commented };
}

const segmentMatches = (p: string, s: string) =>
  new RegExp("^" + p.split("*").map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*") + "$").test(s);

function matches(pattern: string, path: string): boolean {
  const dir = pattern.endsWith("/");
  let p = dir ? pattern.slice(0, -1) : pattern;
  const anchored = p.includes("/");
  if (p.startsWith("/")) p = p.slice(1);
  const parts = p.split("/");
  if (!anchored) parts.unshift("**");
  const last = parts[parts.length - 1]!;
  const beneath = dir || !last.includes("*");
  const segs = path.split("/");
  const go = (i: number, j: number): boolean => {
    if (i === parts.length) return j === segs.length ? !dir : beneath;
    if (parts[i] === "**") {
      if (i === parts.length - 1) return j < segs.length;
      for (let k = j; k <= segs.length; k++) if (go(i + 1, k)) return true;
      return false;
    }
    return j < segs.length && segmentMatches(parts[i]!, segs[j]!) && go(i + 1, j + 1);
  };
  return go(0, 0);
}

export function findOwners(codeowners: string, paths: string[]) {
  const rules: string[][] = [];
  for (const line of codeowners.split(/\r?\n/)) {
    const tokens = line.split(/\s+/).filter(Boolean);
    const c = tokens.findIndex((x) => x.startsWith("#"));
    const used = c < 0 ? tokens : tokens.slice(0, c);
    if (used.length) rules.push(used);
  }
  return paths.map((path) => {
    let owners: string[] = [];
    for (const [p, ...o] of rules) if (matches(p!, path)) owners = o;
    return { path, owners: [...owners] };
  });
}

export function taskProgress(markdown: string) {
  let fence = "", comment = false, buf = "", done = 0, total = 0;
  const count = (l: string) => {
    const m = /^\s*(?:[-*+]|\d+[.)]) +\[([ xX])\](?:\s|$)/.exec(l);
    if (!m) return;
    total++;
    if (m[1] !== " ") done++;
  };
  for (const line of markdown.split(/\r?\n/)) {
    if (fence) {
      const t = line.trim();
      if (t.length >= fence.length && t === fence[0]!.repeat(t.length)) fence = "";
      continue;
    }
    let rest = line;
    for (;;) {
      if (comment) {
        const e = rest.indexOf("-->");
        if (e < 0) break;
        rest = rest.slice(e + 3);
        comment = false;
      } else {
        const s = rest.indexOf("<!--");
        if (s < 0) { buf += rest; break; }
        buf += rest.slice(0, s);
        rest = rest.slice(s + 4);
        comment = true;
      }
    }
    if (comment) continue;
    const f = /^\s*(`{3,}|~{3,})/.exec(buf);
    if (f) fence = f[1]!;
    else count(buf);
    buf = "";
  }
  if (buf) count(buf);
  return { done, total, percent: total ? Math.floor((done * 100) / total) : null };
}

export function linkifyReferences(text: string, repo: string): Piece[] {
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw new TypeError("repo");
  const out: Piece[] = [];
  let pos = 0;
  const re = /(`[^`]*`)|(?<![A-Za-z0-9_#&/.-])([A-Za-z0-9-]+\/[A-Za-z0-9_.-]+)?#([1-9][0-9]*)(?![A-Za-z0-9_])/g;
  for (const m of text.matchAll(re)) {
    if (m[1]) continue;
    if (m.index > pos) out.push({ type: "text", value: text.slice(pos, m.index) });
    out.push({ type: "link", value: m[0], href: `https://github.com/${m[2] ?? repo}/issues/${m[3]}` });
    pos = m.index + m[0].length;
  }
  if (pos < text.length) out.push({ type: "text", value: text.slice(pos) });
  return out;
}

export function summarizeThreads(comments: Comment[], author: string) {
  const byId = new Map<number, Comment>();
  for (const c of comments) {
    if (byId.has(c.id)) throw new Error("duplicate id");
    byId.set(c.id, c);
  }
  const threads = new Map<number, Comment[]>();
  for (const c of [...comments].sort((a, b) => a.createdAt - b.createdAt || a.id - b.id)) {
    let r = c;
    while (r.replyTo !== null && byId.has(r.replyTo)) r = byId.get(r.replyTo)!;
    threads.set(r.id, [...(threads.get(r.id) ?? []), c]);
  }
  const rank = ["awaiting_author", "awaiting_reviewer", "resolved"];
  return [...threads]
    .map(([rootId, list]) => {
      const names = new Map<string, string>();
      for (const c of list) if (!names.has(low(c.user))) names.set(low(c.user), c.user);
      const last = list[list.length - 1]!;
      const state = byId.get(rootId)!.resolved ? "resolved"
        : low(last.user) === low(author) ? "awaiting_reviewer" : "awaiting_author";
      return { rootId, count: list.length, participants: [...names.values()], lastActivityAt: last.createdAt, state };
    })
    .sort((a, b) => rank.indexOf(a.state) - rank.indexOf(b.state) || a.lastActivityAt - b.lastActivityAt || a.rootId - b.rootId);
}

export function planWidgets(existing: Widget[], desired: Widget[]) {
  const want = new Map<string, Widget>();
  for (const d of desired) {
    if (want.has(d.id)) throw new Error("duplicate id");
    want.set(d.id, d);
  }
  const seen = new Set<string>(), kept = new Set<string>();
  const removes: object[] = [], updates: object[] = [];
  existing.forEach((e, index) => {
    const d = want.get(e.id);
    if (seen.has(e.id) || !d || d.anchor !== e.anchor) removes.unshift({ type: "remove", index });
    else {
      kept.add(e.id);
      if (d.content !== e.content) updates.push({ type: "update", index, content: d.content });
    }
    seen.add(e.id);
  });
  const inserts = desired.filter((d) => !kept.has(d.id))
    .map(({ id, anchor, content }) => ({ type: "insert", id, anchor, content }));
  return [...removes, ...updates, ...inserts];
}
