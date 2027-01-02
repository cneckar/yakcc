type Format = "jpeg" | "png" | "webp" | "avif";
type Fit = "contain" | "cover" | "fill";
type Size = { width: number; height: number };
export type Config = {
  width: number | null; height: number | null; fit: Fit; format: Format | "keep";
  quality: number; allowUpscale: boolean; include: string[]; exclude: string[]; name: string;
};

const FORMATS: Record<string, Format> = { jpg: "jpeg", jpeg: "jpeg", png: "png", webp: "webp", avif: "avif" };

function toFormat(v: unknown): Format | "keep" | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.toLowerCase();
  if (s === "keep") return "keep";
  return Object.hasOwn(FORMATS, s) ? FORMATS[s] : undefined;
}
const positive = (v: unknown) => Number.isInteger(v) && (v as number) > 0;
const isQuality = (v: unknown) => positive(v) && (v as number) <= 100;

const OPTIONS: Record<string, string> = {
  "--out": "output", "-o": "output", "--config": "config", "-c": "config",
  "--width": "width", "-w": "width", "--height": "height", "-h": "height",
  "--format": "format", "-f": "format", "--quality": "quality", "-q": "quality",
};

export function parseArgs(argv: string[]) {
  const out: Record<string, unknown> = { dryRun: false };
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") { positional.push(...argv.slice(i + 1)); break; }
    if (!arg.startsWith("-") || arg === "-") { positional.push(arg); continue; }
    const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
    const flag = eq < 0 ? arg : arg.slice(0, eq);
    if (flag === "--dry-run" && eq < 0) { out.dryRun = true; continue; }
    if (!Object.hasOwn(OPTIONS, flag)) throw new Error(`unknown option ${arg}`);
    const key = OPTIONS[flag];
    const value = eq < 0 ? argv[++i] : arg.slice(eq + 1);
    if (!value || (eq < 0 && value.startsWith("-"))) throw new Error(`missing value for ${flag}`);
    if (key === "width" || key === "height" || key === "quality") {
      const n = /^[0-9]+$/.test(value) ? Number(value) : NaN;
      if (!(key === "quality" ? isQuality(n) : positive(n))) throw new Error(`invalid ${key}`);
      out[key] = n;
    } else if (key === "format") {
      const f = toFormat(value);
      if (!f) throw new Error("invalid format");
      out[key] = f;
    } else out[key] = value;
  }
  if (positional.length !== 1) throw new Error("expected exactly one input");
  return { ...out, input: positional[0] } as {
    input: string; output?: string; config?: string; width?: number; height?: number;
    format?: Format | "keep"; quality?: number; dryRun: boolean;
  };
}

const strings = (v: unknown) => Array.isArray(v) && v.every((s) => typeof s === "string" && s !== "");
const CHECKS: Record<string, (v: unknown) => boolean> = {
  width: (v) => v === null || positive(v),
  height: (v) => v === null || positive(v),
  fit: (v) => v === "contain" || v === "cover" || v === "fill",
  format: (v) => toFormat(v) !== undefined,
  quality: isQuality,
  allowUpscale: (v) => typeof v === "boolean",
  include: (v) => strings(v) && (v as string[]).length > 0,
  exclude: strings,
  name: (v) => typeof v === "string" && v !== "" && !v.includes("/"),
};

export function resolveConfig(raw: unknown, overrides: object = {}): Config {
  const out: Record<string, unknown> = {
    width: null, height: null, fit: "contain", format: "keep", quality: 80,
    allowUpscale: false, include: ["**/*"], exclude: [], name: "{name}.{ext}",
  };
  const apply = (key: string, v: unknown) => {
    if (!Object.hasOwn(CHECKS, key)) throw new Error(`unknown key ${key}`);
    if (v === undefined) return;
    if (!CHECKS[key](v)) throw new Error(`invalid value for ${key}`);
    out[key] = key === "format" ? toFormat(v) : Array.isArray(v) ? [...v] : v;
  };
  if (raw !== undefined && raw !== null) {
    const proto = typeof raw === "object" ? Object.getPrototypeOf(raw) : undefined;
    if (proto !== Object.prototype && proto !== null) throw new Error("config must be an object");
    for (const [k, v] of Object.entries(raw as object)) apply(k, v);
  }
  for (const k of ["width", "height", "format", "quality"]) apply(k, (overrides as Record<string, unknown>)[k]);
  return out as Config;
}

export function computeResize(source: Size, options: Pick<Config, "width" | "height" | "fit" | "allowUpscale">) {
  const { width: sw, height: sh } = source;
  if (!positive(sw) || !positive(sh)) throw new RangeError("invalid source size");
  const { width: w, height: h, fit, allowUpscale } = options;
  const round = (n: number) => Math.max(1, Math.round(n));
  const plain = (width: number, height: number) => ({
    resize: { width, height },
    crop: null as null | (Size & { x: number; y: number }),
  });
  if (w === null && h === null) return plain(sw, sh);
  if (w !== null && h !== null && fit === "fill") {
    return allowUpscale ? plain(w, h) : plain(Math.min(w, sw), Math.min(h, sh));
  }
  let byWidth: boolean;
  if (w === null) byWidth = false;
  else if (h === null) byWidth = true;
  else byWidth = fit === "cover" ? w * sh >= h * sw : w * sh <= h * sw;
  const target = (byWidth ? w : h) as number;
  const base = byWidth ? sw : sh;
  const num = allowUpscale ? target : Math.min(target, base);
  const result = plain(round((sw * num) / base), round((sh * num) / base));
  if (w !== null && h !== null && fit === "cover") {
    const { width: rw, height: rh } = result.resize;
    const cw = Math.min(w, rw);
    const ch = Math.min(h, rh);
    if (cw !== rw || ch !== rh) {
      result.crop = { x: Math.floor((rw - cw) / 2), y: Math.floor((rh - ch) / 2), width: cw, height: ch };
    }
  }
  return result;
}

function split(path: string) {
  const slash = path.lastIndexOf("/");
  const file = path.slice(slash + 1);
  const dot = file.lastIndexOf(".");
  const ext = dot < 0 ? "" : file.slice(dot + 1).toLowerCase();
  return {
    dir: path.slice(0, slash + 1),
    file,
    stem: dot < 0 ? file : file.slice(0, dot),
    format: Object.hasOwn(FORMATS, ext) ? FORMATS[ext] : undefined,
  };
}

function matchSegment(name: string, pattern: string) {
  const source = [...pattern]
    .map((c) => (c === "*" ? "[^/]*" : c === "?" ? "[^/]" : c.replace(/[.+^$(){}|[\]\\]/, "\\$&")))
    .join("");
  return new RegExp(`^${source}$`).test(name);
}

function matchSegments(path: string[], pattern: string[]): boolean {
  if (pattern.length === 0) return path.length === 0;
  const [head, ...rest] = pattern;
  if (head === "**") return path.some((_, i) => matchSegments(path.slice(i), rest)) || matchSegments([], rest);
  return path.length > 0 && matchSegment(path[0], head) && matchSegments(path.slice(1), rest);
}

export function filterFiles(paths: string[], include: string[], exclude: string[]): string[] {
  const matches = (path: string, pattern: string) =>
    matchSegments(pattern.includes("/") ? path.split("/") : [split(path).file], pattern.split("/"));
  return [...new Set(paths)]
    .filter((p) =>
      split(p).format !== undefined &&
      !p.split("/").some((s) => s.startsWith(".")) &&
      include.some((g) => matches(p, g)) &&
      !exclude.some((g) => matches(p, g)))
    .sort();
}

export function planOutputs(files: (Size & { path: string })[], config: Config) {
  const taken = new Set<string>();
  return files.map((f) => {
    const { dir, stem, format: source } = split(f.path);
    if (!source) throw new Error(`unsupported file ${f.path}`);
    const format = config.format === "keep" ? source : config.format;
    const { resize, crop } = computeResize(f, config);
    const size = crop ?? resize;
    const tokens: Record<string, string> = {
      name: stem,
      ext: format === "jpeg" ? "jpg" : format,
      width: String(size.width),
      height: String(size.height),
    };
    const name = config.name.replace(/\{([^{}]*)\}/g, (_, t: string) => {
      if (!Object.hasOwn(tokens, t)) throw new Error(`unknown token ${t}`);
      return tokens[t];
    });
    const dot = name.lastIndexOf(".");
    const at = dot < 0 ? name.length : dot;
    let output = dir + name;
    for (let n = 2; taken.has(output.toLowerCase()); n++) output = `${dir}${name.slice(0, at)}-${n}${name.slice(at)}`;
    taken.add(output.toLowerCase());
    return { input: f.path, output, format, resize, crop };
  });
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) throw new RangeError("bytes must be finite");
  if (bytes < 0) return `-${formatBytes(-bytes)}`;
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let i = 0;
  let size = 1024;
  while (i < 2 && Math.round((bytes * 10) / size) >= 10240) { i++; size *= 1024; }
  return `${(Math.round((bytes * 10) / size) / 10).toFixed(1)} ${units[i]}`;
}

export function summarize(results: { inputBytes: number; outputBytes: number; error?: string }[]) {
  const ok = results.filter((r) => r.error === undefined);
  const inputBytes = ok.reduce((a, r) => a + r.inputBytes, 0);
  const outputBytes = ok.reduce((a, r) => a + r.outputBytes, 0);
  const savedBytes = inputBytes - outputBytes;
  const magnitude = inputBytes === 0 ? 0 : Math.round((Math.abs(savedBytes) * 1000) / inputBytes) / 10;
  const savedPercent = savedBytes < 0 && magnitude !== 0 ? -magnitude : magnitude;
  const failed = results.length - ok.length;
  const line = `${ok.length} processed, ${failed} failed, ${formatBytes(inputBytes)} -> ${formatBytes(outputBytes)} (${magnitude.toFixed(1)}% ${savedPercent < 0 ? "larger" : "saved"})`;
  return { processed: ok.length, failed, inputBytes, outputBytes, savedBytes, savedPercent, line };
}
