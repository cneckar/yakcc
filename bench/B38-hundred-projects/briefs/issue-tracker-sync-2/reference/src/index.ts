export interface Origin { system: string; id: string }

const TRAILING = /(^|\n)<!-- mirrored:([a-z0-9-]+):([A-Za-z0-9_-]+) -->$/;

export function readStamp(body: string): { body: string; origin: Origin | null } {
  const t = body.trimEnd();
  const m = TRAILING.exec(t);
  if (!m) return { body, origin: null };
  return { body: t.slice(0, m.index).trimEnd(), origin: { system: m[2]!, id: m[3]! } };
}

export function stampComment(body: string, origin: Origin): string {
  if (!/^[a-z0-9-]+$/.test(origin.system) || !/^[A-Za-z0-9_-]+$/.test(origin.id)) {
    throw new RangeError("bad origin");
  }
  let text = body;
  for (let r = readStamp(text); r.origin; r = readStamp(text)) text = r.body;
  text = text.trimEnd();
  const stamp = `<!-- mirrored:${origin.system}:${origin.id} -->`;
  return text ? `${text}\n\n${stamp}` : stamp;
}

export function rewriteReferences(
  text: string,
  maps: { users: Record<string, string>; issues: Record<string, string> },
): string {
  const token = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)|(?<![A-Za-z0-9_])@([A-Za-z0-9_]+(?:[.-][A-Za-z0-9_]+)*)|(?<![A-Za-z0-9_-])([A-Z][A-Z0-9]*-[0-9]+)(?![A-Za-z0-9_-])/g;
  return text.replace(token, (all: string, code?: string, handle?: string, key?: string) => {
    if (code !== undefined) return all;
    if (handle !== undefined) {
      return Object.hasOwn(maps.users, handle) ? `@${maps.users[handle]}` : `\`${all}\``;
    }
    return Object.hasOwn(maps.issues, key!) ? maps.issues[key!]! : all;
  });
}

export function orderByParent(issues: { id: string; parentId: string | null }[]) {
  const ids = new Set(issues.map((i) => i.id));
  if (ids.size !== issues.length) throw new RangeError("duplicate id");
  const done = new Set<string>();
  for (;;) {
    const next = issues.find(
      (i) => !done.has(i.id) && (i.parentId === null || !ids.has(i.parentId) || done.has(i.parentId)),
    );
    if (!next) break;
    done.add(next.id);
  }
  return { ordered: [...done], cyclic: issues.filter((i) => !done.has(i.id)).map((i) => i.id) };
}

export function retryDelayMs(
  failure: { status: number; attempt: number; retryAfter?: string; nowMs: number },
  policy: { baseMs: number; maxMs: number; maxAttempts: number },
): number | null {
  const { status, attempt, retryAfter, nowMs } = failure;
  if (!Number.isInteger(attempt) || attempt < 1) throw new RangeError("attempt");
  const retryable = status === 408 || status === 429 || (status >= 500 && status <= 599 && status !== 501);
  if (!retryable || attempt >= policy.maxAttempts) return null;
  if (retryAfter !== undefined) {
    if (/^\d+$/.test(retryAfter)) return Number(retryAfter) * 1000;
    if (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(retryAfter)) {
      const at = Date.parse(retryAfter);
      if (!Number.isNaN(at)) return Math.max(0, at - nowMs);
    }
  }
  return Math.min(policy.maxMs, policy.baseMs * 2 ** (attempt - 1));
}

type Type = "created" | "updated" | "deleted";

export function coalesceEvents(
  events: { entityId: string; type: Type; seq: number; fields?: Record<string, unknown> }[],
) {
  const groups = new Map<string, typeof events>();
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    const g = groups.get(e.entityId) ?? [];
    if (g.at(-1)?.seq !== e.seq) g.push(e);
    groups.set(e.entityId, g);
  }
  return [...groups]
    .sort(([a, x], [b, y]) => x[0]!.seq - y[0]!.seq || (a < b ? -1 : 1))
    .flatMap(([entityId, g]) => {
      const before = g[0]!.type !== "created";
      const after = g.at(-1)!.type !== "deleted";
      if (!before && !after) return [];
      let fields: Record<string, unknown> = {};
      for (const e of g) fields = e.type === "deleted" ? {} : { ...fields, ...e.fields };
      const type: Type = !before ? "created" : after ? "updated" : "deleted";
      return [{ entityId, type, fields }];
    });
}

export function advanceCursor(cursor: number, results: { seq: number; ok: boolean }[]) {
  const ok = new Map<number, boolean>();
  for (const r of results) if (r.seq > cursor) ok.set(r.seq, r.ok || ok.get(r.seq) === true);
  const seqs = [...ok.keys()].sort((a, b) => a - b);
  let next = cursor;
  for (const s of seqs) {
    if (!ok.get(s)) break;
    next = s;
  }
  return { cursor: next, retry: seqs.filter((s) => !ok.get(s)) };
}
