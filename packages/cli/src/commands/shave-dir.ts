// SPDX-License-Identifier: Apache-2.0
//
// shave-dir.ts — `yakcc shave <dir>`: every source file of a package or project (#1652).
//
// @decision DEC-CLI-SHAVE-DIR-001
// @title A directory is shaved file by file; a file that fails is counted under its reason
// @status accepted (#1652)
// @rationale
//   Coverage of a project is a number: the files seen, the atoms stored and already present, and
//   the files (or Python functions) refused, grouped by reason. One file's refusal (the mutation
//   gate, a construct the lifter does not reach, a function the Python raiser cannot write) does
//   not stop the others. Sources are TypeScript and JavaScript (.ts, .tsx, .mts, .cts, .js, .jsx,
//   .mjs, .cjs; not .d.ts) and Python (.py); tests, property files, declaration files, and dependency or build directories are not
//   sources of the project's atoms and are skipped.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, relative, sep } from "node:path";
import type { ShavedSourceRow } from "@yakcc/registry";

/** Directories that hold dependencies, build output or tooling, never the project's own source. */
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "out",
  "coverage",
  "target",
  "__pycache__",
  "venv",
  ".venv",
]);

const TS_SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const NOT_SOURCE = /(\.d\.[cm]?ts$|\.test\.|\.spec\.|\.props\.|(^|\/)test_[^/]*\.py$|_test\.py$)/;

/** Build output: skipped beside a project's own source, read when a package ships nothing else. */
const BUILD_DIRS = new Set(["dist", "build", "out"]);

/**
 * The TypeScript/JavaScript (`ts`) and Python sources under a directory, sorted, absolute. A
 * package that has no source outside its build output (a published npm package that ships only
 * `dist/`) is read from its build output: that is the only code it has.
 */
export function collectShaveSources(root: string): { ts: string[]; py: string[] } {
  // An installed package with `exports` is what its `exports` reach, and what those files require
  // (#2128): Node loads no other file of it (`@ant-design/icons`' 848 root stubs are not read).
  if (realOrSelf(root).split(sep).includes("node_modules") && hasExports(root))
    return { ts: exportsReach(root), py: [] };
  const own = collectUnder(root, SKIP_DIRS);
  if (own.ts.length + own.py.length === 0)
    return collectUnder(root, new Set([...SKIP_DIRS].filter((d) => !BUILD_DIRS.has(d))));
  // Build output the package's own code loads is its code too (#1832): bcryptjs's index.js is
  // `module.exports = require("./dist/bcrypt.js")`, and its src/ holds only the fragments its build
  // concatenates. A relative require or import of a file under a build directory is followed, and
  // what that file requires in turn.
  const held = new Set(own.ts);
  const queue = [...own.ts];
  const extra: string[] = [];
  // Node resolves a require to the file's real path; a package installed by pnpm, or linked, is
  // reached through a symlink, so a target is placed under `root` by its path from the real root.
  const realRoot = realOrSelf(root);
  const follow = (resolved: string): void => {
    const rel = relative(realRoot, realOrSelf(resolved));
    const target = join(root, rel);
    if (held.has(target) || rel.startsWith("..") || NOT_SOURCE.test(rel)) return;
    if (!rel.split(sep).some((d) => BUILD_DIRS.has(d))) return;
    if (rel.split(sep).some((d) => SKIP_DIRS.has(d) && !BUILD_DIRS.has(d))) return;
    held.add(target);
    extra.push(target);
    queue.push(target);
  };
  // The package's entry points are its code too (#2128): schema-utils ships `bin/` beside `dist/`,
  // and its `main`, `dist/index.js`, is required by nothing under `bin/`, so a package requiring
  // `schema-utils` found no module for it. A project whose own sources are TypeScript is read from
  // them, its build output being those sources compiled; an installed package (under a
  // `node_modules`) is read as Node loads it, though it ship its TypeScript too (ajv's `lib/`).
  const installed = realRoot.split(sep).includes("node_modules");
  if (installed || !own.ts.some((f) => /\.[cm]?tsx?$/.test(f)))
    for (const entry of packageEntries(root)) follow(entry);
  // An installed package with no `exports` lets any of its files be required by its path
  // (`ajv/dist/standalone`, `caniuse-lite/dist/unpacker/region`): its whole build output is read.
  if (installed && !hasExports(root))
    for (const f of collectUnder(root, new Set([...SKIP_DIRS].filter((d) => !BUILD_DIRS.has(d))))
      .ts)
      follow(f);
  for (let file = queue.shift(); file !== undefined; file = queue.shift())
    for (const resolved of relativeTargets(file)) follow(resolved);
  return { ts: [...own.ts, ...extra].sort(), py: own.py };
}

/**
 * The files a package's manifest names as what Node loads of it: its `main` (Node's `index.js`
 * when it has none, as `require` of the directory gives) and each file its `exports` maps to, under
 * any condition, except a pattern. Empty where the directory has no manifest.
 */
function packageEntries(root: string): string[] {
  let manifest: { main?: unknown; exports?: unknown };
  try {
    manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as typeof manifest;
  } catch {
    return [];
  }
  const req = createRequire(join(root, "package.json"));
  const out: string[] = [];
  const add = (spec: string): void => {
    if (spec.includes("*")) return;
    try {
      const target = req.resolve(spec.startsWith(".") ? spec : `./${spec}`);
      if (TS_SOURCE.test(target)) out.push(target);
    } catch {
      // Not a file of the package.
    }
  };
  add(typeof manifest.main === "string" ? manifest.main : "./");
  const leaves = (v: unknown): void => {
    if (typeof v === "string") add(v);
    else if (Array.isArray(v)) for (const x of v) leaves(x);
    else if (v !== null && typeof v === "object") for (const x of Object.values(v)) leaves(x);
  };
  leaves(manifest.exports);
  return out;
}

/**
 * The files of an installed package its `exports` reach: each target, under any condition, a
 * pattern's (`./*` → `./lib/icons/*.js`) over the files that exist, and what each requires or
 * imports by a relative path inside the package, in turn.
 */
function exportsReach(root: string): string[] {
  const realRoot = realOrSelf(root);
  const held = new Set<string>();
  const queue: string[] = [];
  const add = (resolved: string): void => {
    const rel = relative(realRoot, realOrSelf(resolved));
    const target = join(root, rel);
    if (held.has(target) || rel.startsWith("..") || NOT_SOURCE.test(rel)) return;
    if (!TS_SOURCE.test(rel) || rel.split(sep).includes("node_modules")) return;
    held.add(target);
    queue.push(target);
  };
  for (const entry of packageEntries(root)) add(entry);
  for (const file of patternTargets(root)) add(file);
  for (let file = queue.shift(); file !== undefined; file = queue.shift())
    for (const resolved of relativeTargets(file)) add(resolved);
  return [...held].sort();
}

/** The files a package's `exports` patterns map to (`./lib/icons/*.js`), as they exist. */
function patternTargets(root: string): string[] {
  let exportsField: unknown;
  try {
    exportsField = (
      JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { exports?: unknown }
    ).exports;
  } catch {
    return [];
  }
  const patterns: string[] = [];
  const leaves = (v: unknown): void => {
    if (typeof v === "string") {
      if (v.includes("*")) patterns.push(v);
    } else if (Array.isArray(v)) for (const x of v) leaves(x);
    else if (v !== null && typeof v === "object") for (const x of Object.values(v)) leaves(x);
  };
  leaves(exportsField);
  const out: string[] = [];
  for (const pattern of patterns) {
    const [prefix = "", suffix = ""] = pattern.replace(/^\.\//, "").split("*");
    const base = join(root, dirname(`${prefix}x`));
    let files: string[];
    try {
      files = collectUnder(base, new Set(["node_modules"])).ts;
    } catch {
      continue;
    }
    for (const f of files) {
      const rel = relative(root, f).split(sep).join("/");
      if (
        rel.startsWith(prefix) &&
        rel.endsWith(suffix) &&
        rel.length > prefix.length + suffix.length
      )
        out.push(f);
    }
  }
  return out;
}

/** Whether a package's manifest has an `exports` field (which closes its other files to `require`). */
function hasExports(root: string): boolean {
  try {
    const m = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { exports?: unknown };
    return m.exports !== undefined && m.exports !== null;
  } catch {
    return true;
  }
}

/** A path's real path, or the path when it has none (it does not exist). */
function realOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** The files a module names by a relative `require("./…")`, `import … from "./…"` or `export … from`. */
function relativeTargets(file: string): string[] {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const out: string[] = [];
  const req = createRequire(file);
  const spec = /(?:require\s*\(\s*|\bfrom\s*|\bimport\s*\(\s*)(["'])(\.{1,2}\/[^"'\n]+)\1/g;
  for (const m of text.matchAll(spec)) {
    try {
      const target = req.resolve(m[2] as string);
      if (TS_SOURCE.test(target)) out.push(target);
    } catch {
      // Not a file this module resolves.
    }
  }
  return out;
}

function collectUnder(root: string, skip: ReadonlySet<string>): { ts: string[]; py: string[] } {
  const ts: string[] = [];
  const py: string[] = [];
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue;
      const path = join(dir, e.name);
      if (e.isDirectory()) {
        if (!skip.has(e.name)) walk(path);
        continue;
      }
      if (!e.isFile() || NOT_SOURCE.test(relative(root, path))) continue;
      if (TS_SOURCE.test(e.name)) ts.push(path);
      else if (e.name.endsWith(".py")) py.push(path);
    }
  };
  walk(root);
  return { ts: ts.sort(), py: py.sort() };
}

/**
 * A refusal's reason, as the group it is counted under: the error's first line, up to the first
 * " — " (where messages go on to name the particular atom or mutant), at most 120 characters.
 */
export function reasonGroup(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const line = msg.split("\n")[0] ?? msg;
  const cut = line.indexOf(" — ");
  return (cut > 0 ? line.slice(0, cut) : line).slice(0, 120);
}

/** Group refusals by reason, the largest group first. */
export function groupRefusals(
  refused: readonly { readonly name: string; readonly reason: string }[],
): [reason: string, names: string[]][] {
  const by = new Map<string, string[]>();
  for (const r of refused) by.set(r.reason, [...(by.get(r.reason) ?? []), r.name]);
  return [...by].sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1));
}

/** A package's name for the root catalog: `name@version` from its package.json, else the directory. */
export function packageName(root: string): string {
  try {
    const pj = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      name?: string;
      version?: string;
    };
    if (typeof pj.name === "string" && pj.name !== "")
      return typeof pj.version === "string" ? `${pj.name}@${pj.version}` : pj.name;
  } catch {
    // No package.json: the directory's name.
  }
  return basename(root);
}

/**
 * The atom covering a definition: of a file's atoms (with their source ranges), the narrowest one
 * whose range contains the definition's start.
 */
export function coveringAtom<
  A extends { readonly sourceRange: { readonly start: number; readonly end: number } },
>(atoms: readonly A[], offset: number): A | undefined {
  let best: A | undefined;
  for (const a of atoms)
    if (a.sourceRange.start <= offset && offset < a.sourceRange.end)
      if (
        best === undefined ||
        a.sourceRange.end - a.sourceRange.start < best.sourceRange.end - best.sourceRange.start
      )
        best = a;
  return best;
}

/** The version in a package's package.json, or null. */
export function packageVersion(root: string): string | null {
  try {
    const pj = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      version?: unknown;
    };
    return typeof pj.version === "string" && pj.version !== "" ? pj.version : null;
  } catch {
    return null;
  }
}

/**
 * The licence a package's package.json declares (#2130 ask 3): its `license` string (an SPDX
 * expression), or the legacy `{ type }` object or `licenses: [{ type }]` list joined with OR. Null
 * when it declares none.
 */
export function packageLicence(root: string): string | null {
  try {
    const pj = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      license?: unknown;
      licenses?: unknown;
    };
    const typeOf = (l: unknown): string | null =>
      typeof l === "string" && l.trim() !== ""
        ? l.trim()
        : l !== null && typeof l === "object" && typeof (l as { type?: unknown }).type === "string"
          ? (l as { type: string }).type.trim() || null
          : null;
    const one = typeOf(pj.license);
    if (one !== null) return one;
    if (Array.isArray(pj.licenses)) {
      const all = pj.licenses.map(typeOf).filter((t): t is string => t !== null);
      if (all.length === 1) return all[0] as string;
      if (all.length > 1) return `(${all.join(" OR ")})`;
    }
    return null;
  } catch {
    return null;
  }
}

/** Licence text kept per package is bounded: a notice, not a vendored document (#2960 row 6). */
export const NOTICE_TEXT_MAX = 20_000;

/**
 * What a copy of a package's code must carry (#2960 row 6): its licence file's text and the
 * copyright lines in it. MIT, BSD, ISC and Apache each require the copyright notice and the
 * permission notice in copies; the SPDX id alone (`packageLicence`) is neither. The file is the
 * package root's LICENSE, LICENCE, COPYING or NOTICE (any case, any extension), in that order;
 * copyright lines are the lines of every such file that begin with "Copyright", "(c)" or "©".
 * Nothing is made up: a package whose files state no copyright line gives none, and `author` is
 * kept apart, as what its package.json says, never turned into a copyright line.
 */
export interface PackageNotice {
  readonly file: string | null;
  readonly text: string | null;
  readonly copyright: readonly string[];
  readonly author: string | null;
}

export function packageNotice(root: string): PackageNotice {
  const order = ["license", "licence", "copying", "notice"];
  let names: string[] = [];
  try {
    names = readdirSync(root).filter((n) => {
      const base = n.toLowerCase().replace(/[-_.].*$/, "");
      return order.includes(base) && statSync(join(root, n)).isFile();
    });
  } catch {
    names = [];
  }
  const rank = (n: string) => order.indexOf(n.toLowerCase().replace(/[-_.].*$/, ""));
  names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, "en"));
  const copyright: string[] = [];
  let file: string | null = null;
  let text: string | null = null;
  for (const n of names) {
    let body: string;
    try {
      body = readFileSync(join(root, n), "utf8");
    } catch {
      continue;
    }
    if (file === null && rank(n) < 3) {
      file = n;
      text = body.length > NOTICE_TEXT_MAX ? body.slice(0, NOTICE_TEXT_MAX) : body;
    }
    for (const line of body.split(/\r?\n/)) {
      const t = line.trim();
      if (/^(copyright\b|\(c\)|©)/i.test(t) && !copyright.includes(t)) copyright.push(t);
    }
  }
  let author: string | null = null;
  try {
    const pj = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { author?: unknown };
    const a = pj.author;
    author =
      typeof a === "string" && a.trim() !== ""
        ? a.trim()
        : a !== null && typeof a === "object" && typeof (a as { name?: unknown }).name === "string"
          ? (a as { name: string }).name.trim() || null
          : null;
  } catch {
    author = null;
  }
  return { file, text, copyright, author };
}

/** The commit of the git checkout holding `dir`, or null when it is in none (or git is absent). */
export function gitCommit(dir: string): string | null {
  try {
    const out = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    }).trim();
    return /^[0-9a-f]{40,64}$/.test(out) ? out : null;
  } catch {
    return null;
  }
}

/** SHA-256 (hex) of a file's bytes. */
export function fileSha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/**
 * The source identity of a shaved package's files (#1570, DEC-REGISTRY-SOURCE-IDENTITY-001):
 * per file, the package version, the git commit, the SHA-256 of its bytes and the shave time.
 */
export function sourceIdentity(
  root: string,
  pkg: string,
  files: readonly string[],
  shavedAt: number = Date.now(),
): ShavedSourceRow[] {
  const version = packageVersion(root);
  const licence = packageLicence(root);
  const commit = gitCommit(root);
  return files.map((f) => ({
    pkg,
    file: relative(root, f).split(sep).join("/"),
    version,
    commit,
    sha256: fileSha256(f),
    shavedAt,
    rootPath: root,
    licence,
  }));
}
