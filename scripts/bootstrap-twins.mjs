#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * Two independent shaves of main, compared (the steward, #1667 2026-12-23 03:40, ruling b).
 *
 *   node scripts/bootstrap-twins.mjs <shave-1.json> <shave-2.json> <committed.json> \
 *     [--write <path>] [--summary <file>]
 *
 * Each shave is the manifest a `yakcc bootstrap` wrote from an empty manifest, in a clean checkout
 * with no registry or shave cache of its own. The two must be byte-identical: the same sources
 * give the same roots, and a difference is a determinism bug (exit 2), not verify's business.
 *
 * When they agree, verify's question is asked of the shave: is every shaved root in the committed
 * `bootstrap/expected-roots.json`? The answer is reported, never an exit code: verify is advisory
 * (DEC-VERIFY-CI-GATE-001: until three green comparisons). With --write, the committed manifest merged with the shave is
 * written there when it differs from what is committed, by the rule `yakcc bootstrap` merges with
 * (mergeManifestEntries: union by blockMerkleRoot, the shaved entry wins, sorted ascending), so the
 * nightly can propose it as a pull request.
 *
 * Writes agree, missing, archived and changed to $GITHUB_OUTPUT when it is set.
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The roots one manifest holds. */
const roots = (entries) => new Set(entries.map((e) => e.blockMerkleRoot));

/** Whether two shaves agree: the same bytes; and if not, the roots each has that the other lacks. */
export function compareShaves(textA, textB) {
  if (textA === textB) return { agree: true, onlyA: [], onlyB: [] };
  const a = roots(JSON.parse(textA));
  const b = roots(JSON.parse(textB));
  return {
    agree: false,
    onlyA: [...a].filter((r) => !b.has(r)).sort(),
    onlyB: [...b].filter((r) => !a.has(r)).sort(),
  };
}

/** The committed manifest merged with a shave, as `yakcc bootstrap` merges (mergeManifestEntries). */
export function mergeManifest(committed, shaved) {
  const merged = new Map();
  for (const e of committed) merged.set(e.blockMerkleRoot, e);
  for (const e of shaved) merged.set(e.blockMerkleRoot, e);
  return [...merged.values()].sort((x, y) => x.blockMerkleRoot.localeCompare(y.blockMerkleRoot));
}

/** A manifest's bytes, as `yakcc bootstrap` writes them. */
export const serialize = (entries) => `${JSON.stringify(entries, null, 2)}\n`;

/** Verify's question of the shave against the committed manifest, and the merge. */
export function against(committedText, shavedText) {
  const committed = JSON.parse(committedText);
  const shaved = JSON.parse(shavedText);
  const have = roots(committed);
  const now = roots(shaved);
  const merged = serialize(mergeManifest(committed, shaved));
  return {
    missing: [...now].filter((r) => !have.has(r)).length,
    archived: [...have].filter((r) => !now.has(r)).length,
    merged,
    changed: merged !== committedText,
  };
}

function main(argv) {
  const flag = (name) => {
    const i = argv.indexOf(name);
    return i === -1 ? undefined : argv.splice(i, 2)[1];
  };
  const write = flag("--write");
  const summary = flag("--summary");
  const [fileA, fileB, fileCommitted] = argv;
  if (fileCommitted === undefined) {
    console.error(
      "usage: bootstrap-twins.mjs <shave-1.json> <shave-2.json> <committed.json> [--write <path>] [--summary <file>]",
    );
    return 1;
  }
  const textA = readFileSync(fileA, "utf8");
  const textB = readFileSync(fileB, "utf8");
  const lines = [];
  const out = {};
  const cmp = compareShaves(textA, textB);
  out.agree = String(cmp.agree);
  if (!cmp.agree) {
    lines.push(
      "**The two shaves disagree: a determinism bug.**",
      "",
      `${cmp.onlyA.length} roots only in shave 1, ${cmp.onlyB.length} only in shave 2.`,
      "",
      ...cmp.onlyA.slice(0, 20).map((r) => `- only in 1: \`${r}\``),
      ...cmp.onlyB.slice(0, 20).map((r) => `- only in 2: \`${r}\``),
    );
  } else {
    const v = against(readFileSync(fileCommitted, "utf8"), textA);
    Object.assign(out, {
      missing: String(v.missing),
      archived: String(v.archived),
      changed: String(v.changed),
    });
    lines.push(
      `**The two shaves agree** (${JSON.parse(textA).length} entries, byte-identical).`,
      "",
      v.missing === 0
        ? "Verify: every shaved root is in the committed manifest."
        : `Verify (advisory until three green comparisons, DEC-VERIFY-CI-GATE-001): **${v.missing} shaved roots are not in the committed manifest.**`,
      `${v.archived} committed roots are no longer shaved (kept: the manifest only grows).`,
      v.changed
        ? "The merged manifest differs from the committed one."
        : "The committed manifest is current.",
    );
    if (write !== undefined && v.changed) writeFileSync(write, v.merged);
  }
  console.log(lines.join("\n"));
  if (summary !== undefined) appendFileSync(summary, `${lines.join("\n")}\n`);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      Object.entries(out)
        .map(([k, v]) => `${k}=${v}\n`)
        .join(""),
    );
  }
  return cmp.agree ? 0 : 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  process.exitCode = main(process.argv.slice(2));
