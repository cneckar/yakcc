export type Mode = "only" | "skip" | "todo";
export type Status = "passed" | "failed" | "skipped" | "todo";
export interface TestResult { name: string; status: Status; attempts: number; durationMs: number; error?: string }
export interface FileResult { file: string; results: TestResult[] }
export type Context = Record<string, unknown>;
export type Hook = (ctx: Context) => void | Promise<void>;
export interface Suite {
  beforeAll?: () => void | Promise<void>;
  afterAll?: () => void | Promise<void>;
  beforeEach?: Hook;
  afterEach?: Hook;
  tests: { name: string; fn: Hook; mode?: Mode }[];
}

function segmentRegex(segment: string): string {
  return [...segment.replace(/\*+/g, "*")]
    .map((c) => (c === "*" ? "[^/]*" : c === "?" ? "[^/]" : c.replace(/[.*+?^${}()|[\]\\]/, "\\$&")))
    .join("");
}

// Each path segment is matched with a leading "/", so "**" can stand for zero segments.
function toRegex(pattern: string): RegExp {
  const body = pattern.split("/").map((s) => (s === "**" ? "(?:/[^/]*)*" : "/" + segmentRegex(s)));
  return new RegExp(`^${body.join("")}$`);
}

export function discoverFiles(paths: string[], include: string[], exclude: string[]): string[] {
  const inc = include.map(toRegex);
  const exc = exclude.map(toRegex);
  return [...new Set(paths)]
    .filter((p) => inc.some((r) => r.test("/" + p)) && !exc.some((r) => r.test("/" + p)))
    .sort();
}

export function shardFiles(files: string[], index: number, total: number): string[] {
  if (!Number.isInteger(total) || total < 1) throw new RangeError("bad total");
  if (!Number.isInteger(index) || index < 1 || index > total) throw new RangeError("bad index");
  return [...files].sort().filter((_, i) => i % total === index - 1);
}

export function selectTests(tests: { name: string; mode?: Mode }[], grep?: string): { name: string; action: "run" | "skip" | "todo" }[] {
  const kept = grep ? tests.filter((t) => t.name.includes(grep)) : tests;
  const only = kept.some((t) => t.mode === "only");
  return kept.map((t) => ({
    name: t.name,
    action: t.mode === "todo" ? "todo" : t.mode === "skip" || (only && t.mode !== "only") ? "skip" : "run",
  }));
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function attempt(f: () => unknown, prefix: string): Promise<string | undefined> {
  try {
    await f();
    return undefined;
  } catch (e) {
    return prefix + message(e);
  }
}

export async function runTests(suite: Suite, options: { now: () => number; retries?: number }): Promise<TestResult[]> {
  const { now, retries = 0 } = options;
  const actions = selectTests(suite.tests);
  const any = actions.some((a) => a.action === "run");
  const setup = any ? await attempt(() => suite.beforeAll?.(), "beforeAll: ") : undefined;
  const results: TestResult[] = [];
  for (const [i, test] of suite.tests.entries()) {
    const { name } = test;
    const action = actions[i]!.action;
    if (action !== "run") {
      results.push({ name, status: action === "skip" ? "skipped" : "todo", attempts: 0, durationMs: 0 });
      continue;
    }
    if (setup !== undefined) {
      results.push({ name, status: "failed", attempts: 0, durationMs: 0, error: setup });
      continue;
    }
    const start = now();
    let attempts = 0;
    let error: string | undefined;
    do {
      attempts++;
      const ctx: Context = {};
      error = await attempt(() => suite.beforeEach?.(ctx), "beforeEach: ");
      if (error === undefined) error = await attempt(() => test.fn(ctx), "");
      const after = await attempt(() => suite.afterEach?.(ctx), "afterEach: ");
      error ??= after;
    } while (error !== undefined && attempts <= retries);
    const durationMs = now() - start;
    results.push(error === undefined
      ? { name, status: "passed", attempts, durationMs }
      : { name, status: "failed", attempts, durationMs, error });
  }
  if (any) {
    const error = await attempt(() => suite.afterAll?.(), "afterAll: ");
    if (error !== undefined) results.push({ name: "afterAll", status: "failed", attempts: 0, durationMs: 0, error });
  }
  return results;
}

const isFailed = (f: FileResult) => f.results.some((r) => r.status === "failed");

export function summarize(files: FileResult[]) {
  const all = files.flatMap((f) => f.results);
  const count = (s: Status) => all.filter((r) => r.status === s).length;
  const failed = files.filter(isFailed).length;
  const tests = { total: all.length, passed: count("passed"), failed: count("failed"), skipped: count("skipped"), todo: count("todo") };
  return {
    files: { total: files.length, passed: files.length - failed, failed },
    tests,
    flaky: all.filter((r) => r.status === "passed" && r.attempts > 1).length,
    durationMs: all.reduce((n, r) => n + r.durationMs, 0),
    exitCode: (tests.failed > 0 || tests.total === 0 ? 1 : 0) as 0 | 1,
  };
}

export function diffLines(expected: string, actual: string): string[] {
  const a = expected === "" ? [] : expected.split("\n");
  const b = actual === "" ? [] : actual.split("\n");
  const t = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      t[i]![j] = a[i] === b[j] ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!);
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push("  " + a[i]);
      i++;
      j++;
    } else if (i < a.length && (j >= b.length || t[i + 1]![j]! >= t[i]![j + 1]!)) out.push("- " + a[i++]);
    else out.push("+ " + b[j++]);
  }
  return out;
}

export function formatReport(files: FileResult[]): string {
  const lines: string[] = [];
  for (const f of files) {
    lines.push(`${isFailed(f) ? "FAIL" : "PASS"} ${f.file}`);
    for (const r of f.results.filter((r) => r.status === "failed")) {
      lines.push(`  ✗ ${r.name}`);
      if (r.error) lines.push(...r.error.split("\n").map((l) => "    " + l));
    }
  }
  if (files.length) lines.push("");
  const s = summarize(files);
  const counts = (o: Record<string, number>, keys: string[]) =>
    [...keys.filter((k) => o[k]).map((k) => `${o[k]} ${k}`), `${o.total} total`].join(", ");
  lines.push(`Tests: ${counts(s.tests, ["failed", "skipped", "todo", "passed"])}`);
  lines.push(`Files: ${counts(s.files, ["failed", "passed"])}`);
  lines.push(`Time: ${s.durationMs < 1000 ? `${s.durationMs}ms` : `${(s.durationMs / 1000).toFixed(2)}s`}`);
  return lines.join("\n");
}
