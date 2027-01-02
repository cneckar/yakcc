export function sniffImage(b: Uint8Array): { format: "png" | "gif" | "jpeg"; width: number; height: number } | null {
  const has = (at: number, vals: number[]) => vals.every((v, i) => b[at + i] === v);
  const text = (s: string) => [...s].map((c) => c.charCodeAt(0));
  const u16 = (i: number) => b[i] * 256 + b[i + 1];
  const out = (format: "png" | "gif" | "jpeg", width: number, height: number) =>
    width && height ? { format, width, height } : null;
  if (b.length >= 24 && has(0, [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]) && has(12, text("IHDR")))
    return out("png", u16(16) * 65536 + u16(18), u16(20) * 65536 + u16(22));
  if (b.length >= 10 && (has(0, text("GIF87a")) || has(0, text("GIF89a"))))
    return out("gif", b[6] + b[7] * 256, b[8] + b[9] * 256);
  if (!has(0, [0xff, 0xd8])) return null;
  let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xff) return null;
    while (b[i] === 0xff) i++;
    if (i >= b.length) return null;
    const m = b[i++];
    if (m === 1 || (m >= 0xd0 && m <= 0xd7)) continue;
    if (m === 0xd9 || m === 0xda || i + 2 > b.length) return null;
    const len = u16(i);
    if (len < 2) return null;
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc)
      return i + 7 <= b.length ? out("jpeg", u16(i + 5), u16(i + 3)) : null;
    i += len;
  }
  return null;
}

function compile(pattern: string): (path: string) => boolean {
  const bad = () => new Error(`invalid pattern: ${pattern}`);
  let depth = 0;
  for (const c of pattern) {
    if (c === "{" && ++depth > 1) throw bad();
    if (c === "}" && --depth < 0) throw bad();
    if (c === "/" && depth) throw bad();
  }
  if (depth) throw bad();
  const segs = pattern.split("/").map((s) => {
    if (s === "**") return null;
    if (s.includes("**")) throw bad();
    let re = "";
    let inside = false;
    for (const c of s) {
      if (c === "*") re += "[^/]*";
      else if (c === "?") re += "[^/]";
      else if (c === "{") { inside = true; re += "(?:"; }
      else if (c === "}") { inside = false; re += ")"; }
      else if (c === "," && inside) re += "|";
      else re += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
    return { re: new RegExp(`^${re}$`), dot: s.startsWith(".") };
  });
  return (path) => {
    const parts = path.split("/");
    const match = (i: number, j: number): boolean => {
      if (i === segs.length) return j === parts.length;
      const s = segs[i];
      if (s === null)
        return match(i + 1, j) || (j < parts.length && !parts[j].startsWith(".") && match(i, j + 1));
      return j < parts.length && (s.dot || !parts[j].startsWith(".")) && s.re.test(parts[j]) && match(i + 1, j + 1);
    };
    return match(0, 0);
  };
}

export function selectFiles(paths: string[], include: string[], exclude: string[]): string[] {
  const inc = include.map(compile);
  const exc = exclude.map(compile);
  return [...new Set(paths)].filter((p) => inc.some((m) => m(p)) && !exc.some((m) => m(p)));
}

const positiveInt = (n: number) => Number.isInteger(n) && n > 0;

export function planVariants(source: { width: number; height: number }, widths: number[]) {
  if (![source.width, source.height, ...widths].every(positiveInt)) throw new RangeError("invalid size");
  const set = new Set(widths.map((w) => Math.min(w, source.width)));
  return [...set]
    .sort((a, b) => a - b)
    .map((width) => ({ width, height: Math.max(1, Math.round((source.height * width) / source.width)) }));
}

export function findQuality(
  sizeAt: (q: number) => number,
  { maxBytes, minQuality, maxQuality }: { maxBytes: number; minQuality: number; maxQuality: number },
) {
  if (!positiveInt(minQuality) || !positiveInt(maxQuality) || minQuality > maxQuality || maxQuality > 100 ||
    !Number.isFinite(maxBytes) || maxBytes < 0) throw new RangeError("invalid options");
  const seen = new Map<number, number>();
  let lo = minQuality;
  let hi = maxQuality;
  let best: number | undefined;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const size = sizeAt(mid);
    seen.set(mid, size);
    if (size <= maxBytes) { best = mid; lo = mid + 1; } else hi = mid - 1;
  }
  const quality = best ?? minQuality;
  return { quality, bytes: seen.get(quality)!, withinBudget: best !== undefined };
}

type Entry = { hash: string; configKey: string; outputs: string[] };
type Reason = "new" | "changed" | "config" | "missing-output";

export function planIncremental(
  sources: { path: string; hash: string }[],
  manifest: Record<string, Entry>,
  configKey: string,
  existingOutputs: string[],
) {
  const current = new Set(sources.map((s) => s.path));
  if (current.size !== sources.length) throw new Error("duplicate source path");
  const existing = new Set(existingOutputs);
  const process: { path: string; reason: Reason }[] = [];
  const skip: string[] = [];
  const kept = new Set<string>();
  for (const { path, hash } of sources) {
    const e = Object.hasOwn(manifest, path) ? manifest[path] : undefined;
    e?.outputs.forEach((o) => kept.add(o));
    const reason: Reason | null = !e ? "new" : e.hash !== hash ? "changed" : e.configKey !== configKey ? "config"
      : e.outputs.some((o) => !existing.has(o)) ? "missing-output" : null;
    if (reason) process.push({ path, reason });
    else skip.push(path);
  }
  const stale = Object.entries(manifest)
    .filter(([p]) => !current.has(p))
    .flatMap(([, e]) => e.outputs)
    .filter((o) => existing.has(o) && !kept.has(o));
  return { process, skip, remove: [...new Set(stale)].sort() };
}

export function scheduleBatch(
  jobs: { id: string; memoryMb: number; durationMs: number }[],
  { workers, memoryLimitMb }: { workers: number; memoryLimitMb: number },
) {
  if (!positiveInt(workers) || !Number.isFinite(memoryLimitMb) || memoryLimitMb <= 0 ||
    !jobs.every((j) => Number.isFinite(j.memoryMb) && j.memoryMb >= 0 && positiveInt(j.durationMs)))
    throw new RangeError("invalid input");
  if (new Set(jobs.map((j) => j.id)).size !== jobs.length) throw new Error("duplicate id");
  const pending = [...jobs];
  const timeline: { id: string; worker: number; start: number; end: number }[] = [];
  let running: { worker: number; end: number; memory: number }[] = [];
  let now = 0;
  while (pending.length) {
    running = running.filter((r) => r.end > now);
    for (let i = 0; i < pending.length && running.length < workers; ) {
      const j = pending[i];
      const used = running.reduce((s, r) => s + r.memory, 0);
      const fits = running.length === 0 || used + j.memoryMb <= memoryLimitMb;
      if (!fits) { i++; continue; }
      let worker = 0;
      while (running.some((r) => r.worker === worker)) worker++;
      running.push({ worker, end: now + j.durationMs, memory: j.memoryMb });
      timeline.push({ id: j.id, worker, start: now, end: now + j.durationMs });
      pending.splice(i, 1);
    }
    now = Math.min(...running.map((r) => r.end));
  }
  return { timeline, makespanMs: Math.max(0, ...timeline.map((t) => t.end)) };
}
