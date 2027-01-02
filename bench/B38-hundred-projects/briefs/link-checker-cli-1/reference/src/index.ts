export type Link = { href: string; line: number };
export type Reason = "invalid" | "missing-file" | "missing-anchor";
export type Broken = { file: string; line: number; href: string; reason: Reason };

function proseLines(md: string): string[] {
  let fence: string | null = null;
  return md.split(/\r?\n/).map((l) => {
    if (fence) {
      const c = l.match(/^ {0,3}(`{3,}|~{3,})\s*$/);
      if (c && c[1][0] === fence[0] && c[1].length >= fence.length) fence = null;
      return "";
    }
    const o = l.match(/^ {0,3}(`{3,}|~{3,})/);
    if (o) { fence = o[1]; return ""; }
    return l;
  });
}
const noCode = (l: string) => l.replace(/`[^`]*`/g, (m) => " ".repeat(m.length));

export function extractLinks(markdown: string): Link[] {
  const out: Link[] = [];
  proseLines(markdown).forEach((raw, i) => {
    const l = noCode(raw);
    const def = l.match(/^ {0,3}\[[^\[\]]*\]:\s*([^\s<>()]+)(\s+"[^"]*")?\s*$/);
    if (def) { out.push({ href: def[1], line: i + 1 }); return; }
    const re = /\[[^\[\]]*\]\(([^\s()<>]*)(?:\s+"[^"]*")?\)|<(https?:\/\/[^\s<>]*)>/g;
    for (const m of l.matchAll(re)) out.push({ href: m[1] ?? m[2], line: i + 1 });
  });
  return out;
}

export function collectAnchors(markdown: string): string[] {
  const out: string[] = [];
  const used = new Set<string>();
  for (const l of proseLines(markdown)) {
    const h = l.match(/^ {0,3}#{1,6} (.*)$/);
    if (h) {
      const base = h[1].trim().replace(/ #+$/, "").trim()
        .replace(/\[([^\[\]]*)\]\([^)]*\)/g, "$1")
        .toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, "").replace(/ /g, "-");
      let s = base;
      for (let n = 1; used.has(s); n++) s = `${base}-${n}`;
      used.add(s);
      out.push(s);
    } else {
      for (const m of noCode(l).matchAll(/<a (?:id|name)="([^"]*)">/g)) out.push(m[1]);
    }
  }
  return out;
}

export type Resolved =
  | { kind: "invalid" } | { kind: "skipped" }
  | { kind: "external"; url: string }
  | { kind: "internal"; path: string; fragment: string | null };

export function resolveLink(fromPath: string, href: string): Resolved {
  const h = href.trim();
  if (!h) return { kind: "invalid" };
  const scheme = h.match(/^([a-z][a-z0-9+.-]*):/i);
  if (scheme) {
    return /^https?$/i.test(scheme[1]) ? { kind: "external", url: h.split("#")[0] } : { kind: "skipped" };
  }
  if (h.startsWith("//")) return { kind: "external", url: "https:" + h.split("#")[0] };
  const i = h.indexOf("#");
  let path = (i < 0 ? h : h.slice(0, i)).split("?")[0];
  let fragment: string | null = i < 0 ? null : h.slice(i + 1) || null;
  try {
    path = decodeURIComponent(path);
    if (fragment !== null) fragment = decodeURIComponent(fragment);
  } catch { return { kind: "invalid" }; }
  if (!path) return { kind: "internal", path: fromPath, fragment };
  const parts = path.startsWith("/") ? [] : fromPath.split("/").slice(0, -1);
  for (const s of path.split("/")) {
    if (s === "" || s === ".") continue;
    if (s === "..") { if (!parts.length) return { kind: "invalid" }; parts.pop(); }
    else parts.push(s);
  }
  return { kind: "internal", path: parts.join("/"), fragment };
}

export function matchesIgnore(href: string, patterns: string[]): boolean {
  return patterns.some((p) =>
    new RegExp("^" + p.split("*").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\s\\S]*") + "$").test(href));
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function findBrokenLinks(files: Record<string, string>, ignore: string[] = []): Broken[] {
  const has = (p: string) => Object.hasOwn(files, p);
  const out: Broken[] = [];
  for (const file of Object.keys(files).filter((f) => f.endsWith(".md")).sort(cmp)) {
    for (const { href, line } of extractLinks(files[file])) {
      if (matchesIgnore(href, ignore)) continue;
      const add = (reason: Reason) => out.push({ file, line, href, reason });
      const r = resolveLink(file, href);
      if (r.kind === "invalid") add("invalid");
      if (r.kind !== "internal") continue;
      const pre = r.path ? r.path + "/" : "";
      const target = [r.path, pre + "index.md", pre + "README.md"].find(has);
      if (target === undefined) add("missing-file");
      else if (r.fragment !== null && target.endsWith(".md") && !collectAnchors(files[target]).includes(r.fragment))
        add("missing-anchor");
    }
  }
  return out;
}

export function judgeResponse(status: number | null, attempt: number, maxRetries: number, retryAfterSeconds?: number) {
  if (status !== null && ((status >= 200 && status < 400) || status === 401 || status === 403))
    return { verdict: "ok" as const };
  const temporary = status === null || status === 429 || (status >= 500 && status <= 599);
  if (!temporary || attempt > maxRetries) return { verdict: "broken" as const };
  const ms = (status === 429 || status === 503) && retryAfterSeconds !== undefined
    ? retryAfterSeconds * 1000 : 1000 * 2 ** (attempt - 1);
  return { verdict: "retry" as const, delayMs: Math.min(ms, 30000) };
}

export function formatReport(broken: Broken[]): string {
  if (!broken.length) return "No broken links found.";
  const label = { invalid: "invalid link", "missing-file": "missing file", "missing-anchor": "missing anchor" };
  const files = [...new Set(broken.map((b) => b.file))].sort(cmp);
  const blocks = files.map((f) => [f, ...broken.filter((b) => b.file === f).sort((a, b) => a.line - b.line)
    .map((b) => `  ${b.line}: ${b.href || '""'} (${label[b.reason]})`)].join("\n"));
  const n = broken.length, m = files.length;
  return `${blocks.join("\n\n")}\n\n${n} broken link${n === 1 ? "" : "s"} in ${m} file${m === 1 ? "" : "s"}`;
}
