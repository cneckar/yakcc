type Value = string | boolean | string[];
export type Post = { slug: string; title: string; date: string; tags: string[]; draft?: boolean };

const unquote = (s: string): string | null =>
  s.length >= 2 && (s[0] === '"' || s[0] === "'") && s.endsWith(s[0]) ? s.slice(1, -1) : null;

export function parseFrontMatter(source: string): { data: Record<string, Value>; body: string } {
  const text = source.replace(/\r\n/g, "\n");
  const lines = text.split("\n");
  if (lines[0] !== "---") return { data: {}, body: text };
  const end = lines.indexOf("---", 1);
  if (end < 0) throw new Error("Unterminated front matter");
  const data: Record<string, Value> = {};
  for (const line of lines.slice(1, end)) {
    if (!line.trim()) continue;
    const i = line.indexOf(":");
    const key = line.slice(0, i).trim();
    if (i < 0 || !key) throw new Error(`Bad front matter line: ${line}`);
    const v = line.slice(i + 1).trim();
    if (v.startsWith("[") && v.endsWith("]")) {
      data[key] = v.slice(1, -1).split(",").map((s) => s.trim()).map((s) => unquote(s) ?? s).filter(Boolean);
    } else {
      data[key] = unquote(v) ?? (v === "true" ? true : v === "false" ? false : v);
    }
  }
  return { data, body: lines.slice(end + 1).join("\n") };
}

export function slugify(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "untitled";
}

export function uniqueSlugs(titles: string[]): string[] {
  const used = new Set<string>();
  return titles.map((t) => {
    const base = slugify(t);
    let slug = base;
    for (let n = 2; used.has(slug); n++) slug = `${base}-${n}`;
    used.add(slug);
    return slug;
  });
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function inline(text: string): string {
  const stash: string[] = [];
  const keep = (html: string) => `\u0000${stash.push(html) - 1}\u0000`;
  const emphasis = (t: string) =>
    t.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/\*([^*]+)\*/g, "<em>$1</em>");
  let s = text.replace(/`([^`]+)`/g, (_, c) => keep(`<code>${escapeHtml(c)}</code>`));
  s = s.replace(/\[([^\]]+)\]\(([^) ]+)\)/g, (_, t, u) =>
    keep(`<a href="${escapeHtml(u)}">${emphasis(escapeHtml(t))}</a>`));
  s = emphasis(escapeHtml(s));
  const restore = (t: string): string => t.replace(/\u0000(\d+)\u0000/g, (_, i) => restore(stash[Number(i)]!));
  return restore(s);
}

export function renderMarkdown(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let para: string[] = [];
  let items: string[] = [];
  const flush = () => {
    if (para.length) out.push(`<p>${inline(para.join(" "))}</p>`);
    if (items.length) out.push(`<ul>${items.map((i) => `<li>${inline(i)}</li>`).join("")}</ul>`);
    para = [];
    items = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const heading = /^(#{1,6}) (.*)$/.exec(line);
    if (line.startsWith("```")) {
      flush();
      const lang = line.slice(3).trim();
      let code = "";
      for (i++; i < lines.length && lines[i]!.trimEnd() !== "```"; i++) code += escapeHtml(lines[i]!) + "\n";
      const attr = lang ? ` class="language-${escapeHtml(lang)}"` : "";
      out.push(`<pre><code${attr}>${code}</code></pre>`);
    } else if (!line.trim()) {
      flush();
    } else if (heading) {
      flush();
      const n = heading[1]!.length;
      out.push(`<h${n}>${inline(heading[2]!.trim())}</h${n}>`);
    } else if (line.startsWith("- ")) {
      if (para.length) flush();
      items.push(line.slice(2).trim());
    } else {
      if (items.length) flush();
      para.push(line.trim());
    }
  }
  flush();
  return out.join("\n");
}

export function makeExcerpt(html: string, maxLength: number): string {
  if (!Number.isInteger(maxLength) || maxLength < 1) throw new RangeError("maxLength");
  const map: Record<string, string> = { lt: "<", gt: ">", quot: '"', amp: "&" };
  const text = html.replace(/<\/li>/g, " ").replace(/<[^>]*>/g, "")
    .replace(/&(lt|gt|quot|amp);/g, (_, e) => map[e]!).replace(/\s+/g, " ").trim();
  if (text.length <= maxLength) return text;
  const space = text.lastIndexOf(" ", maxLength - 1);
  return text.slice(0, space > 0 ? space : maxLength - 1) + "…";
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function publishedPosts(posts: Post[], options: { now: string; includeDrafts?: boolean }): Post[] {
  return posts
    .filter((p) => p.date <= options.now && (options.includeDrafts === true || p.draft !== true))
    .sort((a, b) => cmp(b.date, a.date) || cmp(a.title, b.title) || cmp(a.slug, b.slug));
}

export function buildTagIndex(posts: Post[]): { tag: string; slug: string; posts: Post[] }[] {
  const index = new Map<string, { tag: string; slug: string; posts: Post[] }>();
  for (const post of posts) {
    for (const raw of post.tags) {
      const tag = raw.trim();
      if (!tag) continue;
      const slug = slugify(tag);
      let entry = index.get(slug);
      if (!entry) index.set(slug, (entry = { tag, slug, posts: [] }));
      if (!entry.posts.includes(post)) entry.posts.push(post);
    }
  }
  return [...index.values()].sort((a, b) => b.posts.length - a.posts.length || cmp(a.slug, b.slug));
}

export function paginate<T>(items: T[], perPage: number, basePath: string) {
  if (!Number.isInteger(perPage) || perPage < 1) throw new RangeError("perPage");
  const base = `/${basePath}/`.replace(/\/+/g, "/");
  const totalPages = Math.max(1, Math.ceil(items.length / perPage));
  const url = (n: number) => (n === 1 ? base : `${base}page/${n}/`);
  return Array.from({ length: totalPages }, (_, i) => ({
    number: i + 1,
    totalPages,
    items: items.slice(i * perPage, (i + 1) * perPage),
    url: url(i + 1),
    prevUrl: i > 0 ? url(i) : null,
    nextUrl: i + 1 < totalPages ? url(i + 2) : null,
  }));
}

const escapeXml = (s: string) => escapeHtml(s).replace(/'/g, "&apos;");

function rssDate(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date) {
    throw new RangeError(`Invalid date: ${date}`);
  }
  return d.toUTCString();
}

export function renderRssFeed(
  site: { title: string; url: string; description: string },
  posts: { slug: string; title: string; date: string; excerpt: string }[],
  limit = 10,
): string {
  if (!Number.isInteger(limit) || limit < 0) throw new RangeError("limit");
  const base = site.url.replace(/\/+$/, "");
  const tag = (name: string, value: string) => `<${name}>${escapeXml(value)}</${name}>`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0">',
    "<channel>",
    tag("title", site.title),
    tag("link", `${base}/`),
    tag("description", site.description),
    ...posts.slice(0, limit).flatMap((p) => {
      const link = `${base}/posts/${p.slug}/`;
      return ["<item>", tag("title", p.title), tag("link", link), tag("guid", link),
        tag("pubDate", rssDate(p.date)), tag("description", p.excerpt), "</item>"];
    }),
    "</channel>",
    "</rss>",
  ].join("\n");
}
