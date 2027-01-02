export type Schema = {
  $ref?: string;
  type?: "string" | "number" | "integer" | "boolean" | "null" | "array" | "object";
  format?: string;
  description?: string;
  nullable?: boolean;
  enum?: (string | number | boolean | null)[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  additionalProperties?: boolean | Schema;
  oneOf?: Schema[];
  anyOf?: Schema[];
  allOf?: Schema[];
};
export type Parameter = { name: string; in: "path" | "query" | "header" | "cookie"; required?: boolean; schema?: Schema };

const RESERVED = new Set("break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with".split(" "));
const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

const words = (s: string) =>
  s.replace(/([a-z0-9])(?=[A-Z])/g, "$1 ").replace(/([A-Z])(?=[A-Z][a-z])/g, "$1 ").split(/[^A-Za-z0-9]+/).filter(Boolean);
const cap = (w: string) => w[0].toUpperCase() + w.slice(1).toLowerCase();
const safe = (s: string) => (s === "" ? "_" : /^[0-9]/.test(s) ? "_" + s : s);

export function toPascalCase(name: string): string {
  return safe(words(name).map(cap).join(""));
}
export function toCamelCase(name: string): string {
  const r = safe(words(name).map((w, i) => (i ? cap(w) : w.toLowerCase())).join(""));
  return RESERVED.has(r) ? r + "_" : r;
}

const decode = (s: string) => s.replace(/~1/g, "/").replace(/~0/g, "~");

export function resolveRef(document: unknown, ref: string): unknown {
  const seen = new Set<string>();
  let current = ref;
  const fail = (): never => { throw new Error(`Cannot resolve ${ref}`); };
  for (;;) {
    if (!current.startsWith("#/") || seen.has(current)) fail();
    seen.add(current);
    let value: any = document;
    for (const seg of current.slice(2).split("/").map(decode)) {
      if (value === null || typeof value !== "object" || !Object.hasOwn(value, seg)) fail();
      value = value[seg];
    }
    if (value && typeof value === "object" && typeof value.$ref === "string") current = value.$ref;
    else return value;
  }
}

type T = { op: "|" | "&" | ""; parts: string[] };
const atom = (s: string): T => ({ op: "", parts: [s] });
const text = (t: T) => t.parts.join(` ${t.op} `);

function combine(op: "|" | "&", members: T[]): T {
  const parts = members.flatMap((m) => {
    if (m.op === op) return m.parts;
    return [op === "&" && m.op === "|" ? `(${text(m)})` : text(m)];
  });
  const unique = [...new Set(parts)];
  if (unique.length > 1) return { op, parts: unique };
  // A lone member keeps its own kind (union/intersection).
  return members.find((m) => m.op !== op && text(m) === unique[0]) ?? atom(unique[0]);
}

const key = (k: string) => (IDENT.test(k) ? k : JSON.stringify(k));

function base(s: Schema): T {
  if (s.$ref !== undefined) return atom(toPascalCase(decode(s.$ref.split("/").pop()!)));
  if (s.enum) return s.enum.length ? combine("|", s.enum.map((v) => atom(JSON.stringify(v)))) : atom("never");
  const alt = s.oneOf ?? s.anyOf;
  if (alt) return combine("|", alt.map(build));
  if (s.allOf) return combine("&", s.allOf.map(build));
  switch (s.type) {
    case "string": return atom(s.format === "binary" ? "Blob" : "string");
    case "number": case "integer": return atom("number");
    case "boolean": return atom("boolean");
    case "null": return atom("null");
    case "array": {
      if (!s.items) return atom("unknown[]");
      const item = build(s.items);
      return atom(item.parts.length > 1 ? `(${text(item)})[]` : `${text(item)}[]`);
    }
  }
  if (s.type === "object" || (s.type === undefined && (s.properties !== undefined || s.additionalProperties !== undefined))) {
    const entries = Object.entries(s.properties ?? {});
    if (entries.length) {
      const req = new Set(s.required);
      return atom(`{ ${entries.map(([k, v]) => `${key(k)}${req.has(k) ? "" : "?"}: ${schemaToType(v)}`).join("; ")} }`);
    }
    const ap = s.additionalProperties;
    const v = typeof ap === "object" ? schemaToType(ap) : ap === false ? "never" : "unknown";
    return atom(`Record<string, ${v}>`);
  }
  return atom("unknown");
}

function build(s: Schema): T {
  const t = base(s);
  if (!s.nullable || text(t) === "unknown" || (t.op !== "&" && t.parts.includes("null"))) return t;
  return combine("|", [t, atom("null")]);
}

export function schemaToType(schema: Schema): string {
  return text(build(schema));
}

function doc(description: string | undefined, indent: string): string {
  const d = (description ?? "").replace(/\s+/g, " ").trim().replace(/\*\//g, "*\\/");
  return d ? `${indent}/** ${d} */\n` : "";
}

export function emitDeclaration(name: string, schema: Schema): string {
  const n = toPascalCase(name);
  const entries = Object.entries(schema.properties ?? {});
  const isInterface = entries.length > 0 && (schema.type === undefined || schema.type === "object") &&
    schema.$ref === undefined && !schema.enum && !schema.oneOf && !schema.anyOf && !schema.allOf && !schema.nullable;
  const head = doc(schema.description, "");
  if (!isInterface) return `${head}export type ${n} = ${schemaToType(schema)};`;
  const req = new Set(schema.required);
  const body = entries.map(([k, v]) => `${doc(v.description, "  ")}  ${key(k)}${req.has(k) ? "" : "?"}: ${schemaToType(v)};\n`).join("");
  return `${head}export interface ${n} {\n${body}}`;
}

export function operationName(method: string, path: string, operationId?: string): string {
  if (operationId && /[A-Za-z0-9]/.test(operationId)) return toCamelCase(operationId);
  const segs = path.split("/").filter(Boolean).map((s) => s.replace(/^\{(.*)\}$/, "by $1"));
  return toCamelCase([method.toLowerCase(), ...segs].join(" "));
}

export function uniqueNames(names: string[]): string[] {
  const input = new Set(names);
  const used = new Set<string>();
  return names.map((n) => {
    let result = n;
    if (used.has(n)) {
      let i = 2;
      while (input.has(n + i) || used.has(n + i)) i++;
      result = n + i;
    }
    used.add(result);
    return result;
  });
}

export function buildPathExpression(path: string, pathParams: string[]): string {
  const pieces = path.split(/(\{[^{}]*\})/);
  const body = pieces.map((p, i) => {
    if (i % 2 === 0) {
      if (/[{}]/.test(p)) throw new Error(`Malformed path: ${path}`);
      return p.replace(/[\\`]/g, "\\$&");
    }
    const name = p.slice(1, -1);
    if (!name || !pathParams.includes(name)) throw new Error(`Unknown path parameter "${name}"`);
    const access = IDENT.test(name) ? `params.${name}` : `params[${JSON.stringify(name)}]`;
    return "${encodeURIComponent(String(" + access + "))}";
  }).join("");
  return "`" + body + "`";
}

export function mergeParameters(pathLevel: Parameter[], operationLevel: Parameter[]) {
  const merged = new Map<string, Parameter>();
  for (const p of [...pathLevel, ...operationLevel]) merged.set(JSON.stringify([p.in, p.name]), p);
  const order = ["path", "query", "header", "cookie"];
  return [...merged.values()]
    .sort((a, b) => order.indexOf(a.in) - order.indexOf(b.in))
    .map((p) => ({
      name: p.name,
      in: p.in,
      required: p.in === "path" || p.required === true,
      type: p.schema ? schemaToType(p.schema) : "unknown",
    }));
}

export function orderSchemas(schemas: Record<string, Schema>): string[] {
  const deps = (s: Schema, out: Set<string>) => {
    if (s.$ref?.startsWith("#/components/schemas/")) {
      const name = decode(s.$ref.slice("#/components/schemas/".length));
      if (Object.hasOwn(schemas, name)) out.add(name);
    }
    const children = [
      ...Object.values(s.properties ?? {}), s.items, s.additionalProperties,
      ...(s.oneOf ?? []), ...(s.anyOf ?? []), ...(s.allOf ?? []),
    ];
    for (const c of children) if (c && typeof c === "object") deps(c, out);
    return out;
  };
  const result: string[] = [];
  const seen = new Set<string>();
  const place = (n: string) => {
    if (seen.has(n)) return;
    seen.add(n);
    [...deps(schemas[n], new Set())].sort().forEach(place);
    result.push(n);
  };
  Object.keys(schemas).sort().forEach(place);
  return result;
}
