// SPDX-License-Identifier: Apache-2.0
//
// catalog-names.mjs: the root catalog's name for a definition emit-check finds in a package's
// build output (#2348).
//
// emit-check lists a package's roots from the modules Node loads (its `dist`). Where a package
// ships its own TypeScript beside its build, `yakcc shave <dir>` reads that source and catalogs
// its roots by the source files (`src/abs.ts#abs`; DEC-CLI-SHAVE-DIR-001), so the build's name
// (`dist/abs.js#abs`) is in no catalog and the root failed as "not in the root catalog".
//
// A definition is given the catalog's name for it when one is certain:
//
// - its build file has a source map, and the map puts the definition in a source file whose root
//   of that name the catalog has; or
// - with no source map, exactly one cataloged root has its name, in a file with the same path
//   once the build and source directories (`dist`, `lib`, `src`, …) and the extension are
//   stripped: `dist/lib/specificity.js` and `src/lib/specificity.ts`.
//
// Anything else is left as it was, a catalog failure: refuse, do not guess.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";

/** The catalog's roots of a package (`yakcc roots <pkg@version> --json --all`), by id and by name. */
export function catalogOf(rows) {
  const ids = new Set();
  const byName = new Map();
  for (const r of rows) {
    ids.add(r.id);
    const list = byName.get(r.name);
    if (list === undefined) byName.set(r.name, [r.id]);
    else list.push(r.id);
  }
  return { ids, byName };
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_VALUE = new Map([...B64].map((c, i) => [c, i]));

/** A source map's `mappings`, decoded: each generated line's segments `[column, source]`. */
function decodeMappings(mappings) {
  const lines = [];
  let source = 0;
  for (const line of mappings.split(";")) {
    const segments = [];
    let column = 0;
    for (const seg of line.split(",")) {
      if (seg === "") continue;
      const values = [];
      let value = 0;
      let shift = 0;
      for (const c of seg) {
        const digit = B64_VALUE.get(c);
        if (digit === undefined) return undefined;
        value += (digit & 31) << shift;
        if (digit & 32) shift += 5;
        else {
          values.push(value & 1 ? -(value >>> 1) : value >>> 1);
          value = 0;
          shift = 0;
        }
      }
      column += values[0] ?? 0;
      if (values.length >= 4) {
        source += values[1];
        segments.push([column, source]);
      }
      // Later fields (original line, column, name) are not needed: they are read only for their
      // place in the sequence, which the delta encoding of the next segment does not depend on.
    }
    lines.push(segments);
  }
  return lines;
}

const maps = new Map();

/** A build file's source map: its sources (paths from the package root) and decoded lines. */
function sourceMapOf(path, pkgRoot) {
  if (maps.has(path)) return maps.get(path);
  let map;
  try {
    const text = readFileSync(path, "utf8");
    const url = text.match(/\/\/[#@] sourceMappingURL=([^\s'"]+)\s*$/)?.[1];
    let json;
    if (url?.startsWith("data:")) {
      const comma = url.indexOf(",");
      json = /;base64$/.test(url.slice(0, comma))
        ? Buffer.from(url.slice(comma + 1), "base64").toString("utf8")
        : decodeURIComponent(url.slice(comma + 1));
    } else {
      const file = url !== undefined ? join(dirname(path), url) : `${path}.map`;
      if (existsSync(file)) json = readFileSync(file, "utf8");
    }
    if (json !== undefined) {
      const raw = JSON.parse(json);
      const base = join(dirname(path), raw.sourceRoot ?? "");
      const lines = decodeMappings(String(raw.mappings ?? ""));
      if (lines !== undefined)
        map = {
          sources: (raw.sources ?? []).map((s) =>
            normalize(relative(pkgRoot, join(base, s.replace(/^webpack:\/\/[^/]*\//, "")))),
          ),
          lines,
          text,
        };
    }
  } catch {
    map = undefined;
  }
  maps.set(path, map);
  return map;
}

/** The offset of a top-level-or-nested definition of `name` in a module's text (TypeScript AST). */
function definitionOffset(ts, path, text, name) {
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  let found;
  const visit = (n) => {
    if (found !== undefined) return;
    if ((ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n)) && n.name?.text === name)
      found = n.name.getStart(sf);
    else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name)
      found = n.name.getStart(sf);
    else ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

/** The source file a source map puts an offset of the generated text in. */
function sourceAt(map, offset) {
  const before = map.text.slice(0, offset);
  const line = before.split("\n").length - 1;
  const column = offset - (before.lastIndexOf("\n") + 1);
  const segments = map.lines[line];
  if (segments === undefined || segments.length === 0) return undefined;
  let hit;
  for (const s of segments) {
    if (s[0] > column) break;
    hit = s;
  }
  return map.sources[(hit ?? segments[0])[1]];
}

const DIRS = new Set(["dist", "build", "out", "lib", "src", "esm", "cjs", "es", "umd", "module"]);

/** A file's path with its build or source directories and its extension stripped. */
function stem(file) {
  const parts = file.replace(/\.[cm]?[jt]sx?$/, "").split("/");
  while (parts.length > 1 && DIRS.has(parts[0])) parts.shift();
  return parts.join("/");
}

/**
 * The catalog's id (`<file>#<name>`) for a definition `name` in the build file `file` (a path
 * from the package root `pkgRoot`), or undefined where none is certain.
 */
export function catalogName({ ts, catalog, pkgRoot, file, name }) {
  const named = catalog.byName.get(name) ?? [];
  if (named.length === 0) return undefined;
  const map = sourceMapOf(join(pkgRoot, file), pkgRoot);
  if (map !== undefined) {
    const offset = definitionOffset(ts, file, map.text, name);
    const source = offset === undefined ? undefined : sourceAt(map, offset);
    const id = source === undefined ? undefined : `${source}#${name}`;
    return id !== undefined && catalog.ids.has(id) ? id : undefined;
  }
  const same = named.filter((id) => stem(id.slice(0, id.lastIndexOf("#"))) === stem(file));
  return same.length === 1 ? same[0] : undefined;
}
