export interface Edit { start: number; end: number; text: string }
export interface FileResult { path: string; status: "changed" | "unchanged" | "error"; applied: number; skipped: number; message?: string }

const named = (name: string, msg: string) => Object.assign(new Error(msg), { name });
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function checkOffset(source: string, offset: number): void {
  if (!Number.isInteger(offset) || offset < 0 || offset > source.length) throw new RangeError("bad offset");
}
function checkEdits(source: string, edits: Edit[]): void {
  for (const e of edits) {
    checkOffset(source, e.start);
    checkOffset(source, e.end);
    if (e.start > e.end) throw new RangeError("start after end");
  }
}

export function positionAt(source: string, offset: number): { line: number; column: number } {
  checkOffset(source, offset);
  const lines = source.slice(0, offset).split("\n");
  return { line: lines.length, column: lines[lines.length - 1]!.length + 1 };
}

export function applyEdits(source: string, edits: Edit[]): string {
  checkEdits(source, edits);
  const unique = [...new Map(edits.map((e) => [JSON.stringify([e.start, e.end, e.text]), e])).values()];
  unique.sort((a, b) => a.start - b.start || a.end - b.end);
  let out = "";
  let at = 0;
  let prev: Edit | undefined;
  for (const e of unique) {
    const sameInsert = prev && e.start === e.end && prev.start === e.start && prev.end === e.end;
    if (e.start < at || sameInsert) throw named("EditConflictError", "conflicting edits");
    out += source.slice(at, e.start) + e.text;
    at = e.end;
    prev = e;
  }
  return out + source.slice(at);
}

export function partitionEdits(source: string, edits: Edit[]): { kept: Edit[]; skipped: Edit[] } {
  checkEdits(source, edits);
  const off = new Set<number>();
  let all = false;
  let block = false;
  source.split("\n").forEach((text, i) => {
    const line = i + 1;
    const has = (w: string) => new RegExp(`//[ \\t]*codemod-ignore-${w}(?=\\s|$)`).test(text);
    if (has("file")) all = true;
    if (has("line")) off.add(line);
    if (has("next-line")) off.add(line + 1);
    if (has("start")) block = true;
    if (block) off.add(line);
    if (has("end")) block = false;
  });
  const kept: Edit[] = [];
  const skipped: Edit[] = [];
  for (const e of edits) {
    const first = positionAt(source, e.start).line;
    const last = positionAt(source, e.end > e.start ? e.end - 1 : e.start).line;
    let hit = all;
    for (let l = first; l <= last; l++) if (off.has(l)) hit = true;
    (hit ? skipped : kept).push(e);
  }
  return { kept, skipped };
}

export function reindent(source: string, offset: number, replacement: string): string {
  checkOffset(source, offset);
  const lineStart = source.slice(0, offset).split("\n").slice(0, -1).reduce((n, l) => n + l.length + 1, 0);
  const indent = /^[ \t]*/.exec(source.slice(lineStart))![0];
  const [first, ...rest] = replacement.split(/\r?\n/);
  const blank = (l: string) => /^[ \t]*$/.test(l);
  let common: string | undefined;
  for (const l of rest) {
    if (blank(l)) continue;
    const ws = /^[ \t]*/.exec(l)![0];
    if (common === undefined) common = ws;
    else {
      let i = 0;
      while (i < common.length && common[i] === ws[i]) i++;
      common = common.slice(0, i);
    }
  }
  const out = rest.map((l) => (blank(l) ? "" : indent + l.slice(common!.length)));
  return [first, ...out].join(source.includes("\r\n") ? "\r\n" : "\n");
}

export function fillTemplate(template: string, captures: Record<string, string>): string {
  const name = "[A-Za-z_][A-Za-z0-9_]*|[0-9]+";
  return template.replace(new RegExp(`\\$(?:(\\$)|\\{(${name})\\}|(${name}))`, "g"), (_m, dollar, braced, bare) => {
    if (dollar) return "$";
    const key: string = braced ?? bare;
    if (!Object.hasOwn(captures, key)) throw named("MissingCaptureError", `missing capture ${key}`);
    return captures[key]!;
  });
}

function parseVersion(v: string): bigint[] {
  if (!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(v)) throw new RangeError(`bad version ${v}`);
  return v.split(".").map((p) => BigInt(p));
}
function compareVersions(a: bigint[], b: bigint[]): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  return 0;
}

export function planMigrations(migrations: { id: string; version: string }[], from: string, to: string): string[] {
  const lo = parseVersion(from);
  const hi = parseVersion(to);
  const parsed = migrations.map((m) => ({ id: m.id, v: parseVersion(m.version) }));
  if (compareVersions(lo, hi) > 0) throw new RangeError("from is after to");
  if (new Set(parsed.map((m) => m.id)).size !== parsed.length) throw new Error("duplicate id");
  return parsed
    .filter((m) => compareVersions(m.v, lo) > 0 && compareVersions(m.v, hi) <= 0)
    .sort((a, b) => compareVersions(a.v, b.v) || cmp(a.id, b.id))
    .map((m) => m.id);
}

export function summarizeRun(results: FileResult[]): string {
  const count = (s: FileResult["status"]) => results.filter((r) => r.status === s).length;
  const ok = results.filter((r) => r.status !== "error");
  const applied = ok.reduce((n, r) => n + r.applied, 0);
  const skipped = ok.reduce((n, r) => n + r.skipped, 0);
  const lines = [
    `${results.length} ${results.length === 1 ? "file" : "files"}: ${count("changed")} changed, ${count("unchanged")} unchanged, ${count("error")} errored`,
    `${applied} ${applied === 1 ? "edit" : "edits"} applied, ${skipped} skipped`,
  ];
  for (const r of [...results].sort((a, b) => cmp(a.path, b.path))) {
    if (r.status === "changed") lines.push(`  M ${r.path} (${r.applied} applied${r.skipped > 0 ? `, ${r.skipped} skipped` : ""})`);
    else if (r.status === "error") lines.push(`  E ${r.path}: ${r.message ? r.message.split(/\r?\n/)[0] : "unknown error"}`);
    else if (r.skipped > 0) lines.push(`  S ${r.path} (${r.skipped} skipped)`);
  }
  return lines.join("\n");
}
