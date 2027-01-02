export type ServiceSchema = { name: string; types: Record<string, Record<string, string>> };
export type Schema = { types: Record<string, Record<string, { type: string; services: string[] }>> };
export type Selection = { name: string; alias?: string; selections?: Selection[] };
export type Fetch = { service: string; parentType: string; path: string[]; selections: Selection[]; then: Fetch[] };

export function composeSchema(services: ServiceSchema[]) {
  if (new Set(services.map((s) => s.name)).size !== services.length) throw new Error("Duplicate service name");
  const types: Schema["types"] = {};
  const conflicts = new Set<string>();
  for (const s of services) {
    for (const [t, fields] of Object.entries(s.types)) {
      const target = (types[t] ??= {});
      for (const [f, type] of Object.entries(fields)) {
        const existing = Object.hasOwn(target, f) ? target[f] : undefined;
        if (!existing) target[f] = { type, services: [s.name] };
        else if (t === "Query" || t === "Mutation" || existing.type !== type) conflicts.add(`${t}.${f}`);
        else existing.services.push(s.name);
      }
    }
  }
  return conflicts.size
    ? { ok: false as const, conflicts: [...conflicts].sort() }
    : { ok: true as const, schema: { types } };
}

function field(schema: Schema, type: string, name: string) {
  const fields = Object.hasOwn(schema.types, type) ? schema.types[type] : undefined;
  if (!fields || !Object.hasOwn(fields, name)) throw new Error(`Unknown field ${type}.${name}`);
  return fields[name];
}

function visit(schema: Schema, service: string, parent: string, sel: Selection, path: string[], then: Fetch[]): Selection {
  const out: Selection = { name: sel.name };
  if (sel.alias !== undefined) out.alias = sel.alias;
  if (!sel.selections) return out;
  const type = field(schema, parent, sel.name).type.replace(/[[\]!]/g, "");
  const here = [...path, sel.alias ?? sel.name];
  const kept: Selection[] = [];
  const moved = new Map<string, Selection[]>();
  for (const child of sel.selections) {
    const owners = child.name === "__typename" ? [service] : field(schema, type, child.name).services;
    if (owners.includes(service)) kept.push(child);
    else moved.set(owners[0], [...(moved.get(owners[0]) ?? []), child]);
  }
  for (const [target, children] of moved) then.push(build(schema, target, type, here, children));
  out.selections = kept.map((c) => visit(schema, service, type, c, here, then));
  if (moved.size && !kept.some((c) => c.name === "id" && c.alias === undefined)) out.selections.push({ name: "id" });
  return out;
}

function build(schema: Schema, service: string, parentType: string, path: string[], selections: Selection[]): Fetch {
  const then: Fetch[] = [];
  const out = selections.map((s) => visit(schema, service, parentType, s, path, then));
  return { service, parentType, path, selections: out, then };
}

export function planQuery(schema: Schema, operation: "query" | "mutation", selections: Selection[]): Fetch[] {
  const root = operation === "query" ? "Query" : "Mutation";
  const groups: { service: string; selections: Selection[] }[] = [];
  for (const s of selections) {
    const service = field(schema, root, s.name).services[0];
    let g = operation === "query" ? groups.find((x) => x.service === service) : groups.at(-1);
    if (!g || g.service !== service) groups.push((g = { service, selections: [] }));
    g.selections.push(s);
  }
  return groups.map((g) => build(schema, g.service, root, [], g.selections));
}

export function planBatches<K extends string | number>(keys: K[], maxBatchSize: number): K[][] {
  if (!Number.isInteger(maxBatchSize) || maxBatchSize < 1) throw new RangeError("Invalid batch size");
  const unique = [...new Set(keys)];
  const out: K[][] = [];
  for (let i = 0; i < unique.length; i += maxBatchSize) out.push(unique.slice(i, i + maxBatchSize));
  return out;
}

export function distributeResults(keys: (string | number)[], rows: Record<string, unknown>[], keyField: string) {
  return keys.map((k) => rows.find((r) => r[keyField] === k) ?? null);
}

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v !== null && typeof v === "object") {
    const o = v as Record<string, unknown>;
    const parts = Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable(o[k])}`);
    return `{${parts.join(",")}}`;
  }
  return JSON.stringify(v);
}

export function cacheKey(service: string, query: string, variables: Record<string, unknown> = {}): string {
  const normal = query.replace(/("(?:\\.|[^"\\])*")|\s+/g, (_m, str) => str ?? " ").replace(/^ | $/g, "");
  return `${service}|${normal}|${stable(variables)}`;
}

export function cachePolicy(hints: { maxAge?: number; scope?: "PUBLIC" | "PRIVATE" }[], defaultMaxAge = 0) {
  const maxAge = hints.length ? Math.min(...hints.map((h) => h.maxAge ?? defaultMaxAge)) : 0;
  const scope: "PUBLIC" | "PRIVATE" = hints.some((h) => h.scope === "PRIVATE") ? "PRIVATE" : "PUBLIC";
  return { maxAge, scope, header: maxAge === 0 ? "no-store" : `max-age=${maxAge}, ${scope.toLowerCase()}` };
}

export function createCache(maxEntries: number) {
  const map = new Map<string, { value: unknown; expires: number; tags: string[] }>();
  const purge = (now: number) => {
    for (const [k, e] of map) if (now >= e.expires) map.delete(k);
  };
  return {
    set(key: string, value: unknown, ttl: number, now: number, tags: string[] = []): void {
      const existed = map.delete(key);
      if (ttl <= 0) return;
      if (!existed && map.size >= maxEntries) {
        purge(now);
        if (map.size >= maxEntries) map.delete(map.keys().next().value!);
      }
      map.set(key, { value, expires: now + ttl, tags: [...tags] });
    },
    get(key: string, now: number): unknown {
      const e = map.get(key);
      if (!e) return undefined;
      map.delete(key);
      if (now >= e.expires) return undefined;
      map.set(key, e);
      return e.value;
    },
    invalidate(tag: string, now: number): number {
      purge(now);
      let n = 0;
      for (const [k, e] of map) if (e.tags.includes(tag)) { map.delete(k); n++; }
      return n;
    },
    size(now: number): number {
      purge(now);
      return map.size;
    },
  };
}

export function stitch(data: unknown, path: string[], entities: Record<string, unknown>[]): unknown {
  if (Array.isArray(data)) return data.map((d) => stitch(d, path, entities));
  if (data === null || typeof data !== "object") return data;
  const obj = data as Record<string, unknown>;
  if (path.length) {
    const [head, ...rest] = path;
    return Object.hasOwn(obj, head) ? { ...obj, [head]: stitch(obj[head], rest, entities) } : obj;
  }
  if (obj.id === undefined) return obj;
  const match = entities.find((e) => e.id === obj.id);
  return match ? { ...obj, ...match } : obj;
}
