export type Tab = "conversation" | "commits" | "checks" | "files";

export function parsePullRequestUrl(url: string) {
  const prefix = "https://github.com/";
  if (!url.startsWith(prefix)) return null;
  const path = url.slice(prefix.length).split(/[?#]/)[0].replace(/\/$/, "");
  const m = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\/pull\/([1-9][0-9]*)(?:\/(commits|checks|files))?$/.exec(path);
  if (!m || m[2] === "." || m[2] === "..") return null;
  return { owner: m[1], repo: m[2], number: Number(m[3]), tab: (m[4] ?? "conversation") as Tab };
}

export type DiffLine = { type: "context" | "add" | "del"; oldLine: number | null; newLine: number | null; text: string };

export function parsePatch(patch: string): DiffLine[] {
  const lines = patch.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  const out: DiffLine[] = [];
  let inHunk = false, o = 0, n = 0;
  for (const line of lines) {
    if (line.startsWith("@@")) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (!m) throw new Error("bad hunk header");
      o = Number(m[1]);
      n = Number(m[2]);
      inHunk = true;
      continue;
    }
    if (!inHunk || line.startsWith("\\")) continue;
    const c = line === "" ? " " : line[0];
    const text = line.slice(1);
    if (c === " ") out.push({ type: "context", oldLine: o++, newLine: n++, text });
    else if (c === "+") out.push({ type: "add", oldLine: null, newLine: n++, text });
    else if (c === "-") out.push({ type: "del", oldLine: o++, newLine: null, text });
    else throw new Error("bad diff line");
  }
  return out;
}

function toRegex(pattern: string): RegExp {
  const src = pattern.replace(/(?<=^|\/)\*\*\/|\*\*|\*|[.+?^${}()|[\]\\]/g, (t) =>
    t === "**/" ? "(?:[^/]*/)*" : t === "**" ? "[\\s\\S]*" : t === "*" ? "[^/]*" : "\\" + t);
  return new RegExp(`^${src}$`);
}

export function summarizeDiff(files: { path: string; additions: number; deletions: number }[], ignore: string[]) {
  const rules = ignore.map((p) => ({ re: toRegex(p), full: p.includes("/") }));
  const r = { files: 0, additions: 0, deletions: 0, ignoredFiles: 0 };
  for (const f of files) {
    for (const v of [f.additions, f.deletions]) {
      if (!Number.isInteger(v) || v < 0) throw new RangeError("bad count");
    }
    const name = f.path.slice(f.path.lastIndexOf("/") + 1);
    if (rules.some((x) => x.re.test(x.full ? f.path : name))) r.ignoredFiles++;
    else {
      r.files++;
      r.additions += f.additions;
      r.deletions += f.deletions;
    }
  }
  const t = r.additions + r.deletions;
  const size = t < 10 ? "XS" : t < 30 ? "S" : t < 100 ? "M" : t < 500 ? "L" : "XL";
  return { ...r, size };
}

type Review = { reviewer: string; state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED"; submittedAt: number };

export function summarizeReviews(reviews: Review[], author: string, requiredApprovals: number) {
  if (!Number.isInteger(requiredApprovals) || requiredApprovals < 0) throw new RangeError("bad requiredApprovals");
  const people = new Map<string, { name: string; decision: string | null; commented: boolean }>();
  for (const r of [...reviews].sort((a, b) => a.submittedAt - b.submittedAt)) {
    const key = r.reviewer.toLowerCase();
    if (key === author.toLowerCase()) continue;
    const p = people.get(key) ?? { name: r.reviewer, decision: null, commented: false };
    p.name = r.reviewer;
    if (r.state === "COMMENTED") p.commented = true;
    else p.decision = r.state === "DISMISSED" ? null : r.state;
    people.set(key, p);
  }
  const sorted = [...people].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, p]) => p);
  const names = (f: (p: (typeof sorted)[number]) => boolean) => sorted.filter(f).map((p) => p.name);
  const approved = names((p) => p.decision === "APPROVED");
  const changesRequested = names((p) => p.decision === "CHANGES_REQUESTED");
  const commented = names((p) => p.decision === null && p.commented);
  const status = changesRequested.length ? "changes_requested" : approved.length >= requiredApprovals ? "approved" : "review_required";
  return { approved, changesRequested, commented, status };
}

export function taskProgress(markdown: string) {
  let done = 0, total = 0;
  let fence: string | null = null;
  for (const raw of markdown.replace(/<!--[\s\S]*?(?:-->|$)/g, "").split("\n")) {
    const line = raw.replace(/\r$/, "");
    const start = line.trimStart().slice(0, 3);
    if (fence) {
      if (start === fence) fence = null;
      continue;
    }
    if (start === "```" || start === "~~~") {
      fence = start;
      continue;
    }
    const m = /^[ \t]*(?:[-*+]|\d+[.)]) +\[([ xX])\](?: |$)/.exec(line);
    if (m) {
      total++;
      if (m[1] !== " ") done++;
    }
  }
  return { done, total, percent: total ? Math.floor((done * 100) / total) : null };
}

export function formatAge(fromMs: number, nowMs: number): string {
  if (!Number.isFinite(fromMs) || !Number.isFinite(nowMs)) throw new RangeError("bad time");
  const s = Math.floor((nowMs - fromMs) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  const d = Math.floor(s / 86400);
  if (d < 30) return `${d}d ago`;
  if (d < 365) return `${Math.floor(d / 30)}mo ago`;
  return `${Math.floor(d / 365)}y ago`;
}
