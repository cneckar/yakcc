export interface LogRecord {
  timestamp: number; ip: string; method: string; path: string; query: string;
  status: number; bytes: number; durationMs: number;
}
export interface ParseResult { records: LogRecord[]; errors: { line: number; text: string }[]; }
export interface Filter { from?: number; to?: number; method?: string; statusClass?: number; pathPrefix?: string; }
export interface Bucket { start: number; count: number; errorCount: number; bytes: number; p95Ms: number | null; }
export interface EndpointStat { endpoint: string; count: number; errorRate: number; avgMs: number; }

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

function parseTime(s: string): number | null {
  const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(\.\d{3})?Z$/.exec(s);
  if (!m) return null;
  const t = Date.parse(s);
  if (!(t >= 0)) return null;
  return new Date(t).toISOString() === m[1] + (m[2] ?? ".000") + "Z" ? t : null;
}

export function parseLine(line: string): LogRecord | null {
  const f = line.trim().split(/[ \t]+/);
  if (f.length !== 7) return null;
  const [ts, ip, method, target, status, bytes, duration] = f;
  const timestamp = parseTime(ts);
  const octets = ip.split(".");
  if (timestamp === null || octets.length !== 4 || !octets.every(o => /^\d{1,3}$/.test(o) && +o <= 255)) return null;
  if (!METHODS.includes(method) || !target.startsWith("/")) return null;
  if (!/^[1-5]\d\d$/.test(status) || !/^(\d+|-)$/.test(bytes) || !/^\d+(\.\d+)?$/.test(duration)) return null;
  const q = target.indexOf("?");
  return {
    timestamp, ip, method,
    path: q < 0 ? target : target.slice(0, q),
    query: q < 0 ? "" : target.slice(q + 1),
    status: +status, bytes: bytes === "-" ? 0 : +bytes, durationMs: +duration,
  };
}

export function parseLog(text: string): ParseResult {
  const out: ParseResult = { records: [], errors: [] };
  text.split("\n").forEach((raw, i) => {
    const line = raw.replace(/\r$/, "");
    const t = line.trim();
    if (t === "" || t.startsWith("#")) return;
    const r = parseLine(line);
    if (r) out.records.push(r);
    else out.errors.push({ line: i + 1, text: line });
  });
  return out;
}

export function normalizePath(path: string): string {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  return "/" + path.split(/[?#]/)[0].split("/").filter(Boolean)
    .map(s => /^\d+$/.test(s) ? ":id" : uuid.test(s) ? ":uuid" : s).join("/");
}

export function filterRecords(records: LogRecord[], f: Filter): LogRecord[] {
  const prefix = f.pathPrefix?.replace(/\/+$/, "");
  return records.filter(r =>
    (f.from === undefined || r.timestamp >= f.from) &&
    (f.to === undefined || r.timestamp < f.to) &&
    (f.method === undefined || r.method.toUpperCase() === f.method.toUpperCase()) &&
    (f.statusClass === undefined || Math.floor(r.status / 100) === f.statusClass) &&
    (prefix === undefined || r.path === prefix || r.path.startsWith(prefix + "/")));
}

export function percentile(values: number[], p: number): number | null {
  if (!(p >= 0 && p <= 100)) throw new RangeError("p out of range");
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.max(1, Math.ceil((p * s.length) / 100)) - 1];
}

function groupBy<K>(records: LogRecord[], key: (r: LogRecord) => K): Map<K, LogRecord[]> {
  const groups = new Map<K, LogRecord[]>();
  for (const r of records) {
    const k = key(r);
    const g = groups.get(k);
    if (g) g.push(r); else groups.set(k, [r]);
  }
  return groups;
}

const errors = (g: LogRecord[]) => g.filter(r => r.status >= 500).length;

export function rollupByTime(records: LogRecord[], bucketMs: number): Bucket[] {
  if (!Number.isInteger(bucketMs) || bucketMs <= 0) throw new RangeError("bad bucket");
  const groups = groupBy(records, r => Math.floor(r.timestamp / bucketMs));
  const keys = [...groups.keys()].sort((a, b) => a - b);
  const out: Bucket[] = [];
  if (keys.length === 0) return out;
  for (let i = keys[0]; i <= keys[keys.length - 1]; i++) {
    const g = groups.get(i) ?? [];
    out.push({
      start: i * bucketMs,
      count: g.length,
      errorCount: errors(g),
      bytes: g.reduce((a, r) => a + r.bytes, 0),
      p95Ms: percentile(g.map(r => r.durationMs), 95),
    });
  }
  return out;
}

export function topEndpoints(records: LogRecord[], limit: number): EndpointStat[] {
  if (!Number.isInteger(limit) || limit < 0) throw new RangeError("bad limit");
  const round = (x: number, k: number) => Math.round(x * k) / k;
  return [...groupBy(records, r => `${r.method} ${normalizePath(r.path)}`)]
    .map(([endpoint, g]) => ({
      endpoint,
      count: g.length,
      errorRate: round(errors(g) / g.length, 10000),
      avgMs: round(g.reduce((a, r) => a + r.durationMs, 0) / g.length, 100),
    }))
    .sort((a, b) => b.count - a.count || (a.endpoint < b.endpoint ? -1 : 1))
    .slice(0, limit);
}
