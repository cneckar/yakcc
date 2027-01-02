export type FieldType = "string" | "integer" | "number" | "boolean" | "date";
export type FieldSpec = { name: string; type: FieldType; required?: boolean; unique?: boolean; aliases?: string[] };
export type Value = string | number | boolean | null;
export type ValidRow = { row: number; values: Record<string, Value> };
export type RowError = { row: number; field: string; code: "required" | "invalid_type" | "duplicate"; value: string };

export function parseCsv(text: string, delimiter = ","): string[][] {
  if (delimiter.length !== 1 || '"\r\n'.includes(delimiter)) throw new Error("bad delimiter");
  const s = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const out: string[][] = [];
  const end = (c: string | undefined) => c === undefined || c === delimiter || c === "\r" || c === "\n";
  const eol = (i: number) => (s[i] === "\r" && s[i + 1] === "\n" ? 2 : 1);
  let i = 0;
  while (i < s.length) {
    if (s[i] === "\r" || s[i] === "\n") {
      i += eol(i);
      continue;
    }
    const rec: string[] = [];
    for (;;) {
      let f = "";
      if (s[i] === '"') {
        i++;
        for (;;) {
          if (i >= s.length) throw new Error("unterminated quote");
          if (s[i] === '"') {
            if (s[i + 1] === '"') {
              f += '"';
              i += 2;
              continue;
            }
            i++;
            break;
          }
          f += s[i++];
        }
        if (!end(s[i])) throw new Error("text after closing quote");
      } else {
        while (!end(s[i])) f += s[i++];
      }
      rec.push(f);
      if (s[i] !== delimiter) break;
      i++;
    }
    out.push(rec);
    if (i < s.length) i += eol(i);
  }
  return out;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export function mapColumns(headers: string[], fields: FieldSpec[]) {
  const hs = headers.map(norm);
  const used = new Set<number>();
  const mapping: Record<string, number> = {};
  const take = (field: string, label: string) => {
    const i = hs.findIndex((h, i) => h !== "" && !used.has(i) && h === norm(label));
    if (i >= 0) {
      used.add(i);
      mapping[field] = i;
    }
    return i >= 0;
  };
  for (const f of fields) take(f.name, f.name);
  for (const f of fields) {
    if (!Object.hasOwn(mapping, f.name)) (f.aliases ?? []).some((a) => take(f.name, a));
  }
  return {
    mapping,
    missing: fields.filter((f) => f.required && !Object.hasOwn(mapping, f.name)).map((f) => f.name),
    unmapped: headers.map((_, i) => i).filter((i) => !used.has(i)),
  };
}

export function parseValue(raw: string, type: FieldType): { ok: true; value: Value } | { ok: false } {
  const s = raw.trim();
  const ok = (value: Value) => ({ ok: true as const, value });
  const bad = { ok: false as const };
  if (s === "") return ok(null);
  if (type === "string") return ok(s);
  if (type === "boolean") {
    const l = s.toLowerCase();
    if (["true", "yes", "y", "1"].includes(l)) return ok(true);
    return ["false", "no", "n", "0"].includes(l) ? ok(false) : bad;
  }
  if (type === "date") {
    const a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    const b = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
    if (!a && !b) return bad;
    const [y, m, d] = a ? [+a[1], +a[2], +a[3]] : [+b![3], +b![1], +b![2]];
    const t = new Date(Date.UTC(y, m - 1, d));
    if (y < 1000 || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return bad;
    return ok(t.toISOString().slice(0, 10));
  }
  const m = /^[+-]?(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$/.exec(s);
  if (!m || (type === "integer" && m[3])) return bad;
  const n = Number(s.replaceAll(",", ""));
  if (type === "integer" ? !Number.isSafeInteger(n) : !Number.isFinite(n)) return bad;
  return ok(n === 0 ? 0 : n);
}

const blank = (r: string[]) => r.every((c) => c.trim() === "");

export function validateRows(rows: string[][], mapping: Record<string, number>, fields: FieldSpec[]) {
  const valid: ValidRow[] = [];
  const errors: RowError[] = [];
  rows.forEach((r, i) => {
    if (blank(r)) return;
    const row = i + 2;
    const values: Record<string, Value> = {};
    const before = errors.length;
    for (const f of fields) {
      const cell = Object.hasOwn(mapping, f.name) ? (r[mapping[f.name]] ?? "") : "";
      const p = parseValue(cell, f.type);
      if (!p.ok) errors.push({ row, field: f.name, code: "invalid_type", value: cell });
      else if (p.value === null && f.required) errors.push({ row, field: f.name, code: "required", value: cell });
      else values[f.name] = p.value;
    }
    if (errors.length === before) valid.push({ row, values });
  });
  return { valid, errors };
}

export function dedupeRows(rows: ValidRow[], fields: FieldSpec[]) {
  const keys = fields.filter((f) => f.unique).map((f) => ({ name: f.name, seen: new Set<Value>() }));
  const key = (v: Value) => (typeof v === "string" ? v.toLowerCase() : v);
  const unique: ValidRow[] = [];
  const errors: RowError[] = [];
  for (const r of rows) {
    const clash = keys.filter((k) => r.values[k.name] !== null && k.seen.has(key(r.values[k.name])));
    for (const k of clash) {
      errors.push({ row: r.row, field: k.name, code: "duplicate", value: String(r.values[k.name]) });
    }
    if (clash.length) continue;
    unique.push(r);
    for (const k of keys) k.seen.add(key(r.values[k.name]));
  }
  return { unique, errors };
}

export function formatErrorReport(errors: RowError[]): string {
  const safe = (s: string) => (/^[=+\-@]/.test(s) ? "'" + s : s);
  const quote = (s: string) => (/[,"\r\n]|^ | $/.test(s) ? `"${s.replaceAll('"', '""')}"` : s);
  const lines = [...errors]
    .sort((a, b) => a.row - b.row)
    .map((e) => [String(e.row), safe(e.field), e.code, safe(e.value)].map(quote).join(","));
  return ["row,field,code,value", ...lines].join("\n");
}

export function importCsv(text: string, fields: FieldSpec[]) {
  const [header = [], ...data] = parseCsv(text);
  const { mapping, missing } = mapColumns(header, fields);
  if (missing.length) return { rows: [], errors: [], missing, total: 0, imported: 0, rejected: 0 };
  const v = validateRows(data, mapping, fields);
  const d = dedupeRows(v.valid, fields);
  const rows = d.unique.map((r) => r.values);
  const total = data.filter((r) => !blank(r)).length;
  const errors = [...v.errors, ...d.errors].sort((a, b) => a.row - b.row);
  return { rows, errors, missing, total, imported: rows.length, rejected: total - rows.length };
}
