export type Condition =
  | { field: string; equals: string | number | boolean }
  | { field: string; includes: string }
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition };
export type Field = {
  id: string; label: string; type: "text" | "number" | "choice" | "multi" | "checkbox";
  required?: boolean; min?: number; max?: number;
  options?: { value: string; label: string }[]; showIf?: Condition;
};
export type Step = { id: string; title: string; fields: Field[]; showIf?: Condition };
export type Form = { version: number; steps: Step[] };
export type Answers = Record<string, unknown>;
type Code = "required" | "type" | "option" | "min" | "max";

const isEmpty = (v: unknown) =>
  v === undefined || v === null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0);
const own = (o: Answers, k: string) => (Object.hasOwn(o, k) ? o[k] : undefined);

function range(n: number, f: Field): Code | null {
  if (f.min !== undefined && n < f.min) return "min";
  if (f.max !== undefined && n > f.max) return "max";
  return null;
}

export function validateField(field: Field, value: unknown): Code | null {
  if (isEmpty(value)) return field.required ? "required" : null;
  const values = (field.options ?? []).map((o) => o.value);
  switch (field.type) {
    case "text":
      return typeof value === "string" ? range(value.trim().length, field) : "type";
    case "number": {
      const ok = typeof value === "number" || (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value.trim()));
      return ok && Number.isFinite(Number(value)) ? range(Number(value), field) : "type";
    }
    case "choice":
      if (typeof value !== "string") return "type";
      return values.includes(value) ? null : "option";
    case "multi":
      if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) return "type";
      if (new Set(value).size !== value.length || !value.every((v) => values.includes(v))) return "option";
      return range(value.length, field);
    case "checkbox":
      if (typeof value !== "boolean") return "type";
      return field.required && !value ? "required" : null;
  }
}

function normalise(f: Field, v: unknown): unknown {
  if (isEmpty(v)) return undefined;
  const code = validateField(f, v);
  if (code === "type" || code === "option") return undefined;
  if (f.type === "text") return (v as string).trim();
  if (f.type === "number") return Number(v);
  if (f.type === "multi") return f.options!.map((o) => o.value).filter((o) => (v as string[]).includes(o));
  return v;
}

function holds(c: Condition, values: Map<string, unknown>): boolean {
  if ("all" in c) return c.all.every((x) => holds(x, values));
  if ("any" in c) return c.any.some((x) => holds(x, values));
  if ("not" in c) return !holds(c.not, values);
  const v = values.get(c.field);
  if ("includes" in c) return Array.isArray(v) && v.includes(c.includes);
  return v === c.equals;
}

function visible(form: Form, answers: Answers): { step: Step; fields: Field[] }[] {
  const values = new Map<string, unknown>();
  const out: { step: Step; fields: Field[] }[] = [];
  for (const step of form.steps) {
    if (step.showIf && !holds(step.showIf, values)) continue;
    const fields: Field[] = [];
    for (const f of step.fields) {
      if (f.showIf && !holds(f.showIf, values)) continue;
      fields.push(f);
      values.set(f.id, normalise(f, own(answers, f.id)));
    }
    if (step.fields.length === 0 || fields.length > 0) out.push({ step, fields });
  }
  return out;
}

export function getVisibleSteps(form: Form, answers: Answers) {
  return visible(form, answers).map((s) => ({ stepId: s.step.id, fieldIds: s.fields.map((f) => f.id) }));
}

export function validateForm(form: Form, answers: Answers) {
  return visible(form, answers).flatMap(({ step, fields }) =>
    fields.flatMap((f) => {
      const code = validateField(f, own(answers, f.id));
      return code ? [{ stepId: step.id, fieldId: f.id, code }] : [];
    }),
  );
}

function resolve(form: Form, ids: string[], current: string): string {
  const at = form.steps.findIndex((s) => s.id === current);
  for (let i = at; i >= 0; i--) if (ids.includes(form.steps[i].id)) return form.steps[i].id;
  return ids[0];
}

function assertStep(form: Form, id: string) {
  if (!form.steps.some((s) => s.id === id)) throw new RangeError(`Unknown step: ${id}`);
}

export function getNavigation(form: Form, answers: Answers, currentStepId: string) {
  assertStep(form, currentStepId);
  const ids = visible(form, answers).map((s) => s.step.id);
  const bad = new Set(validateForm(form, answers).map((e) => e.stepId));
  const stepId = resolve(form, ids, currentStepId);
  const index = ids.indexOf(stepId);
  return {
    stepId,
    index,
    total: ids.length,
    previousStepId: ids[index - 1] ?? null,
    nextStepId: ids[index + 1] ?? null,
    canAdvance: !bad.has(stepId),
    furthestStepId: ids.find((id) => bad.has(id)) ?? ids[ids.length - 1],
    percentComplete: Math.floor((100 * (ids.length - bad.size)) / ids.length),
  };
}

function known(form: Form, answers: Answers): Answers {
  const ids = form.steps.flatMap((s) => s.fields.map((f) => f.id));
  return Object.fromEntries(ids.filter((id) => own(answers, id) !== undefined).map((id) => [id, answers[id]]));
}

export function saveDraft(form: Form, answers: Answers, currentStepId: string, savedAt: number): string {
  assertStep(form, currentStepId);
  return JSON.stringify({ version: form.version, savedAt, currentStepId, answers: known(form, answers) });
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function loadDraft(form: Form, text: string, now: number, maxAgeMs: number) {
  const fail = (reason: "corrupt" | "version" | "expired") => ({ ok: false as const, reason });
  let d: unknown;
  try { d = JSON.parse(text); } catch { return fail("corrupt"); }
  if (!isObject(d) || !Number.isFinite(d.version) || !Number.isFinite(d.savedAt) ||
      typeof d.currentStepId !== "string" || !isObject(d.answers)) return fail("corrupt");
  if (d.version !== form.version) return fail("version");
  const savedAt = d.savedAt as number;
  if (now - savedAt > maxAgeMs) return fail("expired");
  const answers = known(form, d.answers);
  const ids = visible(form, answers).map((s) => s.step.id);
  return { ok: true as const, answers, currentStepId: resolve(form, ids, d.currentStepId), savedAt };
}

export function buildReview(form: Form, answers: Answers) {
  const data: Record<string, unknown> = {};
  const label = (f: Field, v: unknown) => f.options!.find((o) => o.value === v)!.label;
  const display = (f: Field, raw: unknown): string => {
    if (isEmpty(raw)) return "Not provided";
    const v = normalise(f, raw);
    if (v === undefined) return "Invalid";
    data[f.id] = v;
    if (f.type === "choice") return label(f, v);
    if (f.type === "multi") return (v as string[]).map((x) => label(f, x)).join(", ");
    if (f.type === "checkbox") return v ? "Yes" : "No";
    return String(v);
  };
  const sections = visible(form, answers).filter((s) => s.fields.length > 0).map(({ step, fields }) => ({
    stepId: step.id,
    title: step.title,
    items: fields.map((f) => ({ fieldId: f.id, label: f.label, display: display(f, own(answers, f.id)) })),
  }));
  return { sections, canSubmit: validateForm(form, answers).length === 0, data };
}
