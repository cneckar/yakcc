export type Preferences = { code?: number; example?: string; delay?: number; dynamic?: boolean };
export type Schema = Record<string, any>;
export type Exchange = {
  request: { method: string; url: string; headers: Record<string, string>; body?: unknown };
  response: { status: number; headers: Record<string, string>; body?: unknown };
};
export type Rules = { headers?: string[]; queryParams?: string[]; bodyKeys?: string[] };

const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export function parsePrefer(header: string | undefined): Preferences {
  const out: Preferences = {};
  for (const item of (header ?? "").split(",")) {
    const eq = item.indexOf("=");
    const key = (eq < 0 ? item : item.slice(0, eq)).trim().toLowerCase();
    let v = eq < 0 ? undefined : item.slice(eq + 1).trim();
    if (v !== undefined && v.length >= 2 && v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
    if (key === "code" && out.code === undefined && v && /^\d{3}$/.test(v) && +v >= 100 && +v <= 599) out.code = +v;
    if (key === "example" && out.example === undefined && v) out.example = v;
    if (key === "delay" && out.delay === undefined && v && /^\d+$/.test(v)) out.delay = +v;
    if (key === "dynamic" && out.dynamic === undefined && (v === undefined || v === "true" || v === "false"))
      out.dynamic = v !== "false";
  }
  return out;
}

export function negotiate(accept: string | undefined, available: string[]): string | null {
  if (available.length === 0) return null;
  if (!accept || !accept.trim()) return available[0];
  const ranges: { type: string; sub: string; q: number; spec: number }[] = [];
  for (const entry of accept.split(",")) {
    const [range, ...params] = entry.split(";").map((s) => s.trim());
    const parts = range.toLowerCase().split("/").map((s) => s.trim());
    if (parts.length !== 2) continue;
    const [type, sub] = parts;
    if (!type || !sub || (type === "*" && sub !== "*")) continue;
    let q = 1;
    const qp = params.map((p) => p.split("=").map((s) => s.trim())).find((p) => p[0].toLowerCase() === "q");
    if (qp) {
      const raw = qp[1] ?? "";
      if (!/^[01](\.\d{0,3})?$/.test(raw) || +raw > 1) continue;
      q = +raw;
    }
    ranges.push({ type, sub, q, spec: type === "*" ? 0 : sub === "*" ? 1 : 2 });
  }
  let best: { name: string; q: number; spec: number } | undefined;
  for (const name of available) {
    const [t, s] = name.toLowerCase().split("/");
    let m: (typeof ranges)[number] | undefined;
    for (const r of ranges) {
      if ((r.type === "*" || r.type === t) && (r.sub === "*" || r.sub === s) && (!m || r.spec > m.spec)) m = r;
    }
    if (!m || m.q === 0) continue;
    if (!best || m.q > best.q || (m.q === best.q && m.spec > best.spec)) best = { name, q: m.q, spec: m.spec };
  }
  return best?.name ?? null;
}

export function exampleFromSchema(schema: Schema): unknown {
  const defs: Record<string, Schema> = schema.definitions ?? {};
  const build = (s: Schema, seen: string[]): unknown => {
    if (typeof s.$ref === "string") {
      const name = s.$ref.replace("#/definitions/", "");
      if (!own(defs, name)) throw new Error(`unknown ref ${s.$ref}`);
      return seen.includes(name) ? null : build(defs[name], [...seen, name]);
    }
    for (const k of ["example", "default", "const"]) if (own(s, k)) return structuredClone(s[k]);
    if (s.enum?.length) return structuredClone(s.enum[0]);
    if (s.oneOf?.length) return build(s.oneOf[0], seen);
    if (s.anyOf?.length) return build(s.anyOf[0], seen);
    const type = s.type ?? (s.properties ? "object" : s.items ? "array" : "null");
    switch (type) {
      case "string": {
        const fixed: Record<string, string> = {
          "date-time": "2000-01-01T00:00:00Z",
          date: "2000-01-01",
          uuid: "00000000-0000-0000-0000-000000000000",
          email: "user@example.com",
        };
        if (s.format && own(fixed, s.format)) return fixed[s.format];
        let v = "string";
        if (v.length < (s.minLength ?? 0)) v = v.repeat(Math.ceil(s.minLength / v.length)).slice(0, s.minLength);
        return s.maxLength === undefined ? v : v.slice(0, s.maxLength);
      }
      case "integer":
      case "number":
        return s.minimum ?? (s.maximum !== undefined && s.maximum < 0 ? s.maximum : 0);
      case "boolean":
        return true;
      case "array": {
        if (!s.items) return [];
        const n = Math.min(Math.max(s.minItems ?? 1, 1), s.maxItems ?? Infinity);
        return Array.from({ length: n }, () => build(s.items, seen));
      }
      case "object":
        return Object.fromEntries(Object.entries<Schema>(s.properties ?? {}).map(([k, v]) => [k, build(v, seen)]));
      default:
        return null;
    }
  };
  return build(schema, []);
}

export function renderTemplate(template: unknown, context: Record<string, unknown>): unknown {
  const source = String.raw`\{\{\s*([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)\s*\}\}`;
  const lookup = (path: string): unknown => {
    let cur: unknown = context;
    for (const seg of path.split(".")) {
      if (Array.isArray(cur) && /^\d+$/.test(seg)) cur = cur[Number(seg)];
      else if (isObj(cur) && own(cur, seg)) cur = cur[seg];
      else return undefined;
    }
    return cur;
  };
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    if (typeof v !== "string") return v;
    const whole = v.match(new RegExp(`^${source}$`));
    if (whole) {
      const r = lookup(whole[1]);
      return r === undefined ? null : structuredClone(r);
    }
    return v.replace(new RegExp(source, "g"), (_, p) => {
      const r = lookup(p);
      if (r === undefined) return "";
      return typeof r === "string" ? r : JSON.stringify(r);
    });
  };
  return walk(template);
}

export function pickFromSequence<T>(
  steps: { response: T; times?: number }[],
  callIndex: number,
  mode: "stick" | "cycle" | "exhaust",
): T | null {
  if (!Number.isInteger(callIndex) || callIndex < 0) throw new RangeError("callIndex");
  let total = 0;
  for (const s of steps) {
    const t = s.times === undefined ? 1 : s.times;
    if (!Number.isInteger(t) || t < 1) throw new RangeError("times");
    total += t;
  }
  if (!steps.length) return null;
  let i = callIndex;
  if (i >= total) {
    if (mode === "exhaust") return null;
    if (mode === "stick") return steps[steps.length - 1].response;
    i %= total;
  }
  for (const s of steps) {
    i -= s.times ?? 1;
    if (i < 0) return s.response;
  }
  return null;
}

export function redactExchange(exchange: Exchange, rules: Rules): Exchange {
  const R = "[REDACTED]";
  const headerNames = new Set((rules.headers ?? []).map((s) => s.toLowerCase()));
  const keys = new Set((rules.bodyKeys ?? []).map((s) => s.toLowerCase()));
  const params = new Set(rules.queryParams ?? []);
  const scrub = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(scrub);
    if (isObj(v))
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, keys.has(k.toLowerCase()) ? R : scrub(x)]));
    return v;
  };
  const headers = (h: Record<string, string>) =>
    Object.fromEntries(Object.entries(h).map(([k, v]) => [k, headerNames.has(k.toLowerCase()) ? R : v]));
  const out = structuredClone(exchange);
  for (const side of [out.request, out.response]) {
    side.headers = headers(side.headers);
    if (own(side, "body")) side.body = scrub(side.body);
  }
  out.request.url = out.request.url.replace(/^([^?#]*\?)([^#]*)/, (_, head: string, query: string) =>
    head +
    query
      .split("&")
      .map((p) => {
        const eq = p.indexOf("=");
        return eq >= 0 && params.has(p.slice(0, eq)) ? `${p.slice(0, eq)}=${R}` : p;
      })
      .join("&"),
  );
  return out;
}
