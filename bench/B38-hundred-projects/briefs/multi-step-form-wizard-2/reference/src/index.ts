export type Value = string | number | boolean | string[];
export type Answers = Record<string, Value>;
export type Condition = { field: string; equals: string | number | boolean };
export type Field = {
  id: string;
  label: string;
  type: "text" | "number" | "boolean" | "choice" | "multi";
  required?: boolean;
  options?: { value: string; label: string }[];
  showIf?: Condition;
};
export type Step = { id: string; title: string; fields: Field[]; showIf?: Condition };

const has = (o: object, k: string | number) => Object.prototype.hasOwnProperty.call(o, k);
const get = (a: Answers, k: string): Value | undefined => (has(a, k) ? a[k] : undefined);

function clean(field: Field, v: unknown): Value | undefined {
  switch (field.type) {
    case "text":
      return typeof v === "string" && v.trim() ? v.trim() : undefined;
    case "number": {
      let n = v;
      if (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim())) n = Number(v.trim());
      return typeof n === "number" && Number.isFinite(n) ? n : undefined;
    }
    case "boolean":
      if (v === true || v === "true") return true;
      if (v === false || v === "false") return false;
      return undefined;
    case "choice":
      return field.options!.some((o) => o.value === v) ? (v as string) : undefined;
    case "multi": {
      if (!Array.isArray(v)) return undefined;
      const picked = field.options!.map((o) => o.value).filter((x) => v.includes(x));
      return picked.length ? picked : undefined;
    }
  }
}

export function normalizeAnswers(steps: Step[], raw: Record<string, unknown>): Answers {
  const out: Answers = {};
  for (const f of steps.flatMap((s) => s.fields)) {
    const v = has(raw, f.id) ? clean(f, raw[f.id]) : undefined;
    if (v !== undefined) out[f.id] = v;
  }
  return out;
}

function visibleSteps(steps: Step[], answers: Answers): { step: Step; fields: Field[] }[] {
  const visible = new Set<string>();
  const met = (c?: Condition) => {
    if (!c) return true;
    const v = visible.has(c.field) ? get(answers, c.field) : undefined;
    return Array.isArray(v) ? (v as unknown[]).includes(c.equals) : v === c.equals;
  };
  const out: { step: Step; fields: Field[] }[] = [];
  for (const step of steps) {
    if (!met(step.showIf)) continue;
    const fields: Field[] = [];
    for (const f of step.fields) {
      if (!met(f.showIf)) continue;
      visible.add(f.id);
      fields.push(f);
    }
    out.push({ step, fields });
  }
  return out;
}

export function buildSubmission(steps: Step[], answers: Answers) {
  const data: Answers = {};
  const missing: string[] = [];
  for (const f of visibleSteps(steps, answers).flatMap((s) => s.fields)) {
    const v = get(answers, f.id);
    if (v !== undefined) data[f.id] = Array.isArray(v) ? [...v] : v;
    else if (f.required) missing.push(f.id);
  }
  return { data, missing };
}

function display(f: Field, v: Value): string {
  if (f.type === "boolean") return v ? "Yes" : "No";
  if (f.type === "choice") return f.options!.find((o) => o.value === v)!.label;
  if (f.type === "multi")
    return f.options!.filter((o) => (v as string[]).includes(o.value)).map((o) => o.label).join(", ");
  return String(v);
}

export function buildReview(steps: Step[], answers: Answers) {
  return visibleSteps(steps, answers)
    .map(({ step, fields }) => ({
      stepId: step.id,
      title: step.title,
      items: fields.flatMap((f) => {
        const v = get(answers, f.id);
        if (v === undefined && !f.required) return [];
        return [{
          fieldId: f.id,
          label: f.label,
          display: v === undefined ? "Not provided" : display(f, v),
          missing: v === undefined,
        }];
      }),
    }))
    .filter((s) => s.items.length > 0);
}

function equal(a: Value | undefined, b: Value | undefined): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x) => b.includes(x));
  return a === b;
}

export function diffAnswers(steps: Step[], before: Answers, after: Answers) {
  const out: { fieldId: string; kind: "added" | "removed" | "changed" }[] = [];
  for (const { id } of steps.flatMap((s) => s.fields)) {
    const a = get(before, id);
    const b = get(after, id);
    if (equal(a, b)) continue;
    out.push({ fieldId: id, kind: a === undefined ? "added" : b === undefined ? "removed" : "changed" });
  }
  return out;
}

export function mergeDrafts(base: Answers, local: Answers, remote: Answers) {
  const merged: Answers = {};
  const conflicts: string[] = [];
  for (const k of new Set([base, local, remote].flatMap((o) => Object.keys(o)))) {
    const b = get(base, k), l = get(local, k), r = get(remote, k);
    let v = l;
    if (equal(l, b)) v = r;
    else if (!equal(r, b) && !equal(l, r)) conflicts.push(k);
    if (v !== undefined) merged[k] = Array.isArray(v) ? [...v] : v;
  }
  return { merged, conflicts: conflicts.sort() };
}

type Raw = Record<string, unknown>;
const isObject = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);

export function restoreDraft(
  json: string,
  options: { currentVersion: number; now: number; maxAgeMs: number; migrations: Record<number, (a: Raw) => Raw> },
) {
  const fail = (reason: "corrupt" | "future-version" | "expired" | "no-migration") =>
    ({ ok: false as const, reason });
  let draft: unknown;
  try {
    draft = JSON.parse(json);
  } catch {
    return fail("corrupt");
  }
  if (!isObject(draft)) return fail("corrupt");
  const { version, savedAt, answers } = draft;
  if (!Number.isInteger(version) || (version as number) < 1 || !Number.isFinite(savedAt) || !isObject(answers))
    return fail("corrupt");
  if ((version as number) > options.currentVersion) return fail("future-version");
  if (options.now - (savedAt as number) > options.maxAgeMs) return fail("expired");
  const needed: ((a: Raw) => Raw)[] = [];
  for (let v = version as number; v < options.currentVersion; v++) {
    if (!has(options.migrations, v)) return fail("no-migration");
    needed.push(options.migrations[v]);
  }
  return { ok: true as const, answers: needed.reduce((a, m) => m(a), answers), savedAt: savedAt as number };
}

export function planAutosave(
  state: { dirtySince: number | null; lastEditAt: number | null },
  now: number,
  config: { debounceMs: number; maxWaitMs: number },
) {
  if (state.dirtySince === null || state.lastEditAt === null) return { save: false, waitMs: null };
  const due = Math.min(state.lastEditAt + config.debounceMs, state.dirtySince + config.maxWaitMs);
  return now >= due ? { save: true, waitMs: 0 } : { save: false, waitMs: due - now };
}
