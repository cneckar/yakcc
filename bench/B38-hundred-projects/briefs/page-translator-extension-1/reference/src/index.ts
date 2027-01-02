export type PageNode =
  | { type: "text"; value: string }
  | { type: "element"; tag: string; attrs?: Record<string, string>; children: PageNode[] };

type Segment = { path: number[]; text: string; leading: string; trailing: string };
type Point = { node: number; offset: number };

const SKIP = new Set(["script", "style", "noscript", "code", "pre", "textarea"]);

function edges(v: string) {
  return {
    leading: v.slice(0, v.length - v.trimStart().length),
    trailing: v.slice(v.trimEnd().length),
  };
}

export function collectSegments(root: PageNode): Segment[] {
  const out: Segment[] = [];
  const walk = (node: PageNode, path: number[], on: boolean) => {
    if (node.type === "text") {
      if (on && /\p{L}/u.test(node.value)) out.push({ path, text: node.value.trim(), ...edges(node.value) });
      return;
    }
    if (SKIP.has(node.tag.toLowerCase())) return;
    const t = node.attrs?.translate?.toLowerCase();
    let next = on;
    if (t === "yes") next = true;
    else if (t === "no" || (node.attrs?.class ?? "").split(/\s+/).includes("notranslate")) next = false;
    node.children.forEach((c, i) => walk(c, [...path, i], next));
  };
  walk(root, [], true);
  return out;
}

export function applyTranslations(root: PageNode, translations: { path: number[]; text: string }[]): PageNode {
  const copy = structuredClone(root);
  for (const { path, text } of translations) {
    let node: PageNode | undefined = copy;
    for (const i of path) node = node?.type === "element" ? node.children[i] : undefined;
    if (node?.type !== "text") throw new RangeError("path does not lead to a text node");
    const { leading, trailing } = edges(node.value);
    node.value = leading + text.trim() + trailing;
  }
  return copy;
}

export function extractSelection(texts: string[], start: Point, end: Point) {
  for (const p of [start, end]) {
    if (!Number.isInteger(p.node) || p.node < 0 || p.node >= texts.length) throw new RangeError("node");
    if (!Number.isInteger(p.offset) || p.offset < 0 || p.offset > texts[p.node].length) throw new RangeError("offset");
  }
  const backwards = end.node < start.node || (end.node === start.node && end.offset < start.offset);
  const [a, b] = backwards ? [end, start] : [start, end];
  const out: { node: number; from: number; to: number; text: string }[] = [];
  for (let node = a.node; node <= b.node; node++) {
    let from = node === a.node ? a.offset : 0;
    const raw = texts[node].slice(from, node === b.node ? b.offset : texts[node].length);
    const text = raw.trim();
    if (!text) continue;
    from += raw.length - raw.trimStart().length;
    out.push({ node, from, to: from + text.length, text });
  }
  return out;
}

const PROTECT =
  /https?:\/\/(?:\S*[^\s.,;:!?)\]"'])|[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}|\{[A-Za-z0-9_]+\}|⟦[0-9]+⟧/g;

export function protectTokens(text: string) {
  const tokens: string[] = [];
  const out = text.replace(PROTECT, (m) => `⟦${tokens.push(m) - 1}⟧`);
  return { text: out, tokens };
}

export function restoreTokens(translated: string, tokens: string[]) {
  const seen = new Set<number>();
  const text = translated.replace(/⟦\s*([0-9]+)\s*⟧/g, (m, d: string) => {
    const n = Number(d);
    if (n >= tokens.length) return m;
    seen.add(n);
    return tokens[n];
  });
  return { text, missing: tokens.map((_, i) => i).filter((i) => !seen.has(i)) };
}

function lastBreak(max: number, ok: (p: number) => boolean): number {
  for (let p = max; p > 0; p--) if (ok(p)) return p;
  return 0;
}

export function splitText(text: string, maxLength: number): string[] {
  if (!Number.isInteger(maxLength) || maxLength < 2) throw new RangeError("maxLength");
  const out: string[] = [];
  let rest = text;
  while (rest.length > maxLength) {
    const space = (p: number) => /\s/.test(rest[p - 1]);
    let p =
      lastBreak(maxLength, (p) => /[。！？]/.test(rest[p - 1]) || (space(p) && /[.!?。！？]$/.test(rest.slice(0, p).trimEnd()))) ||
      lastBreak(maxLength, space);
    if (!p) p = rest.codePointAt(maxLength - 1)! > 0xffff ? maxLength - 1 : maxLength;
    out.push(rest.slice(0, p));
    rest = rest.slice(p);
  }
  if (rest) out.push(rest);
  return out;
}

export function planBatches(texts: string[], cache: Record<string, string>, limits: { maxItems: number; maxChars: number }) {
  const { maxItems, maxChars } = limits;
  for (const n of [maxItems, maxChars]) if (!Number.isInteger(n) || n < 1) throw new RangeError("limits");
  const resolved = texts.map((t) => (Object.hasOwn(cache, t) ? cache[t] : null));
  const batches: string[][] = [];
  let size = 0;
  for (const t of new Set(texts.filter((_, i) => resolved[i] === null))) {
    const cur = batches.at(-1);
    if (!cur || cur.length >= maxItems || size + t.length > maxChars) {
      batches.push([t]);
      size = t.length;
    } else {
      cur.push(t);
      size += t.length;
    }
  }
  return { resolved, batches };
}

function language(tag: string): string {
  const [lang, ...rest] = tag.trim().replaceAll("_", "-").toLowerCase().split("-");
  if (lang !== "zh") return lang;
  const traditional =
    rest.includes("hant") || (!rest.includes("hans") && rest.some((s) => s === "tw" || s === "hk" || s === "mo"));
  return traditional ? "zh-hant" : "zh-hans";
}

export function needsTranslation(sourceLang: string | null | undefined, targetLang: string): boolean {
  if (!targetLang.trim()) throw new RangeError("targetLang");
  const s = sourceLang?.trim().toLowerCase();
  if (!s || s === "und" || s === "auto") return true;
  return language(s) !== language(targetLang);
}
