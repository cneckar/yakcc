export class UsageError extends Error { name = "UsageError"; }
export class ConfigError extends Error { name = "ConfigError"; }
export class PaginationError extends Error { name = "PaginationError"; }

type Spec = Record<string, { type: "string" | "number" | "boolean"; short?: string }>;
export type Column = { key: string; header: string; align?: "left" | "right"; maxWidth?: number };

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

export function parseArgs(argv: string[], spec: Spec) {
  const pos: string[] = [];
  const flags: Record<string, string | number | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === "--") { pos.push(...argv.slice(i + 1)); break; }
    if (t === "-" || !t.startsWith("-")) { pos.push(t); continue; }
    let name: string;
    let value: string | undefined;
    if (t.startsWith("--")) {
      const eq = t.indexOf("=");
      name = eq < 0 ? t.slice(2) : t.slice(2, eq);
      if (eq >= 0) value = t.slice(eq + 1);
    } else {
      if (t.length !== 2) throw new UsageError(`bad flag ${t}`);
      const found = Object.keys(spec).find((k) => spec[k].short === t[1]);
      if (!found) throw new UsageError(`unknown flag ${t}`);
      name = found;
    }
    if (!has(spec, name)) {
      const base = name.slice(3);
      if (name.startsWith("no-") && has(spec, base) && spec[base].type === "boolean" && value === undefined) {
        flags[base] = false;
        continue;
      }
      throw new UsageError(`unknown flag ${t}`);
    }
    const type = spec[name].type;
    if (type === "boolean") {
      if (value !== undefined && value !== "true" && value !== "false") throw new UsageError(`bad value for ${name}`);
      flags[name] = value !== "false";
      continue;
    }
    if (value === undefined) {
      value = argv[++i];
      if (value === undefined || value === "--") throw new UsageError(`missing value for ${name}`);
    }
    if (type === "number") {
      if (!/^-?\d+(\.\d+)?$/.test(value)) throw new UsageError(`bad number for ${name}`);
      flags[name] = Number(value);
    } else flags[name] = value;
  }
  return { command: pos.length ? pos[0] : null, args: pos.slice(1), flags };
}

export function resolveConfig(
  flags: { baseUrl?: string; output?: string; pageSize?: number },
  env: Record<string, string | undefined>,
  fileText: string | null,
) {
  let file: Record<string, unknown> = {};
  if (fileText !== null) {
    let parsed: unknown;
    try { parsed = JSON.parse(fileText); } catch { throw new ConfigError("config file is not JSON"); }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new ConfigError("config file is not an object");
    }
    file = parsed as Record<string, unknown>;
  }
  const pick = (key: "baseUrl" | "output" | "pageSize", envName: string, def: unknown) => {
    if (flags[key] !== undefined) return { v: flags[key] as unknown, fromEnv: false };
    if (env[envName]) return { v: env[envName] as unknown, fromEnv: true };
    return { v: file[key] ?? def, fromEnv: false };
  };
  const url = pick("baseUrl", "API_BASE_URL", "https://api.example.com").v;
  if (typeof url !== "string" || !/^https?:\/\/.*[^/]/.test(url)) throw new ConfigError("invalid baseUrl");
  const output = pick("output", "API_OUTPUT", "table").v;
  if (output !== "table" && output !== "json") throw new ConfigError("invalid output");
  const size = pick("pageSize", "API_PAGE_SIZE", 30);
  const n = size.fromEnv ? (/^\d+$/.test(size.v as string) ? Number(size.v) : NaN) : size.v;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 100) throw new ConfigError("invalid pageSize");
  return { baseUrl: url.replace(/\/+$/, ""), output: output as "table" | "json", pageSize: n };
}

export function buildUrl(
  baseUrl: string,
  path: string,
  query: Record<string, string | number | boolean | string[] | null | undefined> = {},
): string {
  const p = path.replace(/^\/+/, "");
  const url = baseUrl.replace(/\/+$/, "") + (p ? "/" + p : "");
  const pairs: string[] = [];
  for (const key of Object.keys(query).sort()) {
    const v = query[key];
    if (v === null || v === undefined) continue;
    for (const item of Array.isArray(v) ? v : [v]) {
      pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(item)}`);
    }
  }
  return pairs.length ? `${url}?${pairs.join("&")}` : url;
}

type Page<T> = { items: T[]; nextCursor?: string | null };

export async function collectPages<T>(
  fetchPage: (cursor: string | null) => Promise<Page<T>>,
  options: { limit?: number; maxPages?: number } = {},
) {
  const { limit, maxPages = 100 } = options;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) throw new RangeError("limit");
  if (!Number.isInteger(maxPages) || maxPages < 1) throw new RangeError("maxPages");
  const items: T[] = [];
  let pages = 0;
  let cursor: string | null = null;
  const used = new Set<string>();
  if (limit === 0) return { items, pages, truncated: false };
  for (;;) {
    const page: Page<T> = await fetchPage(cursor);
    pages++;
    items.push(...page.items);
    const next: string | null = page.nextCursor || null;
    if (limit !== undefined && items.length >= limit) {
      const truncated = items.length > limit || next !== null;
      return { items: items.slice(0, limit), pages, truncated };
    }
    if (next === null) return { items, pages, truncated: false };
    if (pages >= maxPages) return { items, pages, truncated: true };
    if (used.has(next)) throw new PaginationError("repeated cursor");
    used.add(next);
    cursor = next;
  }
}

function lookup(row: unknown, key: string): unknown {
  let v: unknown = row;
  for (const part of key.split(".")) {
    if (typeof v !== "object" || v === null || !has(v, part)) return undefined;
    v = (v as Record<string, unknown>)[part];
  }
  return v;
}

export function formatTable(rows: Record<string, unknown>[], columns: Column[]): string {
  if (!columns.length) return "";
  const cols = columns.map((c) => {
    const raw = rows.map((r) => {
      const v = lookup(r, c.key);
      if (v === null || v === undefined) return "";
      return typeof v === "object" ? JSON.stringify(v) : String(v);
    });
    const cells = [c.header, ...raw].map((s) => {
      const clean = s.replace(/[\r\n\t]+/g, " ");
      return c.maxWidth !== undefined && clean.length > c.maxWidth ? clean.slice(0, c.maxWidth - 1) + "…" : clean;
    });
    const width = Math.max(...cells.map((s) => s.length));
    return cells.map((s) => (c.align === "right" ? s.padStart(width) : s.padEnd(width)));
  });
  return cols[0].map((_, i) => cols.map((c) => c[i]).join("  ").replace(/ +$/, "")).join("\n");
}

export function renderOutput(rows: Record<string, unknown>[], columns: Column[], format: "table" | "json"): string {
  if (format === "table") return formatTable(rows, columns);
  const data = rows.map((r) => Object.fromEntries(columns.map((c) => [c.key, lookup(r, c.key) ?? null])));
  return JSON.stringify(data, null, 2);
}

export function authStatus(
  credentials: { accessToken: string; expiresAt?: number | null; refreshToken?: string | null } | null,
  nowMs: number,
) {
  if (!credentials || !credentials.accessToken) return { state: "logged-out", header: null, maskedToken: null };
  const { accessToken: t, expiresAt, refreshToken } = credentials;
  const valid = expiresAt === undefined || expiresAt === null || expiresAt * 1000 - nowMs > 60000;
  return {
    state: valid ? "valid" : refreshToken ? "refresh" : "expired",
    header: valid ? `Bearer ${t}` : null,
    maskedToken: t.length > 8 ? `${t.slice(0, 4)}****${t.slice(-4)}` : "****",
  };
}
