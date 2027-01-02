type PM = "npm" | "yarn" | "pnpm" | "bun";
type Obj = Record<string, unknown>;

export function detectPackageManager(ua: string | undefined): { name: PM; version: string | null } {
  const token = (ua ?? "").trim().split(/\s+/)[0]!;
  const i = token.indexOf("/");
  const name = i < 0 ? token : token.slice(0, i);
  if (!["npm", "yarn", "pnpm", "bun"].includes(name)) return { name: "npm", version: null };
  return { name: name as PM, version: i < 0 ? null : token.slice(i + 1) || null };
}

export function mapTemplatePath(p: string): string {
  const bad = (s: string) => s === "." || s === "..";
  const parts = p.split("/");
  if (p.includes("\\") || parts.some((s) => s === "" || bad(s))) throw new Error(`bad path: ${p}`);
  const last = parts.length - 1;
  if (parts[last]!.length > 5 && parts[last]!.endsWith(".tmpl")) parts[last] = parts[last]!.slice(0, -5);
  const out = parts.map((s) => (/^_[^_]/.test(s) ? "." + s.slice(1) : s));
  if (out.some(bad)) throw new Error(`bad result: ${p}`);
  return out.join("/");
}

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function merge(target: Obj, src: Obj): void {
  for (const [k, v] of Object.entries(src)) {
    const cur = target[k];
    if (v === null) delete target[k];
    else if (isObj(v)) {
      const next = isObj(cur) ? cur : {};
      merge(next, v);
      target[k] = next;
    } else if (Array.isArray(v) && Array.isArray(cur)) {
      const seen = new Map<string, unknown>();
      for (const x of [...cur, ...v]) if (!seen.has(JSON.stringify(x))) seen.set(JSON.stringify(x), x);
      target[k] = structuredClone([...seen.values()]);
    } else target[k] = structuredClone(v);
  }
}

export function mergePackageJson(base: Obj, fragments: Obj[]): Obj {
  const out = structuredClone(base);
  for (const f of fragments) merge(out, f);
  const deps = out.dependencies;
  const dev = out.devDependencies;
  if (isObj(deps) && isObj(dev)) for (const k of Object.keys(deps)) delete dev[k];
  for (const k of ["dependencies", "devDependencies", "peerDependencies"]) {
    const s = out[k];
    if (!isObj(s)) continue;
    if (!Object.keys(s).length) delete out[k];
    else out[k] = Object.fromEntries(Object.keys(s).sort().map((n) => [n, s[n]]));
  }
  return out;
}

export function mergeIgnoreFile(existing: string, additions: string[]): string {
  const lines = existing.split(/\r?\n/);
  while (lines.length && !lines.at(-1)!.trim()) lines.pop();
  const seen = new Set(lines.map((l) => l.trim()));
  for (const a of additions) {
    const t = a.trim();
    if (t && !seen.has(t)) {
      seen.add(t);
      lines.push(t);
    }
  }
  return lines.length ? lines.join("\n") + "\n" : "";
}

type Action = "create" | "unchanged" | "skip" | "overwrite";

export function planWrites(
  files: { path: string; content: string }[],
  existing: Record<string, string>,
  policy: "abort" | "skip" | "overwrite",
): { path: string; action: Action }[] {
  const seen = new Set<string>();
  const conflicts: string[] = [];
  const norm = (s: string) => s.replace(/\r\n/g, "\n");
  const out = files.map(({ path, content }) => {
    if (seen.has(path)) throw new Error(`duplicate: ${path}`);
    seen.add(path);
    let action: Action = "create";
    if (Object.hasOwn(existing, path)) {
      if (norm(existing[path]!) === norm(content)) action = "unchanged";
      else {
        conflicts.push(path);
        action = policy === "overwrite" ? "overwrite" : "skip";
      }
    }
    return { path, action };
  });
  if (policy === "abort" && conflicts.length) throw new Error(`conflicts: ${conflicts.join(", ")}`);
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}

type Dir = Map<string, Dir | null>;

export function renderTree(paths: string[]): string {
  const root: Dir = new Map();
  for (const p of paths) {
    const parts = p.split("/");
    const file = parts.pop()!;
    let d = root;
    for (const s of parts) {
      let next = d.get(s);
      if (next === null) throw new Error(`file and directory: ${s}`);
      if (!next) d.set(s, (next = new Map()));
      d = next;
    }
    if (d.get(file)) throw new Error(`file and directory: ${p}`);
    d.set(file, null);
  }
  const lines: string[] = [];
  const walk = (d: Dir, indent: string) => {
    const names = [...d.keys()].sort((a, b) => Number(!d.get(a)) - Number(!d.get(b)) || (a < b ? -1 : 1));
    names.forEach((n, i) => {
      const last = i === names.length - 1;
      const child = d.get(n);
      lines.push(indent + (last ? "└── " : "├── ") + n + (child ? "/" : ""));
      if (child) walk(child, indent + (last ? "    " : "│   "));
    });
  };
  walk(root, "");
  return lines.join("\n");
}

export function nextSteps(o: {
  projectDir: string;
  packageManager: PM;
  installed: boolean;
  scripts: Record<string, string>;
}): string[] {
  const pm = o.packageManager;
  const out: string[] = [];
  if (o.projectDir !== ".") {
    const d = o.projectDir;
    out.push("cd " + (/[^A-Za-z0-9._\/-]/.test(d) ? `'${d.replaceAll("'", () => "'\\''")}'` : d));
  }
  if (!o.installed) out.push(pm === "yarn" ? "yarn" : `${pm} install`);
  const s = ["dev", "start"].find((n) => Object.hasOwn(o.scripts, n));
  if (s) {
    if (pm === "bun" || (pm === "npm" && s === "dev")) out.push(`${pm} run ${s}`);
    else out.push(`${pm} ${s}`);
  }
  return out;
}
