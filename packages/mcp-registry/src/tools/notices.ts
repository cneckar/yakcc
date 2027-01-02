// SPDX-License-Identifier: Apache-2.0
/**
 * What a module `yakcc_get_module` copies into a project must carry (cneckar/yakcc#2960 row 6,
 * DEC-COMMONS-BREADTH-001): MIT, BSD, ISC and Apache each require the copyright notice and the
 * permission notice in copies. The written file's header names the package it came from, its
 * SPDX id and each copyright line recorded at its shave; the project's THIRD-PARTY-NOTICES.md holds
 * the licence text, in a section between two marker comments that the fetch alone writes.
 *
 * Nothing is made up: a package whose shave recorded no copyright line, no licence id or no licence
 * file is said to have none recorded, never given one from its author or its name.
 *
 * Which package(s) a root came from (`rootPackages`) is worked out here once, for the fetch's
 * neighbours that hand over or lock a root: `yakcc emit`'s lock entry (`rootNotice`), and the
 * assembled module of `yakcc_compile`, `yakcc compile`, `yakcc build` and `yakcc_reference`, and
 * the closure `yakcc_get_module` writes (`modulePackages`), which credits every package whose code
 * a part of the module carries (the steward's decision 3 on #2960 row 6), not the entry root's only.
 */
import type { Registry } from "@yakcc/registry";

/** A package's notice as the registry recorded it at the shave (PackageNoticeRow, schema 39). */
export interface RecordedNotice {
  readonly file: string | null;
  readonly text: string | null;
  readonly copyright: readonly string[];
  readonly author: string | null;
}

/** What a fetched module's package is known by: its `name@version`, licence id and notice. */
export interface ModuleNotice {
  /** The package as the catalog names it: `name@version`, or the name when it has no version. */
  readonly pkg: string;
  /** Its SPDX expression as recorded at the shave; null when none was. */
  readonly licence: string | null;
  /** Its notice as recorded at the shave; null when none was (a shave before schema 39, a root the server's catalog serves). */
  readonly notice: RecordedNotice | null;
}

/** The project file the fetch writes the licence texts into. */
export const NOTICES_FILE = "THIRD-PARTY-NOTICES.md";
export const NOTICES_BEGIN = "<!-- yakcc notices: begin -->";
export const NOTICES_END = "<!-- yakcc notices: end -->";
export const COPYRIGHT_NOT_RECORDED = "copyright notice not recorded at its shave";

/** The header lines of a written module, as `//` comments, one block per package. */
export function noticeHeader(notices: readonly ModuleNotice[]): string {
  const lines: string[] = [];
  for (const n of notices) {
    lines.push(
      `// From ${n.pkg}, ${n.licence ? `licence ${n.licence}` : "licence not recorded"}; its notice is in ${NOTICES_FILE}.`,
    );
    const copyright = n.notice?.copyright ?? [];
    if (copyright.length === 0) lines.push(`// ${COPYRIGHT_NOT_RECORDED}`);
    for (const c of copyright) lines.push(`// ${oneLine(c)}`);
  }
  return lines.map((l) => `${l}\n`).join("");
}

/** The entry of one package in THIRD-PARTY-NOTICES.md: a heading, the licence id, the copyright lines and the licence text. */
export function noticeEntry(n: ModuleNotice): string {
  const out = [
    `### ${oneLine(n.pkg)}`,
    "",
    `Licence: ${n.licence ? oneLine(n.licence) : "not recorded"}`,
    "",
  ];
  const copyright = n.notice?.copyright ?? [];
  if (copyright.length === 0) out.push(`${upper(COPYRIGHT_NOT_RECORDED)}.`);
  else for (const c of copyright) out.push(`- ${oneLine(c)}`);
  out.push("");
  const text = n.notice?.text ?? null;
  if (text === null || text.trim() === "") out.push("Licence text not recorded at its shave.");
  else {
    // A fence longer than any run of backticks in the text, so the text is shown as it is.
    const runs = text.match(/`+/g) ?? [];
    const fence = "`".repeat(Math.max(3, ...runs.map((r) => r.length + 1)));
    out.push(
      `From its ${n.notice?.file ?? "licence file"}:`,
      "",
      `${fence}text`,
      text.replace(/\r?\n$/, ""),
      fence,
    );
  }
  out.push("");
  return out.map((l) => `${l}\n`).join("");
}

/**
 * THIRD-PARTY-NOTICES.md with an entry for each of `notices`, or null when every one is in it
 * already (a second fetch of the same package adds nothing). `present` is the file's bytes, or
 * null when there is none: a new file is the section alone; an existing one keeps every byte
 * outside the markers, the section appended at its end when it has none. Markers that are not one
 * begin followed by one end are refused, not repaired: which text is the section is not the
 * fetch's to guess.
 */
export function withNoticeEntries(
  present: Buffer | null,
  notices: readonly ModuleNotice[],
): Buffer | null {
  const begin = Buffer.from(NOTICES_BEGIN);
  const end = Buffer.from(NOTICES_END);
  const count = (b: Buffer, m: Buffer) => {
    let n = 0;
    for (let i = b.indexOf(m); i !== -1; i = b.indexOf(m, i + m.length)) n++;
    return n;
  };
  if (present !== null) {
    const nb = count(present, begin);
    const ne = count(present, end);
    if (nb !== ne || nb > 1 || (nb === 1 && present.indexOf(end) < present.indexOf(begin)))
      throw new NoticesFileError(
        `${NOTICES_FILE} has ${nb} "${NOTICES_BEGIN}" and ${ne} "${NOTICES_END}" markers, not one of each in that order, so yakcc does not know which part is its own; put them right (or remove both) and fetch or build again`,
      );
  }
  const hasSection = present !== null && present.indexOf(begin) !== -1;
  const section = hasSection
    ? present.subarray(present.indexOf(begin), present.indexOf(end)).toString("utf8")
    : "";
  const headings = new Set(section.split(/\r?\n/).filter((l) => l.startsWith("### ")));
  const added: string[] = [];
  for (const n of notices) {
    const heading = `### ${oneLine(n.pkg)}`;
    if (headings.has(heading)) continue;
    headings.add(heading);
    added.push(noticeEntry(n));
  }
  if (added.length === 0 && hasSection) return null;
  const entries = Buffer.from(added.join(""));
  if (present === null || !hasSection) {
    const body = Buffer.from(
      `${NOTICES_BEGIN}\n## Code copied by yakcc\n\nThe modules \`yakcc_get_module\` and \`yakcc build\` wrote into this project come from these packages. Each entry is their licence and copyright notice as recorded when the package was shaved; nothing is added that was not recorded. Keep this file with the project.\n\n`,
    );
    const tail = Buffer.from(`${NOTICES_END}\n`);
    if (present === null) return Buffer.concat([body, entries, tail]);
    const sep = present.length === 0 ? "" : present[present.length - 1] === 0x0a ? "\n" : "\n\n";
    return Buffer.concat([present, Buffer.from(sep), body, entries, tail]);
  }
  // Before the end marker, after what the section holds.
  const at = present.indexOf(end);
  const before = present.subarray(0, at);
  const text = before.toString("utf8");
  const lead = text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n";
  return Buffer.concat([before, Buffer.from(lead), entries, present.subarray(at)]);
}

/** THIRD-PARTY-NOTICES.md's markers are not in a shape the fetch can add to. */
export class NoticesFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NoticesFileError";
  }
}

const oneLine = (s: string): string => s.replace(/\s*[\r\n]+\s*/g, " ").trim();
const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** The registry's reads a root's notice needs. */
export type NoticeRegistry = Pick<Registry, "listRootNames" | "listSources" | "getNotice">;

/** The registry's reads a block's notice needs: its graphs, and their packages' notices. */
export type BlockNoticeRegistry = NoticeRegistry &
  Pick<Registry, "listDucImplementations" | "getDucImplementation" | "listDucModules">;

/** One package a root came from, as the registry recorded it at the shave. */
export interface RootPackage {
  /** The package as its catalog names it: `name@version`, or the name when it has no version. */
  readonly pkg: string;
  /** The SPDX expression its package.json declared at the shave; null when none was, or when its
   * files were recorded with different ones. */
  readonly licence: string | null;
  /** Its notice row; null when it has none (shaved before schema 39), undefined when the registry
   * records no notices. */
  readonly notice: RecordedNotice | null | undefined;
}

/**
 * The package(s) a root came from (#2960 row 6). A catalog id `<pkg>/<file>#<name>` names its
 * package; a hash root's packages are those whose catalog names a definition covered by its graph
 * root. Each package's version and declared licence are its shaved sources'; its notice is its
 * notice row. A statement, not a guess, where the catalog names none.
 */
export async function rootPackages(
  registry: NoticeRegistry,
  root: string,
  ref: { readonly graphRoot: string },
): Promise<readonly RootPackage[] | string> {
  const rows = (await registry.listRootNames()).filter(
    (r) =>
      r.graphRoot === ref.graphRoot &&
      (!root.includes("#") ||
        `${r.pkg}/${r.id}` === root ||
        `${r.pkg.replace(/(.)@[^@/]*$/, "$1")}/${r.id}` === root),
  );
  const pkgs = [...new Set(rows.map((r) => r.pkg))].sort();
  if (pkgs.length === 0)
    return root.includes("#")
      ? `not recorded: the root catalog names no definition ${root} covered by this graph root`
      : "not recorded: the root catalog names no definition covered by this graph root, so it names no package";
  const out: RootPackage[] = [];
  for (const pkg of pkgs) out.push(await packageOf(registry, pkg));
  return out;
}

/** A package as the registry recorded it: its shaved sources' version and declared licence, and
 * its notice row. */
async function packageOf(
  registry: Pick<Registry, "listSources" | "getNotice">,
  pkg: string,
): Promise<RootPackage> {
  const sources = (await registry.listSources?.(pkg)) ?? [];
  const versions = [...new Set(sources.map((s) => s.version).filter((v) => v != null))];
  const licences = [...new Set(sources.map((s) => s.licence).filter((l) => l != null))];
  const only = versions.length === 1 ? (versions[0] as string) : undefined;
  const name = only !== undefined && !pkg.endsWith(`@${only}`) ? `${pkg}@${only}` : pkg;
  // Files of one package that declared different licences: which one holds is not ours to say.
  const licence = licences.length === 1 ? (licences[0] as string) : null;
  const notice = registry.getNotice === undefined ? undefined : await registry.getNotice(pkg);
  return { pkg: name, licence, notice };
}

/** What `yakcc.lock.json` says of one package a root came from: never a made-up copyright line. */
export type PackageLockNotice =
  | {
      /** The package as its catalog names it: `name@version`, or the name when it has no version. */
      readonly package: string;
      /** The SPDX expression its package.json declared at the shave; null when none was, or when
       * its files were recorded with different ones. */
      readonly licence: string | null;
      /** The copyright lines its licence and NOTICE files stated, in the order found; empty when
       * they stated none. Never the package.json author. */
      readonly copyright: readonly string[];
      /** The name of its licence file (LICENSE, LICENCE, COPYING), whose text is not copied here;
       * null when it had none. */
      readonly licenceFile: string | null;
    }
  | {
      readonly package: string;
      readonly licence: string | null;
      /** Why no notice is recorded for the package. */
      readonly notice: string;
    };

/** What `yakcc.lock.json` says of one package: never a made-up copyright line. */
export function packageLockNotice({ pkg, licence, notice }: RootPackage): PackageLockNotice {
  if (notice === undefined)
    return {
      package: pkg,
      licence,
      notice: "not recorded: this registry does not record package notices",
    };
  if (notice === null)
    return {
      package: pkg,
      licence,
      notice: "not recorded: the package has no notice row (shaved before schema 39)",
    };
  return { package: pkg, licence, copyright: [...notice.copyright], licenceFile: notice.file };
}

/** The lock entry's `notice` of a root (#2960 row 6): its packages, the licence text named, not copied. */
export async function rootNotice(
  registry: NoticeRegistry,
  root: string,
  ref: { readonly graphRoot: string },
): Promise<readonly PackageLockNotice[] | string> {
  const pkgs = await rootPackages(registry, root, ref);
  if (typeof pkgs === "string") return pkgs;
  return pkgs.map(packageLockNotice);
}

/** A package as a fetched module's header and THIRD-PARTY-NOTICES.md name it. */
export function moduleNotice(p: RootPackage): ModuleNotice {
  return { pkg: p.pkg, licence: p.licence, notice: p.notice ?? null };
}

/** Why no package is known for a block with no graph shaved as it. */
export const NO_GRAPH_FOR_BLOCK =
  "not recorded: the registry stores no graph shaved as this block, so the root catalog names no package for it";

/** Why no package is known for a block whose graphs neither the catalog nor a module record names. */
export const NO_PACKAGE_FOR_BLOCK =
  "not recorded: neither the root catalog nor a module record names a package for a graph shaved as this block";

/**
 * The graphs shaved as a block: its contract's DUC implementations whose block is it, in the
 * registry's order (the first is the one `withGraphSources` serves the block's code from).
 */
export async function blockGraphs(
  registry: Pick<Registry, "listDucImplementations" | "getDucImplementation">,
  root: string,
  specHash: string,
): Promise<{ readonly graphRoot: string; readonly graphIdentity: string }[]> {
  const graphs: { graphRoot: string; graphIdentity: string }[] = [];
  for (const g of await registry.listDucImplementations(specHash)) {
    const impl = await registry.getDucImplementation(specHash, g);
    if (impl !== null && impl.blockMerkleRoot === root)
      graphs.push({ graphRoot: g, graphIdentity: impl.graphIdentity });
  }
  return graphs;
}

/** The graph roots shaved as a block (`blockGraphs`). */
export async function blockGraphRoots(
  registry: Pick<Registry, "listDucImplementations" | "getDucImplementation">,
  root: string,
  specHash: string,
): Promise<string[]> {
  return (await blockGraphs(registry, root, specHash)).map((g) => g.graphRoot);
}

interface ModuleRecordJson {
  readonly id?: string;
  readonly statements?: readonly { readonly identity?: string; readonly specHash?: string }[];
}

/**
 * The packages whose shaved files' module records (#2306) hold a graph as a statement: a block
 * shaved as a whole file is its module's statement, and no catalog definition is covered by its
 * graph root. A record's id is `<pkg>/<file>`, matched exactly against the shaved sources.
 */
async function statementPackages(
  registry: Pick<Registry, "listDucModules" | "listSources">,
  graphIdentity: string,
  specHash: string,
): Promise<string[]> {
  if (registry.listSources === undefined) return [];
  const ids = new Set<string>();
  for (const m of await registry.listDucModules()) {
    let record: ModuleRecordJson;
    try {
      record = JSON.parse(m.record) as ModuleRecordJson;
    } catch {
      continue;
    }
    if (
      typeof record.id === "string" &&
      (record.statements ?? []).some(
        (st) => st.identity === graphIdentity && st.specHash === specHash,
      )
    )
      ids.add(record.id);
  }
  if (ids.size === 0) return [];
  const sources = await registry.listSources();
  return [...new Set(sources.filter((s) => ids.has(`${s.pkg}/${s.file}`)).map((s) => s.pkg))];
}

/**
 * The packages a block came from, each with its notice as recorded at its shave, or why none is
 * known: for each graph shaved as it, the packages whose catalog names a definition it covers
 * (`rootPackages` of a hash root), and those whose file's module record holds it as a statement.
 */
export async function blockPackages(
  registry: BlockNoticeRegistry,
  root: string,
  specHash: string,
): Promise<RootPackage[] | string> {
  const graphs = await blockGraphs(registry, root, specHash);
  if (graphs.length === 0) return NO_GRAPH_FOR_BLOCK;
  return graphsPackages(registry, specHash, graphs, NO_PACKAGE_FOR_BLOCK);
}

/** Why no package is known for a graph the registry stores no implementation row of. */
export const NO_IMPLEMENTATION_FOR_GRAPH =
  "not recorded: the registry stores no implementation of this graph root under its contract, so the root catalog names no package for it";

/** Why no package is known for a graph neither the catalog nor a module record names. */
export const NO_PACKAGE_FOR_GRAPH =
  "not recorded: neither the root catalog nor a module record names a package for this graph";

/**
 * The packages a graph came from, known by its contract and graph root alone (an atom of an emitted
 * closure, as `yakcc_get_module` writes one): as `blockPackages` reads a graph shaved as a block.
 * A graph root that several packages hold with the same code is credited to every one of them, as
 * `yakcc emit`'s lock credits a root given by hash: which one the code came from is not recorded.
 */
export async function graphPackages(
  registry: BlockNoticeRegistry,
  specHash: string,
  graphRoot: string,
): Promise<RootPackage[] | string> {
  const impl = await registry.getDucImplementation(specHash, graphRoot);
  if (impl === null) return NO_IMPLEMENTATION_FOR_GRAPH;
  return graphsPackages(
    registry,
    specHash,
    [{ graphRoot, graphIdentity: impl.graphIdentity }],
    NO_PACKAGE_FOR_GRAPH,
  );
}

/** The packages of `graphs` of one contract: the catalog's definitions each covers, and the files
 * whose module record holds it as a statement; `none` when neither names one. */
async function graphsPackages(
  registry: BlockNoticeRegistry,
  specHash: string,
  graphs: readonly { readonly graphRoot: string; readonly graphIdentity: string }[],
  none: string,
): Promise<RootPackage[] | string> {
  const out = new Map<string, RootPackage>();
  for (const { graphRoot, graphIdentity } of graphs) {
    // A hash root (no `#`): every package whose catalog covers a definition with this graph root.
    const pkgs = await rootPackages(registry, graphRoot, { graphRoot });
    if (typeof pkgs !== "string") for (const p of pkgs) if (!out.has(p.pkg)) out.set(p.pkg, p);
    for (const pkg of await statementPackages(registry, graphIdentity, specHash)) {
      const p = await packageOf(registry, pkg);
      if (!out.has(p.pkg)) out.set(p.pkg, p);
    }
  }
  if (out.size === 0) return none;
  return [...out.values()].sort(byPkg);
}

/** A part of an assembled module: a block (a compiled module's manifest entry), or a graph known by
 * its contract and graph root (an atom of an emitted closure, as the fetch writes one). */
export type ModulePart =
  | { readonly blockMerkleRoot: string; readonly specHash: string }
  | { readonly graphRoot: string; readonly specHash: string };

/**
 * The packages an assembled module carries code of (the steward's decision 3 on #2960 row 6):
 * those of every part in it (`blocks`: a compiled module's manifest entries, or the graphs of the
 * closure a fetch writes), duplicates collapsed, sorted by name. A part no package is recorded for
 * (a seed, a block with no graph) adds none. When no part has one, why: the entry's statement
 * (`entry`, its block root or graph root). The catalog, each package's sources and its notice are
 * read once for the module, however many parts it has.
 */
export async function modulePackages(
  registry: BlockNoticeRegistry,
  blocks: readonly ModulePart[],
  entry: string,
): Promise<RootPackage[] | string> {
  const once = <T>(m: Map<string, Promise<T>>, k: string, f: () => Promise<T>): Promise<T> => {
    let p = m.get(k);
    if (p === undefined) {
      p = f();
      m.set(k, p);
    }
    return p;
  };
  const names = new Map<string, ReturnType<Registry["listRootNames"]>>();
  const sources = new Map<string, ReturnType<NonNullable<Registry["listSources"]>>>();
  const notices = new Map<string, ReturnType<NonNullable<Registry["getNotice"]>>>();
  const { listSources, getNotice } = registry;
  let modules: ReturnType<Registry["listDucModules"]> | undefined;
  const read: BlockNoticeRegistry = {
    listRootNames: (pkg) => once(names, pkg ?? "", () => registry.listRootNames(pkg)),
    listDucImplementations: (s) => registry.listDucImplementations(s),
    getDucImplementation: (s, g) => registry.getDucImplementation(s, g),
    listDucModules: () => {
      modules ??= registry.listDucModules();
      return modules;
    },
    ...(listSources !== undefined
      ? {
          listSources: (pkg?: string) =>
            once(sources, pkg ?? "", () => listSources.call(registry, pkg)),
        }
      : {}),
    ...(getNotice !== undefined
      ? { getNotice: (pkg: string) => once(notices, pkg, () => getNotice.call(registry, pkg)) }
      : {}),
  };
  const out = new Map<string, RootPackage>();
  const seen = new Set<string>();
  let statement: string | undefined;
  for (const b of blocks) {
    const at = "graphRoot" in b ? b.graphRoot : b.blockMerkleRoot;
    const key = "graphRoot" in b ? `${b.specHash}:${b.graphRoot}` : b.blockMerkleRoot;
    if (seen.has(key)) continue;
    seen.add(key);
    const pkgs =
      "graphRoot" in b
        ? await graphPackages(read, b.specHash, b.graphRoot)
        : await blockPackages(read, b.blockMerkleRoot, b.specHash);
    if (typeof pkgs === "string") {
      if (at === entry || statement === undefined) statement = pkgs;
    } else for (const p of pkgs) if (!out.has(p.pkg)) out.set(p.pkg, p);
  }
  if (out.size === 0) return statement ?? "not recorded: the assembled module names no block";
  return [...out.values()].sort(byPkg);
}

const byPkg = (a: { readonly pkg: string }, b: { readonly pkg: string }): number =>
  a.pkg < b.pkg ? -1 : a.pkg > b.pkg ? 1 : 0;
