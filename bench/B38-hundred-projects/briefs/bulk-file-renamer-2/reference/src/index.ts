export type Rename = { from: string; to: string };
export type Style = "lower" | "upper" | "title" | "kebab" | "snake" | "camel";

export function splitName(name: string): { stem: string; ext: string } {
  const i = name.lastIndexOf(".");
  if (i <= 0 || i === name.length - 1) return { stem: name, ext: "" };
  return { stem: name.slice(0, i), ext: name.slice(i + 1) };
}

const plain = (a: string | bigint, b: string | bigint): -1 | 0 | 1 => (a < b ? -1 : a > b ? 1 : 0);

export function compareNatural(a: string, b: string): -1 | 0 | 1 {
  const x: string[] = a.match(/[0-9]+|[^0-9]+/g) ?? [];
  const y: string[] = b.match(/[0-9]+|[^0-9]+/g) ?? [];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const p = x[i]!, q = y[i]!;
    const dp = /^[0-9]/.test(p), dq = /^[0-9]/.test(q);
    if (dp !== dq) return dp ? -1 : 1;
    const c = dp ? plain(BigInt(p), BigInt(q)) : plain(p.toLowerCase(), q.toLowerCase());
    if (c) return c;
  }
  if (x.length !== y.length) return x.length < y.length ? -1 : 1;
  return plain(a, b);
}

export function matchGlob(pattern: string, name: string): boolean {
  const esc = (c: string) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0");
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === "*") re += "[\\s\\S]*";
    else if (c === "?") re += "[\\s\\S]";
    else if (c === "[") {
      const neg = pattern[i + 1] === "!";
      const start = i + (neg ? 2 : 1);
      const end = pattern.indexOf("]", start + 1);
      if (end < 0) {
        re += esc(c);
        continue;
      }
      const m = pattern.slice(start, end);
      let set = "";
      for (let j = 0; j < m.length; j++) {
        if (m[j + 1] === "-" && j + 2 < m.length) {
          if (m[j]! <= m[j + 2]!) set += esc(m[j]!) + "-" + esc(m[j + 2]!);
          j += 2;
        } else set += esc(m[j]!);
      }
      re += `[${neg ? "^" : ""}${set}]`;
      i = end;
    } else re += esc(c);
  }
  if (name.startsWith(".") && !pattern.startsWith(".")) return false;
  return new RegExp(`^${re}$`).test(name);
}

export function convertCase(stem: string, style: Style): string {
  if (style === "lower") return stem.toLowerCase();
  if (style === "upper") return stem.toUpperCase();
  const words = stem
    .replace(/([a-z0-9])(?=[A-Z])/g, "$1 ")
    .replace(/([A-Z])(?=[A-Z][a-z])/g, "$1 ")
    .split(/[ _.\-]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
  const cap = (w: string) => w[0]!.toUpperCase() + w.slice(1);
  switch (style) {
    case "kebab": return words.join("-");
    case "snake": return words.join("_");
    case "title": return words.map(cap).join(" ");
    case "camel": return words.map((w, i) => (i ? cap(w) : w)).join("");
    default: throw new Error("unknown style");
  }
}

const BAD = /[<>:"/\\|?*\u0000-\u001f]/g;

export function sanitizeName(name: string, options: { replacement?: string; maxLength?: number } = {}): string {
  const { replacement = "_", maxLength = 255 } = options;
  if (!Number.isInteger(maxLength) || maxLength < 1) throw new RangeError("maxLength");
  if (replacement.search(BAD) >= 0) throw new Error("replacement");
  let s = name.replace(BAD, () => replacement).replace(/[ .]+$/, "");
  const base = s.split(".")[0]!;
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(base)) s = base + replacement + s.slice(base.length);
  if (!s) s = "unnamed";
  if (s.length <= maxLength) return s;
  const { stem, ext } = splitName(s);
  if (ext && ext.length + 1 < maxLength) return stem.slice(0, maxLength - ext.length - 1) + "." + ext;
  return s.slice(0, maxLength);
}

export function orderRenames(renames: Rename[], existing: string[]): Rename[] {
  const pending = renames.filter((r) => r.from !== r.to).map((r) => ({ ...r }));
  const now = new Set(existing);
  const sources = new Set(pending.map((r) => r.from));
  const targets = new Set(pending.map((r) => r.to));
  if (sources.size !== pending.length) throw new Error("duplicate-source");
  if (pending.some((r) => !now.has(r.from))) throw new Error("missing-source");
  if (targets.size !== pending.length) throw new Error("duplicate-target");
  if (pending.some((r) => now.has(r.to) && !sources.has(r.to))) throw new Error("target-exists");
  // Entries dropped as no-ops are not "entries" for the temporary-name rule, but they stay occupied.
  const steps: Rename[] = [];
  const emit = (from: string, to: string) => {
    steps.push({ from, to });
    now.delete(from);
    now.add(to);
  };
  while (pending.length) {
    const i = pending.findIndex((r) => !now.has(r.to));
    if (i >= 0) {
      const [r] = pending.splice(i, 1);
      emit(r!.from, r!.to);
    } else {
      const r = pending[0]!;
      let n = 1;
      while (now.has(`${r.from}.tmp${n}`) || targets.has(`${r.from}.tmp${n}`)) n++;
      const tmp = `${r.from}.tmp${n}`;
      emit(r.from, tmp);
      r.from = tmp;
    }
  }
  return steps;
}

export function planUndo(journal: Rename[], existing: string[]) {
  const now = new Set(existing);
  const steps: Rename[] = [];
  const skipped: (Rename & { reason: "missing" | "occupied" })[] = [];
  for (const { from, to } of [...journal].reverse()) {
    if (!now.has(to)) skipped.push({ from, to, reason: "missing" });
    else if (now.has(from)) skipped.push({ from, to, reason: "occupied" });
    else {
      steps.push({ from: to, to: from });
      now.delete(to);
      now.add(from);
    }
  }
  return { steps, skipped };
}
