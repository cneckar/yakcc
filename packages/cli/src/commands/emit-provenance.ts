// SPDX-License-Identifier: Apache-2.0
/**
 * Provenance of emitted TypeScript (#2348): a header on each module naming the roots it was emitted
 * from (each by its content hashes and its contract in one line) and what the closure reaches, and
 * an entry for it in `yakcc.lock.json` beside it, so a team can audit, regenerate, edit or remove it.
 * The header says only what the roots' content determines, so any registry holding the roots writes
 * the same bytes; what a registry knows of them and may learn more of (the test runs recorded, the
 * L2 verdicts) is in the lock entry, not the file (the steward's ruling of 10:35 UTC 12-22). So is
 * the licence and copyright notice of the package a root came from, as recorded at its shave
 * (#2960 row 6): another registry may hold the same root from another package, or none. Nothing
 * here reads a clock.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { GraphRootRef } from "@yakcc/compile";
import { type PackageLockNotice, rootNotice } from "@yakcc/mcp-registry/notices";
import type { BlockMerkleRoot, Registry } from "@yakcc/registry";

// Worked out once, beside the fetch's notices, for emit's lock and yakcc_compile's answer.
export {
  type NoticeRegistry,
  type PackageLockNotice,
  rootNotice,
} from "@yakcc/mcp-registry/notices";

/** What a header and a lock entry say about one root. */
export interface RootProvenance {
  /** The root as the command named it. */
  readonly root: string;
  readonly specHash: string;
  readonly graphRoot: string;
  /** The contract in one line: `name(param: type, …): type; effects …; level …`. */
  readonly contract: string;
  /** The checks this registry records for it: its block's test runs, and its L2 verdict. In the
   * lock entry only: another registry may record others. */
  readonly verification: string;
  /** The licence and copyright notice of the package(s) the root came from, as this registry
   * recorded them at the shave (#2960 row 6), or a statement of why none is recorded. In the lock
   * entry only. Absent in a lock written before it. */
  readonly notice?: readonly PackageLockNotice[] | string;
}

interface ContractJson {
  readonly name?: string;
  readonly inputs?: readonly { readonly name?: string; readonly type?: string }[];
  readonly outputs?: readonly { readonly type?: string }[];
  readonly effects?: readonly string[];
  readonly level?: string;
}

/**
 * A type as it goes in the one line: a type written over several lines (an object type an agent
 * laid out a member a line) has each line break, with the indentation around it, as one space.
 * In a line comment a line break would end the comment, and the rest would be read as code.
 */
function oneLine(type: string): string {
  return type.replace(/[^\S\r\n\u2028\u2029]*[\r\n\u2028\u2029]+\s*/g, " ");
}

/** A contract's one line, under the name the root is exported by. */
export function contractLine(name: string, contract: ContractJson | undefined): string {
  if (contract === undefined) return `${name}: no contract stored`;
  const params = (contract.inputs ?? [])
    .map(
      (p, i) =>
        `${p.name !== undefined && p.name !== "" ? p.name : `arg${i}`}: ${oneLine(p.type ?? "unknown")}`,
    )
    .join(", ");
  const result = oneLine(contract.outputs?.[0]?.type ?? "void");
  const effects =
    contract.effects !== undefined && contract.effects.length > 0
      ? contract.effects.join(", ")
      : "none";
  return `${name}(${params}): ${result}; effects ${effects}; level ${contract.level ?? "unknown"}`;
}

/** The provenance of one root, from the registry. */
export async function rootProvenance(
  registry: Registry,
  root: string,
  ref: GraphRootRef,
  name: string,
): Promise<RootProvenance> {
  const bytes = await registry.getDucContract(ref.specHash);
  let contract: ContractJson | undefined;
  if (bytes !== null)
    try {
      contract = JSON.parse(new TextDecoder().decode(bytes)) as ContractJson;
    } catch {
      contract = undefined;
    }
  // The test runs recorded against its block: how many, and whether each passed; no times.
  const row = await registry.getDucImplementation(ref.specHash, ref.graphRoot);
  const runs =
    row?.blockRoot !== undefined && row.blockRoot !== null
      ? (await registry.getProvenance(row.blockRoot as BlockMerkleRoot)).testHistory
      : [];
  const passed = runs.filter((r) => r.passed).length;
  const tests =
    runs.length === 0
      ? "no recorded tests"
      : `${passed} of ${runs.length} recorded test run(s) passed`;
  const verdicts = (await registry.getL2RootVerdicts?.(ref.graphRoot, ref.specHash)) ?? [];
  const l2 =
    verdicts.length === 0
      ? "L2 not run"
      : `L2 ${[...new Set(verdicts.map((v) => v.verdict))].sort().join(", ")}`;
  return {
    root,
    specHash: ref.specHash,
    graphRoot: ref.graphRoot,
    contract: contractLine(name, contract),
    verification: `${tests}; ${l2}`,
    notice: await rootNotice(registry, root, ref),
  };
}

/**
 * The header a module's text begins with: one block of line comments, of what the roots' content
 * determines. `reaches` is what the closure reads beyond the language (`closureReaches`): `uses:`
 * and their names, or `pure` when it reads none.
 */
export function provenanceHeader(
  roots: readonly RootProvenance[],
  regenerate: string,
  reaches: readonly string[] = [],
): string {
  const lines = [
    "// Emitted by yakcc from content-addressed atoms. Regenerate:",
    `//   ${regenerate}`,
  ];
  lines.push(
    reaches.length > 0
      ? `// uses: ${reaches.join(", ")}`
      : "// pure: reads nothing beyond the language",
  );
  for (const r of roots) {
    lines.push(`// root ${r.root}`);
    lines.push(`//   contract ${r.specHash}`);
    lines.push(`//   graph    ${r.graphRoot}`);
    lines.push(`//   ${r.contract}`);
  }
  return `${lines.join("\n")}\n\n`;
}

export const LOCK_FILE = "yakcc.lock.json";

interface LockFile {
  readonly lockfileVersion: 1;
  readonly files: Record<string, { readonly sha256: string; readonly roots: RootProvenance[] }>;
}

/**
 * The lock file's text with the given files' entries set: what is already locked for other files
 * in the directory is kept. Keys are sorted, so the same entries give the same bytes.
 */
export function lockText(
  existingPath: string,
  entries: readonly {
    readonly file: string;
    readonly text: string;
    readonly roots: RootProvenance[];
  }[],
): string {
  let files: LockFile["files"] = {};
  if (existsSync(existingPath)) {
    try {
      const old = JSON.parse(readFileSync(existingPath, "utf8")) as Partial<LockFile>;
      if (old.lockfileVersion === 1 && old.files !== undefined) files = { ...old.files };
    } catch {
      // An unreadable lock is replaced, not merged.
    }
  }
  for (const e of entries)
    files[e.file] = {
      sha256: createHash("sha256").update(e.text).digest("hex"),
      roots: e.roots,
    };
  const sorted = Object.fromEntries(
    Object.keys(files)
      .sort()
      .map((k) => [k, files[k]]),
  );
  return `${JSON.stringify({ lockfileVersion: 1, files: sorted }, null, 2)}\n`;
}
