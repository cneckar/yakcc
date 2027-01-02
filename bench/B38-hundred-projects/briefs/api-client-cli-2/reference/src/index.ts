type Scalar = string | number | boolean;

export function buildUrl(
  base: string,
  path: string,
  pathParams: Record<string, string | number>,
  query: Record<string, Scalar | Scalar[] | null | undefined>,
): string {
  const filled = path.replace(/^\/+/, "").replace(/\{([^{}]*)\}/g, (_m, name: string) => {
    const value = Object.hasOwn(pathParams, name) ? pathParams[name] : undefined;
    if (value === undefined || value === "") throw new Error(`Missing path parameter: ${name}`);
    return encodeURIComponent(value);
  });
  let url = base.replace(/\/+$/, "") + (filled ? `/${filled}` : "");
  const parts: string[] = [];
  for (const [key, value] of Object.entries(query)) {
    if (value === null || value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value]) {
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(v)}`);
    }
  }
  if (parts.length) url += `?${parts.join("&")}`;
  return url;
}

export function parseLinkHeader(header: string | null | undefined): Record<string, string> {
  const result = new Map<string, string>();
  const text = header ?? "";
  const entry = /[\s,]*(?:<([^>]*)>((?:\s*;(?:"[^"]*"|[^",;])*)*)|[^,]+)/y;
  let m: RegExpExecArray | null;
  while ((m = entry.exec(text))) {
    const url = m[1];
    if (url === undefined) continue;
    for (const p of m[2].matchAll(/;\s*([^=;\s]+)\s*(?:=\s*(?:"([^"]*)"|([^;]*)))?/g)) {
      if (p[1].toLowerCase() !== "rel") continue;
      for (const rel of (p[2] ?? p[3] ?? "").toLowerCase().split(/\s+/)) {
        if (rel && !result.has(rel)) result.set(rel, url);
      }
    }
  }
  return Object.fromEntries(result);
}

export function retryDelay(request: {
  method: string;
  status: number;
  attempt: number;
  headers: Record<string, string>;
  nowMs: number;
}): number | null {
  const { method, status, attempt, headers, nowMs } = request;
  if (attempt >= 4) return null;
  const safe = ["GET", "HEAD", "PUT", "DELETE", "OPTIONS"].includes(method.toUpperCase());
  if (!(status === 429 || (safe && [502, 503, 504].includes(status)))) return null;
  const raw = Object.entries(headers).find(([k]) => k.toLowerCase() === "retry-after")?.[1].trim();
  let delay: number | undefined;
  if (raw !== undefined) {
    if (/^\d+$/.test(raw)) delay = Number(raw) * 1000;
    else if (/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(raw)) {
      const at = Date.parse(raw);
      if (!Number.isNaN(at)) delay = Math.max(0, at - nowMs);
    }
  }
  if (delay === undefined) return 500 * 2 ** (attempt - 1);
  return delay > 60000 ? null : delay;
}

export function authState(
  credentials: { accessToken?: string; expiresAt?: number; refreshToken?: string } | null,
  envToken: string | undefined,
  nowMs: number,
) {
  const env = envToken?.trim();
  if (env) return { action: "use", token: env, source: "env" };
  const { accessToken, expiresAt, refreshToken } = credentials ?? {};
  if (accessToken && (expiresAt === undefined || expiresAt * 1000 - nowMs > 60000)) {
    return { action: "use", token: accessToken, source: "stored" };
  }
  if (refreshToken) return { action: "refresh", refreshToken };
  return { action: "login" };
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

function detailOf(body: string): string {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    const line = body.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
    return line.startsWith("<") ? "" : line;
  }
  if (!isObject(data)) return "";
  const nested = isObject(data.error) ? data.error.message : undefined;
  for (const candidate of [nested, data.error, data.message, data.detail]) {
    if (text(candidate)) return text(candidate);
  }
  if (!Array.isArray(data.errors)) return "";
  return data.errors.map((e) => text(isObject(e) ? e.message : e)).filter(Boolean).join("; ");
}

export function describeError(status: number, body: string): { message: string; exitCode: number } {
  let detail = detailOf(body);
  if (detail.length > 200) detail = `${detail.slice(0, 199)}…`;
  let exitCode = 1;
  if (status === 401 || status === 403) exitCode = 3;
  else if (status === 404) exitCode = 4;
  else if (status === 429) exitCode = 5;
  else if (status >= 400 && status < 500) exitCode = 2;
  else if (status >= 500 && status < 600) exitCode = 6;
  let message = `HTTP ${status}` + (detail ? `: ${detail}` : "");
  if (status === 401) message += " (run `login` to authenticate)";
  return { message, exitCode };
}

export function selectFields(records: Array<Record<string, unknown>>, fields: string) {
  const columns = [...new Set(fields.split(",").map((f) => f.trim()).filter(Boolean))];
  if (!columns.length) throw new Error("No fields given");
  const paths = columns.map((c) => c.split("."));
  if (paths.some((p) => p.includes(""))) throw new Error("Invalid field path");
  const found = new Set<number>();
  const rows = records.map((record) =>
    paths.map((path, i) => {
      let current: unknown = record;
      for (const segment of path) {
        if (typeof current !== "object" || current === null) return null;
        if (Array.isArray(current) && !/^\d+$/.test(segment)) return null;
        const key = Array.isArray(current) ? String(Number(segment)) : segment;
        if (!Object.hasOwn(current, key)) return null;
        current = (current as Record<string, unknown>)[key];
      }
      found.add(i);
      return current;
    }),
  );
  if (records.length) {
    const missing = columns.find((_c, i) => !found.has(i));
    if (missing !== undefined) throw new Error(`Unknown field: ${missing}`);
  }
  return { columns, rows };
}
