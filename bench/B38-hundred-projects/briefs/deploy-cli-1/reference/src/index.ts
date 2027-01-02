export class DeployError extends Error {
  code: string;
  constructor(code: string, message: string = code) {
    super(message);
    this.name = "DeployError";
    this.code = code;
  }
}
const fail = (code: string, msg?: string): never => { throw new DeployError(code, msg); };

export type Command = "deploy" | "rollback" | "list";
export interface Flags { env?: string; config?: string; to?: string; keep?: number; dryRun: boolean }
export interface Config {
  app: string; environment: string; host: string; buildCommand: string; outputDir: string;
  keepReleases: number; include: string[]; exclude: string[];
}
export interface FileEntry { path: string; hash: string; size: number }
export interface Release { id: string; createdAt: number; commit: string; status: "ready" | "failed"; sizeBytes: number }

const OPTIONS: Record<string, { key: "env" | "config" | "to" | "keep" | "dryRun"; commands: Command[] }> = {
  "--env": { key: "env", commands: ["deploy", "rollback", "list"] },
  "--config": { key: "config", commands: ["deploy", "rollback", "list"] },
  "--to": { key: "to", commands: ["rollback"] },
  "--keep": { key: "keep", commands: ["deploy"] },
  "--dry-run": { key: "dryRun", commands: ["deploy", "rollback"] },
};
const SHORT: Record<string, string> = { "-e": "--env", "-c": "--config" };

export function parseArgs(argv: string[]): { command: Command; flags: Flags } {
  if (argv.length === 0) fail("MISSING_COMMAND");
  const command = argv[0] as Command;
  if (!["deploy", "rollback", "list"].includes(command)) fail("UNKNOWN_COMMAND");
  const flags: Flags = { dryRun: false };
  for (let i = 1; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("-")) fail("UNEXPECTED_ARGUMENT");
    const eq = token.startsWith("--") ? token.indexOf("=") : -1;
    let name = eq >= 0 ? token.slice(0, eq) : token;
    if (Object.hasOwn(SHORT, name)) name = SHORT[name];
    if (!Object.hasOwn(OPTIONS, name) || !OPTIONS[name].commands.includes(command)) fail("UNKNOWN_OPTION");
    const { key } = OPTIONS[name];
    if (key === "dryRun") {
      if (eq >= 0) fail("UNEXPECTED_VALUE");
      flags.dryRun = true;
      continue;
    }
    let value: string;
    if (eq >= 0) value = token.slice(eq + 1);
    else {
      value = argv[++i] ?? "";
      if (value.startsWith("-")) fail("MISSING_VALUE");
    }
    if (value === "") fail("MISSING_VALUE");
    if (key === "keep") {
      if (!/^[0-9]+$/.test(value) || Number(value) < 1) fail("INVALID_VALUE");
      flags.keep = Number(value);
    } else flags[key] = value;
  }
  return { command, flags };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string" && v !== "";
const isPatterns = (v: unknown): v is string[] => Array.isArray(v) && v.every(isText);

export function resolveConfig(file: unknown, envName: string | undefined, envVars: Record<string, string | undefined>): Config {
  if (!isObject(file)) return fail("INVALID_CONFIG");
  const envs = file.environments;
  if (!isObject(envs) || Object.keys(envs).length === 0) return fail("INVALID_CONFIG");
  let name: unknown = envName !== undefined ? envName : file.defaultEnvironment;
  if (name === undefined) {
    const keys = Object.keys(envs);
    if (keys.length !== 1) fail("NO_ENVIRONMENT");
    name = keys[0];
  }
  if (typeof name !== "string") return fail("INVALID_CONFIG");
  if (!Object.hasOwn(envs, name)) fail("UNKNOWN_ENVIRONMENT");
  const env = envs[name];
  if (!isObject(env)) return fail("INVALID_CONFIG");
  const pick = (key: string, fallback?: unknown) => env[key] !== undefined ? env[key] : file[key] !== undefined ? file[key] : fallback;

  const app = file.app;
  const host = envVars.DEPLOY_HOST || env.host;
  const buildCommand = pick("buildCommand", "npm run build");
  const outputDir = pick("outputDir", "dist");
  let keepReleases = pick("keepReleases", 5);
  if (envVars.DEPLOY_KEEP) keepReleases = /^[0-9]+$/.test(envVars.DEPLOY_KEEP) ? Number(envVars.DEPLOY_KEEP) : NaN;
  const include = pick("include", ["**"]);
  const exclude = pick("exclude", []);
  if (typeof app !== "string" || !/^[a-z0-9-]+$/.test(app)) return fail("INVALID_CONFIG", "app");
  if (!isText(host)) return fail("INVALID_CONFIG", "host");
  if (!isText(buildCommand)) return fail("INVALID_CONFIG", "buildCommand");
  if (!isText(outputDir)) return fail("INVALID_CONFIG", "outputDir");
  if (typeof keepReleases !== "number" || !Number.isInteger(keepReleases) || keepReleases < 1) return fail("INVALID_CONFIG", "keepReleases");
  if (!isPatterns(include)) return fail("INVALID_CONFIG", "include");
  if (!isPatterns(exclude)) return fail("INVALID_CONFIG", "exclude");
  return { app, environment: name, host, buildCommand, outputDir, keepReleases, include: [...include], exclude: [...exclude] };
}

function matches(pattern: string[], path: string[]): boolean {
  if (pattern.length === 0) return path.length === 0;
  const [head, ...rest] = pattern;
  if (head === "**") return matches(rest, path) || (path.length > 0 && matches(pattern, path.slice(1)));
  if (path.length === 0) return false;
  const re = head.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]");
  return new RegExp(`^${re}$`).test(path[0]) && matches(rest, path.slice(1));
}

export function selectArtifacts(paths: string[], include: string[], exclude: string[]): string[] {
  const any = (patterns: string[], p: string) => patterns.some((g) => matches(g.split("/"), p.split("/")));
  return [...new Set(paths)].filter((p) => any(include, p) && !any(exclude, p)).sort();
}

export function planUpload(local: FileEntry[], remote: FileEntry[]) {
  const index = (files: FileEntry[]) => {
    const m = new Map<string, FileEntry>();
    for (const f of files) {
      if (m.has(f.path)) fail("DUPLICATE_PATH");
      m.set(f.path, f);
    }
    return m;
  };
  const l = index(local);
  const r = index(remote);
  const upload: string[] = [];
  const reuse: string[] = [];
  let uploadBytes = 0;
  for (const f of local) {
    if (r.get(f.path)?.hash === f.hash) reuse.push(f.path);
    else { upload.push(f.path); uploadBytes += f.size; }
  }
  const remove = [...r.keys()].filter((p) => !l.has(p));
  return { upload: upload.sort(), reuse: reuse.sort(), remove: remove.sort(), uploadBytes };
}

export function makeReleaseId(timestampMs: number, commit: string, existingIds: string[]): string {
  if (!/^[0-9a-fA-F]{7,40}$/.test(commit)) fail("INVALID_COMMIT");
  const iso = new Date(timestampMs).toISOString();
  const base = `${iso.slice(0, 10).replaceAll("-", "")}-${iso.slice(11, 19).replaceAll(":", "")}-${commit.slice(0, 7).toLowerCase()}`;
  let id = base;
  for (let n = 2; existingIds.includes(id); n++) id = `${base}-${n}`;
  return id;
}

const newestFirst = (releases: Release[]) =>
  [...releases].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));

export function selectRollbackTarget(releases: Release[], currentId: string, to?: string): string {
  const sorted = newestFirst(releases);
  const at = sorted.findIndex((r) => r.id === currentId);
  if (at < 0) fail("UNKNOWN_CURRENT");
  if (to === undefined) {
    const prev = sorted.slice(at + 1).find((r) => r.status === "ready");
    return prev ? prev.id : fail("NO_PREVIOUS_RELEASE");
  }
  let found = sorted.filter((r) => r.id === to);
  if (found.length === 0) found = sorted.filter((r) => r.id.startsWith(to));
  if (found.length === 0) fail("UNKNOWN_RELEASE");
  if (found.length > 1) fail("AMBIGUOUS_RELEASE");
  if (found[0].id === currentId) fail("ALREADY_CURRENT");
  if (found[0].status === "failed") fail("FAILED_RELEASE");
  return found[0].id;
}

export function releasesToPrune(releases: Release[], currentId: string | null, keep: number): string[] {
  if (!Number.isInteger(keep) || keep < 1) fail("INVALID_KEEP");
  const sorted = newestFirst(releases);
  const kept = new Set(sorted.filter((r) => r.status === "ready").slice(0, keep).map((r) => r.id));
  return sorted.filter((r) => !kept.has(r.id) && r.id !== currentId).map((r) => r.id).reverse();
}

function age(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let v = bytes / 1024;
  let u = 0;
  while (v >= 1024 && u < 2) { v /= 1024; u++; }
  return `${(Math.round(v * 10) / 10).toFixed(1)} ${units[u]}`;
}

export function formatReleaseTable(releases: Release[], currentId: string | null, nowMs: number): string {
  const rows = [["  ID", "COMMIT", "AGE", "SIZE", "STATUS"]];
  for (const r of newestFirst(releases)) {
    rows.push([(r.id === currentId ? "* " : "  ") + r.id, r.commit.slice(0, 7), age(nowMs - r.createdAt), size(r.sizeBytes), r.status]);
  }
  const widths = rows[0].map((_, i) => Math.max(...rows.map((row) => row[i].length)));
  return rows
    .map((row) => row.map((c, i) => (i === 3 ? c.padStart(widths[i]) : c.padEnd(widths[i]))).join("  ").trimEnd())
    .join("\n");
}
