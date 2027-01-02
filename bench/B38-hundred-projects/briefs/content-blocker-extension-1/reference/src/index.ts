export type ResourceType = "script" | "image" | "stylesheet" | "xmlhttprequest" | "subdocument" | "font" | "other";
const TYPES = ["script", "image", "stylesheet", "xmlhttprequest", "subdocument", "font", "other"];
export interface NetworkRule {
  raw: string; pattern: string; exception: boolean; types: ResourceType[]; excludedTypes: ResourceType[];
  thirdParty: boolean | null; include: string[]; exclude: string[];
}
export interface CosmeticRule { selector: string; exception: boolean; include: string[]; exclude: string[] }
export interface BlockRequest { url: string; type: ResourceType; pageHost: string }

function addDomains(list: string[], include: string[], exclude: string[]): boolean {
  for (const entry of list) {
    const not = entry.startsWith("~");
    const d = (not ? entry.slice(1) : entry).toLowerCase();
    if (!d) return false;
    (not ? exclude : include).push(d);
  }
  return true;
}

function parseCosmetic(line: string, m: RegExpExecArray): CosmeticRule | null {
  const rule: CosmeticRule = { selector: line.slice(m.index + m[0].length).trim(), exception: m[0] === "#@#", include: [], exclude: [] };
  const domains = line.slice(0, m.index);
  if (!rule.selector) return null;
  if (domains && !addDomains(domains.split(",").map((s) => s.trim()), rule.include, rule.exclude)) return null;
  return rule;
}

function parseNetwork(line: string): NetworkRule | null {
  const exception = line.startsWith("@@");
  const body = exception ? line.slice(2) : line;
  const at = body.lastIndexOf("$");
  const rule: NetworkRule = {
    raw: line, pattern: at < 0 ? body : body.slice(0, at), exception,
    types: [], excludedTypes: [], thirdParty: null, include: [], exclude: [],
  };
  if (!rule.pattern) return null;
  if (at < 0) return rule;
  for (const o of body.slice(at + 1).split(",")) {
    const not = o.startsWith("~");
    const name = not ? o.slice(1) : o;
    if (TYPES.includes(name)) {
      const list = not ? rule.excludedTypes : rule.types;
      if (!list.includes(name as ResourceType)) list.push(name as ResourceType);
    } else if (name === "third-party") rule.thirdParty = !not;
    else if (o.startsWith("domain=")) {
      if (!addDomains(o.slice(7).split("|"), rule.include, rule.exclude)) return null;
    } else return null;
  }
  return rule;
}

export function parseFilterList(text: string) {
  const network: NetworkRule[] = [], cosmetic: CosmeticRule[] = [], invalid: number[] = [];
  text.split("\n").forEach((source, i) => {
    const line = source.trim();
    if (!line || line.startsWith("!") || line.startsWith("[")) return;
    const m = /##|#@#/.exec(line);
    if (m) {
      const r = parseCosmetic(line, m);
      if (r) cosmetic.push(r); else invalid.push(i + 1);
    } else {
      const r = parseNetwork(line);
      if (r) network.push(r); else invalid.push(i + 1);
    }
  });
  return { network, cosmetic, invalid };
}

export function matchesPattern(pattern: string, url: string): boolean {
  let p = pattern, prefix = "";
  if (p.startsWith("||")) {
    prefix = "^[^:]+://(?:[^/?#:]*\\.)?";
    p = p.slice(2);
  } else if (p.startsWith("|")) {
    prefix = "^";
    p = p.slice(1);
  }
  const end = p.endsWith("|");
  if (end) p = p.slice(0, -1);
  const body = [...p].map((c) =>
    c === "*" ? ".*" : c === "^" ? "(?:[^a-zA-Z0-9_.%-]|$)" : c.replace(/[.+?${}()|[\]\\]/, "\\$&")).join("");
  return new RegExp(prefix + body + (end ? "$" : ""), "i").test(url);
}

const under = (host: string, d: string) => host === d || host.endsWith("." + d);

function applies(rule: { include: string[]; exclude: string[] }, pageHost: string): boolean {
  const h = pageHost.toLowerCase();
  return !rule.exclude.some((d) => under(h, d)) && (!rule.include.length || rule.include.some((d) => under(h, d)));
}

function site(host: string): string {
  const h = host.toLowerCase();
  return /^\d+(\.\d+){3}$/.test(h) ? h : h.split(".").slice(-2).join(".");
}

export function matchesRequest(rule: NetworkRule, request: BlockRequest): boolean {
  if (!matchesPattern(rule.pattern, request.url)) return false;
  if (rule.types.length && !rule.types.includes(request.type)) return false;
  if (rule.excludedTypes.includes(request.type)) return false;
  if (rule.thirdParty !== null && rule.thirdParty !== (site(new URL(request.url).hostname) !== site(request.pageHost))) return false;
  return applies(rule, request.pageHost);
}

export function decideRequest(rules: NetworkRule[], request: BlockRequest, allowedSites: string[]): { action: "allow" | "block"; rule: string | null } {
  const pass = { action: "allow" as const, rule: null };
  if (isSiteAllowed(allowedSites, request.pageHost)) return pass;
  const block = rules.find((r) => !r.exception && matchesRequest(r, request));
  if (!block) return pass;
  const exception = rules.find((r) => r.exception && matchesRequest(r, request));
  return exception ? { action: "allow", rule: exception.raw } : { action: "block", rule: block.raw };
}

export function getCosmeticSelectors(rules: CosmeticRule[], pageHost: string): string[] {
  const active = rules.filter((r) => applies(r, pageHost));
  const off = new Set(active.filter((r) => r.exception).map((r) => r.selector));
  return [...new Set(active.filter((r) => !r.exception && !off.has(r.selector)).map((r) => r.selector))];
}

export function normalizeSite(input: string): string {
  const s = input.trim().toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
    .replace(/[/?#][\s\S]*$/, "")
    .replace(/:\d+$/, "")
    .replace(/\.$/, "")
    .replace(/^www\./, "");
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(s)) throw new Error("invalid site: " + input);
  return s;
}

export function toggleSite(sites: string[], input: string): string[] {
  const name = normalizeSite(input);
  const set = new Set(sites);
  if (!set.delete(name)) set.add(name);
  return [...set].sort();
}

export function isSiteAllowed(sites: string[], host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return sites.some((d) => under(h, d));
}
