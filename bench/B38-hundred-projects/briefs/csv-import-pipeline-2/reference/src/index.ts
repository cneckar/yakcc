export type Row = Record<string, string>;
type Delim = "," | ";" | "\t" | "|";

const get = (r: Row, c: string): string => (Object.prototype.hasOwnProperty.call(r, c) ? r[c]! : "");

export function detectDelimiter(text: string): Delim {
  const cands: Delim[] = [",", ";", "\t", "|"];
  const records: number[][] = [];
  let counts = [0, 0, 0, 0];
  let len = 0;
  let quoted = false;
  const end = () => {
    if (len > 0) records.push(counts);
    counts = [0, 0, 0, 0];
    len = 0;
  };
  for (let i = 0; i < text.length && records.length < 5; i++) {
    const ch = text[i]!;
    if (!quoted && (ch === "\n" || (ch === "\r" && text[i + 1] === "\n"))) {
      if (ch === "\r") i++;
      end();
      continue;
    }
    len++;
    if (ch === '"') quoted = !quoted;
    else if (!quoted) {
      const k = cands.indexOf(ch as Delim);
      if (k >= 0) counts[k]!++;
    }
  }
  if (records.length < 5) end();
  const first = records[0] ?? [0, 0, 0, 0];
  const consistent = first.map((n, k) => (n > 0 && records.every((r) => r[k] === n) ? n : 0));
  const scores = consistent.some((n) => n > 0) ? consistent : first;
  return cands[scores.indexOf(Math.max(...scores))]!;
}

export function dedupeRows(rows: Row[], keyColumns: string[], keep: "first" | "last") {
  if (keyColumns.length === 0) throw new Error("keyColumns is empty");
  const keys = rows.map((r) => {
    const parts = keyColumns.map((c) => get(r, c).trim().toLowerCase());
    return parts.includes("") ? null : JSON.stringify(parts);
  });
  const winner = new Map<string, number>();
  keys.forEach((k, i) => {
    if (k !== null && (keep === "last" || !winner.has(k))) winner.set(k, i);
  });
  const kept: Row[] = [];
  const duplicates: { row: number; keptRow: number }[] = [];
  keys.forEach((k, i) => {
    const w = k === null ? i : winner.get(k)!;
    if (w === i) kept.push(rows[i]!);
    else duplicates.push({ row: i + 1, keptRow: w + 1 });
  });
  return { kept, duplicates };
}

export function planUpsert(incoming: Row[], existing: Row[], key: string, blanks: "ignore" | "clear") {
  const stored = new Map<string, Row>();
  for (const r of existing) {
    const k = get(r, key).trim();
    if (k && !stored.has(k)) stored.set(k, r);
  }
  const create: Row[] = [];
  const update: { key: string; changes: Record<string, { from: string; to: string }> }[] = [];
  const unchanged: string[] = [];
  const rejected: { row: number; reason: "missing-key" | "duplicate-key" }[] = [];
  const seen = new Set<string>();
  incoming.forEach((r, i) => {
    const k = get(r, key).trim();
    if (!k) return void rejected.push({ row: i + 1, reason: "missing-key" });
    if (seen.has(k)) return void rejected.push({ row: i + 1, reason: "duplicate-key" });
    seen.add(k);
    const old = stored.get(k);
    const entries = Object.entries(r).map(([c, v]) => [c, v.trim()] as const);
    if (!old) return void create.push(Object.fromEntries(entries.filter(([, v]) => v || blanks === "clear")));
    const changes: Record<string, { from: string; to: string }> = {};
    for (const [c, to] of entries) {
      if (c === key || (!to && blanks === "ignore")) continue;
      const from = get(old, c);
      if (from.trim() !== to) changes[c] = { from, to };
    }
    if (Object.keys(changes).length) update.push({ key: k, changes });
    else unchanged.push(k);
  });
  return { create, update, unchanged, rejected };
}

type Reason = "missing-id" | "duplicate-id" | "unknown-parent" | "cycle" | "blocked";

export function orderByParent(rows: Row[], idColumn: string, parentColumn: string, knownIds: string[]) {
  const ids = rows.map((r) => get(r, idColumn).trim());
  const owner = new Map<string, number>();
  const failed = new Map<number, Reason>();
  ids.forEach((id, i) => {
    if (!id) failed.set(i, "missing-id");
    else if (owner.has(id)) failed.set(i, "duplicate-id");
    else owner.set(id, i);
  });
  const known = new Set(knownIds);
  const parent = new Map<number, number>();
  rows.forEach((r, i) => {
    if (failed.has(i)) return;
    const p = get(r, parentColumn).trim();
    if (!p) return;
    const j = owner.get(p);
    if (j !== undefined) parent.set(i, j);
    else if (!known.has(p)) failed.set(i, "unknown-parent");
  });
  for (const start of parent.keys()) {
    const visited = new Set<number>();
    let n = parent.get(start);
    while (n !== undefined && n !== start && !visited.has(n)) {
      visited.add(n);
      n = parent.get(n);
    }
    if (n === start) failed.set(start, "cycle");
  }
  const done = new Set<number>();
  const ordered: Row[] = [];
  for (;;) {
    const next = rows.findIndex(
      (_, i) => !done.has(i) && !failed.has(i) && (!parent.has(i) || done.has(parent.get(i)!)),
    );
    if (next < 0) break;
    done.add(next);
    ordered.push(rows[next]!);
  }
  const errors: { row: number; reason: Reason }[] = [];
  rows.forEach((_, i) => {
    if (!done.has(i)) errors.push({ row: i + 1, reason: failed.get(i) ?? "blocked" });
  });
  return { ordered, errors };
}

export function chunkRows(rows: Row[], maxRows: number, maxChars: number) {
  for (const n of [maxRows, maxChars]) {
    if (!Number.isInteger(n) || n < 1) throw new RangeError("limits must be positive integers");
  }
  const batches: { startRow: number; endRow: number; rows: Row[] }[] = [];
  const oversized: number[] = [];
  let current: (typeof batches)[number] | null = null;
  let size = 0;
  rows.forEach((r, i) => {
    const s = Object.values(r).reduce((a, v) => a + v.length, 0);
    if (s > maxChars) {
      oversized.push(i + 1);
      current = null;
      return;
    }
    if (!current || current.rows.length >= maxRows || size + s > maxChars) {
      current = { startRow: i + 1, endRow: i + 1, rows: [] };
      batches.push(current);
      size = 0;
    }
    current.rows.push(r);
    current.endRow = i + 1;
    size += s;
  });
  return { batches, oversized };
}

function cell(v: string): string {
  if (/^[=+\-@\t\r]/.test(v) && !/^[+-]\d+(\.\d+)?$/.test(v)) v = "'" + v;
  return /[,"\n\r]|^ | $/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function buildErrorCsv(
  headers: string[],
  rows: Row[],
  errors: { row: number; column?: string; message: string }[],
): string {
  const byRow = new Map<number, string[]>();
  for (const e of errors) {
    if (!Number.isInteger(e.row) || e.row < 1 || e.row > rows.length) throw new RangeError("bad row");
    const list = byRow.get(e.row) ?? [];
    list.push(e.column ? `${e.column}: ${e.message}` : e.message);
    byRow.set(e.row, list);
  }
  const lines = [["row", ...headers.map(cell), "errors"].join(",")];
  for (const n of [...byRow.keys()].sort((a, b) => a - b)) {
    const r = rows[n - 1]!;
    lines.push([String(n), ...headers.map((h) => cell(get(r, h))), cell(byRow.get(n)!.join("; "))].join(","));
  }
  return lines.join("\r\n");
}
