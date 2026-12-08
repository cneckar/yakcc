// SPDX-License-Identifier: Apache-2.0
/**
 * A root's own graph (#1657): a named definition lifted whole, under a contract of its own, with its
 * calls to the package's other named definitions linked to their contracts.
 *
 * @decision DEC-SHAVE-ROOT-GRAPHS-001
 * @title A root is stored as one implementation: its whole definition's graph, linked to its closure
 * @status accepted (#1657)
 * @rationale
 *   Shave decomposes a large definition (csv-parse's `parse`, `Parser`, `transform`) into many
 *   atoms, so no stored graph is the definition itself, and the catalog has nothing to hand a
 *   reader who picked it. A root therefore gets one more implementation: the definition lifted
 *   whole. Its contract is derived as an atom's is, offline: the static intent extraction over the
 *   definition's text (its JSDoc and signature) and `specFromIntent`. A free name the definition
 *   calls that is another named definition of the package (its `callees`) is linked to that
 *   definition's contract (#1279), so the root's graph and the roots it calls form its closure by
 *   links, and emitting it is following them. A definition the lifter refuses keeps the graph root
 *   of the atom covering it, if any. The atoms stay as they are: a root is an addition, not a
 *   replacement, and changes no atom's or block's identity.
 *
 * @decision DEC-SHAVE-MODULE-ATOMS-001
 * @title Each module is stored whole, as an atom of its statements with its module record; a root's
 * module-level names link to its own module's atom
 * @status accepted (#1651)
 * @rationale
 *   A root reads names its module binds at top level: constants (`MAX_LENGTH`), values a `require`
 *   binds (`const { safeRe: re, t } = require('./internal/re')`), objects its statements fill in
 *   order (`t`, after re.js has run its `createToken(..)` calls). The value of such a name is the
 *   module's statements run in order, so each module of the package is also stored whole: its
 *   source lifted as one atom of statements, which declares its bindings (DEC-DUC-MODULE-STATEMENTS,
 *   #1290), under a contract derived as a root's is; and a module record (`duc_modules`) holding that
 *   statement and `requires`, each relative `require` specifier resolved to the package's module it
 *   names. A root's free name its module declares, that is not one of the roots it calls, is linked
 *   to its own module's atom: the name a root reads is the name its module binds, so an import's
 *   renaming (`safeRe: re`) needs nothing. A `require` the module makes is resolved through the
 *   record, outside identity. Another package's module (`require("ms")`) is resolved as Node resolves
 *   it from the requiring file and named as a shave of that package names it (#1832), so it links
 *   once that package is shaved into the same registry and is a hole until then. A dynamic specifier,
 *   a built-in, or one that does not resolve is left out of `requires`, and so stays a hole.
 *
 *   The file's atoms, which `yakcc shave <dir>` stores first, link those names the same way (the
 *   `moduleLinks` option, #1657). A function's atom can share its root's contract, so a closure
 *   through a link to that contract may choose either. Linked to the atom of one statement
 *   (`const Range = require('../classes/range')`), which has no module record, its `require`
 *   never resolved: semver's `simplify` failed `yakcc emit` through `satisfies`. The names of the file's
 *   own definitions stay linked to their atoms, as a root's callees are.
 *
 *   A JSON file a module requires (`require('../package.json')`, semver's bin) is a module too:
 *   CommonJS gives `module.exports = JSON.parse(<the file's text>)` for it, and that is the source
 *   stored, so its record, emit and a receiver read it as any module (#1812 follow-up). The text is
 *   parsed, not written as an object literal, whose `__proto__` key means something else. Only a
 *   file inside the package (`root`) is read, and one that is not valid JSON is left out.
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { canonicalAstHash, canonicalize, specHash } from "@yakcc/contracts";
import { declaredNamesOf, liftAtom, recordRoot, requireSpecifiers, unpackGraph } from "@yakcc/duc";
import type { DucImplementationRow } from "@yakcc/registry";
import { Node, Project, ScriptKind } from "ts-morph";
import { STATIC_MODEL_TAG, STATIC_PROMPT_VERSION } from "../intent/constants.js";
import { staticExtract } from "../intent/static-extract.js";
import { validateIntentCard } from "../intent/validate-intent-card.js";
import { ducImplementationOf } from "../persist/atom-persist.js";
import { specFromIntent } from "../persist/spec-from-intent.js";
import type { RootName } from "./root-names.js";

/** A named definition, and its source text. */
export interface NamedSource {
  readonly name: RootName;
  readonly source: string;
}

/** A root's implementation, by the definition it is for (`file#name`). */
export interface RootImplementation {
  readonly id: string;
  readonly row: DucImplementationRow;
}

function contractOf(source: string) {
  const card = validateIntentCard(
    staticExtract(source, {
      sourceHash: canonicalAstHash(source),
      modelVersion: STATIC_MODEL_TAG,
      promptVersion: STATIC_PROMPT_VERSION,
      extractedAt: "1970-01-01T00:00:00.000Z",
    }),
  );
  return specFromIntent(card, canonicalAstHash(source), source);
}

/** A module of the package: its file (relative to the package), its path, and its source. */
export interface ModuleSource {
  readonly file: string;
  readonly path: string;
  readonly source: string;
}

/** A module stored whole (DEC-SHAVE-MODULE-ATOMS-001): its atom, what it declares, its record. */
export interface ModuleImplementation {
  readonly file: string;
  readonly row: DucImplementationRow;
  readonly declares: readonly string[];
  readonly record: { readonly moduleRoot: string; readonly record: string };
}

const decoder = new TextDecoder();
const canonicalText = (value: unknown): string =>
  decoder.decode(canonicalize(value as Parameters<typeof canonicalize>[0]));

/** The package module a relative specifier names from a module, if the package holds it. */
function resolveIn(
  from: string,
  specifier: string,
  modules: ReadonlyMap<string, ModuleSource>,
): ModuleSource | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const req = createRequire(from);
  for (const s of [specifier, `${specifier}.js`, `${specifier}.ts`, `${specifier}/index.js`]) {
    try {
      const m = modules.get(req.resolve(s));
      if (m !== undefined) return m;
    } catch {
      // Not this candidate.
    }
  }
  return undefined;
}

/**
 * The module of another package that a bare specifier names from a module (`require("ms")`, #1832):
 * resolved as Node resolves it from the requiring file, and named as a shave of that package names
 * its modules, `<name>@<version>/<file>` (the nearest package.json above the file that has a name).
 * A Node built-in, or a specifier that does not resolve here, is undefined.
 */
function foreignModuleId(from: string, specifier: string): string | undefined {
  if (specifier.startsWith(".") || specifier.startsWith("/") || isBuiltin(specifier))
    return undefined;
  let path: string;
  try {
    path = createRequire(from).resolve(specifier);
  } catch {
    return undefined;
  }
  if (!isAbsolute(path)) return undefined;
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    const pj = join(dir, "package.json");
    if (existsSync(pj)) {
      try {
        const { name, version } = JSON.parse(readFileSync(pj, "utf8")) as {
          name?: unknown;
          version?: unknown;
        };
        if (typeof name === "string" && name !== "")
          return `${typeof version === "string" ? `${name}@${version}` : name}/${relative(dir, path)}`;
      } catch {
        // Not a package's manifest: look further up.
      }
    }
    if (dirname(dir) === dir) return undefined;
  }
}

/**
 * Each module stored whole: its source as one atom of statements, under its own contract, and its
 * module record (`id` `<pkg>/<file>`; `requires` the specifiers the package resolves). A module the
 * lifter does not give as statements (one that lifts as a single function), or whose contract
 * cannot be derived, is left out.
 */
export function moduleImplementations(
  pkg: string,
  sources: readonly ModuleSource[],
  /** The package's directory: a JSON file a module requires from inside it is a module too. */
  root?: string,
): ModuleImplementation[] {
  const modules = root !== undefined ? [...sources, ...requiredJson(sources, root)] : sources;
  const byPath = new Map(modules.map((m) => [m.path, m]));
  const out: ModuleImplementation[] = [];
  for (const m of modules) {
    let spec: ReturnType<typeof contractOf>;
    try {
      spec = contractOf(m.source);
    } catch {
      continue;
    }
    const hash = specHash(spec);
    const row = ducImplementationOf(m.source, hash, null, spec);
    if (row === undefined) continue;
    const graph = unpackGraph({
      formatVersion: row.formatVersion,
      structure: row.structure,
      links: row.links as unknown as Parameters<typeof unpackGraph>[0]["links"],
    });
    const declares = declaredNamesOf(graph);
    if (declares === undefined) continue;
    const requires: Record<string, string> = {};
    for (const s of requireSpecifiers(graph)) {
      if (s === null) continue;
      const target = resolveIn(m.path, s, byPath);
      const id = target !== undefined ? `${pkg}/${target.file}` : foreignModuleId(m.path, s);
      if (id !== undefined) requires[s] = id;
    }
    const text = canonicalText({
      id: `${pkg}/${m.file}`,
      statements: [{ specHash: hash, identity: row.graphIdentity, kind: "statement", declares }],
      requires,
    });
    out.push({
      file: m.file,
      row: {
        ...row,
        specCanonicalBytes: canonicalize(spec as unknown as Parameters<typeof canonicalize>[0]),
      },
      declares,
      record: { moduleRoot: recordRoot(text), record: text },
    });
  }
  return out;
}

/**
 * The JSON files the modules require by a relative specifier, inside `root`, each as the module
 * CommonJS makes of it (DEC-SHAVE-MODULE-ATOMS-001).
 */
function requiredJson(modules: readonly ModuleSource[], root: string): ModuleSource[] {
  const held = new Set(modules.map((m) => m.path));
  const out = new Map<string, ModuleSource>();
  for (const m of modules) {
    let specifiers: (string | null)[];
    try {
      specifiers = requireSpecifiers(liftAtom(m.source));
    } catch {
      continue;
    }
    for (const s of specifiers) {
      if (s === null || !s.startsWith(".") || !s.endsWith(".json")) continue;
      let path: string;
      try {
        path = createRequire(m.path).resolve(s);
      } catch {
        continue;
      }
      const file = relative(root, path);
      if (held.has(path) || out.has(path) || file.startsWith(`..${sep}`) || file === "..") continue;
      let text: string;
      try {
        text = readFileSync(path, "utf8");
        JSON.parse(text);
      } catch {
        continue;
      }
      out.set(path, {
        file,
        path,
        source: `module.exports = JSON.parse(${JSON.stringify(text)});\n`,
      });
    }
  }
  return [...out.values()];
}

/**
 * Each named definition's whole graph, under its own contract, linked to the contracts of the
 * named definitions it calls, and (DEC-SHAVE-MODULE-ATOMS-001) a name its module declares to its
 * module's atom. Definitions the lifter, or the intent extraction, refuses are left out.
 */
export function rootImplementations(
  defs: readonly NamedSource[],
  modules: readonly Pick<ModuleImplementation, "file" | "row" | "declares">[] = [],
): RootImplementation[] {
  const moduleOf = new Map(modules.map((m) => [m.file, m]));
  const contracts = new Map<string, ReturnType<typeof contractOf>>();
  for (const d of defs) {
    try {
      contracts.set(d.name.id, contractOf(d.source));
    } catch {
      // No contract: neither a root of its own nor a link target.
    }
  }
  // A callee is linked by name: the definition of that name in the same file, else the only one.
  const byName = new Map<string, string[]>();
  for (const d of defs) byName.set(d.name.name, [...(byName.get(d.name.name) ?? []), d.name.id]);
  const out: RootImplementation[] = [];
  for (const d of defs) {
    const spec = contracts.get(d.name.id);
    if (spec === undefined) continue;
    const declared = new Map<string, string>();
    for (const callee of d.name.callees) {
      const ids = byName.get(callee) ?? [];
      const id =
        ids.find((i) => i.startsWith(`${d.name.file}#`)) ?? (ids.length === 1 ? ids[0] : undefined);
      const target = id !== undefined ? contracts.get(id) : undefined;
      if (target !== undefined) declared.set(callee, specHash(target));
    }
    // Its own name, which it reads when it calls itself, links to its own contract (#1796).
    declared.set(d.name.name, specHash(spec));
    // A name its module binds at top level: the module's atom (its own name is the root itself).
    const mod = moduleOf.get(d.name.file);
    if (mod !== undefined)
      for (const name of mod.declares)
        if (name !== d.name.name && !declared.has(name)) declared.set(name, mod.row.specHash);
    const hash = specHash(spec);
    const row = ducImplementationOf(d.source, hash, null, spec, undefined, [], declared);
    if (row === undefined) continue;
    out.push({
      id: d.name.id,
      row: {
        ...row,
        specCanonicalBytes: canonicalize(spec as unknown as Parameters<typeof canonicalize>[0]),
      },
    });
  }
  return out;
}

/**
 * Each top-level function declaration of a file lifted whole, under its own contract (derived as
 * a root's is), with its calls to the file's other functions, and to the names `declared` gives,
 * linked (#1652, DEC-SHAVE-FILE-FUNCTIONS-001). A function the lifter or the intent extraction
 * refuses is left out. By the function's name.
 *
 * @decision DEC-SHAVE-FILE-FUNCTIONS-001
 * @title A file's function that no atom of its plan declares is stored whole, so calls to it link
 * @status accepted (#1652)
 * @rationale
 *   Shave decomposes a function with control flow into fragments; no atom then declares its name,
 *   and a sibling's call of it (digitSum3 calling lastDigit; a raised Python function calling its
 *   lowering's `__divmod`) was stored unlinked: its closure had a hole locally, and a receiver
 *   refused it as not closed. `yakcc shave <dir>` already stores each definition whole as a root
 *   (DEC-SHAVE-ROOT-GRAPHS-001); a file's shave now does the same for each top-level function its
 *   plan does not declare, and links the plan's references to it. A function the plan does
 *   declare keeps its atom, so no contract gets a second implementation.
 */
export function fileFunctionImplementations(
  source: string,
  declared: ReadonlyMap<string, string> = new Map(),
): Map<string, DucImplementationRow> {
  const functions: { name: string; text: string }[] = [];
  try {
    const project = new Project({ useInMemoryFileSystem: true });
    const file = project.createSourceFile("file.ts", source, { scriptKind: ScriptKind.TS });
    for (const st of file.getStatements()) {
      if (!Node.isFunctionDeclaration(st)) continue;
      const name = st.getName();
      if (name === undefined || !st.hasBody()) continue;
      functions.push({ name, text: st.getFullText().trim() });
    }
  } catch {
    return new Map();
  }
  const contracts = new Map<string, ReturnType<typeof contractOf>>();
  for (const f of functions) {
    try {
      contracts.set(f.name, contractOf(f.text));
    } catch {
      // No contract: neither stored nor a link target.
    }
  }
  const links = new Map(declared);
  for (const [name, spec] of contracts) if (!links.has(name)) links.set(name, specHash(spec));
  const out = new Map<string, DucImplementationRow>();
  for (const f of functions) {
    const spec = contracts.get(f.name);
    if (spec === undefined) continue;
    // Its own name, which it reads when it calls itself, links to its own contract (#1796).
    const own = new Map([...links, [f.name, specHash(spec)]]);
    const row = ducImplementationOf(f.text, specHash(spec), null, spec, undefined, [], own);
    if (row === undefined) continue;
    out.set(f.name, {
      ...row,
      specCanonicalBytes: canonicalize(spec as unknown as Parameters<typeof canonicalize>[0]),
    });
  }
  return out;
}
