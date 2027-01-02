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
 */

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
