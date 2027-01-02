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
import type { BlockMerkleRoot, Registry } from "@yakcc/registry";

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

/** What the lock says of one package a root came from: never a made-up copyright line. */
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

/** The registry's reads a root's notice needs. */
export type NoticeRegistry = Pick<Registry, "listRootNames" | "listSources" | "getNotice">;

/**
 * The notice of the package(s) a root came from (#2960 row 6). A catalog id `<pkg>/<file>#<name>`
 * names its package; a hash root's packages are those whose catalog names a definition covered by
 * its graph root. Each package's version and declared licence are its shaved sources'; its licence
 * file and copyright lines are its notice row's. A statement, not a guess, where none is recorded.
 */
export async function rootNotice(
  registry: NoticeRegistry,
  root: string,
  ref: GraphRootRef,
): Promise<readonly PackageLockNotice[] | string> {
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
  const out: PackageLockNotice[] = [];
  for (const pkg of pkgs) {
    const sources = (await registry.listSources?.(pkg)) ?? [];
    const versions = [...new Set(sources.map((s) => s.version).filter((v) => v != null))];
    const licences = [...new Set(sources.map((s) => s.licence).filter((l) => l != null))];
    const only = versions.length === 1 ? (versions[0] as string) : undefined;
    const name = only !== undefined && !pkg.endsWith(`@${only}`) ? `${pkg}@${only}` : pkg;
    // Files of one package that declared different licences: which one holds is not ours to say.
    const licence = licences.length === 1 ? (licences[0] as string) : null;
    const recorded = registry.getNotice === undefined ? undefined : await registry.getNotice(pkg);
    if (recorded === undefined)
      out.push({
        package: name,
        licence,
        notice: "not recorded: this registry does not record package notices",
      });
    else if (recorded === null)
      out.push({
        package: name,
        licence,
        notice: "not recorded: the package has no notice row (shaved before schema 39)",
      });
    else
      out.push({
        package: name,
        licence,
        copyright: [...recorded.copyright],
        licenceFile: recorded.file,
      });
  }
  return out;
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
