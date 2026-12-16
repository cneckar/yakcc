// SPDX-License-Identifier: Apache-2.0
/**
 * `yakcc finding submit|check|show` and `yakcc audit` (#1693, docs/FINDINGS.md phase 1).
 *
 * A finding is checked before it is stored: its evidence is re-run here, as a receiver re-runs it,
 * and a finding whose evidence does not reproduce is refused. Findings stay in the local registry:
 * nothing here sends one anywhere, in any mode (sharing is FINDINGS.md phase 6).
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  auditRoot,
  checkFinding,
  checkFix,
  collectClosure,
  findingRow,
  graphSubstitutions,
  resolveGraphRoot,
} from "@yakcc/compile";
import {
  FindingFormatError,
  type FindingRecord,
  type FlowWitness,
  type Triggerable,
  parseFinding,
} from "@yakcc/duc";
import { findingSandbox } from "@yakcc/mcp-registry/behavior";
import { type Registry, type RegistryOptions, openRegistry } from "@yakcc/registry";
import type { Logger } from "../index.js";
import { DEFAULT_REGISTRY_PATH } from "./registry-init.js";

type Opts = { readonly embeddings?: RegistryOptions["embeddings"] };

export { findingSandbox };

const FINDING_USAGE = `Usage: yakcc finding <submit <dir> | check <id> | show <id> | fix <id> <root> | fix <id> --in <root>> [--registry <p>]
  submit: read <dir>/finding.json and <dir>/evidence/manifest.json, re-run the evidence, and store
          the finding if it reproduces (refused otherwise). Stored locally only; nothing is sent.
  check:  re-run a stored finding's evidence and say whether it still reproduces.
  show:   print a stored finding: its record, status and what checked it.
  fix:    register <root> (or, with --in <root>, the function of the subject's name in that
          root's closure) as a fix of the finding: it keeps the subject's contract, passes the
          graph-only improvement checks, and the finding's evidence, re-run on it, does not show
          the claim. Stored as a \`fix\` improvement of the subject (refused otherwise); the finding
          is then resolved. <root> is a graph or block root, a prefix of one, or file#name.
  An id may be given by a prefix that names one finding.`;

/** One line for a person. */
function describeTriggerable(t: Triggerable): string {
  if (t.verdict === "no") return "no (no value the program does not control reaches the trigger)";
  if (t.verdict === "unknown") return `unknown (${t.why})`;
  return t.by.kind === "parameter"
    ? `yes, by the root's parameter ${t.by.index}`
    : `yes, by ${t.by.symbol} in ${t.by.in}`;
}

/** A flow witness in a line: its source, the atoms it passes through, and how many value edges. */
function describeWitness(w: FlowWitness): string {
  const from =
    w.source.kind === "parameter"
      ? `the root's parameter ${w.source.index}`
      : `what a system call returns in ${w.source.atom}`;
  const atoms: string[] = [];
  for (const s of w.steps) if (atoms[atoms.length - 1] !== s.atom) atoms.push(s.atom);
  return `${from} reaches parameter ${w.param}, through ${atoms.join(" → ")} (${w.steps.length} value edges, none through memory)`;
}

const AUDIT_USAGE = `Usage: yakcc audit <root> [--registry <p>] [--json] [--improved]
  The findings whose subject is in the root's closure (the closure yakcc emit collects), each with
  its claim, status and the chain of links from the root down to the subject, and whether it is
  triggerable: whether a value the root does not control (its parameters, what the system hands
  in, a reference outside the closure) may reach the inputs the finding's trigger names. "no" is
  sound; "yes" names the value, and "shown" gives a chain of value edges that carries it there,
  when one is found (none through memory). With --improved, the closure \`yakcc emit --improved\`
  collects: the improvements the default policy takes (fixes and attestations, checked or better)
  in place of what they improve. Exit 0 either way.`;

async function open(path: string | undefined, opts: Opts | undefined, logger: Logger) {
  const registryPath = path ?? DEFAULT_REGISTRY_PATH;
  return openRegistry(
    registryPath,
    opts?.embeddings !== undefined ? { embeddings: opts.embeddings } : undefined,
  ).catch((err: unknown) => {
    logger.error(`error: failed to open registry at ${registryPath}: ${String(err)}`);
    return null;
  });
}

/** A finding directory as one record: finding.json, with evidence/manifest.json as its evidence. */
export function readFindingDir(dir: string): FindingRecord {
  const findingPath = join(dir, "finding.json");
  const manifestPath = join(dir, "evidence", "manifest.json");
  for (const p of [findingPath, manifestPath])
    if (!existsSync(p)) throw new FindingFormatError(`${p} does not exist`);
  const finding = JSON.parse(readFileSync(findingPath, "utf8")) as Record<string, unknown>;
  if ("evidence" in finding)
    throw new FindingFormatError("finding.json has evidence: it goes in evidence/manifest.json");
  const evidence = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
  return parseFinding({ ...finding, evidence });
}

const short = (hex: string): string => hex.slice(0, 12);

/**
 * The function standing where a finding's subject stands, in another root's closure: the atom of
 * the subject's name (the name the probe's closure gives the subject, or the root catalog's), not
 * the subject itself. Exactly one, or refused.
 */
async function counterpartIn(
  registry: Registry,
  record: FindingRecord,
  root: { specHash: string; graphRoot: string },
): Promise<{ graphRoot: string } | { refused: string }> {
  if (!("implementation" in record.subject))
    return { refused: "the finding's subject is a contract, not a function" };
  const subject = record.subject.implementation.graphRoot;
  let name: string | undefined;
  if (record.evidence.form === "probe")
    name = (await collectClosure(registry, [record.evidence.probe])).atoms.find(
      (a) => a.graphRoot === subject,
    )?.name;
  name ??= ((await registry.listRootNames?.()) ?? []).find((r) => r.graphRoot === subject)?.name;
  if (name === undefined) return { refused: "the subject has no name to look for" };
  const there = (await collectClosure(registry, [root])).atoms.filter(
    (a) => a.name === name && a.graphRoot !== undefined && a.graphRoot !== subject,
  );
  if (there.length !== 1)
    return {
      refused: `${there.length === 0 ? "no" : there.length} function${there.length === 1 ? "" : "s"} named ${name} in ${short(root.graphRoot)}'s closure, other than the subject`,
    };
  return { graphRoot: there[0]?.graphRoot as string };
}

export async function finding(
  argv: readonly string[],
  logger: Logger,
  opts?: Opts,
): Promise<number> {
  let values: { registry?: string; help?: boolean; in?: string };
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: [...argv],
      options: {
        registry: { type: "string", short: "r" },
        help: { type: "boolean", short: "h", default: false },
        in: { type: "string" },
      },
      allowPositionals: true,
      strict: true,
    }));
  } catch (err) {
    logger.error(`error: ${(err as Error).message}`);
    return 1;
  }
  const [verb, arg, fixRoot] = positionals;
  if (values.help === true) {
    logger.log(FINDING_USAGE);
    return 0;
  }
  if (
    !["submit", "check", "show", "fix"].includes(verb ?? "") ||
    arg === undefined ||
    (verb === "fix") !== (fixRoot !== undefined || values.in !== undefined) ||
    (fixRoot !== undefined && values.in !== undefined)
  ) {
    logger.error(FINDING_USAGE);
    return 1;
  }
  let record: FindingRecord | undefined;
  if (verb === "submit") {
    try {
      record = readFindingDir(arg);
    } catch (e) {
      logger.error(`error: ${arg} is not a finding: ${(e as Error).message}`);
      return 1;
    }
  }
  const registry = await open(values.registry, opts, logger);
  if (registry === null) return 1;
  try {
    if (verb === "submit") {
      const f = record as FindingRecord;
      const check = await checkFinding(registry, f, { sandbox: findingSandbox });
      if ("refused" in check) {
        logger.error(`refused: finding ${short(check.id)}: ${check.refused}`);
        return 1;
      }
      const had = await registry.getFinding?.(check.id);
      if (had !== null && had !== undefined) {
        logger.log(`finding ${check.id} is already stored (${had.status})`);
        return 0;
      }
      await registry.storeFinding?.(findingRow(f, check));
      logger.log(`stored finding ${check.id} (${check.status}): ${check.checkedBy}`);
      return 0;
    }
    const row = await registry.getFinding?.(arg);
    if (row === null || row === undefined) {
      logger.error(`error: no finding ${arg} in the registry (or the prefix names several)`);
      return 1;
    }
    const stored = parseFinding(JSON.parse(row.record));
    if (verb === "fix") {
      let by: { graphRoot: string };
      if (values.in !== undefined) {
        // `--in <root>`: the function of the subject's name in that root's closure (a patched
        // version's probe or caller holds the patched function, which the catalog may not name).
        const found = await counterpartIn(
          registry,
          stored,
          await resolveGraphRoot(registry, values.in),
        );
        if ("refused" in found) {
          logger.error(`refused: --in ${values.in}: ${found.refused}`);
          return 1;
        }
        by = found;
      } else by = await resolveGraphRoot(registry, fixRoot as string);
      const fixed = await checkFix(registry, stored, by.graphRoot, { sandbox: findingSandbox });
      if ("refused" in fixed) {
        logger.error(
          `refused: ${short(by.graphRoot)} as a fix of ${short(row.id)}: ${fixed.refused}`,
        );
        return 1;
      }
      const r = fixed.improvement;
      if (registry.storeImprovement === undefined)
        throw new Error("this registry does not store improvements");
      await registry.storeImprovement(r);
      logger.log(
        `stored fix ${r.id}: ${short(r.by)} fixes finding ${short(row.id)} in ${short(r.improves)} (checked): ${fixed.checkedBy}`,
      );
      return 0;
    }
    if (verb === "show") {
      logger.log(`finding ${row.id}`);
      logger.log(
        `status: ${row.status}${row.checkedBy !== undefined ? ` (${row.checkedBy})` : ""}`,
      );
      for (const s of row.subjects) logger.log(`${s.role}: ${s.specHash}:${s.graphRoot}`);
      logger.log(JSON.stringify(stored, null, 2));
      return 0;
    }
    const check = await checkFinding(registry, stored, { sandbox: findingSandbox });
    if ("refused" in check) {
      logger.error(`does not reproduce: finding ${short(row.id)}: ${check.refused}`);
      return 1;
    }
    logger.log(`reproduces: finding ${row.id}: ${check.checkedBy}`);
    return 0;
  } catch (e) {
    logger.error(`error: ${(e as Error).message}`);
    return 1;
  } finally {
    await registry.close();
  }
}

export async function audit(argv: readonly string[], logger: Logger, opts?: Opts): Promise<number> {
  let values: { registry?: string; json?: boolean; help?: boolean; improved?: boolean };
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: [...argv],
      options: {
        registry: { type: "string", short: "r" },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
        improved: { type: "boolean", default: false },
      },
      allowPositionals: true,
      strict: true,
    }));
  } catch (err) {
    logger.error(`error: ${(err as Error).message}`);
    return 1;
  }
  if (values.help === true) {
    logger.log(AUDIT_USAGE);
    return 0;
  }
  if (positionals.length !== 1) {
    logger.error(AUDIT_USAGE);
    return 1;
  }
  const registry = await open(values.registry, opts, logger);
  if (registry === null) return 1;
  try {
    const root = await resolveGraphRoot(registry, positionals[0] as string);
    const improved =
      values.improved === true ? await graphSubstitutions(registry, [root]) : undefined;
    const result = await auditRoot(
      registry,
      root,
      improved !== undefined ? { substitutions: improved.map } : {},
    );
    if (values.json === true) {
      logger.log(
        JSON.stringify(
          {
            root: { specHash: root.specHash, graphRoot: root.graphRoot },
            atoms: result.atoms,
            holes: result.holes,
            ...(improved !== undefined
              ? {
                  taken: improved.taken.map((r) => ({
                    improvement: r.id,
                    improves: r.improves,
                    by: r.by,
                  })),
                }
              : {}),
            findings: result.hits.map((h) => ({
              id: h.finding.id,
              // A finding with a stored fix is resolved (FINDINGS.md "Status"); `checked` is the
              // status its evidence gave.
              status: h.fixes.length > 0 ? "resolved" : h.finding.status,
              checked: h.finding.status,
              fixes: h.fixes.map((f) => ({ improvement: f.id, by: f.by, status: f.status })),
              claim: h.record.claim,
              ...(h.record.class !== undefined ? { class: h.record.class } : {}),
              subject: {
                ...h.subject,
                ...("implementation" in h.record.subject
                  ? { specHash: h.record.subject.implementation.specHash }
                  : { contract: h.record.subject.contract }),
              },
              present: true,
              chain: h.chain,
              triggerable: h.triggerable,
              ...(h.shown !== undefined ? { shown: h.shown } : {}),
            })),
          },
          null,
          2,
        ),
      );
      return 0;
    }
    for (const r of improved?.taken ?? [])
      logger.log(`took ${short(r.improves)} → ${short(r.by)}  ${r.kinds.join(", ")} [${r.status}]`);
    logger.log(
      `audit of ${short(root.graphRoot)}${improved !== undefined ? " (improved)" : ""}: ${result.atoms} atom(s) in its closure, ${result.hits.length} finding(s)`,
    );
    if (result.holes.length > 0)
      logger.log(
        `  not closed: ${result.holes.map((h) => `${h.symbol} (${h.kind})`).join(", ")}; a finding in what they would link is not seen`,
      );
    for (const h of result.hits) {
      const aliases = h.record.class?.aliases?.join(", ");
      const status = h.fixes.length > 0 ? `resolved (${h.finding.status})` : h.finding.status;
      logger.log(
        `  ${short(h.finding.id)} ${status} ${h.record.claim.kind}${aliases !== undefined ? ` (${aliases})` : ""}: ${h.record.claim.statement}`,
      );
      for (const f of h.fixes)
        logger.log(`    fixed by: ${short(f.by)} (improvement ${short(f.id)}, ${f.status})`);
      logger.log(
        `    present: ${h.chain.map((c) => `${c.name} ${short(c.graphRoot)}`).join(" → ")}`,
      );
      logger.log(`    triggerable: ${describeTriggerable(h.triggerable)}`);
      if (h.shown !== undefined) logger.log(`    shown: ${describeWitness(h.shown)}`);
    }
    return 0;
  } catch (e) {
    logger.error(`error: ${(e as Error).message}`);
    return 1;
  } finally {
    await registry.close();
  }
}
