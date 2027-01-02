type Prim = string | number | boolean;
export type QueryParam = {
  name: string;
  value: Prim | Prim[] | Record<string, Prim | null | undefined> | null | undefined;
  style?: "form" | "spaceDelimited" | "pipeDelimited" | "deepObject";
  explode?: boolean;
};

const enc = (v: Prim) =>
  encodeURIComponent(String(v)).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());

export function serializeQuery(params: QueryParam[]): string {
  const out: string[] = [];
  for (const { name, value, style = "form", explode = style === "form" } of params) {
    if (value === undefined || value === null) continue;
    const n = enc(name);
    if (Array.isArray(value)) {
      if (!value.length) continue;
      if (style === "deepObject") throw new TypeError("deepObject needs an object");
      if (explode) for (const v of value) out.push(`${n}=${enc(v)}`);
      else {
        const sep = style === "form" ? "," : style === "spaceDelimited" ? "%20" : "|";
        out.push(`${n}=${value.map(enc).join(sep)}`);
      }
    } else if (typeof value === "object") {
      const entries = Object.entries(value).filter(e => e[1] !== undefined && e[1] !== null) as [string, Prim][];
      if (!entries.length) continue;
      if (style === "deepObject") for (const [k, v] of entries) out.push(`${n}[${enc(k)}]=${enc(v)}`);
      else if (style !== "form") throw new TypeError("style does not support objects");
      else if (explode) for (const [k, v] of entries) out.push(`${enc(k)}=${enc(v)}`);
      else out.push(`${n}=${entries.map(([k, v]) => `${enc(k)},${enc(v)}`).join(",")}`);
    } else {
      if (style === "deepObject") throw new TypeError("deepObject needs an object");
      out.push(`${n}=${enc(value)}`);
    }
  }
  return out.join("&");
}

type Kind = "json" | "form" | "multipart" | "text" | "binary";

export function selectMediaType(types: string[]): { mediaType: string; kind: Kind } | null {
  let best: { mediaType: string; kind: Kind } | null = null;
  let bestRank = Infinity;
  for (const mediaType of types) {
    const e = mediaType.split(";")[0].trim().toLowerCase();
    const [rank, kind]: [number, Kind] =
      e === "application/json" ? [0, "json"]
      : e.endsWith("+json") ? [1, "json"]
      : e === "application/x-www-form-urlencoded" ? [2, "form"]
      : e.startsWith("multipart/") ? [3, "multipart"]
      : e.startsWith("text/") ? [4, "text"]
      : [5, "binary"];
    if (rank < bestRank) {
      bestRank = rank;
      best = { mediaType, kind };
    }
  }
  return best;
}

export function classifyResponses(responses: Record<string, string | null>): { success: string; error: string } {
  const rank = (k: string) => (k === "default" ? 2 : /X/i.test(k) ? 1 : 0);
  const keys = Object.keys(responses);
  for (const k of keys)
    if (!/^([1-5]\d\d|[1-5][Xx][Xx]|default)$/.test(k)) throw new Error(`Invalid response key: ${k}`);
  keys.sort((a, b) => rank(a) - rank(b) || parseInt(a) - parseInt(b));
  const has2 = keys.some(k => k.startsWith("2"));
  const ok = new Set<string>();
  const bad = new Set<string>();
  for (const k of keys) {
    const success = k === "default" ? !has2 : k.startsWith("2");
    (success ? ok : bad).add(responses[k] ?? "void");
  }
  return { success: [...ok].join(" | ") || "void", error: [...bad].join(" | ") || "never" };
}

export type ObjectSchema = {
  properties?: Record<string, { type: string; nullable?: boolean }>;
  required?: string[];
  additionalProperties?: boolean;
  allOf?: ObjectSchema[];
};

export function mergeAllOf(schemas: ObjectSchema[]): ObjectSchema {
  const props = new Map<string, { type: string; nullable: boolean }>();
  const required = new Set<string>();
  let additional: boolean | undefined;
  const visit = (s: ObjectSchema) => {
    s.allOf?.forEach(visit);
    for (const [name, p] of Object.entries(s.properties ?? {})) {
      const prev = props.get(name);
      if (prev && prev.type !== p.type) throw new Error(`Conflicting types for property ${name}`);
      props.set(name, { type: p.type, nullable: (prev?.nullable ?? true) && p.nullable === true });
    }
    s.required?.forEach(r => required.add(r));
    if (s.additionalProperties === false) additional = false;
    else if (s.additionalProperties === true && additional !== false) additional = true;
  };
  schemas.forEach(visit);
  const result: ObjectSchema = {
    properties: Object.fromEntries(
      [...props].map(([n, p]) => [n, p.nullable ? { type: p.type, nullable: true } : { type: p.type }]),
    ),
    required: [...required],
  };
  if (additional !== undefined) result.additionalProperties = additional;
  return result;
}

export function discriminatedUnion(input: {
  propertyName: string;
  variants: string[];
  mapping?: Record<string, string>;
}): string {
  const name = (r: string) => r.replace(/^#\/components\/schemas\//, "");
  const variants = input.variants.map(name);
  if (new Set(variants).size !== variants.length) throw new Error("Duplicate variant");
  const mapping = Object.entries(input.mapping ?? {}).map(([k, v]) => [k, name(v)]);
  for (const [, v] of mapping) if (!variants.includes(v)) throw new Error(`Unknown mapping target ${v}`);
  const prop = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(input.propertyName)
    ? input.propertyName
    : JSON.stringify(input.propertyName);
  const parts = variants.map(v => {
    let values = mapping.filter(m => m[1] === v).map(m => m[0]);
    if (!values.length) {
      if (mapping.some(m => m[0] === v)) throw new Error(`Ambiguous value ${v}`);
      values = [v];
    }
    return `(${v} & { ${prop}: ${values.map(x => JSON.stringify(x)).join(" | ")} })`;
  });
  return parts.join(" | ") || "never";
}

export function orderSchemas(deps: Record<string, string[]>): { order: string[]; recursive: string[] } {
  const names = Object.keys(deps).sort();
  for (const n of names)
    for (const d of deps[n]) if (!Object.hasOwn(deps, d)) throw new Error(`Unknown schema ${d}`);
  const reach = new Map<string, Set<string>>();
  for (const n of names) {
    const seen = new Set<string>();
    const stack = [...deps[n]];
    while (stack.length) {
      const x = stack.pop()!;
      if (seen.has(x)) continue;
      seen.add(x);
      stack.push(...deps[x]);
    }
    reach.set(n, seen);
  }
  const done = new Set<string>();
  const order: string[] = [];
  const groupOf = (n: string) => names.filter(m => m === n || (reach.get(n)!.has(m) && reach.get(m)!.has(n)));
  while (order.length < names.length) {
    for (const n of names) {
      if (done.has(n)) continue;
      const g = groupOf(n);
      if (g.every(m => deps[m].every(d => done.has(d) || g.includes(d)))) {
        for (const m of g) {
          done.add(m);
          order.push(m);
        }
        break;
      }
    }
  }
  return { order, recursive: names.filter(n => reach.get(n)!.has(n)) };
}

export type Doc = {
  summary?: string;
  description?: string;
  deprecated?: boolean;
  params?: { name: string; description?: string }[];
};

export function formatDocComment(doc: Doc, indent: number): string {
  const clean = (t = "") => {
    const lines = t.split(/\r\n|\n|\r/).map(l => l.trimEnd());
    while (lines.length && !lines[0]) lines.shift();
    while (lines.length && !lines.at(-1)) lines.pop();
    return lines;
  };
  const summary = clean(doc.summary);
  let description = clean(doc.description);
  if (summary.join("\n") === description.join("\n")) description = [];
  const tags: string[] = [];
  for (const p of doc.params ?? []) {
    const text = (p.description ?? "").replace(/\s+/g, " ").trim();
    if (text) tags.push(`@param ${p.name} ${text}`);
  }
  if (doc.deprecated) tags.push("@deprecated");
  const lines: string[] = [];
  for (const block of [summary, description, tags]) {
    if (!block.length) continue;
    if (lines.length) lines.push("");
    lines.push(...block.map(l => l.replaceAll("*/", "*\\/")));
  }
  if (!lines.length) return "";
  const out =
    lines.length === 1 ? [`/** ${lines[0]} */`] : ["/**", ...lines.map(l => (l ? ` * ${l}` : " *")), " */"];
  return out.map(l => " ".repeat(indent) + l).join("\n");
}
