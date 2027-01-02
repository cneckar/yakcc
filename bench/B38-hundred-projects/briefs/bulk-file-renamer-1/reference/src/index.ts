export type Rename = { from: string; to: string };
export type Reason = "invalid-name" | "missing-source" | "duplicate-source" | "duplicate-target" | "target-exists";
export type Conflict = { index: number; reason: Reason };

export function splitName(name: string): { stem: string; ext: string } {
  const i = name.lastIndexOf(".");
  return i > 0 ? { stem: name.slice(0, i), ext: name.slice(i) } : { stem: name, ext: "" };
}

export function matchGlob(pattern: string, name: string): boolean {
  if (name.startsWith(".") && !pattern.startsWith(".")) return false;
  const src = [...pattern]
    .map((c) => (c === "*" ? ".*" : c === "?" ? "." : c.replace(/[\\^$.*+?()[\]{}|]/, "\\$&")))
    .join("");
  return new RegExp(`^${src}$`, "su").test(name);
}

export function convertCase(text: string, style: "lower" | "upper" | "title" | "kebab" | "snake"): string {
  if (style === "lower") return text.toLowerCase();
  if (style === "upper") return text.toUpperCase();
  const words = text.replace(/([a-z0-9])(?=[A-Z])/g, "$1 ").split(/[ _-]+/).filter(Boolean);
  if (style === "title") return words.map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(" ");
  return words.map((w) => w.toLowerCase()).join(style === "kebab" ? "-" : "_");
}

export function expandTemplate(template: string, context: { filename: string; index: number; modified?: Date }): string {
  const { stem, ext } = splitName(context.filename);
  const date = () => {
    if (!context.modified) throw new Error("modification date required");
    return context.modified.toISOString().slice(0, 10);
  };
  return template.replace(/\{\{|\}\}|\{([^{}]*)\}|[{}]/g, (m: string, token?: string) => {
    if (m === "{{") return "{";
    if (m === "}}") return "}";
    if (token === undefined) throw new Error("unbalanced brace");
    if (token === "name") return stem;
    if (token === "ext") return ext.slice(1);
    if (token === "n") return String(context.index);
    const w = /^n:([1-9])$/.exec(token);
    if (w) return String(context.index).padStart(Number(w[1]), "0");
    if (token === "date") return date();
    if (token === "year") return date().slice(0, 4);
    if (token === "month") return date().slice(5, 7);
    if (token === "day") return date().slice(8, 10);
    throw new Error(`unknown token ${m}`);
  });
}

export function findConflicts(renames: Rename[], existing: string[], options: { caseInsensitive?: boolean } = {}): Conflict[] {
  const key = (s: string) => (options.caseInsensitive ? s.toLowerCase() : s);
  const moving = new Set(renames.filter((r) => r.from !== r.to).map((r) => r.from));
  const out: Conflict[] = [];
  renames.forEach((r, index) => {
    const others = renames.filter((_, j) => j !== index);
    let reason: Reason | undefined;
    if (["", ".", ".."].includes(r.to) || /[/\0]/.test(r.to)) reason = "invalid-name";
    else if (!existing.includes(r.from)) reason = "missing-source";
    else if (others.some((o) => o.from === r.from)) reason = "duplicate-source";
    else if (others.some((o) => key(o.to) === key(r.to))) reason = "duplicate-target";
    else if (existing.some((f) => f !== r.from && key(f) === key(r.to) && !moving.has(f))) reason = "target-exists";
    if (reason) out.push({ index, reason });
  });
  return out;
}

export function orderRenames(renames: Rename[], existing: string[]): Rename[] {
  const used = new Set([...existing, ...renames.flatMap((r) => [r.from, r.to])]);
  const pending = renames.filter((r) => r.from !== r.to).map((r) => ({ ...r }));
  const steps: Rename[] = [];
  while (pending.length) {
    const sources = new Set(pending.map((r) => r.from));
    const i = pending.findIndex((r) => !sources.has(r.to));
    if (i >= 0) steps.push(...pending.splice(i, 1));
    else {
      const first = pending[0];
      let k = 1;
      while (used.has(`${first.from}.tmp${k}`)) k++;
      const temp = `${first.from}.tmp${k}`;
      steps.push({ from: first.from, to: temp });
      first.from = temp;
    }
  }
  return steps;
}

export function undoSteps(steps: Rename[], completed: number = steps.length): Rename[] {
  if (!Number.isInteger(completed) || completed < 0 || completed > steps.length) throw new RangeError("bad completed");
  return steps.slice(0, completed).reverse().map((s) => ({ from: s.to, to: s.from }));
}

export function formatPreview(renames: Rename[], conflicts: Conflict[]): string {
  const reasons = new Map(conflicts.map((c) => [c.index, c.reason]));
  const shown = renames
    .map((r, i) => ({ ...r, reason: reasons.get(i) }))
    .filter((r) => r.reason || r.from !== r.to);
  const width = Math.max(0, ...shown.map((r) => r.from.length));
  const lines = shown.map((r) => `${r.from.padEnd(width)} -> ${r.to}${r.reason ? `  [${r.reason}]` : ""}`);
  const unchanged = renames.length - shown.length;
  const c = reasons.size;
  lines.push(`${shown.length - c} to rename, ${unchanged} unchanged, ${c} conflicting`);
  return lines.join("\n");
}
