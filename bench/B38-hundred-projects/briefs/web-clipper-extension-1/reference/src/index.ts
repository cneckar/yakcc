export type TextNode = { type: "text"; text: string };
export type ElementNode = { type: "element"; tag: string; attrs?: Record<string, string>; children: PageNode[] };
export type PageNode = TextNode | ElementNode;

const collapse = (s: string) => s.replace(/\s+/g, " ");
const clean = (s: string) => collapse(s).trim();

export function cleanUrl(url: string): string {
  const u = new URL(url);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("unsupported scheme");
  const kept = u.search.slice(1).split("&").filter((p) => {
    const name = p.split("=")[0]!.toLowerCase();
    return p !== "" && !name.startsWith("utm_") && !["fbclid", "gclid", "mc_cid", "mc_eid"].includes(name);
  });
  const hash = u.hash.startsWith("#!") || u.hash.startsWith("#/") ? u.hash : "";
  u.search = "";
  u.hash = "";
  return u.href + (kept.length ? "?" + kept.join("&") : "") + hash;
}

export function pickTitle(page: { url: string; ogTitle?: string; documentTitle?: string; heading?: string }): string {
  const og = clean(page.ogTitle ?? "");
  if (og) return og;
  let doc = clean(page.documentTitle ?? "");
  const at = Math.max(...[" | ", " - ", " – ", " — "].map((s) => doc.lastIndexOf(s)));
  if (at >= 0) doc = doc.slice(0, at).trim();
  return doc || clean(page.heading ?? "") || new URL(page.url).hostname.replace(/^www\./, "");
}

const REMOVED = new Set("script style noscript nav header footer aside form iframe button".split(" "));

function prune(el: ElementNode): ElementNode {
  const children: PageNode[] = [];
  for (const c of el.children) {
    if (c.type === "text") children.push(c);
    else if (!REMOVED.has(c.tag) && c.attrs?.hidden === undefined && c.attrs?.["aria-hidden"] !== "true")
      children.push(prune(c));
  }
  return { ...el, children };
}

const rawText = (n: PageNode): string => (n.type === "text" ? n.text : n.children.map(rawText).join(""));
const textLength = (n: PageNode) => clean(rawText(n)).length;
const elements = (el: ElementNode): ElementNode[] => [
  el,
  ...el.children.flatMap((c) => (c.type === "element" ? elements(c) : [])),
];

export function extractMainContent(root: ElementNode): ElementNode {
  const tree = prune(root);
  const all = elements(tree);
  const best = (list: ElementNode[], score: (e: ElementNode) => number) => {
    let found: ElementNode | undefined;
    let top = -Infinity;
    for (const e of list) {
      const s = score(e);
      if (s > top) [found, top] = [e, s];
    }
    return { found, top };
  };
  const articles = all.filter((e) => e.tag === "article");
  if (articles.length) return best(articles, textLength).found!;
  const main = all.find((e) => e.tag === "main");
  if (main) return main;
  const { found, top } = best(
    all.filter((e) => ["body", "div", "section"].includes(e.tag)),
    (e) =>
      e.children.reduce((sum, c) => {
        if (c.type !== "element" || c.tag !== "p") return sum;
        const links = elements(c).filter((x) => x.tag === "a");
        return sum + textLength(c) - links.reduce((t, a) => t + textLength(a), 0);
      }, 0),
  );
  return found && top > 0 ? found : tree;
}

const INLINE = new Set("a strong b em i code span img br".split(" "));

function wrap(s: string, open: string, close: string): string {
  const core = s.trim();
  if (!core) return s;
  return s.slice(0, s.length - s.trimStart().length) + open + core + close + s.slice(s.trimEnd().length);
}

function inline(n: PageNode): string {
  if (n.type === "text") return collapse(n.text);
  if (n.tag === "br") return "\n";
  if (n.tag === "img") return n.attrs?.src ? `![${n.attrs.alt ?? ""}](${n.attrs.src})` : "";
  const s = n.children.map(inline).join("");
  if (n.tag === "strong" || n.tag === "b") return wrap(s, "**", "**");
  if (n.tag === "em" || n.tag === "i") return wrap(s, "*", "*");
  if (n.tag === "code") return wrap(s, "`", "`");
  if (n.tag === "a" && n.attrs?.href) return wrap(s, "[", `](${n.attrs.href})`);
  return s;
}

const paragraph = (nodes: PageNode[]) =>
  nodes.map(inline).join("").replace(/ +/g, " ").replace(/ ?\n ?/g, "\n").trim();
const oneLine = (nodes: PageNode[]) => clean(paragraph(nodes));
const isList = (n: PageNode): n is ElementNode => n.type === "element" && (n.tag === "ul" || n.tag === "ol");

function list(el: ElementNode): string[] {
  let number = 0;
  return el.children.flatMap((li) => {
    if (li.type !== "element" || li.tag !== "li") return [];
    const text = oneLine(li.children.filter((c) => !isList(c)));
    if (!text) return [];
    number++;
    const marker = el.tag === "ol" ? `${number}. ` : "- ";
    return [marker + text, ...li.children.filter(isList).flatMap(list).map((l) => "  " + l)];
  });
}

function container(nodes: PageNode[]): string {
  const out: string[] = [];
  let run: PageNode[] = [];
  const flush = () => {
    out.push(paragraph(run));
    run = [];
  };
  for (const n of nodes) {
    if (n.type === "text" || INLINE.has(n.tag)) run.push(n);
    else {
      flush();
      out.push(block(n));
    }
  }
  flush();
  return out.filter(Boolean).join("\n\n");
}

function block(el: ElementNode): string {
  const heading = /^h([1-6])$/.exec(el.tag);
  if (heading) {
    const t = oneLine(el.children);
    return t ? "#".repeat(Number(heading[1])) + " " + t : "";
  }
  if (isList(el)) return list(el).join("\n");
  if (el.tag === "pre") {
    const t = rawText(el).replace(/^\n+|\n+$/g, "");
    return t.trim() ? "```\n" + t + "\n```" : "";
  }
  const inner = container(el.children);
  if (el.tag === "blockquote" && inner) return inner.split("\n").map((l) => (l ? "> " + l : ">")).join("\n");
  return inner;
}

export function toMarkdown(node: PageNode): string {
  return container([node]);
}

export function normalizeTags(input: string): string[] {
  const tags = input
    .split(/[,\n]/)
    .map((p) => p.trim().replace(/^#+/, "").trim().toLowerCase().replace(/\s+/g, "-"))
    .filter(Boolean);
  return [...new Set(tags)].slice(0, 10);
}

function checkMax(n: number) {
  if (!Number.isInteger(n) || n < 1) throw new RangeError("maxLength must be a positive integer");
}

export function makeExcerpt(text: string, maxLength: number): string {
  checkMax(maxLength);
  const s = clean(text);
  if (s.length <= maxLength) return s;
  let cut = s.slice(0, maxLength - 1);
  if (s[maxLength - 1] !== " " && cut.includes(" ")) cut = cut.slice(0, cut.lastIndexOf(" "));
  return cut.trimEnd() + "…";
}

export function splitNote(text: string, maxLength: number): string[] {
  checkMax(maxLength);
  const parts: string[] = [];
  let current = "";
  const close = () => {
    if (current) parts.push(current);
    current = "";
  };
  for (let p of text.split(/\n{2,}/)) {
    if (!p.trim()) continue;
    if (p.length > maxLength) {
      close();
      while (p.length > maxLength) {
        let i = maxLength;
        while (i > 0 && !(/\s/.test(p[i]!) && p.slice(0, i).trim())) i--;
        parts.push(i > 0 ? p.slice(0, i).trimEnd() : p.slice(0, maxLength));
        p = i > 0 ? p.slice(i).trimStart() : p.slice(maxLength);
      }
      current = p;
    } else if (current && current.length + 2 + p.length <= maxLength) current += "\n\n" + p;
    else {
      close();
      current = p;
    }
  }
  close();
  return parts;
}
