export type Node = { type: string; start: number; end: number; [key: string]: unknown };
export type Severity = "off" | "warn" | "error";
export type Fix = { start: number; end: number; text: string };
export type Diagnostic = {
  ruleName: string; severity: "warn" | "error"; message: string;
  line: number; column: number; start: number; end: number; fix?: Fix;
};
export type RuleConfig = { severity: Severity; options: Record<string, unknown> };
export type Rule = {
  name: string;
  create(context: {
    options: Record<string, unknown>;
    report(r: { node: Node; message: string; fix?: Fix }): void;
  }): Record<string, (node: Node) => void>;
};

const isNode = (v: unknown): v is Node =>
  typeof v === "object" && v !== null && typeof (v as Node).type === "string";

export function traverse(root: Node, visit: (node: Node, ancestors: Node[]) => void | "skip"): void {
  const walk = (node: Node, ancestors: Node[]) => {
    if (visit(node, ancestors) === "skip") return;
    const kids: Node[] = [];
    for (const [key, value] of Object.entries(node)) {
      if (key === "parent") continue;
      for (const v of Array.isArray(value) ? value : [value]) if (isNode(v)) kids.push(v);
    }
    kids.sort((a, b) => a.start - b.start);
    for (const kid of kids) walk(kid, [...ancestors, node]);
  };
  walk(root, []);
}

export function positionAt(source: string, offset: number): { line: number; column: number } {
  if (!Number.isInteger(offset) || offset < 0 || offset > source.length) throw new RangeError("bad offset");
  let line = 1, lineStart = 0;
  for (let i = 0; i < offset; i++) {
    if (source[i] === "\n" || (source[i] === "\r" && source[i + 1] !== "\n")) {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, column: offset - lineStart + 1 };
}

const SEVERITIES: Severity[] = ["off", "warn", "error"];

export function resolveConfig(defaults: Record<string, RuleConfig>, ...layers: Record<string, unknown>[]): Record<string, RuleConfig> {
  const out: Record<string, RuleConfig> = {};
  for (const [name, c] of Object.entries(defaults)) out[name] = { severity: c.severity, options: { ...c.options } };
  for (const layer of layers) {
    for (const [name, entry] of Object.entries(layer)) {
      const fail = () => new Error(`invalid config for rule ${name}`);
      if (!Object.hasOwn(out, name)) throw fail();
      const arr = Array.isArray(entry) ? entry : [entry];
      if (arr.length < 1 || arr.length > 2) throw fail();
      const [raw, options] = arr;
      const severity = typeof raw === "number" ? SEVERITIES[raw] : SEVERITIES.find((s) => s === raw);
      if (severity === undefined) throw fail();
      if (arr.length === 2 && (typeof options !== "object" || options === null || Array.isArray(options))) throw fail();
      out[name] = { severity, options: { ...out[name].options, ...(options as object) } };
    }
  }
  return out;
}

export function lint(root: Node, source: string, rules: Rule[], config: Record<string, RuleConfig>): Diagnostic[] {
  const found: Diagnostic[] = [];
  const active: Record<string, (node: Node) => void>[] = [];
  for (const rule of rules) {
    const c = Object.hasOwn(config, rule.name) ? config[rule.name] : undefined;
    if (!c || c.severity === "off") continue;
    const severity = c.severity;
    active.push(rule.create({
      options: c.options,
      report: ({ node, message, fix }) => {
        found.push({
          ruleName: rule.name, severity, message, ...positionAt(source, node.start),
          start: node.start, end: node.end, ...(fix ? { fix: { ...fix } } : {}),
        });
      },
    }));
  }
  traverse(root, (node) => {
    for (const l of active) if (Object.hasOwn(l, node.type)) l[node.type](node);
  });
  return found.sort((a, b) => a.start - b.start || (a.ruleName < b.ruleName ? -1 : a.ruleName > b.ruleName ? 1 : 0));
}

export function filterSuppressed(diagnostics: Diagnostic[], comments: { line: number; text: string }[]): Diagnostic[] {
  const parsed = comments.flatMap(({ line, text }) => {
    const [kind, ...rest] = text.trim().split(/\s+/);
    if (!/^lint-(disable|enable|disable-line|disable-next-line)$/.test(kind)) return [];
    const dash = rest.indexOf("--");
    const names = (dash < 0 ? rest : rest.slice(0, dash)).join(",").split(",").filter(Boolean);
    return [{ line, kind, names }];
  }).sort((a, b) => a.line - b.line);
  return diagnostics.filter((d) => {
    let all = false;
    const set = new Set<string>();
    for (const c of parsed) {
      const hit = c.names.length === 0 || c.names.includes(d.ruleName);
      if (c.kind === "lint-disable-line") { if (hit && d.line === c.line) return false; }
      else if (c.kind === "lint-disable-next-line") { if (hit && d.line === c.line + 1) return false; }
      else if (c.line <= d.line) {
        if (c.kind === "lint-disable") {
          if (c.names.length === 0) all = true;
          else c.names.forEach((n) => set.add(n));
        } else if (c.names.length === 0) { all = false; set.clear(); }
        else c.names.forEach((n) => set.delete(n));
      }
    }
    return !all && !set.has(d.ruleName);
  });
}

export function applyFixes(source: string, diagnostics: Diagnostic[]): { output: string; applied: number; remaining: Diagnostic[] } {
  const fixable = diagnostics.filter((d) => d.fix);
  for (const { fix } of fixable) {
    const { start, end } = fix!;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > source.length || start > end) {
      throw new RangeError("bad fix range");
    }
  }
  fixable.sort((a, b) => a.fix!.start - b.fix!.start || a.fix!.end - b.fix!.end);
  const done = new Set<Diagnostic>();
  let output = "", last = 0, lastEnd = -1;
  for (const d of fixable) {
    const { start, end, text } = d.fix!;
    if (start <= lastEnd) continue;
    output += source.slice(last, start) + text;
    last = lastEnd = end;
    done.add(d);
  }
  return { output: output + source.slice(last), applied: done.size, remaining: diagnostics.filter((d) => !done.has(d)) };
}

export function formatReport(filePath: string, diagnostics: Diagnostic[]): string {
  if (diagnostics.length === 0) return "";
  const rows = [...diagnostics].sort((a, b) => a.line - b.line || a.column - b.column)
    .map((d) => [`${d.line}:${d.column}`, d.severity, d.message, d.ruleName]);
  const widths = [0, 1, 2].map((i) => Math.max(...rows.map((r) => r[i].length)));
  const lines = rows.map((r) => "  " + r.map((v, i) => (i < 3 ? v.padEnd(widths[i]) : v)).join("  "));
  const errors = diagnostics.filter((d) => d.severity === "error").length;
  const count = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const total = diagnostics.length;
  return [filePath, ...lines, "", `${count(total, "problem")} (${count(errors, "error")}, ${count(total - errors, "warning")})`].join("\n");
}
