export type Run = { id: string; text: string };
export type PageNode =
  | { type: "text"; id: string; text: string }
  | { type: "element"; tag: string; attrs?: Record<string, string>; children: PageNode[] };
export type UndoEntry = { id: string; original: string; applied: string };
export type Point = { id: string; offset: number };
export type Slice = { id: string; start: number; end: number; text: string };
export type Size = { width: number; height: number };
export type Rect = Size & { x: number; y: number };
export type SiteRule = { pattern: string; action: "always" | "never" };

const BLOCK = new Set("address article aside blockquote body dd div dl dt figcaption figure footer h1 h2 h3 h4 h5 h6 header li main nav ol p pre section table tbody td th thead tr ul".split(" "));
const SKIP = new Set(["script", "style", "noscript", "code", "pre", "textarea"]);

export function collectBlocks(root: PageNode): Run[][] {
  const out: Run[][] = [];
  let cur: Run[] = [];
  const flush = () => {
    if (cur.some((r) => /\p{L}/u.test(r.text))) out.push(cur);
    cur = [];
  };
  const walk = (n: PageNode) => {
    if (n.type === "text") {
      if (n.text !== "") cur.push({ id: n.id, text: n.text });
      return;
    }
    const tag = n.tag.toLowerCase();
    const a = n.attrs ?? {};
    const breaks = BLOCK.has(tag) || tag === "br";
    if (breaks) flush();
    const skipped = SKIP.has(tag) || a.translate === "no" || a.contenteditable === "" ||
      a.contenteditable === "true" || (a.class ?? "").split(/\s+/).includes("notranslate");
    if (!skipped) n.children.forEach(walk);
    if (breaks) flush();
  };
  walk(root);
  flush();
  return out;
}

export function encodeRuns(texts: string[]): string {
  return texts
    .map((t, i) => `<${i}>${t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</${i}>`)
    .join("");
}

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&" };

export function decodeRuns(encoded: string, count: number): string[] | null {
  if (!Number.isInteger(count) || count < 0) throw new RangeError("bad count");
  const found = new Map<number, string>();
  const pair = /\s*<(0|[1-9]\d*)>([^<>]*)<\/\1>/y;
  let pos = 0;
  for (let m = pair.exec(encoded); m; m = pair.exec(encoded)) {
    const i = Number(m[1]);
    if (i >= count || found.has(i)) return null;
    found.set(i, m[2]!.replace(/&(lt|gt|amp);/g, (_, e: string) => ENTITIES[e]!));
    pos = pair.lastIndex;
  }
  if (encoded.slice(pos).trim() !== "" || found.size !== count) return null;
  return Array.from({ length: count }, (_, i) => found.get(i)!);
}

export function applyTranslations(nodes: Run[], translations: Record<string, string>) {
  const undo: UndoEntry[] = [];
  const result = nodes.map(({ id, text }) => {
    const t = Object.hasOwn(translations, id) ? translations[id]!.trim() : "";
    if (!t || !text.trim()) return { id, text };
    const lead = text.slice(0, text.length - text.trimStart().length);
    const applied = lead + t + text.slice(text.trimEnd().length);
    if (applied !== text) undo.push({ id, original: text, applied });
    return { id, text: applied };
  });
  return { nodes: result, undo };
}

export function restoreOriginals(nodes: Run[], undo: UndoEntry[]): Run[] {
  const byId = new Map(undo.map((u) => [u.id, u]));
  return nodes.map(({ id, text }) => {
    const u = byId.get(id);
    return { id, text: u && u.applied === text ? u.original : text };
  });
}

export function sliceSelection(runs: Run[], start: Point, end: Point): Slice[] {
  const locate = (p: Point) => {
    const i = runs.findIndex((r) => r.id === p.id);
    if (i < 0) throw new Error("unknown id");
    if (!Number.isInteger(p.offset) || p.offset < 0 || p.offset > runs[i]!.text.length) {
      throw new RangeError("bad offset");
    }
    return { i, o: p.offset };
  };
  let a = locate(start);
  let b = locate(end);
  if (a.i > b.i || (a.i === b.i && a.o > b.o)) [a, b] = [b, a];
  const cut = () => {
    const out: Slice[] = [];
    for (let i = a.i; i <= b.i; i++) {
      const { id, text } = runs[i]!;
      const s = i === a.i ? a.o : 0;
      const e = i === b.i ? b.o : text.length;
      if (e > s) out.push({ id, start: s, end: e, text: text.slice(s, e) });
    }
    return out;
  };
  if (cut().length === 0) return [];
  const widen = (p: { i: number; o: number }, forward: boolean) => {
    const text = runs[p.i]!.text;
    const before = text.slice(0, p.o).match(/[\p{L}\p{M}\p{N}]*$/u)![0];
    const after = text.slice(p.o).match(/^[\p{L}\p{M}\p{N}]*/u)![0];
    if (before && after) p.o += forward ? after.length : -before.length;
  };
  widen(a, false);
  widen(b, true);
  return cut();
}

export function placePopup(anchor: Rect, popup: Size, viewport: Size, gap: number) {
  const clamp = (v: number, max: number) => Math.max(0, Math.min(v, max));
  const bottom = anchor.y + anchor.height;
  const below = bottom + gap;
  const above = anchor.y - gap - popup.height;
  let placement: "below" | "above";
  if (below + popup.height <= viewport.height) placement = "below";
  else if (above >= 0) placement = "above";
  else placement = viewport.height - bottom >= anchor.y ? "below" : "above";
  return {
    x: clamp(anchor.x + anchor.width / 2 - popup.width / 2, viewport.width - popup.width),
    y: clamp(placement === "below" ? below : above, viewport.height - popup.height),
    placement,
  };
}

export function resolveSiteRule(host: string, rules: SiteRule[]): "always" | "never" | "ask" {
  const norm = (s: string) => s.toLowerCase().replace(/\.$/, "");
  const h = norm(host);
  let best = -1;
  let action: "always" | "never" | "ask" = "ask";
  for (const r of rules) {
    const p = norm(r.pattern);
    let score = -1;
    if (p === "*") score = 0;
    else if (p.startsWith("*.")) {
      if (h.endsWith(p.slice(1))) score = p.length;
    } else if (p === h) score = Infinity;
    if (score >= 0 && score >= best) {
      best = score;
      action = r.action;
    }
  }
  return action;
}
