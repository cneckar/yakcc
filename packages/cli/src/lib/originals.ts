// SPDX-License-Identifier: Apache-2.0
/**
 * The project's own files as they were before `yakcc init` first changed them, so `yakcc uninstall`
 * can leave them byte for byte as they were (the steward's 16:10 queue item 1, #1667 12-23: init
 * then uninstall leaves the tree byte-identical).
 *
 * Uninstall removes yakcc's part of each file by meaning: the hook entries, the MCP entry, the
 * CLAUDE.md section. That leaves the user's content, but written back in yakcc's layout: JSON
 * re-indented, a final newline added. So init records each such file that already exists, once,
 * in `.yakcc/originals.json`, and uninstall writes the recorded bytes back when what is left
 * means the same as they do. A file the user changed after init means something else, and keeps
 * the user's change.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** The record, under .yakcc/ (and in its .gitignore: it is this machine's). */
export const ORIGINALS_FILE = "originals.json";

/** The project files init may change but not create (relative paths, `/`-separated). */
export const ORIGINAL_PATHS = [
  "CLAUDE.md",
  "AGENTS.md",
  ".claude/settings.json",
  ".mcp.json",
  ".cursor/settings.json",
] as const;

interface Record {
  readonly version: 1;
  /** Path → the file's bytes as base64, or null when it did not exist before init. */
  readonly files: { [path: string]: string | null };
}

function read(yakccDir: string): Record | null {
  try {
    const r = JSON.parse(readFileSync(join(yakccDir, ORIGINALS_FILE), "utf8")) as Record;
    return r.version === 1 && typeof r.files === "object" && r.files !== null ? r : null;
  } catch {
    return null;
  }
}

/**
 * Records each of ORIGINAL_PATHS as it is now, unless it is already recorded: a second init must
 * not record the files the first one changed. Never throws; a failure records nothing.
 */
export function recordOriginals(targetDir: string, yakccDir: string): void {
  try {
    const files: { [path: string]: string | null } = { ...(read(yakccDir)?.files ?? {}) };
    let added = false;
    for (const p of ORIGINAL_PATHS) {
      if (p in files) continue;
      const abs = join(targetDir, p);
      files[p] = existsSync(abs) ? readFileSync(abs).toString("base64") : null;
      added = true;
    }
    if (added)
      writeFileSync(join(yakccDir, ORIGINALS_FILE), `${JSON.stringify({ version: 1, files })}\n`);
  } catch {
    // Nothing recorded: uninstall then leaves the user's content in its own layout, as before.
  }
}

/** JSON's value with object keys in order, for comparing what two texts mean. */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v !== null && typeof v === "object")
    return Object.fromEntries(
      Object.keys(v as object)
        .sort()
        .map((k) => [k, canonical((v as { [k: string]: unknown })[k])]),
    );
  return v;
}

/** Whether two versions of `path` say the same: as JSON for a .json file, else as text up to trailing whitespace. */
export function sameMeaning(path: string, a: string, b: string): boolean {
  if (path.endsWith(".json")) {
    try {
      return JSON.stringify(canonical(JSON.parse(a))) === JSON.stringify(canonical(JSON.parse(b)));
    } catch {
      return false;
    }
  }
  return a.trimEnd() === b.trimEnd();
}

/** Whether a file's text says nothing: blank, or JSON of only empty objects and arrays. */
function empty(path: string, text: string): boolean {
  if (text.trim() === "") return true;
  if (!path.endsWith(".json")) return false;
  const hollow = (v: unknown): boolean =>
    Array.isArray(v)
      ? v.length === 0
      : v !== null && typeof v === "object" && Object.values(v as object).every(hollow);
  try {
    return hollow(JSON.parse(text));
  } catch {
    return false;
  }
}

/**
 * After uninstall has removed yakcc's part of each file: writes back the recorded bytes of every
 * file whose content now means what they meant. Returns the paths restored. Never throws.
 */
export function restoreOriginals(targetDir: string, yakccDir: string): string[] {
  const restored: string[] = [];
  const record = read(yakccDir);
  if (record === null) return restored;
  for (const [p, b64] of Object.entries(record.files)) {
    if (b64 === null) continue;
    try {
      const abs = join(targetDir, p);
      const original = Buffer.from(b64, "base64");
      if (!existsSync(abs)) {
        // Uninstall deletes a file it leaves empty; one that held nothing before comes back.
        if (!empty(p, original.toString("utf8"))) continue;
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, original);
        restored.push(p);
        continue;
      }
      const now = readFileSync(abs);
      if (now.equals(original)) continue;
      if (!sameMeaning(p, now.toString("utf8"), original.toString("utf8"))) continue;
      writeFileSync(abs, original);
      restored.push(p);
    } catch {
      // That file stays as uninstall left it.
    }
  }
  return restored;
}
