function compile(pattern: string): (path: string) => boolean {
  const segs = pattern.split("/");
  if (pattern === "" || segs.some((s) => s !== "**" && s.includes("**"))) {
    throw new Error("invalid pattern");
  }
  let src = "";
  segs.forEach((s, i) => {
    const last = i === segs.length - 1;
    if (s === "**") {
      src += last ? "[^/]+(?:/[^/]+)*" : "(?:[^/]+/)*";
    } else {
      src += s.replace(/[.+^${}()|[\]\\*?]/g, (c) =>
        c === "*" ? "[^/]*" : c === "?" ? "[^/]" : "\\" + c,
      );
      if (!last) src += "/";
    }
  });
  const re = new RegExp("^" + src + "$");
  const baseOnly = !pattern.includes("/");
  return (p) => re.test(baseOnly ? p.slice(p.lastIndexOf("/") + 1) : p);
}

export function selectArtifacts(paths: string[], patterns: string[]): string[] {
  const rules = patterns.map((p) => {
    const include = !p.startsWith("!");
    return { include, match: compile(include ? p : p.slice(1)) };
  });
  return [...new Set(paths)]
    .filter((path) => rules.findLast((r) => r.match(path))?.include === true)
    .sort();
}

export function orderSteps(steps: { name: string; needs?: string[] }[]): string[][] {
  const names = new Set<string>();
  for (const s of steps) {
    if (names.has(s.name)) throw new Error(`duplicate step: ${s.name}`);
    names.add(s.name);
  }
  for (const s of steps) {
    for (const n of s.needs ?? []) {
      if (!names.has(n)) throw new Error(`unknown step: ${n}`);
    }
  }
  const done = new Set<string>();
  const stages: string[][] = [];
  let left = [...steps];
  while (left.length) {
    const ready = left.filter((s) => (s.needs ?? []).every((n) => done.has(n)));
    if (!ready.length) {
      throw new Error(`dependency cycle: ${left.map((s) => s.name).sort().join(", ")}`);
    }
    stages.push(ready.map((s) => s.name));
    ready.forEach((s) => done.add(s.name));
    left = left.filter((s) => !done.has(s.name));
  }
  return stages;
}

export function expandTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(
    /\$\$|\$\{([^}]*)(\}?)/g,
    (match: string, body: string | undefined, close: string | undefined) => {
      if (match === "$$") return "$";
      const m = /^([A-Za-z_][A-Za-z0-9_]*)(?::-([\s\S]*))?$/.exec(body!);
      if (!close || !m) throw new Error("invalid placeholder");
      const name = m[1]!;
      const fallback = m[2];
      const value = Object.hasOwn(vars, name) ? vars[name] : undefined;
      if (fallback !== undefined) return value ? value : fallback;
      if (value === undefined) throw new Error(`missing variable: ${name}`);
      return value;
    },
  );
}

export function redactSecrets(text: string, secrets: string[]): string {
  const hidden = new Array<boolean>(text.length).fill(false);
  for (const s of secrets) {
    if (s.length < 4) continue;
    for (let i = text.indexOf(s); i >= 0; i = text.indexOf(s, i + 1)) {
      hidden.fill(true, i, i + s.length);
    }
  }
  let out = "";
  for (let i = 0; i < text.length; i++) {
    if (!hidden[i]) out += text[i];
    else if (!hidden[i - 1]) out += "***";
  }
  return out;
}

const positive = (n: number) => Number.isInteger(n) && n > 0;

export function planBatches(
  files: { path: string; size: number }[],
  limits: { maxBytes: number; maxFiles: number },
): { paths: string[]; bytes: number }[] {
  const { maxBytes, maxFiles } = limits;
  if (!positive(maxBytes) || !positive(maxFiles)) throw new RangeError("invalid limits");
  if (files.some((f) => !Number.isInteger(f.size) || f.size < 0)) throw new RangeError("invalid size");
  const sorted = [...files].sort(
    (a, b) => b.size - a.size || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  );
  const batches: { paths: string[]; bytes: number }[] = [];
  for (const f of sorted) {
    const b = batches.find((b) => b.bytes + f.size <= maxBytes && b.paths.length < maxFiles);
    if (b) {
      b.paths.push(f.path);
      b.bytes += f.size;
    } else batches.push({ paths: [f.path], bytes: f.size });
  }
  return batches;
}

export function evaluateHealth(
  probes: { ok: boolean; latencyMs: number }[],
  options: { healthyThreshold: number; unhealthyThreshold: number; maxLatencyMs: number },
): { status: "healthy" | "unhealthy" | "pending"; probesUsed: number } {
  const { healthyThreshold, unhealthyThreshold, maxLatencyMs } = options;
  if (!positive(healthyThreshold) || !positive(unhealthyThreshold)) throw new RangeError("invalid threshold");
  let passes = 0;
  let fails = 0;
  for (const [i, p] of probes.entries()) {
    if (p.ok && p.latencyMs <= maxLatencyMs) {
      passes++;
      fails = 0;
    } else {
      fails++;
      passes = 0;
    }
    if (passes >= healthyThreshold) return { status: "healthy", probesUsed: i + 1 };
    if (fails >= unhealthyThreshold) return { status: "unhealthy", probesUsed: i + 1 };
  }
  return { status: "pending", probesUsed: probes.length };
}
