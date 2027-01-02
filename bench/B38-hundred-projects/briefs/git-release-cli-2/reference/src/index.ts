export interface Commit { hash: string; subject: string; body: string }
export type Level = "major" | "minor" | "patch";

interface V { core: number[]; channel: string | null; n: number }
const NUM = "(0|[1-9]\\d*)";
const VERSION = new RegExp(`^${NUM}\\.${NUM}\\.${NUM}(?:-([a-z]+)\\.([1-9]\\d*))?$`);

function version(s: string): V | null {
  const m = VERSION.exec(s);
  return m ? { core: [+m[1], +m[2], +m[3]], channel: m[4] ?? null, n: m[5] ? +m[5] : 0 } : null;
}

function compare(a: V, b: V): number {
  for (let i = 0; i < 3; i++) if (a.core[i] !== b.core[i]) return a.core[i] - b.core[i];
  if (a.channel === b.channel) return a.n - b.n;
  if (a.channel === null) return 1;
  if (b.channel === null) return -1;
  return a.channel < b.channel ? -1 : 1;
}

export function parseLog(raw: string): Commit[] {
  return raw.split("\x1e").filter((p) => p.trim() !== "").map((p) => {
    const parts = p.replace(/^[\r\n]+/, "").split("\x1f");
    if (parts.length < 3) throw new Error("missing field");
    const [hash, subject, ...body] = parts;
    if (!/^[0-9a-f]{7,40}$/.test(hash)) throw new Error("bad hash");
    return { hash, subject: subject.trim(), body: body.join("\x1f").replace(/\r\n/g, "\n").trim() };
  });
}

export function cancelReverts(commits: Commit[]): Commit[] {
  const removed = new Set<number>();
  commits.forEach((c, i) => {
    if (removed.has(i)) return;
    const targets = c.body.split("\n")
      .map((l) => /^This reverts commit ([0-9a-f]{7,40})\.$/.exec(l.trim())?.[1])
      .filter((r): r is string => r !== undefined)
      .map((ref) => commits.findIndex((o, j) => j > i && !removed.has(j) && o.hash.startsWith(ref)));
    if (targets.length === 0 || targets.includes(-1)) return;
    for (const t of [i, ...targets]) removed.add(t);
  });
  return commits.filter((_, i) => !removed.has(i));
}

export function latestRelease(
  tags: string[],
  options: { prefix: string; includePrereleases?: boolean },
): { tag: string; version: string } | null {
  let best: { tag: string; version: string; v: V } | null = null;
  for (const tag of tags) {
    if (!tag.startsWith(options.prefix)) continue;
    const text = tag.slice(options.prefix.length);
    const v = version(text);
    if (!v || (v.channel !== null && !options.includePrereleases)) continue;
    if (!best || compare(v, best.v) > 0) best = { tag, version: text, v };
  }
  return best && { tag: best.tag, version: best.version };
}

export function nextVersion(current: string | null, level: Level, channel?: string): string {
  if (channel !== undefined && !/^[a-z]+$/.test(channel)) throw new Error("bad channel");
  const suffix = (n: number) => (channel === undefined ? "" : `-${channel}.${n}`);
  if (current === null) return "0.1.0" + suffix(1);
  const v = version(current);
  if (!v) throw new Error("bad version");
  const [x, y, z] = v.core;
  const bumped = { major: [x + 1, 0, 0], minor: [x, y + 1, 0], patch: [x, y, z + 1] }[level];
  const kept = v.channel !== null &&
    (level === "patch" || (level === "minor" && z === 0) || (level === "major" && y === 0 && z === 0));
  const core = (kept ? v.core : bumped).join(".");
  if (kept && channel !== undefined) {
    if (channel === v.channel) return core + suffix(v.n + 1);
    if (channel < v.channel!) throw new Error("channel goes backwards");
  }
  return core + suffix(1);
}

function headingName(line: string): string | null {
  if (!line.startsWith("## ")) return null;
  const rest = line.slice(3);
  const bracket = /^\[([^\]]*)\]/.exec(rest);
  return bracket ? bracket[1] : rest.split(" ")[0];
}

export function insertRelease(changelog: string, release: string, section: string): string {
  const entry = section.replace(/\r\n/g, "\n");
  if (headingName(entry.split("\n")[0]) !== release) throw new Error("section heading mismatch");
  const blocks: { name: string | null; lines: string[] }[] = [{ name: null, lines: [] }];
  for (const line of changelog.replace(/\r\n/g, "\n").split("\n")) {
    const name = headingName(line);
    if (name !== null) blocks.push({ name, lines: [line] });
    else blocks[blocks.length - 1].lines.push(line);
  }
  const [preamble, ...entries] = blocks.map((b) => ({ name: b.name, text: b.lines.join("\n").trimEnd() }));
  const added = { name: release, text: entry.trimEnd() };
  const existing = entries.findIndex((e) => e.name === release);
  if (existing >= 0) entries[existing] = added;
  else {
    const at = entries.findIndex((e) => e.name!.toLowerCase() !== "unreleased");
    entries.splice(at < 0 ? entries.length : at, 0, added);
  }
  return [preamble, ...entries].map((b) => b.text).filter((t) => t !== "").join("\n\n") + "\n";
}

export function setManifestVersion(manifest: string, next: string): string {
  if (!version(next)) throw new Error("bad version");
  const data = JSON.parse(manifest);
  if (data === null || typeof data !== "object" || Array.isArray(data) ||
      !Object.hasOwn(data, "version") || typeof data.version !== "string") {
    throw new Error("no top-level version string");
  }
  const token = /"(?:[^"\\]|\\.)*"|[{}\[\]]/g;
  let depth = 0;
  for (let m = token.exec(manifest); m; m = token.exec(manifest)) {
    if (m[0] === "{" || m[0] === "[") depth++;
    else if (m[0] === "}" || m[0] === "]") depth--;
    else if (depth === 1 && m[0] === '"version"') {
      const colon = /\s*:\s*/y;
      colon.lastIndex = token.lastIndex;
      if (!colon.exec(manifest)) continue;
      const start = colon.lastIndex;
      token.lastIndex = start;
      const value = token.exec(manifest)!;
      return manifest.slice(0, start + 1) + next + manifest.slice(start + value[0].length - 1);
    }
  }
  throw new Error("no top-level version string");
}
