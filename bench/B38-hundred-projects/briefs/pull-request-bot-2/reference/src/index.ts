export type Role = "none" | "read" | "triage" | "write" | "maintain" | "admin";
const ROLES: Role[] = ["none", "read", "triage", "write", "maintain", "admin"];
type Person = { name: string; email: string };

export function parseCommands(body: string) {
  const out: { name: string; args: string[]; line: number }[] = [];
  let fenced = false;
  body.split("\n").forEach((raw, i) => {
    const text = raw.replace(/\r$/, "");
    if (/^[ \t]*```/.test(text)) {
      fenced = !fenced;
      return;
    }
    if (fenced) return;
    const m = /^\/([A-Za-z][A-Za-z0-9-]*)(?:[ \t](.*))?$/.exec(text);
    if (m) out.push({ name: m[1].toLowerCase(), args: (m[2] ?? "").split(/[ \t]+/).filter(Boolean), line: i + 1 });
  });
  return out;
}

export function authorizeCommand(
  name: string,
  actor: { login: string; role: Role },
  prAuthor: string,
  policy: Record<string, { minRole: Role; allowAuthor?: boolean }>,
) {
  const result = (reason: "ok" | "unknown-command" | "self-approval" | "insufficient-role") =>
    ({ allowed: reason === "ok", reason });
  if (!Object.hasOwn(policy, name)) return result("unknown-command");
  const isAuthor = actor.login.toLowerCase() === prAuthor.toLowerCase();
  if (name === "approve" && isAuthor) return result("self-approval");
  const rule = policy[name];
  const ok = ROLES.indexOf(actor.role) >= ROLES.indexOf(rule.minRole) || (rule.allowAuthor === true && isAuthor);
  return result(ok ? "ok" : "insufficient-role");
}

export function linkedIssues(text: string, defaultRepo: string): string[] {
  const re = /(?<![A-Za-z0-9_])(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?):?[ \t]+([\w.-]+\/[\w.-]+)?#([1-9]\d*)(?!\w)/gi;
  const found = new Set<string>();
  for (const m of text.matchAll(re)) found.add(`${(m[1] ?? defaultRepo).toLowerCase()}#${m[2]}`);
  return [...found];
}

export function squashMessage(pr: {
  number: number;
  title: string;
  body: string | null;
  author: Person;
  commits: { author: Person; message: string }[];
}) {
  const suffix = ` (#${pr.number})`;
  let title = pr.title.trim().replace(/\s+/g, " ");
  if (title.endsWith(suffix)) title = title.slice(0, -suffix.length);
  if (title.length + suffix.length > 72) title = title.slice(0, 71 - suffix.length).replace(/ +$/, "") + "…";
  const description = (pr.body ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/<!--[\s\S]*?(-->|$)/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const people = new Map<string, Person>();
  const own = pr.author.email.toLowerCase();
  const add = (p: Person) => {
    const k = p.email.toLowerCase();
    if (k !== own && !people.has(k)) people.set(k, p);
  };
  for (const c of pr.commits) {
    add(c.author);
    for (const line of c.message.split("\n")) {
      const m = /^co-authored-by:([^<]*)<([^>]*)>\s*$/i.exec(line);
      if (m) add({ name: m[1].trim(), email: m[2].trim() });
    }
  }
  const trailers = [...people.values()].map((p) => `Co-authored-by: ${p.name} <${p.email}>`).join("\n");
  return { subject: title + suffix, body: [description, trailers].filter(Boolean).join("\n\n") };
}

export function recordDelivery(
  seen: { id: string; at: number }[],
  id: string,
  now: number,
  ttlMs: number,
  maxEntries: number,
) {
  const live = seen.filter((e) => now - e.at < ttlMs);
  if (live.some((e) => e.id === id)) return { duplicate: true, seen: live };
  return { duplicate: false, seen: [...live, { id, at: now }].slice(-maxEntries) };
}

export function retryDelay(
  response: { status: number; headers: Record<string, string> },
  attempt: number,
  now: number,
): number | null {
  const h = new Map(Object.entries(response.headers).map(([k, v]) => [k.toLowerCase(), v]));
  const after = /^\d+$/.test(h.get("retry-after") ?? "") ? Number(h.get("retry-after")) : null;
  const exhausted = h.get("x-ratelimit-remaining") === "0";
  const retryable =
    [429, 500, 502, 503, 504].includes(response.status) ||
    (response.status === 403 && (after !== null || exhausted));
  if (attempt >= 5 || !retryable) return null;
  if (after !== null) return after * 1000;
  const reset = h.get("x-ratelimit-reset");
  if (exhausted && reset !== undefined) return Math.max(0, Number(reset) * 1000 - now);
  return 1000 * 2 ** (attempt - 1);
}

type Action =
  | { type: "create"; body: string }
  | { type: "update"; id: number; body: string }
  | { type: "delete"; id: number };

export function planStickyComment(
  comments: { id: number; author: string; body: string }[],
  botLogin: string,
  key: string,
  content: string | null,
): Action[] {
  const marker = `<!-- bot:${key} -->`;
  const ours = comments.filter(
    (c) => c.author.toLowerCase() === botLogin.toLowerCase() && c.body.split("\n")[0].replace(/\r$/, "") === marker,
  );
  const remove = (list: typeof ours): Action[] => list.map((c) => ({ type: "delete", id: c.id }));
  if (content === null) return remove(ours);
  const body = `${marker}\n${content}`;
  if (ours.length === 0) return [{ type: "create", body }];
  const [first, ...rest] = ours;
  const update: Action[] = first.body.replace(/\r\n/g, "\n") === body ? [] : [{ type: "update", id: first.id, body }];
  return [...update, ...remove(rest)];
}
