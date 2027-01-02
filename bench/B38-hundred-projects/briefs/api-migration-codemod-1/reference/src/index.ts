function scan(s: string): { mask: string; comments: number } {
  const out = s.split("");
  let comments = 0;
  const blank = (a: number, b: number) => {
    for (let k = a; k < b; k++) if (out[k] !== "\n" && out[k] !== "\r") out[k] = " ";
  };
  const eol = (c: string) => c === "\n" || c === "\r";
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === "/" && (s[i + 1] === "/" || s[i + 1] === "*")) {
      let j: number;
      if (s[i + 1] === "/") {
        j = i + 2;
        while (j < s.length && !eol(s[j])) j++;
      } else {
        const k = s.indexOf("*/", i + 2);
        j = k < 0 ? s.length : k + 2;
      }
      blank(i, j);
      comments++;
      i = j;
    } else if (c === "'" || c === '"' || c === "`") {
      let j = i + 1;
      while (j < s.length && s[j] !== c && (c === "`" || !eol(s[j]))) j += s[j] === "\\" ? 2 : 1;
      j = Math.min(j, s.length);
      blank(i + 1, j);
      i = s[j] === c ? j + 1 : j;
    } else i++;
  }
  return { mask: out.join(""), comments };
}

export function maskNonCode(source: string): string {
  return scan(source).mask;
}

export function offsetToPosition(source: string, offset: number) {
  if (!Number.isInteger(offset) || offset < 0 || offset > source.length) throw new RangeError("offset");
  const lines = source.slice(0, offset).split("\n");
  return { line: lines.length, column: lines[lines.length - 1].length + 1 };
}

export function applyEdits(source: string, edits: { start: number; end: number; text: string }[]): string {
  for (const { start, end } of edits) {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end > source.length)
      throw new RangeError("bad range");
  }
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  let out = "";
  let pos = 0;
  for (const e of sorted) {
    if (e.start < pos) throw new RangeError("overlap");
    out += source.slice(pos, e.start) + e.text;
    pos = e.end;
  }
  return out + source.slice(pos);
}

export function splitArguments(text: string): string[] {
  const mask = maskNonCode(text);
  const close: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
  const stack: string[] = [];
  const parts: string[] = [];
  let last = 0;
  for (let i = 0; i < mask.length; i++) {
    const c = mask[i];
    if (Object.hasOwn(close, c)) stack.push(close[c]);
    else if (c === ")" || c === "]" || c === "}") {
      if (stack.pop() !== c) throw new SyntaxError("mismatched bracket");
    } else if (c === "," && stack.length === 0) {
      parts.push(text.slice(last, i).trim());
      last = i + 1;
    }
  }
  if (stack.length) throw new SyntaxError("unclosed bracket");
  const tail = text.slice(last).trim();
  if (tail) parts.push(tail);
  if (parts.some((p) => !p)) throw new SyntaxError("empty argument");
  return parts;
}

export function findCalls(source: string, callee: string) {
  const mask = maskNonCode(source);
  const calls: { start: number; openParen: number; end: number; args: string[] }[] = [];
  for (let start = mask.indexOf(callee); start >= 0; start = mask.indexOf(callee, start + 1)) {
    const before = mask.slice(0, start);
    if (/[A-Za-z0-9_$]$/.test(before)) continue;
    if (before.endsWith(".") && !before.endsWith("...")) continue;
    if (/(^|[^A-Za-z0-9_$.])function\s+$/.test(before)) continue;
    let p = start + callee.length;
    while (/\s/.test(mask[p] ?? "")) p++;
    if (mask[p] !== "(") continue;
    let depth = 0;
    for (let i = p; i < mask.length; i++) {
      if (mask[i] === "(") depth++;
      else if (mask[i] === ")" && --depth === 0) {
        calls.push({ start, openParen: p, end: i + 1, args: splitArguments(source.slice(p + 1, i)) });
        break;
      }
    }
  }
  return calls;
}

export function callsToOptions(source: string, rule: { callee: string; newCallee?: string; params: string[] }) {
  const name = rule.newCallee ?? rule.callee;
  const calls = findCalls(source, rule.callee);
  let changed = 0;
  const skipped: number[] = [];

  // Rewrites source[from, to), handling the outermost calls in it and recursing into them.
  const render = (from: number, to: number): string => {
    let out = "";
    let pos = from;
    for (const call of calls) {
      if (call.start < pos || call.end > to) continue;
      out += source.slice(pos, call.start) + renderCall(call);
      pos = call.end;
    }
    return out + source.slice(pos, to);
  };

  const renderCall = (call: (typeof calls)[number]): string => {
    const { start, openParen, end, args } = call;
    const skip =
      args.length > rule.params.length ||
      args.some((a) => a.startsWith("...") || scan(a).comments > 0) ||
      (args.length === 1 && args[0].startsWith("{"));
    if (skip) {
      skipped.push(start);
      return source.slice(start, openParen + 1) + render(openParen + 1, end - 1) + ")";
    }
    let cursor = openParen + 1;
    const props: string[] = [];
    args.forEach((arg, i) => {
      const at = source.indexOf(arg, cursor);
      cursor = at + arg.length;
      const value = render(at, cursor);
      const key = rule.params[i];
      if (value !== "undefined") props.push(value === key ? key : `${key}: ${value}`);
    });
    const list = props.length ? `({ ${props.join(", ")} })` : "()";
    const result = name + source.slice(start + rule.callee.length, openParen) + list;
    if (result !== source.slice(start, end)) changed++;
    return result;
  };

  const code = render(0, source.length);
  return { code, changed, skipped: skipped.sort((a, b) => a - b) };
}

export function migrateImports(source: string, rule: { from: string; to: string; names: Record<string, string> }) {
  const mask = maskNonCode(source);
  let count = 0;
  const re = /^([ \t]*)import(\s+type)?\s*\{([^}]*)\}\s*from\s*(['"])([^'"\n]*)\4([ \t]*;)?/gm;
  const code = source.replace(re, (match, indent, type, list, quote, mod, semi, offset) => {
    if (mask[offset + indent.length] !== "i" || mod !== rule.from || /\/\/|\/\*/.test(list)) return match;
    const specs = (list as string)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => {
        const words = s.split(/\s+/);
        let prefix = "";
        if (words[0] === "type" && (words.length === 2 || words.length === 4)) {
          prefix = "type ";
          words.shift();
        }
        const imported = words[0];
        const local = words[2] ?? imported;
        const next = Object.hasOwn(rule.names, imported) ? rule.names[imported] : imported;
        return prefix + (next === local ? next : `${next} as ${local}`);
      });
    count++;
    const head = `import ${type ? "type " : ""}{ ${[...new Set(specs)].join(", ")} }`;
    return `${indent}${head} from ${quote}${rule.to}${quote}${semi ? ";" : ""}`;
  });
  return { code, count };
}
