type Obj = Record<string, any>;

const decode = (s: string): string => {
  try { return decodeURIComponent(s); } catch { return s; }
};
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const segments = (s: string) => s.split("/").filter((x) => x !== "");

export function parseRequestUrl(url: string) {
  const s = url.split("#")[0];
  const i = s.indexOf("?");
  const path = i < 0 ? s : s.slice(0, i);
  const clean = (t: string) => decode(t.replace(/\+/g, " "));
  const map = new Map<string, string[]>();
  for (const piece of (i < 0 ? "" : s.slice(i + 1)).split("&")) {
    if (!piece) continue;
    const j = piece.indexOf("=");
    const key = clean(j < 0 ? piece : piece.slice(0, j));
    const value = j < 0 ? "" : clean(piece.slice(j + 1));
    map.set(key, [...(map.get(key) ?? []), value]);
  }
  return { path, query: Object.fromEntries(map) };
}

export function matchPath(pattern: string, path: string): Record<string, string> | null {
  const p = segments(pattern);
  const s = segments(path).map(decode);
  const out: [string, string][] = [];
  for (let i = 0; i < p.length; i++) {
    if (p[i] === "*") {
      out.push(["*", s.slice(i).join("/")]);
      return Object.fromEntries(out);
    }
    if (i >= s.length) return null;
    if (p[i].startsWith(":")) out.push([p[i].slice(1), s[i]]);
    else if (p[i] !== s[i]) return null;
  }
  return p.length === s.length ? Object.fromEntries(out) : null;
}

// Per segment: wildcard 0, param 1, literal 2, then 3 for the end of the pattern.
const rank = (pattern: string) =>
  [...segments(pattern).map((x) => (x === "*" ? 0 : x.startsWith(":") ? 1 : 2)), 3];

export function findRoute<R extends { method: string; path: string }>(routes: R[], method: string, path: string) {
  const m = method.toUpperCase();
  const hits = routes.flatMap((route) => {
    const params = matchPath(route.path, path);
    return params ? [{ route, params }] : [];
  });
  if (!hits.length) return { status: "not_found" as const };
  const usable = hits.filter((h) => h.route.method === "*" || h.route.method.toUpperCase() === m);
  if (!usable.length) {
    const allow = [...new Set(hits.map((h) => h.route.method.toUpperCase()))].sort();
    return { status: "method_not_allowed" as const, allow };
  }
  usable.sort((a, b) => {
    const x = rank(a.route.path);
    const y = rank(b.route.path);
    for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return y[i] - x[i];
    return Number(a.route.method === "*") - Number(b.route.method === "*");
  });
  return { status: "matched" as const, ...usable[0] };
}

function partial(expected: unknown, actual: unknown): boolean {
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length && expected.every((e, i) => partial(e, actual[i]));
  }
  if (isObj(expected)) {
    return isObj(actual) && Object.keys(expected).every((k) => own(actual, k) && partial(expected[k], actual[k]));
  }
  return expected === actual;
}

export function matchesRequest(
  conditions: { query?: Record<string, string>; headers?: Record<string, string>; body?: unknown },
  request: { query: Record<string, string[]>; headers: Record<string, string>; body?: unknown },
): boolean {
  for (const [k, v] of Object.entries(conditions.query ?? {})) {
    if (!own(request.query, k) || !request.query[k].includes(v)) return false;
  }
  const headers = new Map(Object.entries(request.headers).map(([k, v]) => [k.toLowerCase(), v]));
  for (const [k, v] of Object.entries(conditions.headers ?? {})) {
    if (headers.get(k.toLowerCase()) !== v) return false;
  }
  return conditions.body === undefined || partial(conditions.body, request.body);
}

export function renderTemplate(
  template: unknown,
  context: { params: Record<string, string>; query: Record<string, string[]>; body?: unknown },
): unknown {
  const lookup = (expr: string): unknown => {
    const [root, ...rest] = expr.trim().split(".");
    if (root !== "params" && root !== "query" && root !== "body") return undefined;
    let value: any = context[root];
    for (let i = 0; i < rest.length; i++) {
      const k = rest[i];
      if (Array.isArray(value)) value = /^\d+$/.test(k) ? value[Number(k)] : undefined;
      else if (isObj(value) && own(value, k)) value = value[k];
      else return undefined;
      if (root === "query" && i === 0) value = value?.[0];
    }
    return value;
  };
  const walk = (t: unknown): unknown => {
    if (Array.isArray(t)) return t.map(walk);
    if (isObj(t)) return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, walk(v)]));
    if (typeof t !== "string") return t;
    const whole = /^\{\{([^{}]+)\}\}$/.exec(t);
    if (whole) return lookup(whole[1]) ?? null;
    return t.replace(/\{\{([^{}]+)\}\}/g, (_, e) => {
      const v = lookup(e);
      if (v === undefined) return "";
      return typeof v === "string" ? v : JSON.stringify(v);
    });
  };
  return walk(template);
}

const FORMATS: Record<string, string> = {
  "date-time": "1970-01-01T00:00:00Z",
  date: "1970-01-01",
  email: "user@example.com",
  uuid: "00000000-0000-0000-0000-000000000000",
};

export function exampleFromSchema(schema: Obj, schemas: Record<string, Obj> = {}): unknown {
  const walk = (s: Obj, seen: string[]): unknown => {
    if (own(s, "$ref")) {
      const match = /^#\/components\/schemas\/([^/]+)$/.exec(s.$ref);
      if (!match || !own(schemas, match[1])) throw new Error(`Bad $ref: ${s.$ref}`);
      return seen.includes(match[1]) ? null : walk(schemas[match[1]], [...seen, match[1]]);
    }
    if (own(s, "example")) return s.example;
    if (own(s, "default")) return s.default;
    if (s.enum?.length) return s.enum[0];
    if (s.oneOf?.length) return walk(s.oneOf[0], seen);
    if (s.anyOf?.length) return walk(s.anyOf[0], seen);
    let type = Array.isArray(s.type) ? s.type.find((t: string) => t !== "null") : s.type;
    if (s.type === undefined) type = s.properties ? "object" : s.items ? "array" : undefined;
    switch (type) {
      case "string":
        if (own(FORMATS, s.format ?? "")) return FORMATS[s.format];
        return "string".padEnd(s.minLength ?? 0, "x").slice(0, s.maxLength);
      case "integer":
      case "number":
        return s.minimum > 0 ? s.minimum : s.maximum < 0 ? s.maximum : 0;
      case "boolean":
        return true;
      case "array":
        if (!s.items) return [];
        return Array.from({ length: Math.min(s.minItems ?? 1, s.maxItems ?? Infinity) }, () => walk(s.items, seen));
      case "object":
        return Object.fromEntries(Object.entries<Obj>(s.properties ?? {}).map(([k, v]) => [k, walk(v, seen)]));
      default:
        return null;
    }
  };
  return walk(schema, []);
}

export function nextResponse<T extends { repeat?: number }>(
  responses: T[],
  callIndex: number,
  mode: "stick" | "cycle" = "stick",
): T {
  if (!responses.length || !Number.isInteger(callIndex) || callIndex < 0) throw new RangeError("invalid sequence call");
  const total = responses.reduce((n, r) => n + (r.repeat ?? 1), 0);
  let i = mode === "cycle" ? callIndex % total : callIndex;
  for (const r of responses) {
    i -= r.repeat ?? 1;
    if (i < 0) return r;
  }
  return responses[responses.length - 1];
}
