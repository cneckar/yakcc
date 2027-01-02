export interface CliArgs {
  projectName: string | null;
  template: string | null;
  yes: boolean;
  force: boolean;
  vars: Record<string, string>;
}

export function parseArgs(argv: string[]): CliArgs {
  let projectName: string | null = null;
  let template: string | null = null;
  let yes = false;
  let force = false;
  const vars = new Map<string, string>();
  let options = true;
  let i = 0;
  const value = (): string => {
    const v = argv[++i];
    if (v === undefined || v.startsWith("-")) throw new Error("missing value");
    return v;
  };
  const setTemplate = (v: string) => {
    if (!v) throw new Error("empty template");
    template = v;
  };
  const setVar = (v: string) => {
    const eq = v.indexOf("=");
    if (eq < 1) throw new Error("bad var");
    vars.set(v.slice(0, eq), v.slice(eq + 1));
  };
  for (; i < argv.length; i++) {
    const a = argv[i];
    if (options && a === "--") options = false;
    else if (!options || !a.startsWith("-")) {
      if (projectName !== null) throw new Error("extra argument");
      projectName = a;
    } else if (a === "-y" || a === "--yes") yes = true;
    else if (a === "-f" || a === "--force") force = true;
    else if (a === "-t" || a === "--template") setTemplate(value());
    else if (a.startsWith("--template=")) setTemplate(a.slice(11));
    else if (a === "--var") setVar(value());
    else if (a.startsWith("--var=")) setVar(a.slice(6));
    else throw new Error(`unknown option ${a}`);
  }
  return { projectName, template, yes, force, vars: Object.fromEntries(vars) };
}

const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();

export function toCases(input: string) {
  const words = input
    .replace(/([a-z0-9])(?=[A-Z])/g, "$1 ")
    .replace(/([A-Z])(?=[A-Z][a-z])/g, "$1 ")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  const lower = words.map((w) => w.toLowerCase());
  return {
    kebab: lower.join("-"),
    snake: lower.join("_"),
    camel: words.map((w, i) => (i ? cap(w) : w.toLowerCase())).join(""),
    pascal: words.map(cap).join(""),
    constant: words.map((w) => w.toUpperCase()).join("_"),
  };
}

export function validatePackageName(name: string): string[] {
  if (name === "") return ["empty"];
  const out: string[] = [];
  if (name.length > 214) out.push("too-long");
  if (/[A-Z]/.test(name)) out.push("uppercase");
  let parts = [name];
  if (name.startsWith("@")) {
    const m = /^@([^/]+)\/([^/]+)$/.exec(name);
    if (!m) return [...out, "invalid-scope"];
    parts = [m[1], m[2]];
  }
  if (/^[._]/.test(parts[parts.length - 1])) out.push("leading-dot-or-underscore");
  if (parts.some((p) => /[^A-Za-z0-9._-]/.test(p))) out.push("invalid-characters");
  if (name === "node_modules" || name === "favicon.ico") out.push("reserved");
  return out;
}

type Vars = Record<string, string | boolean>;

const FILTERS = ["kebab", "snake", "camel", "pascal", "constant", "upper", "lower"] as const;

function applyFilter(value: string, filter: (typeof FILTERS)[number]): string {
  if (filter === "upper") return value.toUpperCase();
  if (filter === "lower") return value.toLowerCase();
  return toCases(value)[filter];
}

export function renderTemplate(template: string, vars: Vars): string {
  const tag = /\{\{\s*(?:#if\s+([A-Za-z_]\w*)|(\/if)|([A-Za-z_]\w*)(?:\s*\|\s*([A-Za-z_]\w*))?)\s*\}\}/g;
  const stack: { parent: boolean; cond: boolean; elsed: boolean }[] = [];
  let active = true;
  let out = "";
  let last = 0;
  for (const m of template.matchAll(tag)) {
    if (active) out += template.slice(last, m.index);
    last = m.index + m[0].length;
    const [, ifName, end, name, filter] = m;
    if (ifName) {
      const v = Object.hasOwn(vars, ifName) ? vars[ifName] : false;
      const cond = v === true || (typeof v === "string" && v !== "");
      stack.push({ parent: active, cond, elsed: false });
      active = active && cond;
    } else if (end) {
      const frame = stack.pop();
      if (!frame) throw new Error("stray /if");
      active = frame.parent;
    } else if (name === "else" && !filter) {
      const frame = stack[stack.length - 1];
      if (!frame || frame.elsed) throw new Error("stray else");
      frame.elsed = true;
      active = frame.parent && !frame.cond;
    } else {
      const known = FILTERS.find((f) => f === filter);
      if (filter && !known) throw new Error("unknown filter");
      if (!active) continue;
      if (!Object.hasOwn(vars, name)) throw new Error(`missing ${name}`);
      const value = String(vars[name]);
      out += known ? applyFilter(value, known) : value;
    }
  }
  if (stack.length) throw new Error("unclosed #if");
  return out + template.slice(last);
}

export interface Question {
  name: string;
  type: "text" | "confirm" | "select";
  default?: string | boolean;
  choices?: string[];
  when?: { name: string; equals: string | boolean };
}

function convert(q: Question, raw: string): string | boolean | undefined {
  if (q.type === "text") return raw;
  if (q.type === "confirm") {
    const l = raw.toLowerCase();
    if (["y", "yes", "true"].includes(l)) return true;
    if (["n", "no", "false"].includes(l)) return false;
    return undefined;
  }
  const choices = q.choices ?? [];
  if (choices.includes(raw)) return raw;
  return /^\d+$/.test(raw) ? choices[Number(raw) - 1] : undefined;
}

export function resolveAnswers(questions: Question[], input: Record<string, string>, useDefaults: boolean) {
  const answers: Vars = {};
  const missing: string[] = [];
  const invalid: string[] = [];
  for (const q of questions) {
    if (q.when && !(Object.hasOwn(answers, q.when.name) && answers[q.when.name] === q.when.equals)) continue;
    const has = Object.hasOwn(input, q.name);
    const raw = has ? input[q.name].trim() : "";
    if (raw === "") {
      if ((has || useDefaults) && q.default !== undefined) answers[q.name] = q.default;
      else missing.push(q.name);
      continue;
    }
    const v = convert(q, raw);
    if (v === undefined) invalid.push(q.name);
    else answers[q.name] = v;
  }
  return { answers, missing, invalid };
}

export interface PlannedFile {
  path: string;
  content: string;
  action: "create" | "overwrite" | "skip";
}

export function planFiles(
  files: { path: string; content: string }[],
  vars: Vars,
  existing: string[],
  force: boolean,
): PlannedFile[] {
  const out = new Map<string, PlannedFile>();
  for (const file of files) {
    const segments = renderTemplate(file.path, vars).split("/");
    let last = segments.pop()!;
    const isTemplate = last.endsWith(".tmpl");
    if (isTemplate) last = last.slice(0, -5);
    segments.push(last);
    if (segments.includes("")) continue;
    if (segments.some((s) => s === "." || s === "..")) throw new Error("unsafe path");
    if (last === "_gitignore" || last === "_npmrc") segments[segments.length - 1] = "." + last.slice(1);
    const path = segments.join("/");
    if (out.has(path)) throw new Error("duplicate path");
    const content = isTemplate ? renderTemplate(file.content, vars) : file.content;
    const action = !existing.includes(path) ? "create" : force ? "overwrite" : "skip";
    out.set(path, { path, content, action });
  }
  return [...out.keys()].sort().map((k) => out.get(k)!);
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

const canon = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (isObj(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));

function merge(base: Obj, overlay: Obj): Obj {
  const out: Obj = structuredClone(base);
  for (const [k, v] of Object.entries(overlay)) {
    const cur = out[k];
    if (v === null) delete out[k];
    else if (isObj(v)) out[k] = merge(isObj(cur) ? cur : {}, v);
    else if (Array.isArray(v) && Array.isArray(cur)) {
      const seen = new Map<string, unknown>();
      for (const e of [...cur, ...v]) if (!seen.has(canon(e))) seen.set(canon(e), structuredClone(e));
      out[k] = [...seen.values()];
    } else out[k] = structuredClone(v);
  }
  return out;
}

export function mergePackageJson(base: Obj, overlay: Obj): Obj {
  const out = merge(base, overlay);
  for (const k of ["dependencies", "devDependencies", "peerDependencies"]) {
    const v = out[k];
    if (isObj(v)) out[k] = Object.fromEntries(Object.keys(v).sort().map((n) => [n, v[n]]));
  }
  return out;
}
