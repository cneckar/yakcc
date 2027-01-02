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
 * neighbours that hand over or lock a root: `yakcc emit`'s lock entry (`rootNotice`) and
 * `yakcc_compile`'s answer.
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
        `${NOTICES_FILE} has ${nb} "${NOTICES_BEGIN}" and ${ne} "${NOTICES_END}" markers, not one of each in that order, so the fetch does not know which part is its own; put them right (or remove both) and fetch again`,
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
      `${NOTICES_BEGIN}\n## Code copied by yakcc\n\nThe modules \`yakcc_get_module\` wrote into this project come from these packages. Each entry is their licence and copyright notice as recorded when the package was shaved; nothing is added that was not recorded. Keep this file with the project.\n\n`,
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
  for (const pkg of pkgs) {
    const sources = (await registry.listSources?.(pkg)) ?? [];
    const versions = [...new Set(sources.map((s) => s.version).filter((v) => v != null))];
    const licences = [...new Set(sources.map((s) => s.licence).filter((l) => l != null))];
    const only = versions.length === 1 ? (versions[0] as string) : undefined;
    const name = only !== undefined && !pkg.endsWith(`@${only}`) ? `${pkg}@${only}` : pkg;
    // Files of one package that declared different licences: which one holds is not ours to say.
    const licence = licences.length === 1 ? (licences[0] as string) : null;
    const notice = registry.getNotice === undefined ? undefined : await registry.getNotice(pkg);
    out.push({ pkg: name, licence, notice });
  }
  return out;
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

/** The lock entry's `notice` of a root (#2960 row 6): its packages, the licence text named, not copied. */
export async function rootNotice(
  registry: NoticeRegistry,
  root: string,
  ref: { readonly graphRoot: string },
): Promise<readonly PackageLockNotice[] | string> {
  const pkgs = await rootPackages(registry, root, ref);
  if (typeof pkgs === "string") return pkgs;
  return pkgs.map(({ pkg, licence, notice }): PackageLockNotice => {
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
  });
}
