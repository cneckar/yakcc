export type Entry = { line: number; head: string; continuation: string[] };
export type Session = { user: string; start: number; end: number; count: number };
export type Rollup = { key: string; count: number; sum: number; min: number; max: number };
export type LogEvent = { id: string; ts: number };

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function parseLogfmt(line: string): Record<string, string> {
  const pair = /[ \t]+|([^ \t="]+)(?:=(?:"((?:\\[\s\S]|[^"\\])*)"|([^ \t"]*)))?(?=[ \t]|$)/y;
  const out: [string, string][] = [];
  while (pair.lastIndex < line.length) {
    const m = pair.exec(line);
    if (!m) throw new SyntaxError("invalid logfmt");
    const [, key, quoted, bare] = m;
    if (key === undefined) continue;
    const value = quoted !== undefined
      ? quoted.replace(/\\([\s\S])/g, (all, c) => c === "n" ? "\n" : c === "t" ? "\t" : c === '"' || c === "\\" ? c : all)
      : bare ?? "true";
    out.push([key, value]);
  }
  return Object.fromEntries(out);
}

export function groupMultiline(lines: string[]): Entry[] {
  const out: Entry[] = [];
  let current: Entry | undefined;
  lines.forEach((raw, i) => {
    const text = raw.replace(/\r$/, "");
    if (/^[ \t]*$/.test(text)) current = undefined;
    else if (current && /^([ \t]|Caused by: )/.test(text)) current.continuation.push(text);
    else out.push((current = { line: i + 1, head: text, continuation: [] }));
  });
  return out;
}

function classify(s: string): string {
  if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s)) return "<uuid>";
  const ip = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(:\d+)?$/.exec(s);
  if (ip && ip.slice(1, 5).every((p) => Number(p) <= 255)) return "<ip>";
  if (/^0x[0-9a-fA-F]+$/.test(s)) return "<hex>";
  const num = /^-?\d+(\.\d+)?(ms|s|KB|MB|%)?$/.exec(s);
  return num ? "<num>" + (num[2] ?? "") : s;
}

export function fingerprint(message: string): string {
  return message.split(/[ \t]+/).filter(Boolean).map((token) => {
    const lead = /^[([{"']*/.exec(token)![0];
    let end = token.length;
    while (end > lead.length && `)]}"'.,;:!?`.includes(token[end - 1])) end--;
    const core = token.slice(lead.length, end);
    const at = core.indexOf("=") + 1;
    return lead + core.slice(0, at) + classify(core.slice(at)) + token.slice(end);
  }).join(" ");
}

function checkDuration(n: number): void {
  if (!Number.isFinite(n) || n < 0) throw new RangeError("duration must be finite and non-negative");
}

export function sessionize(events: { user: string; ts: number }[], gapMs: number): Session[] {
  checkDuration(gapMs);
  const open = new Map<string, Session>();
  const out: Session[] = [];
  for (const { user, ts } of [...events].sort((a, b) => a.ts - b.ts)) {
    const s = open.get(user);
    if (s && ts - s.end <= gapMs) {
      s.end = ts;
      s.count++;
    } else {
      const next = { user, start: ts, end: ts, count: 1 };
      open.set(user, next);
      out.push(next);
    }
  }
  return out.sort((a, b) => a.start - b.start || cmp(a.user, b.user));
}

export function mergeRollups(parts: Rollup[][]): Rollup[] {
  const byKey = new Map<string, Rollup>();
  for (const row of parts.flat()) {
    if (row.count === 0) continue;
    const acc = byKey.get(row.key);
    if (!acc) byKey.set(row.key, { ...row });
    else {
      acc.count += row.count;
      acc.sum += row.sum;
      acc.min = Math.min(acc.min, row.min);
      acc.max = Math.max(acc.max, row.max);
    }
  }
  return [...byKey.values()].sort((a, b) => cmp(a.key, b.key));
}

export function reorder(events: LogEvent[], allowedLateness: number): { batches: LogEvent[][]; late: LogEvent[] } {
  checkDuration(allowedLateness);
  const batches: LogEvent[][] = [];
  const late: LogEvent[] = [];
  let buffer: LogEvent[] = [];
  let maxTs = -Infinity;
  for (const e of events) {
    if (e.ts < maxTs - allowedLateness) {
      late.push(e);
      continue;
    }
    maxTs = Math.max(maxTs, e.ts);
    buffer.push(e);
    buffer.sort((a, b) => a.ts - b.ts);
    const ready = buffer.filter((x) => x.ts <= maxTs - allowedLateness);
    buffer = buffer.slice(ready.length);
    if (ready.length) batches.push(ready);
  }
  if (buffer.length) batches.push(buffer);
  return { batches, late };
}
