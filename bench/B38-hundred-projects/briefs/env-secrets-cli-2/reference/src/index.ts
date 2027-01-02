type Stage = { extends?: string; vars: Record<string, string | null> };
type Entry = { version: number; op: "set" | "unset"; key: string; value?: string };

export function resolveStage(stages: Record<string, Stage>, name: string) {
  const chain: string[] = [];
  let cur: string | undefined = name;
  while (cur !== undefined) {
    if (chain.includes(cur)) throw new Error(`cycle: ${[...chain, cur].join(" -> ")}`);
    if (!Object.hasOwn(stages, cur)) throw new Error(`unknown stage: ${cur}`);
    chain.push(cur);
    cur = stages[cur].extends;
  }
  const out = new Map<string, { value: string; from: string }>();
  for (const s of chain.reverse()) {
    for (const [k, v] of Object.entries(stages[s].vars)) {
      if (v === null) out.delete(k);
      else out.set(k, { value: v, from: s });
    }
  }
  return Object.fromEntries(out);
}

const matches = (pattern: string, name: string) =>
  new RegExp(
    "^" + pattern.split("*").map(x => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\s\\S]*") + "$",
  ).test(name);

export function buildChildEnv(
  parent: Record<string, string | undefined>,
  secrets: Record<string, string>,
  options: { override?: boolean; only?: string[]; except?: string[] } = {},
) {
  const { override = true, only, except = [] } = options;
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(parent)) if (v !== undefined) env[k] = v;
  const injected: string[] = [];
  const skipped: string[] = [];
  for (const k of Object.keys(secrets).sort()) {
    if (only && !only.some(p => matches(p, k))) continue;
    if (except.some(p => matches(p, k))) continue;
    if (!override && Object.hasOwn(env, k)) skipped.push(k);
    else {
      env[k] = secrets[k];
      injected.push(k);
    }
  }
  return { env, injected, skipped };
}

export function expandArgs(args: string[], env: Record<string, string>): string[] {
  return args.map(a =>
    a.replace(/\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (m, name: string, fallback?: string) => {
      if (m === "$$") return "$";
      const v = Object.hasOwn(env, name) ? env[name] : undefined;
      if (fallback !== undefined) return v ? v : fallback;
      if (v === undefined) throw new Error(`missing variable: ${name}`);
      return v;
    }),
  );
}

export function redactOutput(
  text: string,
  secrets: Record<string, string>,
  options: { minLength?: number } = {},
): string {
  const min = options.minLength ?? 4;
  const hits: { start: number; end: number; name: string }[] = [];
  for (const [name, value] of Object.entries(secrets)) {
    for (const s of new Set([value, ...value.split(/\r?\n/)])) {
      if (!s || s.length < min) continue;
      for (let i = text.indexOf(s); i >= 0; i = text.indexOf(s, i + 1)) {
        hits.push({ start: i, end: i + s.length, name });
      }
    }
  }
  hits.sort((a, b) => a.start - b.start || b.end - a.end || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const regions: typeof hits = [];
  for (const h of hits) {
    const last = regions.at(-1);
    if (last && h.start < last.end) last.end = Math.max(last.end, h.end);
    else regions.push({ ...h });
  }
  let out = "";
  let pos = 0;
  for (const r of regions) {
    out += text.slice(pos, r.start) + `[REDACTED:${r.name}]`;
    pos = r.end;
  }
  return out + text.slice(pos);
}

export function replayHistory(entries: Entry[], upTo: number = Infinity): Record<string, string> {
  for (const e of entries) {
    if (e.op === "set" && e.value === undefined) throw new Error(`missing value: ${e.key}`);
  }
  const state = new Map<string, string>();
  for (const e of [...entries].sort((a, b) => a.version - b.version)) {
    if (e.version > upTo) continue;
    if (e.op === "set") state.set(e.key, e.value!);
    else state.delete(e.key);
  }
  return Object.fromEntries(state);
}

export function planRollback(entries: Entry[], target: number): Entry[] {
  const latest = entries.reduce((m, e) => Math.max(m, e.version), 0);
  if (!Number.isInteger(target) || target < 0 || target > latest) throw new Error(`invalid version: ${target}`);
  const now = new Map(Object.entries(replayHistory(entries)));
  const then = new Map(Object.entries(replayHistory(entries, target)));
  const out: Entry[] = [];
  for (const key of [...new Set([...now.keys(), ...then.keys()])].sort()) {
    const old = then.get(key);
    if (old === now.get(key)) continue;
    const version = latest + 1;
    out.push(old === undefined ? { version, op: "unset", key } : { version, op: "set", key, value: old });
  }
  return out;
}
