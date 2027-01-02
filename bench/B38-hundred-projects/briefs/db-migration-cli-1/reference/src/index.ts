import { createHash } from "node:crypto";

export class MigrationError extends Error {
  code: string;
  constructor(code: string) {
    super(code);
    this.name = "MigrationError";
    this.code = code;
  }
}

export interface MigrationFile { version: string; name: string; checksum: string }
export interface ReversibleFile extends MigrationFile { down: string | null }
export interface AppliedMigration { version: string; checksum: string }
export interface StatusEntry {
  version: string;
  name: string | null;
  state: "applied" | "pending" | "modified" | "missing";
}

export function createMigrationFilename(name: string, now: Date): string {
  const slug = name
    .replace(/[A-Z]/g, (c) => c.toLowerCase())
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
  if (!slug) throw new MigrationError("INVALID_NAME");
  if (Number.isNaN(now.getTime())) throw new MigrationError("INVALID_DATE");
  const stamp = now.toISOString().replace(/\D/g, "").slice(0, 14);
  return `${stamp}_${slug}.sql`;
}

export function parseMigrationFilename(filename: string): { version: string; name: string } | null {
  const m = /^([0-9]+)_([A-Za-z0-9_-]+)\.sql$/.exec(filename);
  return m ? { version: m[1]!, name: m[2]! } : null;
}

export function parseMigration(content: string): { up: string; down: string | null } {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const find = (marker: string) => lines.flatMap((l, i) => (l.trim() === marker ? [i] : []));
  const ups = find("-- migrate:up");
  const downs = find("-- migrate:down");
  if (ups.length > 1 || downs.length > 1) throw new MigrationError("DUPLICATE_MARKER");
  const u = ups[0];
  const d = downs[0];
  if (u === undefined) throw new MigrationError("MISSING_UP");
  if (d !== undefined && d < u) throw new MigrationError("MARKER_ORDER");
  if (lines.slice(0, u).some((l) => l.trim() !== "" && !l.trim().startsWith("--")))
    throw new MigrationError("CONTENT_BEFORE_UP");
  return {
    up: lines.slice(u + 1, d).join("\n").trim(),
    down: d === undefined ? null : lines.slice(d + 1).join("\n").trim(),
  };
}

export function checksum(content: string): string {
  const normal = content.replace(/\r\n/g, "\n").replace(/[ \t]+$/gm, "").replace(/\n+$/, "");
  return createHash("sha256").update(normal, "utf8").digest("hex");
}

export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let start = 0;
  let hasCode = false;
  let i = 0;
  const push = (end: number) => {
    if (hasCode) out.push(sql.slice(start, end).trim());
    hasCode = false;
  };
  const skipPast = (close: string, from: number) => {
    const j = sql.indexOf(close, from);
    if (j < 0) throw new MigrationError("UNTERMINATED");
    return j + close.length;
  };
  while (i < sql.length) {
    const c = sql[i]!;
    if (sql.startsWith("--", i)) {
      const j = sql.indexOf("\n", i);
      i = j < 0 ? sql.length : j + 1;
    } else if (sql.startsWith("/*", i)) {
      i = skipPast("*/", i + 2);
    } else if (c === ";") {
      push(i);
      start = ++i;
    } else {
      if (!/\s/.test(c)) hasCode = true;
      const tag =
        c === "$" && !/[A-Za-z0-9_$]/.test(sql[i - 1] ?? "")
          ? /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i))?.[0]
          : undefined;
      if (c === "'" || c === '"') i = skipPast(c, i + 1);
      else if (tag) i = skipPast(tag, i + tag.length);
      else i++;
    }
  }
  push(sql.length);
  return out;
}

const compare = (a: string, b: string) => {
  const x = BigInt(a), y = BigInt(b);
  return x < y ? -1 : x > y ? 1 : 0;
};
const key = (v: string) => BigInt(v).toString();

export function getStatus(files: MigrationFile[], applied: AppliedMigration[]): StatusEntry[] {
  const byVersion = new Map<string, MigrationFile>();
  for (const f of files) {
    if (byVersion.has(key(f.version))) throw new MigrationError("DUPLICATE_VERSION");
    byVersion.set(key(f.version), f);
  }
  const done = new Map(applied.map((a) => [key(a.version), a]));
  const out: StatusEntry[] = files.map((f) => {
    const a = done.get(key(f.version));
    return {
      version: f.version,
      name: f.name,
      state: !a ? "pending" : a.checksum === f.checksum ? "applied" : "modified",
    };
  });
  for (const a of applied)
    if (!byVersion.has(key(a.version))) out.push({ version: a.version, name: null, state: "missing" });
  return out.sort((a, b) => compare(a.version, b.version));
}

export function planUp(
  files: MigrationFile[],
  applied: AppliedMigration[],
  options: { target?: string; allowOutOfOrder?: boolean } = {},
): string[] {
  const status = getStatus(files, applied);
  const { target, allowOutOfOrder = false } = options;
  if (target !== undefined && !files.some((f) => compare(f.version, target) === 0))
    throw new MigrationError("UNKNOWN_TARGET");
  if (status.some((s) => s.state === "modified")) throw new MigrationError("CHECKSUM_MISMATCH");
  if (status.some((s) => s.state === "missing")) throw new MigrationError("MISSING_MIGRATION");
  const plan = status
    .filter((s) => s.state === "pending" && (target === undefined || compare(s.version, target) <= 0))
    .map((s) => s.version);
  if (!allowOutOfOrder && plan.some((v) => applied.some((a) => compare(v, a.version) < 0)))
    throw new MigrationError("OUT_OF_ORDER");
  return plan;
}

export function planDown(
  files: ReversibleFile[],
  applied: AppliedMigration[],
  options: { steps?: number; target?: string } = {},
): string[] {
  getStatus(files, applied);
  const { steps, target } = options;
  if (steps !== undefined && target !== undefined) throw new MigrationError("INVALID_OPTIONS");
  if (steps !== undefined && (!Number.isInteger(steps) || steps < 1))
    throw new MigrationError("INVALID_OPTIONS");
  const newest = applied.map((a) => a.version).sort((a, b) => compare(b, a));
  let selected: string[];
  if (target !== undefined) {
    if (compare(target, "0") !== 0 && !newest.some((v) => compare(v, target) === 0))
      throw new MigrationError("UNKNOWN_TARGET");
    selected = newest.filter((v) => compare(v, target) > 0);
  } else selected = newest.slice(0, steps ?? 1);
  return selected.map((v) => {
    const f = files.find((x) => compare(x.version, v) === 0);
    if (!f) throw new MigrationError("MISSING_MIGRATION");
    if (f.down === null || f.down.trim() === "") throw new MigrationError("IRREVERSIBLE");
    return f.version;
  });
}
