import { createHmac, timingSafeEqual } from "node:crypto";

export function verifySignature(payload: string, header: string | undefined, secret: string): boolean {
  const m = /^sha256=([0-9a-fA-F]{64})$/.exec(header ?? "");
  if (!m || secret === "") return false;
  const expected = createHmac("sha256", secret).update(payload, "utf8").digest();
  return timingSafeEqual(expected, Buffer.from(m[1]!, "hex"));
}

export function matchGlob(pattern: string, path: string): boolean {
  const p = pattern.split("/");
  const s = path.split("/");
  const segment = (g: string, v: string): boolean => {
    const re = [...g]
      .map((c) => (c === "*" ? "[^/]*" : c === "?" ? "[^/]" : c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
      .join("");
    return new RegExp(`^${re}$`, "u").test(v);
  };
  const walk = (i: number, j: number): boolean => {
    if (i === p.length) return j === s.length;
    if (p[i] === "**") {
      const min = i === p.length - 1 ? 1 : 0;
      for (let k = j + min; k <= s.length; k++) if (walk(i + 1, k)) return true;
      return false;
    }
    return j < s.length && segment(p[i]!, s[j]!) && walk(i + 1, j + 1);
  };
  return walk(0, 0);
}

export interface ChangedFile { path: string; additions: number; deletions: number }
export interface LabelRule { label: string; patterns: string[] }

export function computeLabels(files: ChangedFile[], rules: LabelRule[], currentLabels: string[]): { add: string[]; remove: string[] } {
  const sizes = ["size/XS", "size/S", "size/M", "size/L", "size/XL"];
  const total = files.reduce((n, f) => n + f.additions + f.deletions, 0);
  const size = sizes[[10, 30, 100, 500].filter((t) => total >= t).length]!;
  const wanted = new Set([size]);
  for (const r of rules) {
    const neg = r.patterns.filter((x) => x.startsWith("!")).map((x) => x.slice(1));
    const pos = r.patterns.filter((x) => !x.startsWith("!"));
    if (files.some((f) => pos.some((g) => matchGlob(g, f.path)) && !neg.some((g) => matchGlob(g, f.path)))) wanted.add(r.label);
  }
  const managed = new Set([...sizes, ...rules.map((r) => r.label)]);
  const current = new Set(currentLabels);
  return {
    add: [...wanted].filter((l) => !current.has(l)).sort(),
    remove: [...current].filter((l) => managed.has(l) && !wanted.has(l)).sort(),
  };
}

export interface ReviewerRequest {
  candidates: string[];
  author: string;
  alreadyRequested: string[];
  openReviewCounts: Record<string, number>;
  count: number;
}

export function selectReviewers(r: ReviewerRequest): string[] {
  if (!Number.isInteger(r.count) || r.count < 0) throw new RangeError("invalid count");
  const requested = new Set(r.alreadyRequested.filter((u) => u !== r.author));
  const need = Math.max(0, r.count - requested.size);
  const load = (u: string) => (Object.hasOwn(r.openReviewCounts, u) ? r.openReviewCounts[u]! : 0);
  return [...new Set(r.candidates)]
    .filter((u) => u !== r.author && !requested.has(u))
    .sort((a, b) => load(a) - load(b) || (a < b ? -1 : 1))
    .slice(0, need);
}

export interface Review {
  user: string;
  state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED";
  submittedAt: string;
  commitId: string;
}

export function summarizeReviews(
  reviews: Review[],
  options: { author: string; headSha: string; dismissStale: boolean },
): { approvals: string[]; changesRequested: string[] } {
  const latest = new Map<string, Review>();
  for (const r of [...reviews].sort((a, b) => Date.parse(a.submittedAt) - Date.parse(b.submittedAt))) {
    if (r.state !== "COMMENTED" && r.user !== options.author) latest.set(r.user, r);
  }
  const all = [...latest.values()];
  return {
    approvals: all
      .filter((r) => r.state === "APPROVED" && (!options.dismissStale || r.commitId === options.headSha))
      .map((r) => r.user).sort(),
    changesRequested: all.filter((r) => r.state === "CHANGES_REQUESTED").map((r) => r.user).sort(),
  };
}

export interface CheckRun { name: string; status: "queued" | "in_progress" | "completed"; conclusion: string | null }
export interface PullRequest {
  state: "open" | "closed";
  draft: boolean;
  mergeable: boolean | null;
  labels: string[];
  approvals: string[];
  changesRequested: string[];
  checks: CheckRun[];
}
export interface MergeRules { requiredApprovals: number; requiredChecks: string[]; blockingLabels: string[] }

export function evaluateMerge(pr: PullRequest, rules: MergeRules): { mergeable: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (pr.state !== "open") reasons.push("not_open");
  if (pr.draft) reasons.push("draft");
  if (pr.mergeable === false) reasons.push("conflicts");
  if (pr.mergeable === null) reasons.push("mergeability_unknown");
  if (pr.changesRequested.length) reasons.push("changes_requested");
  if (pr.approvals.length < rules.requiredApprovals) reasons.push("insufficient_approvals");
  for (const l of [...new Set(pr.labels)].sort()) if (rules.blockingLabels.includes(l)) reasons.push(`blocked_label:${l}`);
  const checks = new Map(pr.checks.map((c) => [c.name, c]));
  for (const name of new Set(rules.requiredChecks)) {
    const c = checks.get(name);
    if (!c) reasons.push(`check_missing:${name}`);
    else if (c.status !== "completed") reasons.push(`check_pending:${name}`);
    else if (!["success", "neutral", "skipped"].includes(c.conclusion ?? "")) reasons.push(`check_failed:${name}`);
  }
  return { mergeable: reasons.length === 0, reasons };
}

export interface Command { name: "label" | "unlabel" | "assign" | "merge" | "hold"; args: string[] }

export function parseCommands(body: string): Command[] {
  const out: Command[] = [];
  let fenced = false;
  for (const line of body.split(/\r?\n/)) {
    if (line.trimStart().startsWith("```")) { fenced = !fenced; continue; }
    if (fenced) continue;
    const m = /^\/([A-Za-z]+)(?:\s+(.*))?$/.exec(line);
    if (!m) continue;
    const name = m[1]!.toLowerCase();
    let args = (m[2] ?? "").split(/\s+/).filter(Boolean);
    if (name === "merge" || name === "hold") out.push({ name, args: [] });
    else if (name === "label" || name === "unlabel" || name === "assign") {
      if (name === "assign") args = args.map((a) => a.replace(/^@/, "")).filter(Boolean);
      if (args.length) out.push({ name, args });
    }
  }
  return out;
}
