type Obj = Record<string, unknown>;
export type Path = (string | number)[];

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function normalize(q: string): string {
  const word = /[A-Za-z0-9_\-"]/;
  let out = "";
  let gap = false;
  const re = /("(?:\\.|[^"\\])*")|(#[^\r\n]*|[ \t\r\n,]+)|([\s\S])/g;
  for (const m of q.matchAll(re)) {
    if (m[2] !== undefined) {
      gap = true;
      continue;
    }
    const t = m[0];
    if (gap && out && word.test(out[out.length - 1]!) && word.test(t[0]!)) out += " ";
    gap = false;
    out += t;
  }
  return out;
}

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${Array.from(v, (x) => (x === undefined ? "null" : stable(x))).join(",")}]`;
  if (isObj(v)) {
    const keys = Object.keys(v).filter((k) => v[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
}

export function cacheKey(
  request: { query: string; variables?: Obj; operationName?: string | null },
  scope?: string | null,
): string {
  return stable([normalize(request.query), request.operationName ?? null, request.variables ?? {}, scope ?? null]);
}

type Scope = "PUBLIC" | "PRIVATE";

export function cachePolicy(hints: { maxAge?: number; scope?: Scope }[], defaultMaxAge: number) {
  const maxAge = hints.length ? Math.min(...hints.map((h) => h.maxAge ?? defaultMaxAge)) : 0;
  const scope: Scope = hints.some((h) => h.scope === "PRIVATE") ? "PRIVATE" : "PUBLIC";
  const header = maxAge === 0 ? "no-store" : `max-age=${maxAge}, ${scope.toLowerCase()}`;
  return { maxAge, scope, header };
}

type Field = { name: string; weight?: number; listSize?: number; children?: Field[] };

export function checkLimits(fields: Field[], limits: { maxDepth: number; maxCost: number }) {
  const walk = (fs: Field[]): { depth: number; cost: number } => {
    let depth = 0;
    let cost = 0;
    for (const f of fs) {
      if (f.name.startsWith("__")) continue;
      const c = walk(f.children ?? []);
      depth = Math.max(depth, 1 + c.depth);
      cost += (f.weight ?? 1) + (f.listSize ?? 1) * c.cost;
    }
    return { depth, cost };
  };
  const { depth, cost } = walk(fields);
  const violations: ("DEPTH" | "COST")[] = [];
  if (depth > limits.maxDepth) violations.push("DEPTH");
  if (cost > limits.maxCost) violations.push("COST");
  return { depth, cost, violations };
}

export function mergeEntities(
  parents: (Obj | null)[],
  entities: (Obj | null)[],
  options: { keyFields: string[]; fields: string[] },
): (Obj | null)[] {
  const { keyFields, fields } = options;
  if (!keyFields.length) throw new Error("keyFields must not be empty");
  const keyOf = (o: Obj) =>
    keyFields.some((k) => o[k] === undefined || o[k] === null) ? null : JSON.stringify(keyFields.map((k) => o[k]));
  const index = new Map<string, Obj>();
  for (const e of entities) {
    if (!e) continue;
    const k = keyOf(e);
    if (k !== null && !index.has(k)) index.set(k, e);
  }
  return parents.map((p) => {
    if (!p) return null;
    const k = keyOf(p);
    const e = k === null ? undefined : index.get(k);
    const out: Obj = { ...p };
    for (const f of fields) out[f] = e?.[f] ?? null;
    return out;
  });
}

type GatewayError = { message: string; path?: Path; extensions?: Obj };

export function remapErrors(errors: GatewayError[], context: { service: string; targets: Path[][] }): GatewayError[] {
  return errors.flatMap((err): GatewayError[] => {
    const extensions = { ...err.extensions, service: context.service };
    const [root, i, ...rest] = err.path ?? [];
    const targets = root === "_entities" && typeof i === "number" ? context.targets[i] : undefined;
    if (!targets?.length) return [{ message: err.message, extensions }];
    return targets.map((t) => ({ message: err.message, path: [...t, ...rest], extensions: { ...extensions } }));
  });
}

type Shape = { name: string; nonNull?: boolean; list?: boolean; itemNonNull?: boolean; children?: Shape[] };

// Marks a position that must null out its parent.
const FAIL = Symbol();

export function completeResult(data: Obj | null, fields: Shape[]) {
  const errors: { message: string; path: Path }[] = [];

  const position = (v: unknown, nonNull: boolean, path: Path, inner: (v: unknown) => unknown): unknown => {
    const r = v === undefined || v === null ? null : inner(v);
    if (r === FAIL) return nonNull ? FAIL : null;
    if (r === null && nonNull) {
      errors.push({ message: `Cannot return null for non-nullable field at ${path.join(".")}`, path });
      return FAIL;
    }
    return r;
  };

  const value = (v: unknown, f: Shape, path: Path): unknown =>
    !f.children ? v : isObj(v) ? object(v, f.children, path) : null;

  const object = (v: Obj, fs: Shape[], path: Path): unknown => {
    let failed = false;
    const entries = fs.map((f) => {
      const p = [...path, f.name];
      const list = (x: unknown) => {
        if (!Array.isArray(x)) return null;
        const items = Array.from(x, (item, i) =>
          position(item, !!f.itemNonNull, [...p, i], (y) => value(y, f, [...p, i])));
        return items.includes(FAIL) ? FAIL : items;
      };
      const raw = Object.hasOwn(v, f.name) ? v[f.name] : null;
      const result = position(raw, !!f.nonNull, p, f.list ? list : (x) => value(x, f, p));
      if (result === FAIL) failed = true;
      return [f.name, result] as const;
    });
    return failed ? FAIL : Object.fromEntries(entries);
  };

  const result = data === null ? null : object(data, fields, []);
  return { data: result === FAIL ? null : (result as Obj | null), errors };
}
