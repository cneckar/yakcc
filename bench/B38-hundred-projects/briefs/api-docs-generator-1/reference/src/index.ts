export type Kind = "function" | "class" | "interface" | "type" | "enum" | "variable";

export function parseDocComment(comment: string) {
  const t = comment.trim();
  if (!t.startsWith("/**") || !t.endsWith("*/")) throw new TypeError("not a doc comment");
  const lines = t.slice(3, -2).split("\n").map((l) => l.replace(/^\s*\*? ?/, "").trimEnd());
  const main: string[] = [];
  const blocks: { tag: string; first: string; rest: string[] }[] = [];
  let fence = false;
  for (const line of lines) {
    const m = fence ? null : /^\s*@([A-Za-z]\S*)(.*)$/.exec(line);
    if (line.trim().startsWith("```")) fence = !fence;
    if (m) blocks.push({ tag: m[1], first: m[2].trim(), rest: [] });
    else if (blocks.length) blocks[blocks.length - 1].rest.push(line);
    else main.push(line);
  }
  const trimBlank = (a: string[]) => {
    const c = [...a];
    while (c.length && !c[0].trim()) c.shift();
    while (c.length && !c[c.length - 1].trim()) c.pop();
    return c;
  };
  const body = trimBlank(main);
  let cut = body.findIndex((l) => !l.trim());
  if (cut < 0) cut = body.length;
  const out = {
    summary: body.slice(0, cut).map((l) => l.trim()).join(" "),
    description: trimBlank(body.slice(cut)).join("\n"),
    params: [] as { name: string; description: string }[],
    returns: null as string | null,
    deprecated: null as string | null,
    examples: [] as string[],
  };
  for (const b of blocks) {
    const joined = [b.first, ...b.rest].map((l) => l.trim()).filter(Boolean).join(" ");
    if (b.tag === "param") {
      const words = joined.split(/\s+/).filter(Boolean);
      const name = words.shift();
      if (words[0] === "-") words.shift();
      if (name) out.params.push({ name, description: words.join(" ") });
    } else if (b.tag === "returns" || b.tag === "return") out.returns = joined;
    else if (b.tag === "deprecated") out.deprecated = joined;
    else if (b.tag === "example") {
      const ex = trimBlank([b.first, ...b.rest]).join("\n");
      if (ex) out.examples.push(ex);
    }
  }
  return out;
}

const DECL = /^export\s+(?:default\s+)?(?:declare\s+)?(const\s+enum\s+|(?:async\s+)?function(?:\s*\*\s*|\s+)|(?:abstract\s+)?class\s+|(?:interface|type|enum|const|let|var)\s+)([A-Za-z_$][A-Za-z0-9_$]*)/;

export function extractExports(source: string) {
  const out: { name: string; kind: Kind; line: number; comment: string | null }[] = [];
  let open = false;
  let doc: string[] | null = null;
  let ready: string | null = null;
  source.split("\n").forEach((line, i) => {
    const startsInside = open;
    const pending = ready;
    ready = null;
    let pos = 0;
    let docStart = 0;
    for (;;) {
      if (!open) {
        const s = line.indexOf("/*", pos);
        const slash = line.indexOf("//", pos);
        if (s < 0 || (slash >= 0 && slash < s)) break;
        open = true;
        if (line.startsWith("/**", s) && !line.slice(0, s).trim()) { doc = []; docStart = s; }
        else doc = null;
        pos = s + 2;
      } else {
        const e = line.indexOf("*/", pos);
        if (e < 0) { doc?.push(line.slice(docStart)); break; }
        open = false;
        pos = e + 2;
        if (doc && !line.slice(pos).trim()) ready = [...doc, line.slice(docStart, pos)].join("\n");
        doc = null;
      }
    }
    if (startsInside) return;
    const m = DECL.exec(line);
    if (!m) return;
    const words = m[1];
    const kind: Kind = /enum/.test(words) ? "enum"
      : /function/.test(words) ? "function"
      : /class/.test(words) ? "class"
      : /interface/.test(words) ? "interface"
      : /type/.test(words) ? "type" : "variable";
    const prev = kind === "function" ? out.find((d) => d.kind === kind && d.name === m[2]) : undefined;
    if (prev) prev.comment ??= pending;
    else out.push({ name: m[2], kind, line: i + 1, comment: pending });
  });
  return out;
}

export type TypeNode =
  | { kind: "name"; name: string; args?: TypeNode[] }
  | { kind: "array"; element: TypeNode }
  | { kind: "union"; types: TypeNode[] }
  | { kind: "intersection"; types: TypeNode[] }
  | { kind: "function"; params: { name: string; type: TypeNode; optional?: boolean }[]; returns: TypeNode }
  | { kind: "object"; properties: { name: string; type: TypeNode; optional?: boolean; readonly?: boolean }[] };

const collapse = (t: TypeNode): TypeNode =>
  (t.kind === "union" || t.kind === "intersection") && t.types.length === 1 ? collapse(t.types[0]) : t;

function wrap(t: TypeNode, kinds: string[]): string {
  const c = collapse(t);
  const s = formatType(c);
  const empty = (c.kind === "union" || c.kind === "intersection") && c.types.length === 0;
  return !empty && kinds.includes(c.kind) ? `(${s})` : s;
}

export function formatType(type: TypeNode): string {
  const t = collapse(type);
  switch (t.kind) {
    case "name": return t.args?.length ? `${t.name}<${t.args.map(formatType).join(", ")}>` : t.name;
    case "array": return `${wrap(t.element, ["union", "intersection", "function"])}[]`;
    case "union": return t.types.length ? [...new Set(t.types.map((m) => wrap(m, ["function"])))].join(" | ") : "never";
    case "intersection": return t.types.length ? t.types.map((m) => wrap(m, ["union", "function"])).join(" & ") : "unknown";
    case "function":
      return `(${t.params.map((p) => `${p.name}${p.optional ? "?" : ""}: ${formatType(p.type)}`).join(", ")}) => ${formatType(t.returns)}`;
    case "object": {
      if (!t.properties.length) return "{}";
      const props = t.properties.map((p) => {
        const n = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(p.name) ? p.name : JSON.stringify(p.name);
        return `${p.readonly ? "readonly " : ""}${n}${p.optional ? "?" : ""}: ${formatType(p.type)}`;
      });
      return `{ ${props.join("; ")} }`;
    }
  }
}

export interface FunctionInfo {
  name: string;
  typeParams?: { name: string; constraint?: TypeNode; default?: TypeNode }[];
  params: { name: string; type: TypeNode; optional?: boolean; rest?: boolean; defaultValue?: string }[];
  returns: TypeNode;
}

export function formatSignature(fn: FunctionInfo, maxWidth = 80): string {
  const generics = (fn.typeParams ?? []).map((g) =>
    g.name + (g.constraint ? ` extends ${formatType(g.constraint)}` : "") + (g.default ? ` = ${formatType(g.default)}` : ""));
  const head = `function ${fn.name}${generics.length ? `<${generics.join(", ")}>` : ""}(`;
  const params = fn.params.map((p) => {
    const dflt = p.defaultValue !== undefined;
    return `${p.rest ? "..." : ""}${p.name}${p.optional && !dflt ? "?" : ""}: ${formatType(p.type)}${dflt ? ` = ${p.defaultValue}` : ""}`;
  });
  const tail = `): ${formatType(fn.returns)}`;
  const one = head + params.join(", ") + tail;
  if (one.length <= maxWidth || !params.length) return one;
  return [head, ...params.map((p, i) => `  ${p}${fn.params[i].rest ? "" : ","}`), tail].join("\n");
}

export function assignAnchors(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "symbol";
    let a = base;
    for (let n = 1; used.has(a); n++) a = `${base}-${n}`;
    used.add(a);
    return a;
  });
}

export function resolveLinks(text: string, anchors: Record<string, string>) {
  const unresolved = new Set<string>();
  const out = text.replace(/(`[^`]*`)|\{@link\s+([^\s|}`]+)(?:(?:\s*\||\s)([^}`]*))?\}/g,
    (all: string, code?: string, target?: string, raw?: string) => {
      if (code || !target) return all;
      const label = raw?.trim() || target;
      if (/^https?:\/\//.test(target)) return `[${label}](${target})`;
      if (Object.hasOwn(anchors, target)) return `[${label}](#${anchors[target]})`;
      unresolved.add(target);
      return label;
    });
  return { text: out, unresolved: [...unresolved] };
}

export function groupSymbols(symbols: { name: string; kind: Kind; deprecated?: boolean }[]) {
  const groups: [Kind, string][] = [["class", "Classes"], ["interface", "Interfaces"], ["type", "Types"],
    ["enum", "Enums"], ["function", "Functions"], ["variable", "Variables"]];
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return groups.flatMap(([kind, title]) => {
    const names = symbols.filter((s) => s.kind === kind)
      .sort((a, b) => Number(!!a.deprecated) - Number(!!b.deprecated)
        || cmp(a.name.toLowerCase(), b.name.toLowerCase()) || cmp(a.name, b.name))
      .map((s) => s.name);
    return names.length ? [{ title, names }] : [];
  });
}
