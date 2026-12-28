#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * Two independent shaves of main, compared (the steward, #1667 2026-12-23 03:40, ruling b).
 *
 *   node scripts/bootstrap-twins.mjs <shave-1.json> <shave-2.json> <committed.json> \
 *     [--write <path>] [--summary <file>] [--previous <last-night.json>]
 *     [--window-prs <prs.jsonl>] [--enforce]
 *
 * Each shave is the manifest a `yakcc bootstrap` wrote from an empty manifest, in a clean checkout
 * with no registry or shave cache of its own. The two must be byte-identical: the same sources
 * give the same roots, and a difference is a determinism bug (exit 2), not verify's business.
 *
 * When they agree, verify's question is asked of the shave: is every shaved root in the committed
 * `bootstrap/expected-roots.json`? The answer is reported, never an exit code: a root main gained
 * is the morning refresh's (DEC-VERIFY-CI-GATE-001 rule 3). With --write, the committed manifest merged with the shave is
 * written there when it differs from what is committed, by the rule `yakcc bootstrap` merges with
 * (mergeManifestEntries: union by blockMerkleRoot, the shaved entry wins, sorted ascending), so the
 * nightly can propose it as a pull request.
 *
 * With --previous (the previous night's shave), rule 2 is reported too: roots that vanished since
 * then with their source text unchanged (sinceLastNight). With --window-prs (the pull requests merged
 * between the previous night's commit and tonight's, one JSON object `{ number, body }` a line), the
 * night is judged claimed or not by the whole-window rule (claimNight); with --enforce as well, an
 * unclaimed night, or one whose window could not be read, exits 3 (the steward, #1667 12-28 10:40).
 *
 * Writes agree, missing, archived and changed (and with --previous, vanished and same_text, and
 * with --window-prs, claimed) to $GITHUB_OUTPUT when it is set.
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

/**
 * Rule 2 of DEC-VERIFY-CI-GATE-001, night to night: of the roots the previous night's shave held
 * and tonight's does not, those whose source text tonight's shave still holds (by
 * `implSourceHash`) under another root. A source edit is not one of them: that is the morning
 * refresh's (rule 3). Each is split by what moved: its contract (`specHash`), else its parent
 * (`parentBlockRoot`), else its graph alone. Whether the night is claimed is claimNight's.
 */
export function sinceLastNight(previousText, tonightText) {
  const previous = JSON.parse(previousText);
  const tonight = JSON.parse(tonightText);
  const now = roots(tonight);
  const bySource = new Map();
  for (const e of tonight) {
    if (e.implSourceHash === undefined) continue;
    const list = bySource.get(e.implSourceHash) ?? [];
    list.push(e);
    bySource.set(e.implSourceHash, list);
  }
  const out = { vanished: 0, edited: 0, sameText: 0, contract: 0, parent: 0, graph: 0, roots: [] };
  for (const e of previous) {
    if (now.has(e.blockMerkleRoot)) continue;
    out.vanished++;
    const same = e.implSourceHash === undefined ? undefined : bySource.get(e.implSourceHash);
    if (same === undefined) {
      out.edited++;
      continue;
    }
    out.sameText++;
    const sameSpec = same.filter((t) => t.specHash === e.specHash);
    const kind =
      sameSpec.length === 0
        ? "contract"
        : sameSpec.every((t) => t.parentBlockRoot !== e.parentBlockRoot)
          ? "parent"
          : "graph";
    out[kind]++;
    out.roots.push({ root: e.blockMerkleRoot, kind });
  }
  out.roots.sort((x, y) => x.root.localeCompare(y.root));
  return out;
}

/**
 * A pull request's claim, as `scripts/pre-pr-check.sh` asks for it: a line of its own that says
 * `Shave output changes: <which kind>` (or `Shave output does not change`).
 */
export function claimOf(body) {
  for (const line of String(body ?? "").split(/\r?\n/)) {
    const m = /^\s*shave output (does not change|changes\s*[:(\u2013\u2014-]\s*\S)/i.exec(line);
    if (m !== null) return m[1].toLowerCase().startsWith("changes") ? "changes" : "does not change";
  }
  return undefined;
}

/**
 * Rule 2's claim, by the whole window (the steward, #1667 12-28 10:40): a night is claimed when no
 * root kept its source text under a new identity, or when at least one pull request merged in its
 * window says `Shave output changes`; unclaimed when some root did and none says so. Coarser than
 * root by root, and enforceable without a shave at every merge.
 */
export function claimNight(sameText, prs) {
  const by = [
    ...new Set(prs.filter((p) => claimOf(p.body) === "changes").map((p) => p.number)),
  ].sort((a, b) => a - b);
  return { claimed: sameText === 0 || by.length > 0, by };
}

/** The window's pull requests from a JSON-lines file, one `{ number, body }` an entry, once each. */
export function readWindow(text) {
  const seen = new Map();
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const p = JSON.parse(line);
    if (typeof p.number !== "number")
      throw new Error(`a window entry has no number: ${line.slice(0, 80)}`);
    seen.set(p.number, { number: p.number, body: p.body ?? "" });
  }
  return [...seen.values()];
}

function main(argv) {
  const flag = (name) => {
    const i = argv.indexOf(name);
    return i === -1 ? undefined : argv.splice(i, 2)[1];
  };
  const write = flag("--write");
  const summary = flag("--summary");
  const previous = flag("--previous");
  const windowPrs = flag("--window-prs");
  const enforceAt = argv.indexOf("--enforce");
  const enforce = enforceAt !== -1;
  if (enforce) argv.splice(enforceAt, 1);
  let refused = false;
  const [fileA, fileB, fileCommitted] = argv;
  if (fileCommitted === undefined) {
    console.error(
      "usage: bootstrap-twins.mjs <shave-1.json> <shave-2.json> <committed.json> [--write <path>] [--summary <file>] [--previous <last-night.json>] [--window-prs <prs.jsonl>] [--enforce]",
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
        : `Verify: ${v.missing} shaved roots are not in the committed manifest: the morning refresh's (DEC-VERIFY-CI-GATE-001 rule 3; it fails nothing).`,
      `${v.archived} committed roots are no longer shaved (kept: the manifest only grows).`,
      v.changed
        ? "The merged manifest differs from the committed one."
        : "The committed manifest is current.",
    );
    if (previous !== undefined) {
      const n = sinceLastNight(readFileSync(previous, "utf8"), textA);
      Object.assign(out, { vanished: String(n.vanished), same_text: String(n.sameText) });
      lines.push(
        "",
        `Since the previous night's shave (DEC-VERIFY-CI-GATE-001 rule 2, ${enforce ? "enforced" : "advisory"}): ${n.vanished} roots vanished; ${n.edited} with their source text edited (the refresh's), ${n.sameText} with the same source text under a new identity (${n.contract} a new contract, ${n.parent} a new parent, ${n.graph} a new graph alone).`,
      );
      let verdict;
      if (windowPrs !== undefined) {
        try {
          const prs = readWindow(readFileSync(windowPrs, "utf8"));
          const c = claimNight(n.sameText, prs);
          out.claimed = String(c.claimed);
          verdict =
            n.sameText === 0
              ? "Claimed: nothing to claim."
              : c.claimed
                ? `Claimed, by the whole window (${prs.length} pull requests merged since the previous night): ${c.by.map((x) => `#${x}`).join(", ")} ${c.by.length === 1 ? "says" : "say"} "Shave output changes".`
                : `**Unclaimed:** none of the ${prs.length} pull requests merged since the previous night says "Shave output changes".`;
          if (!c.claimed && enforce) refused = true;
        } catch (err) {
          out.claimed = "unknown";
          verdict = `**The window's pull requests could not be read** (${err instanceof Error ? err.message : String(err)}), so the night's claim is not known.`;
          if (enforce && n.sameText > 0) refused = true;
        }
      } else if (n.sameText > 0) {
        verdict = "The window's pull requests were not given, so the night's claim is not judged.";
        if (enforce) refused = true;
      }
      if (verdict !== undefined) lines.push(verdict);
      if (n.sameText > 0)
        lines.push(
          "The first 20 of those roots:",
          ...n.roots.slice(0, 20).map((r) => `- \`${r.root}\` (${r.kind})`),
        );
    } else if (enforce) {
      lines.push(
        "",
        "**No previous night's shave**, so rule 2 (enforced) cannot be asked tonight: that fails, as an unclaimed night would.",
      );
      refused = true;
    }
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
  return !cmp.agree ? 2 : refused ? 3 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  process.exitCode = main(process.argv.slice(2));
