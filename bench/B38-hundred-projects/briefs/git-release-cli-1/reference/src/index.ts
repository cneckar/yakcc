export type Level = "major" | "minor" | "patch";

export interface ParsedCommit {
  hash: string;
  type: string;
  scope: string | null;
  description: string;
  breaking: boolean;
  breakingNote: string | null;
}

export function parseCommit(commit: { hash: string; message: string }): ParsedCommit | null {
  const [header, ...rest] = commit.message.split(/\r?\n/);
  const m = /^([A-Za-z]+)(?:\(([^()]+)\))?(!)?: (.*)$/.exec(header);
  if (!m || !m[4].trim()) return null;
  let breaking = m[3] === "!";
  let breakingNote: string | null = null;
  for (const line of rest) {
    const f = /^BREAKING[ -]CHANGE:(.*)$/.exec(line);
    if (!f) continue;
    breaking = true;
    breakingNote ??= f[1].trim() || null;
  }
  return {
    hash: commit.hash,
    type: m[1].toLowerCase(),
    scope: m[2] ?? null,
    description: m[4].trim(),
    breaking,
    breakingNote,
  };
}

const NUM = "(0|[1-9]\\d*)";
const CORE = `${NUM}\\.${NUM}\\.${NUM}`;

export function findLatestTag(tags: string[], prefix: string): { tag: string; version: string } | null {
  let best: { tag: string; version: string; parts: bigint[] } | null = null;
  for (const tag of tags) {
    if (!tag.startsWith(prefix)) continue;
    const version = tag.slice(prefix.length);
    const m = new RegExp(`^${CORE}$`).exec(version);
    if (!m) continue;
    const parts = m.slice(1).map((x) => BigInt(x));
    const i = best ? parts.findIndex((p, j) => p !== best!.parts[j]) : 0;
    if (!best || (i >= 0 && parts[i] > best.parts[i])) best = { tag, version, parts };
  }
  return best && { tag: best.tag, version: best.version };
}

export function determineBump(commits: ParsedCommit[], currentVersion: string): Level | null {
  if (commits.some((c) => c.breaking)) return currentVersion.startsWith("0.") ? "minor" : "major";
  if (commits.some((c) => c.type === "feat")) return "minor";
  if (commits.some((c) => c.type === "fix" || c.type === "perf")) return "patch";
  return null;
}

export function bumpVersion(version: string, level: Level): string {
  const m = new RegExp(`^v?${CORE}(-[0-9A-Za-z.-]+)?(\\+[0-9A-Za-z.-]+)?$`).exec(version);
  if (!m) throw new Error(`invalid version: ${version}`);
  const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const pre = m[4] !== undefined;
  if (level === "major") {
    return pre && minor === 0 && patch === 0 ? `${major}.0.0` : `${major + 1}.0.0`;
  }
  if (level === "minor") {
    return pre && patch === 0 ? `${major}.${minor}.0` : `${major}.${minor + 1}.0`;
  }
  return `${major}.${minor}.${pre ? patch : patch + 1}`;
}

export function renderRelease(
  commits: ParsedCommit[],
  options: { version: string; date: string; repoUrl?: string },
): string {
  const repo = options.repoUrl?.replace(/\/+$/, "");
  const key = (c: ParsedCommit) => c.scope ?? "";
  const sorted = [...commits].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  const entry = (c: ParsedCommit, text: string) => {
    const short = c.hash.slice(0, 7);
    const ref = options.repoUrl ? `[${short}](${repo}/commit/${c.hash})` : short;
    return `- ${c.scope === null ? "" : `**${c.scope}:** `}${text} (${ref})`;
  };
  const byType = (type: string) => sorted.filter((c) => c.type === type).map((c) => entry(c, c.description));
  const sections: [string, string[]][] = [
    ["Breaking Changes", sorted.filter((c) => c.breaking).map((c) => entry(c, c.breakingNote ?? c.description))],
    ["Features", byType("feat")],
    ["Bug Fixes", byType("fix")],
    ["Performance", byType("perf")],
  ];
  const body = sections
    .filter(([, lines]) => lines.length)
    .map(([title, lines]) => `### ${title}\n\n${lines.join("\n")}`);
  return [`## ${options.version} (${options.date})`, ...(body.length ? body : ["No notable changes."])].join("\n\n");
}

export function updateChangelog(existing: string, section: string, version: string): string {
  const text = existing.replace(/\r\n/g, "\n");
  const added = section.trimEnd();
  if (!text.trim()) return `# Changelog\n\n${added}\n`;
  const lines = text.split("\n");
  const heading = `## ${version}`;
  if (lines.some((l) => l === heading || l.startsWith(`${heading} `))) {
    throw new Error(`version ${version} already in changelog`);
  }
  let at = lines.findIndex((l) => l.startsWith("## "));
  if (at < 0) at = lines.length;
  const parts = [lines.slice(0, at).join("\n").trimEnd(), added, lines.slice(at).join("\n").trimEnd()];
  return `${parts.filter(Boolean).join("\n\n")}\n`;
}

export function parseArgs(argv: string[]) {
  const result = { releaseAs: null as Level | null, dryRun: false, tag: true, tagPrefix: "v" };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run" || arg === "-n") result.dryRun = true;
    else if (arg === "--no-tag") result.tag = false;
    else {
      const m = /^(--release-as|--tag-prefix)(?:=([\s\S]*))?$/.exec(arg);
      if (!m) throw new Error(`unknown argument: ${arg}`);
      let value: string | undefined = m[2];
      if (value === undefined) {
        value = argv[++i];
        if (value === undefined || value.startsWith("-")) throw new Error(`missing value for ${m[1]}`);
      }
      if (m[1] === "--tag-prefix") result.tagPrefix = value;
      else if (value === "major" || value === "minor" || value === "patch") result.releaseAs = value;
      else throw new Error(`invalid level: ${value}`);
    }
  }
  return result;
}
