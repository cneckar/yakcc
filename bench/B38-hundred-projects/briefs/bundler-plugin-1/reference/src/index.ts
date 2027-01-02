export function parseModuleId(id: string) {
  const virtual = id.startsWith("\0");
  let rest = virtual ? id.slice(1) : id;
  let hash = "";
  const h = rest.indexOf("#", 1);
  if (h !== -1) { hash = rest.slice(h + 1); rest = rest.slice(0, h); }
  const q = rest.indexOf("?");
  const path = q === -1 ? rest : rest.slice(0, q);
  const pairs = (q === -1 ? "" : rest.slice(q + 1)).split("&").filter(Boolean).map((p): [string, string] => {
    const e = p.indexOf("=");
    return e === -1 ? [p, ""] : [p.slice(0, e), p.slice(e + 1)];
  });
  return { path, query: Object.fromEntries(pairs) as Record<string, string>, hash, virtual };
}

const segment = (s: string): string =>
  s.replace(/\{([^}]*)\}|\*|\?|[.+^$()|[\]\\{}]/g, (m, alts: string | undefined) => {
    if (alts !== undefined) return `(?:${alts.split(",").map(segment).join("|")})`;
    return m === "*" ? "[^/]*" : m === "?" ? "[^/]" : "\\" + m;
  });

function glob(pattern: string): (path: string) => boolean {
  const parts = pattern.split("/");
  const source = parts.map((p, i) => {
    const last = i === parts.length - 1;
    if (p === "**") return last ? ".*" : "(?:[^/]*/)*";
    return segment(p) + (last ? "" : "/");
  }).join("");
  const re = new RegExp(`^${source}$`);
  return (path) => re.test(pattern.includes("/") ? path : path.slice(path.lastIndexOf("/") + 1));
}

export function createFilter(options: { include?: string | string[]; exclude?: string | string[] }) {
  const include = [options.include ?? []].flat().map(glob);
  const exclude = [options.exclude ?? []].flat().map(glob);
  return (id: string): boolean => {
    if (id.startsWith("\0")) return false;
    const { path } = parseModuleId(id.replaceAll("\\", "/"));
    if (exclude.some((m) => m(path))) return false;
    return include.length === 0 || include.some((m) => m(path));
  };
}

export function resolveAlias(specifier: string, aliases: { find: string; replacement: string }[]): string | null {
  if (specifier.startsWith("\0")) return null;
  const cut = [specifier.indexOf("?"), specifier.indexOf("#", 1)].filter((i) => i !== -1);
  const at = cut.length ? Math.min(...cut) : specifier.length;
  const path = specifier.slice(0, at);
  for (const { find, replacement } of aliases) {
    const exact = find.endsWith("$");
    const key = exact ? find.slice(0, -1) : find;
    if (path !== key && (exact || !path.startsWith(key + "/"))) continue;
    let rest = path.slice(key.length);
    if (replacement.endsWith("/") && rest.startsWith("/")) rest = rest.slice(1);
    return replacement + rest + specifier.slice(at);
  }
  return null;
}

export function formatFileName(pattern: string, asset: { path: string; hash: string }): string {
  const path = asset.path.replaceAll("\\", "/");
  const slash = path.lastIndexOf("/");
  const file = path.slice(slash + 1);
  const dot = file.lastIndexOf(".");
  const extname = dot > 0 ? file.slice(dot) : "";
  const values: Record<string, string> = {
    name: file.slice(0, file.length - extname.length),
    ext: extname.slice(1),
    extname,
    dir: slash === -1 ? "" : path.slice(0, slash),
    hash: asset.hash,
  };
  return pattern.replace(/\[([^\]]*)\]/g, (match, key: string) => {
    if (Object.hasOwn(values, key)) return values[key];
    const n = /^hash:(\d+)$/.exec(key);
    if (n && Number(n[1]) > 0) return asset.hash.slice(0, Number(n[1]));
    throw new Error(`Unknown placeholder ${match}`);
  }).replace(/\/{2,}/g, "/").replace(/^\//, "");
}

export function applyEdits(code: string, edits: { start: number; end: number; content: string }[]): string {
  for (const { start, end } of edits) {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end || end > code.length) {
      throw new RangeError("Invalid edit range");
    }
  }
  const sorted = [...edits].sort((a, b) => a.start - b.start || Number(a.end > a.start) - Number(b.end > b.start));
  let out = "";
  let done = 0;
  for (const { start, end, content } of sorted) {
    if (start < done) throw new Error("Overlapping edits");
    out += code.slice(done, start) + content;
    done = end;
  }
  return out + code.slice(done);
}

export function offsetToPosition(code: string, offset: number) {
  if (!Number.isInteger(offset) || offset < 0 || offset > code.length) throw new RangeError("Bad offset");
  const lines = code.slice(0, offset).split("\n");
  return { line: lines.length, column: lines[lines.length - 1].length };
}

const skipped = /'(?:\\[\s\S]|[^'\\])*'?|"(?:\\[\s\S]|[^"\\])*"?|`(?:\\[\s\S]|[^`\\])*`?|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/y;
const ident = /[A-Za-z0-9_$]/;

export function replaceDefines(code: string, defines: Record<string, string>) {
  const keys = Object.keys(defines).sort((a, b) => b.length - a.length);
  let out = "";
  let count = 0;
  let i = 0;
  while (i < code.length) {
    skipped.lastIndex = i;
    const skip = skipped.exec(code);
    if (skip) { out += skip[0]; i += skip[0].length; continue; }
    const prev = code[i - 1] ?? "";
    const boundary = !ident.test(prev) && (prev !== "." || code.slice(i - 3, i) === "...");
    const key = boundary
      ? keys.find((k) => code.startsWith(k, i) && !ident.test(code[i + k.length] ?? ""))
      : undefined;
    if (key !== undefined) {
      const assigned = /^\s*=(?!=)/.test(code.slice(i + key.length));
      out += assigned ? key : defines[key];
      if (!assigned) count++;
      i += key.length;
    } else {
      out += code[i++];
    }
  }
  return { code: out, count };
}

export interface Plugin {
  name: string;
  enforce?: "pre" | "post";
  filter?: (id: string) => boolean;
  transform?: (code: string, id: string) => string | { code: string } | null | undefined;
}

export function runTransforms(plugins: Plugin[], code: string, id: string) {
  if (new Set(plugins.map((p) => p.name)).size !== plugins.length) throw new Error("Duplicate plugin name");
  const rank = (p: Plugin) => (p.enforce === "pre" ? 0 : p.enforce === "post" ? 2 : 1);
  const applied: string[] = [];
  for (const plugin of [...plugins].sort((a, b) => rank(a) - rank(b))) {
    if (!plugin.transform || plugin.filter?.(id) === false) continue;
    let result;
    try {
      result = plugin.transform(code, id);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`[plugin ${plugin.name}] ${message}`, { cause: error });
    }
    if (result === null || result === undefined) continue;
    code = typeof result === "string" ? result : result.code;
    applied.push(plugin.name);
  }
  return { code, applied };
}
