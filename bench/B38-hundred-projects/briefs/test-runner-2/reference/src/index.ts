export function affectedTests(changed: string[], imports: Record<string, string[]>, testFiles: string[]): string[] {
  const dirty = new Set(changed);
  const hit = (start: string) => {
    const seen = new Set<string>();
    const todo = [start];
    while (todo.length) {
      const f = todo.pop()!;
      if (dirty.has(f)) return true;
      if (seen.has(f)) continue;
      seen.add(f);
      if (Object.hasOwn(imports, f)) todo.push(...imports[f]);
    }
    return false;
  };
  return [...new Set(testFiles)].filter(hit).sort();
}

export function shardFiles(files: { path: string; durationMs?: number }[], shardCount: number): string[][] {
  if (!Number.isInteger(shardCount) || shardCount < 1) throw new RangeError("shardCount");
  if (new Set(files.map((f) => f.path)).size !== files.length) throw new Error("duplicate path");
  const known = files.flatMap((f) => (f.durationMs === undefined ? [] : [f.durationMs])).sort((a, b) => a - b);
  const n = known.length;
  const median = n ? (known[(n - 1) >> 1] + known[n >> 1]) / 2 : 1;
  const items = files.map((f) => ({ path: f.path, d: f.durationMs ?? median }));
  items.sort((a, b) => b.d - a.d || (a.path < b.path ? -1 : 1));
  const shards: string[][] = Array.from({ length: shardCount }, () => []);
  const totals: number[] = new Array(shardCount).fill(0);
  for (const it of items) {
    const i = totals.indexOf(Math.min(...totals));
    shards[i].push(it.path);
    totals[i] += it.d;
  }
  return shards;
}

type Outcome = "passed" | "failed" | "flaky" | "skipped";

export function resolveRun(
  records: { id: string; status: "pass" | "fail" | "skip" }[],
  options: { failOnFlaky?: boolean; allowEmpty?: boolean } = {},
) {
  const byId = new Map<string, string[]>();
  for (const r of records) {
    const list = byId.get(r.id) ?? [];
    if (r.status !== "skip") list.push(r.status);
    byId.set(r.id, list);
  }
  const counts = { passed: 0, failed: 0, flaky: 0, skipped: 0 };
  const tests = [...byId].map(([id, a]) => {
    const p = a.includes("pass");
    const f = a.includes("fail");
    const outcome: Outcome = p && f ? "flaky" : p ? "passed" : f ? "failed" : "skipped";
    counts[outcome]++;
    return { id, outcome, attempts: a.length };
  });
  const bad =
    counts.failed > 0 || (!!options.failOnFlaky && counts.flaky > 0) || (!records.length && !options.allowEmpty);
  return { tests, counts, exitCode: (bad ? 1 : 0) as 0 | 1 };
}

export function findFailureLocation(stack: string, root: string) {
  const base = root.replace(/\/$/, "") + "/";
  for (const raw of stack.split("\n")) {
    const t = raw.trim();
    if (!t.startsWith("at ")) continue;
    let loc = t.slice(3);
    if (loc.endsWith(")")) loc = loc.slice(loc.indexOf("(") + 1, -1);
    else loc = loc.replace(/^async /, "");
    const m = /^(.*):(\d+):(\d+)$/.exec(loc);
    if (!m) continue;
    const path = m[1].replace(/^file:\/\//, "");
    if (!path.startsWith(base) || path.includes("/node_modules/")) continue;
    return { file: path.slice(base.length), line: Number(m[2]), column: Number(m[3]) };
  }
  return null;
}

export function codeFrame(source: string, line: number, column: number, context: number): string {
  const lines = source.replace(/\n$/, "").split("\n").map((l) => l.replace(/\r$/, ""));
  if (!Number.isInteger(line) || line < 1 || line > lines.length) throw new RangeError("line");
  if (!Number.isInteger(column) || column < 1) throw new RangeError("column");
  if (!Number.isInteger(context) || context < 0) throw new RangeError("context");
  const first = Math.max(1, line - context);
  const last = Math.min(lines.length, line + context);
  const width = String(last).length;
  const out: string[] = [];
  for (let n = first; n <= last; n++) {
    const text = lines[n - 1];
    out.push(`${n === line ? "> " : "  "}${String(n).padStart(width)} |${text ? " " + text : ""}`);
    if (n === line) {
      let pad = "";
      for (let i = 0; i < column - 1; i++) pad += text[i] === "\t" ? "\t" : " ";
      out.push(`  ${" ".repeat(width)} | ${pad}^`);
    }
  }
  return out.join("\n");
}

export function diffLines(expected: string, actual: string, context: number): string[] {
  const a = expected === "" ? [] : expected.split("\n");
  const b = actual === "" ? [] : actual.split("\n");
  const common = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      common[i][j] = a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
  const all: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      all.push("  " + a[i]);
      i++;
      j++;
    } else if (i < a.length && (j >= b.length || common[i + 1][j] >= common[i][j + 1])) all.push("- " + a[i++]);
    else all.push("+ " + b[j++]);
  }
  const changes = all.flatMap((l, k) => (l.startsWith("  ") ? [] : [k]));
  if (!changes.length) return [];
  const out: string[] = [];
  let skipped = 0;
  const flush = () => {
    if (skipped) out.push(`@@ ${skipped} unchanged @@`);
    skipped = 0;
  };
  all.forEach((l, k) => {
    if (changes.some((c) => Math.abs(c - k) <= context)) {
      flush();
      out.push(l);
    } else skipped++;
  });
  flush();
  return out;
}
