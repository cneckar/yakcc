const MARKER = "<!-- bundle-size-report -->";

export function parseSize(input: string): number {
  const m = /^(\d+(?:\.\d+)?)\s*(b|kb|mb|kib|mib)?$/i.exec(input.trim());
  if (!m) throw new Error(`Invalid size: ${input}`);
  const units: Record<string, number> = { b: 1, kb: 1000, mb: 1e6, kib: 1024, mib: 1048576 };
  return Math.round(Number(m[1]) * units[(m[2] ?? "b").toLowerCase()]);
}

export function formatSize(bytes: number): string {
  if (!Number.isInteger(bytes)) throw new RangeError("bytes must be an integer");
  const abs = Math.abs(bytes);
  const sign = bytes < 0 ? "-" : "";
  if (abs < 1000) return `${sign}${abs} B`;
  const [div, unit] = abs < 1e6 ? [10, "kB"] : [10000, "MB"];
  return `${sign}${(Math.round(abs / div) / 100).toFixed(2)} ${unit}`;
}

export function stripHash(path: string): string {
  const cut = path.lastIndexOf("/") + 1;
  const parts = path.slice(cut).split(/([.-])/);
  let out = parts[0];
  for (let i = 2; i < parts.length; i += 2) {
    const t = parts[i];
    const hash = i < parts.length - 1 && /^[0-9a-f]{8,}$/.test(t) && /\d/.test(t);
    if (!hash) out += parts[i - 1] + t;
  }
  return path.slice(0, cut) + out;
}

type Bundle = { name: string; include: string[]; exclude?: string[] };

function matches(pattern: string, path: string): boolean {
  const p = pattern.split("/");
  const s = path.split("/");
  const go = (i: number, j: number): boolean => {
    if (i === p.length) return j === s.length;
    if (p[i] === "**") return go(i + 1, j) || (j < s.length && go(i, j + 1));
    if (j === s.length) return false;
    const re = p[i].split("*").map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*");
    return new RegExp(`^${re}$`, "s").test(s[j]) && go(i + 1, j + 1);
  };
  return go(0, 0);
}

export function measureBundles(files: { path: string; size: number }[], bundles: Bundle[]) {
  if (new Set(bundles.map((b) => b.name)).size !== bundles.length) throw new Error("Duplicate bundle name");
  return bundles.map((b) => {
    const own = files.filter(
      (f) => b.include.some((p) => matches(p, f.path)) && !(b.exclude ?? []).some((p) => matches(p, f.path)),
    );
    return { name: b.name, size: own.reduce((n, f) => n + f.size, 0), fileCount: own.length };
  });
}

export type Change = {
  name: string;
  status: "added" | "removed" | "changed" | "unchanged";
  before: number | null;
  after: number | null;
  delta: number;
  percent: number | null;
};

export function compareSizes(baseline: Record<string, number>, current: Record<string, number>): Change[] {
  const names = [...new Set([...Object.keys(baseline), ...Object.keys(current)])];
  return names
    .map((name): Change => {
      const before = Object.hasOwn(baseline, name) ? baseline[name] : null;
      const after = Object.hasOwn(current, name) ? current[name] : null;
      const delta = (after ?? 0) - (before ?? 0);
      const status = before === null ? "added" : after === null ? "removed" : delta ? "changed" : "unchanged";
      let percent: number | null = null;
      if (before !== null && after !== null) percent = before !== 0 ? (delta / before) * 100 : after === 0 ? 0 : null;
      return { name, status, before, after, delta, percent };
    })
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || (a.name < b.name ? -1 : 1));
}

type Kind = "maxSize" | "maxIncrease" | "maxIncreasePercent";
type Limit = { name: string } & Partial<Record<Kind, number>>;
type Violation = { name: string; kind: Kind; limit: number; actual: number };

export function checkLimits(changes: Change[], limits: Limit[]): Violation[] {
  const out: Violation[] = [];
  for (const c of changes) {
    if (c.status === "removed") continue;
    const rule = limits.find((l) => l.name === c.name) ?? limits.find((l) => l.name === "*");
    if (!rule) continue;
    const checks: [Kind, number | null][] = [
      ["maxSize", c.after],
      ["maxIncrease", c.delta],
      ["maxIncreasePercent", c.percent],
    ];
    for (const [kind, actual] of checks) {
      const limit = rule[kind];
      if (limit !== undefined && actual !== null && actual > limit) out.push({ name: c.name, kind, limit, actual });
    }
  }
  return out;
}

export function renderComment(changes: Change[], violations: { name: string }[]): string {
  const n = violations.length;
  const blocks = [
    `${MARKER}\n## Bundle size report`,
    n === 0 ? "✅ All bundles within limits" : `❌ ${n} limit violation${n === 1 ? "" : "s"}`,
  ];
  const size = (v: number | null) => (v === null ? "—" : formatSize(v));
  const rows = changes.filter((c) => c.status !== "unchanged").map((c) => {
    const warn = violations.some((v) => v.name === c.name) ? " ⚠️" : "";
    let change = c.status === "added" ? "new" : "removed";
    if (c.status === "changed") {
      const sign = c.delta > 0 ? "+" : "-";
      change = (c.delta > 0 ? "+" : "") + formatSize(c.delta);
      if (c.percent !== null) change += ` (${sign}${Math.abs(c.percent).toFixed(2)}%)`;
    }
    return `| ${c.name.replaceAll("|", "\\|")}${warn} | ${size(c.before)} | ${size(c.after)} | ${change} |`;
  });
  blocks.push(
    rows.length
      ? ["| Bundle | Before | After | Change |", "| --- | --- | --- | --- |", ...rows].join("\n")
      : "No size changes.",
  );
  const hidden = changes.length - rows.length;
  if (hidden) blocks.push(`${hidden} unchanged bundle${hidden === 1 ? "" : "s"} hidden.`);
  return blocks.join("\n\n");
}

export function planComment(comments: { id: number; body: string }[], body: string) {
  if (!body.startsWith(MARKER)) throw new Error("Body lacks the report marker");
  const previous = comments.filter((c) => c.body.startsWith(MARKER)).sort((a, b) => b.id - a.id)[0];
  if (!previous) return { action: "create" as const, body };
  const norm = (s: string) => s.replaceAll("\r\n", "\n").trimEnd();
  if (norm(previous.body) === norm(body)) return { action: "none" as const, id: previous.id };
  return { action: "update" as const, id: previous.id, body };
}
