export type Severity = "off" | "warn" | "error" | 0 | 1 | 2;
export type RuleSetting = Severity | [Severity, ...unknown[]];
type Level = "off" | "warn" | "error";
type Rules = Record<string, RuleSetting>;
export interface Config {
  rules?: Rules;
  overrides?: { files: string[]; excludedFiles?: string[]; rules?: Rules }[];
}

export function locate(source: string, offset: number) {
  if (!Number.isInteger(offset) || offset < 0 || offset > source.length) throw new RangeError("offset");
  let line = 1, start = 0;
  for (let i = 0; i < offset; i++) {
    const c = source[i];
    if (c === "\n" || (c === "\r" && source[i + 1] !== "\n")) { line++; start = i + 1; }
  }
  return { line, column: offset - start + 1 };
}

export function formatMessage(template: string, data: Record<string, string | number | boolean>): string {
  return template.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (m, k: string) =>
    Object.prototype.hasOwnProperty.call(data, k) ? String(data[k]) : m);
}

export function matchGlob(pattern: string, path: string): boolean {
  let parts = path.split("/");
  if (!pattern.includes("/")) parts = parts.slice(-1);
  const pats = pattern.split("/");
  const seg = (p: string, s: string) =>
    new RegExp("^" + p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*+/g, "[^/]*").replace(/\?/g, "[^/]") + "$").test(s);
  const go = (i: number, j: number): boolean => {
    if (i === pats.length) return j === parts.length;
    if (pats[i] === "**") return go(i + 1, j) || (j < parts.length && go(i, j + 1));
    return j < parts.length && seg(pats[i]!, parts[j]!) && go(i + 1, j + 1);
  };
  return go(0, 0);
}

function level(s: unknown): Level {
  if (s === "off" || s === 0) return "off";
  if (s === "warn" || s === 1) return "warn";
  if (s === "error" || s === 2) return "error";
  throw new TypeError("severity");
}

export function resolveConfig(config: Config, filePath: string) {
  const out = new Map<string, { severity: Level; options: unknown[] }>();
  const apply = (rules: Rules | undefined, active: boolean) => {
    for (const [id, setting] of Object.entries(rules ?? {})) {
      const list: unknown[] = Array.isArray(setting) ? setting : [setting];
      const severity = level(list[0]);
      if (!active) continue;
      const options = list.length > 1 ? list.slice(1) : out.get(id)?.options ?? [];
      out.set(id, { severity, options });
    }
  };
  apply(config.rules, true);
  for (const o of config.overrides ?? []) {
    const hit = (ps: string[]) => ps.some((p) => matchGlob(p, filePath));
    apply(o.rules, hit(o.files) && !hit(o.excludedFiles ?? []));
  }
  return Object.fromEntries(out);
}

export interface Directive {
  kind: "disable" | "enable" | "disable-line" | "disable-next-line";
  rules: string[];
  description: string | null;
}

export function parseDirective(comment: string): Directive | null {
  const text = comment.trim();
  const m = /^lint-(disable-next-line|disable-line|disable|enable)(?=\s|$)/.exec(text);
  if (!m) return null;
  const rest = text.slice(m[0].length);
  const sep = /\s--(?=\s|$)/.exec(rest);
  const list = sep ? rest.slice(0, sep.index) : rest;
  const description = sep ? rest.slice(sep.index + sep[0].length).trim() : "";
  return {
    kind: m[1] as Directive["kind"],
    rules: [...new Set(list.split(",").map((r) => r.trim()).filter(Boolean))],
    description: description || null,
  };
}

export function applySuppressions<D extends { ruleId: string; line: number }>(
  diagnostics: D[], comments: { value: string; line: number; endLine: number }[],
) {
  const parsed = comments.map((c) => ({ ...c, d: parseDirective(c.value) }));
  const names = (d: Directive, id: string) => d.rules.length === 0 || d.rules.includes(id);
  const used = new Set<number>();
  const kept: D[] = [], suppressed: D[] = [];
  for (const diag of diagnostics) {
    let covered = false;
    parsed.forEach((c, i) => {
      const d = c.d;
      if (!d || d.kind === "enable" || !names(d, diag.ruleId)) return;
      let hit: boolean;
      if (d.kind === "disable-line") hit = diag.line === c.line;
      else if (d.kind === "disable-next-line") hit = diag.line === c.endLine + 1;
      else hit = diag.line >= c.line && !parsed.slice(i + 1).some(
        (e) => e.d?.kind === "enable" && e.line <= diag.line && names(e.d, diag.ruleId));
      if (hit) { covered = true; used.add(i); }
    });
    (covered ? suppressed : kept).push(diag);
  }
  const unused = parsed.flatMap((c, i) => (c.d && c.d.kind !== "enable" && !used.has(i) ? [i] : []));
  return { kept, suppressed, unused };
}

export function applyBaseline<D extends { ruleId: string }>(diagnostics: D[], baseline: Record<string, number>) {
  const allowed = new Map(Object.entries(baseline));
  for (const n of allowed.values()) if (!Number.isInteger(n) || n < 0) throw new RangeError("baseline");
  const counts = new Map<string, number>();
  for (const d of diagnostics) counts.set(d.ruleId, (counts.get(d.ruleId) ?? 0) + 1);
  const reported = diagnostics.filter((d) => counts.get(d.ruleId)! > (allowed.get(d.ruleId) ?? 0));
  const stale = Object.fromEntries([...allowed]
    .map(([id, n]) => [id, n - (counts.get(id) ?? 0)] as const)
    .filter(([, n]) => n > 0));
  return { reported, hiddenCount: diagnostics.length - reported.length, stale };
}

export interface Result { ruleId: string; line: number; column: number; severity: "warn" | "error"; fixable: boolean }

export function summarize<D extends Result>(diagnostics: D[], options: { maxWarnings?: number; quiet?: boolean } = {}) {
  const errors = diagnostics.filter((d) => d.severity === "error");
  const warnings = diagnostics.filter((d) => d.severity === "warn");
  const max = options.maxWarnings ?? -1;
  const sorted = [...(options.quiet ? errors : diagnostics)].sort(
    (a, b) => a.line - b.line || a.column - b.column || (a.ruleId < b.ruleId ? -1 : a.ruleId > b.ruleId ? 1 : 0));
  const exitCode: 0 | 1 = errors.length > 0 || (max >= 0 && warnings.length > max) ? 1 : 0;
  return {
    diagnostics: sorted,
    errorCount: errors.length,
    warningCount: warnings.length,
    fixableErrorCount: errors.filter((d) => d.fixable).length,
    fixableWarningCount: warnings.filter((d) => d.fixable).length,
    exitCode,
  };
}
