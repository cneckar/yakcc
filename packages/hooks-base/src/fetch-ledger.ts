// SPDX-License-Identifier: Apache-2.0
/**
 * What became of a fetched module (#2031, DEC-FIELD-FEEDBACK-001's `kept`). A fetch is not a reuse:
 * what counts is whether the module is still in the project, and called, when the work is done.
 *
 * When `yakcc_get_module` hands a module over, the server notes it in the project's fetch ledger
 * (`.yakcc/fetched.jsonl`, on this machine only): the file it wrote to (when it wrote one), the
 * name the module defines, and enough of the text to know it again (its first line, its length and
 * a hash). The text itself is not kept. At the end of the session, `settleFetches` reads each
 * entry's file and gives `kept` its fields:
 *
 * - `unchanged`: the text written is in the file as it was written;
 * - `changed`: it is not, but the file still declares the name;
 * - `gone`: neither (the file is gone, or no longer declares it);
 * - `called`: the file calls the name outside what was written (outside the declaration, when the
 *   text was changed).
 *
 * The events carry the root's public id (or `own`), the verdict and `called` only: never a path,
 * a name or source text. Each entry is settled once and then removed, by whichever of the
 * SessionEnd hook and the MCP server's close comes first.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** The ledger, relative to the project root. */
export const FETCH_LEDGER = join(".yakcc", "fetched.jsonl");

/** An entry left unsettled this long (a client with no SessionEnd that never closed) is dropped. */
export const FETCH_LEDGER_TTL_MS = 24 * 60 * 60 * 1000;

export interface FetchEntry {
  /** When it was fetched, in milliseconds since the epoch. */
  readonly t: number;
  /** The file it was written to, relative to the project root; absent when the model wrote it. */
  readonly file?: string;
  /** The name the module defines (its entry function). */
  readonly name: string;
  /** The first line of the text handed over, its length in characters and its SHA-256. */
  readonly first: string;
  readonly length: number;
  readonly hash: string;
  /** The root as an event may hold it: its public id, or only that it is the user's own. */
  readonly root?: string;
  readonly own?: boolean;
  /**
   * Which text the fetch wrote, when it came from the project's registry (the steward, #1667
   * 12-26 17:45): `readable`, `types-unchecked` or `emitter`.
   */
  readonly written?: string;
}

export type KeptVerdict = "unchanged" | "changed" | "gone";

export interface KeptFields {
  readonly root?: string;
  readonly own?: boolean;
  readonly written?: string;
  readonly verdict: KeptVerdict;
  readonly called: boolean;
}

const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The entry for `text`, handed over as defining `name`. */
export function fetchEntry(
  text: string,
  name: string,
  where: { file?: string; root?: string; own?: boolean; t?: number; written?: string },
): FetchEntry {
  return {
    t: where.t ?? Date.now(),
    ...(where.file !== undefined ? { file: where.file } : {}),
    name,
    first: text.split("\n")[0] ?? "",
    length: text.length,
    hash: sha256(text),
    ...(where.root !== undefined ? { root: where.root } : {}),
    ...(where.own !== undefined ? { own: where.own } : {}),
    ...(where.written !== undefined ? { written: where.written } : {}),
  };
}

/** Where `entry`'s text is in `content`, as written; -1 when it is not. */
function foundAt(content: string, entry: FetchEntry): number {
  if (entry.length === 0) return -1;
  for (let i = content.indexOf(entry.first); i !== -1; i = content.indexOf(entry.first, i + 1))
    if (sha256(content.slice(i, i + entry.length)) === entry.hash) return i;
  return -1;
}

/** What became of `entry` in a file whose text is `content` (null: there is no such file). */
export function keptVerdict(
  content: string | null,
  entry: FetchEntry,
): { verdict: KeptVerdict; called: boolean } {
  if (content === null) return { verdict: "gone", called: false };
  const name = escape(entry.name);
  const declaration = new RegExp(
    `\\b(?:(?:async\\s+)?function\\s*\\*?|class|const|let|var)\\s+${name}\\b`,
    "g",
  );
  const call = new RegExp(`(?<![\\w$.])${name}\\s*(?:<[^<>()]*>)?\\s*\\(|\\bnew\\s+${name}\\b`);
  const at = foundAt(content, entry);
  if (at !== -1) {
    const outside = content.slice(0, at) + content.slice(at + entry.length);
    return { verdict: "unchanged", called: call.test(outside) };
  }
  if (!declaration.test(content)) return { verdict: "gone", called: false };
  // Changed: a call is any use of the name but its declarations. One inside the changed text
  // itself (a recursive call) is counted too: what was written can no longer be told apart.
  const outside = content.replace(declaration, " ");
  return { verdict: "changed", called: call.test(outside) };
}

function ledgerPath(projectRoot: string): string {
  return join(projectRoot, FETCH_LEDGER);
}

function readLedger(projectRoot: string, path: string = ledgerPath(projectRoot)): FetchEntry[] {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  const entries: FetchEntry[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const e = JSON.parse(line) as FetchEntry;
      if (typeof e.name === "string" && typeof e.hash === "string" && typeof e.t === "number")
        entries.push(e);
    } catch {
      // A torn line is skipped.
    }
  }
  return entries;
}

function writeLedger(projectRoot: string, entries: readonly FetchEntry[]): void {
  const path = ledgerPath(projectRoot);
  if (entries.length === 0) {
    if (existsSync(path)) writeFileSync(path, "");
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`);
  renameSync(tmp, path);
}

/** Note a fetch in the project's ledger. Never throws: feedback never fails a tool call. */
export function recordFetch(projectRoot: string, entry: FetchEntry): void {
  try {
    const entries = readLedger(projectRoot);
    // The same text into the same file is one fetch (a client that called again).
    if (entries.some((e) => e.hash === entry.hash && e.file === entry.file)) return;
    writeLedger(projectRoot, [...entries, entry]);
  } catch {
    // Nothing is noted.
  }
}

/** A path from a transcript or a ledger, relative to the project root; null when outside it. */
function inProject(projectRoot: string, path: string): string | null {
  const abs = isAbsolute(path) ? path : resolve(projectRoot, path);
  const rel = relative(projectRoot, abs);
  if (rel === "" || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) return null;
  return rel;
}

function read(projectRoot: string, rel: string): string | null {
  try {
    return readFileSync(join(projectRoot, rel), "utf8");
  } catch {
    return null;
  }
}

export interface SettleOptions {
  /**
   * The files the session wrote (from a transcript), where a module the model wrote itself is
   * looked for. Without them, an entry with no file is left for a settler that has them, until
   * FETCH_LEDGER_TTL_MS.
   */
  readonly written?: readonly string[];
  readonly now?: number;
  /**
   * Called with what was settled before the ledger loses it, so a settler that is stopped between
   * the two has already recorded its events (#2763's `kept: none`, 12-28).
   */
  readonly emit?: (kept: readonly KeptFields[]) => void;
}

/** Whether a process with this id is running (a claim's owner). */
function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: it runs, as another user.
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * A settler killed while it held a claim (a server ended by SIGKILL) left its entries in the claim
 * file, where no settler looked: they are put back in the ledger once its process is gone. Each is
 * taken by a rename first, so two settlers do not both put it back. Never throws.
 */
function adoptOrphanClaims(projectRoot: string): void {
  try {
    const path = ledgerPath(projectRoot);
    const prefix = `${basename(path)}.settling.`;
    for (const name of readdirSync(dirname(path))) {
      if (!name.startsWith(prefix)) continue;
      const pid = Number(name.slice(prefix.length).split(".")[0]);
      if (!Number.isInteger(pid) || pid === process.pid || running(pid)) continue;
      const taken = `${path}.adopting.${process.pid}.${Date.now()}`;
      try {
        renameSync(join(dirname(path), name), taken);
      } catch {
        continue;
      }
      const held = readLedger(projectRoot, taken);
      const now = readLedger(projectRoot);
      writeLedger(projectRoot, [
        ...now,
        ...held.filter((e) => !now.some((n) => n.hash === e.hash && n.file === e.file)),
      ]);
      unlinkSync(taken);
    }
  } catch {
    // Nothing to adopt, or no ledger directory.
  }
}

/**
 * The `kept` fields for every entry in the project's ledger that can be settled, and the ledger
 * without them. Never throws.
 */
export function settleFetches(projectRoot: string, options: SettleOptions = {}): KeptFields[] {
  // Claimed by a rename, which one process wins: the MCP server settles when its client ends it,
  // and the SessionEnd hook settles at the same moment, so two settlers must not read the same
  // entries, nor one find the ledger emptied before the other has recorded what it took.
  const path = ledgerPath(projectRoot);
  adoptOrphanClaims(projectRoot);
  const claim = `${path}.settling.${process.pid}.${Date.now()}`;
  try {
    renameSync(path, claim);
  } catch {
    return [];
  }
  try {
    const now = options.now ?? Date.now();
    const entries = readLedger(projectRoot, claim);
    if (entries.length === 0) {
      unlinkSync(claim);
      return [];
    }
    const written = options.written
      ?.map((p) => inProject(projectRoot, p))
      .filter((p): p is string => p !== null);
    const kept: KeptFields[] = [];
    const left: FetchEntry[] = [];
    for (const e of entries) {
      let result: { verdict: KeptVerdict; called: boolean } | null = null;
      const file = e.file !== undefined ? inProject(projectRoot, e.file) : null;
      if (file !== null) result = keptVerdict(read(projectRoot, file), e);
      else if (written !== undefined) {
        // Written by the model: the first file written that holds it, as written or declared.
        result = { verdict: "gone", called: false };
        for (const w of new Set(written)) {
          const r = keptVerdict(read(projectRoot, w), e);
          if (r.verdict === "unchanged" || (r.verdict === "changed" && result.verdict === "gone"))
            result = r;
          if (result.verdict === "unchanged") break;
        }
      }
      if (result !== null)
        kept.push({
          ...(e.root !== undefined ? { root: e.root } : {}),
          ...(e.own !== undefined ? { own: e.own } : {}),
          ...(e.written !== undefined ? { written: e.written } : {}),
          ...result,
        });
      else if (now - e.t < FETCH_LEDGER_TTL_MS) left.push(e);
    }
    options.emit?.(kept);
    // What could not be settled goes back, after any fetch noted while this one held the claim.
    const since = readLedger(projectRoot);
    const back = [
      ...left,
      ...since.filter((e) => !left.some((l) => l.hash === e.hash && l.file === e.file)),
    ];
    // Left as it was found, an empty file rather than none, when nothing is put back.
    if (back.length === 0) writeFileSync(path, "");
    else writeLedger(projectRoot, back);
    unlinkSync(claim);
    return kept;
  } catch {
    // The claim is put back as it was, so a settler that failed loses nothing.
    try {
      if (existsSync(claim)) {
        const back = readLedger(projectRoot, claim);
        const since = readLedger(projectRoot);
        writeLedger(projectRoot, [...back, ...since]);
        unlinkSync(claim);
      }
    } catch {
      // Nothing more can be done.
    }
    return [];
  }
}
