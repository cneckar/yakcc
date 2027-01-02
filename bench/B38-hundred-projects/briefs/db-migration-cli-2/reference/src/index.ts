export function migrationFilename(name: string, at: Date, existing: string[]): string {
  if (Number.isNaN(at.getTime())) throw new Error("Invalid date");
  const slug = name
    .replace(/[A-Z]/g, (c) => c.toLowerCase())
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 50)
    .replace(/_$/, "");
  if (!slug) throw new Error("Empty name");
  let time = Math.floor(at.getTime() / 1000) * 1000;
  for (;;) {
    const stamp = new Date(time).toISOString().slice(0, 19).replace(/\D/g, "");
    if (!existing.some((f) => f.startsWith(stamp + "_"))) return `${stamp}_${slug}.sql`;
    time += 1000;
  }
}

export function parseMigration(source: string) {
  let up: string[] | null = null;
  let down: string[] | null = null;
  let current: string[] | null = null;
  let transaction = true;
  for (const line of source.replace(/\r\n/g, "\n").split("\n")) {
    const t = line.trim();
    if (t.startsWith("-- migrate:")) {
      const m = /^-- migrate:(?:(up)([ \t]+transaction:false)?|down)$/.exec(t);
      if (!m) throw new Error("Bad marker");
      if (m[1]) {
        if (up) throw new Error("Duplicate up");
        up = current = [];
        transaction = !m[2];
      } else {
        if (!up || down) throw new Error("Misplaced down");
        down = current = [];
      }
    } else if (current) current.push(line);
    else if (t && !t.startsWith("--")) throw new Error("Content before up");
  }
  if (!up) throw new Error("No up marker");
  const body = (lines: string[]) => {
    let a = 0;
    let b = lines.length;
    while (a < b && !lines[a]!.trim()) a++;
    while (b > a && !lines[b - 1]!.trim()) b--;
    return lines.slice(a, b).join("\n");
  };
  return { up: body(up), down: down ? body(down) : null, transaction };
}

export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let start = 0;
  let code = false;
  let i = 0;
  const skipTo = (end: string, from: number) => {
    const at = sql.indexOf(end, from);
    if (at < 0) throw new Error("Unterminated");
    return at + end.length;
  };
  const flush = (end: number) => {
    if (code) out.push(sql.slice(start, end).trim());
    code = false;
  };
  while (i < sql.length) {
    const c = sql[i]!;
    const two = sql.slice(i, i + 2);
    if (two === "--") {
      const n = sql.indexOf("\n", i);
      i = n < 0 ? sql.length : n + 1;
    } else if (two === "/*") {
      i = skipTo("*/", i + 2);
    } else if (c === ";") {
      flush(i);
      start = ++i;
    } else {
      if (!/\s/.test(c)) code = true;
      const tag =
        c === "$" && !/[A-Za-z0-9_$]/.test(sql[i - 1] ?? "")
          ? /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i))?.[0]
          : undefined;
      // A doubled quote reads as two adjacent quoted runs.
      if (c === "'" || c === '"') i = skipTo(c, i + 1);
      else if (tag) i = skipTo(tag, i + tag.length);
      else i++;
    }
  }
  flush(sql.length);
  return out;
}

export function substituteVariables(sql: string, vars: Record<string, string>): string {
  const missing = new Set<string>();
  const result = sql.replace(/\$\$\{|\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (all, name?: string) => {
    if (name === undefined) return "${";
    if (Object.hasOwn(vars, name)) return vars[name]!;
    missing.add(name);
    return all;
  });
  if (missing.size) throw new Error(`Missing variables: ${[...missing].join(", ")}`);
  return result;
}

export function replayHistory(events: { version: string; direction: "up" | "down"; ok: boolean }[]) {
  const applied: string[] = [];
  let dirty: string | null = null;
  for (const { version, direction, ok } of events) {
    const at = applied.indexOf(version);
    if (dirty !== null) {
      if (version !== dirty) throw new Error("Dirty");
    } else if ((direction === "up") === at >= 0) throw new Error("Invalid event");
    if (!ok) {
      dirty = version;
      continue;
    }
    dirty = null;
    if (direction === "up" && at < 0) applied.push(version);
    if (direction === "down" && at >= 0) applied.splice(at, 1);
  }
  return { applied, dirty: dirty as string | null };
}

export function planExecution(
  migrations: { statements: string[]; transaction: boolean }[],
  mode: "each" | "all" | "none",
): string[] {
  const out: string[] = [];
  let open = false;
  const close = () => {
    if (open) out.push("COMMIT");
    open = false;
  };
  for (const m of migrations) {
    if (!m.statements.length) continue;
    const wrap = mode !== "none" && m.transaction;
    if (!wrap || mode === "each") close();
    if (wrap && !open) {
      out.push("BEGIN");
      open = true;
    }
    out.push(...m.statements);
  }
  close();
  return out;
}
