// SPDX-License-Identifier: Apache-2.0
/**
 * `yakcc commons status` and `yakcc commons flush`: the queue of atoms a global project started
 * to send and the commons has not confirmed (DEC-CLI-NETWORK-MODES-001).
 *
 * Only queued atoms are flushed. An atom stored while the project was `local` or `airgapped` was
 * never offered and is not in the queue, so changing the mode later does not publish it.
 */
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { modeSends, networkMode } from "@yakcc/contracts";
import { type DucPushReport, type RootsPushReport, pushDuc, pushRoots } from "@yakcc/federation";
import { openRegistry, openRegistrySnapshot } from "@yakcc/registry";
import type { Logger } from "../index.js";
import { commonsUrl, pushDeadline, sendToCommons } from "../lib/commons-submit.js";
import { commonsWanted } from "./commons-wanted.js";

/** No project queues more than this in one command; status says so when it is reached. */
const QUEUE_LIMIT = 100_000;

export interface CommonsOptions {
  /** Fetch implementation for tests. */
  readonly fetchImpl?: typeof fetch;
  /** The project directory whose mode decides. Defaults to the cwd. */
  readonly projectDir?: string;
}

/**
 * Copy to `registry` the commons' acceptances that the registry at `from` recorded, for what
 * `registry` still has queued: a graph or module record the commons accepted is marked sent here.
 * A refusal is not copied: the graph is offered again, once, and the commons' answer recorded
 * anew. A refusal may not hold the next day: the commons may since hold a contract the graph links
 * to, or know its base set, or run newer checks. The other registry is read from a copy. Returns
 * the counts, or why nothing was marked.
 */
export async function markAnsweredFrom(
  registry: Awaited<ReturnType<typeof openRegistry>>,
  from: string,
): Promise<{ implementations: number; modules: number } | string> {
  let other: Awaited<ReturnType<typeof openRegistrySnapshot>>;
  try {
    other = await openRegistrySnapshot(from);
  } catch (err) {
    return `cannot open ${from}: ${(err as Error).message}`;
  }
  try {
    const answered = await other.listAnsweredDuc?.();
    if (answered === undefined) return `${from} records no answers`;
    const impls = new Map(
      answered.implementations
        .filter((a) => a.submittedAt > 0)
        .map((a) => [`${a.specHash}|${a.graphRoot}`, a.submittedAt]),
    );
    const mods = new Map(
      answered.modules.filter((m) => m.submittedAt > 0).map((m) => [m.moduleRoot, m.submittedAt]),
    );
    let implementations = 0;
    let modules = 0;
    for (const q of (await registry.listUnsubmittedDucImplementations?.(QUEUE_LIMIT, "queued")) ??
      []) {
      const at = impls.get(`${q.specHash}|${q.graphRoot}`);
      if (at === undefined) continue;
      await registry.markDucImplementationSubmitted?.(q.specHash, q.graphRoot, at);
      implementations++;
    }
    for (const root of (await registry.listUnsubmittedDucModules?.(QUEUE_LIMIT, "queued")) ?? []) {
      const at = mods.get(root);
      if (at === undefined) continue;
      await registry.markDucModuleSubmitted?.(root, at);
      modules++;
    }
    return { implementations, modules };
  } finally {
    await other.close();
  }
}

export async function commons(
  argv: readonly string[],
  logger: Logger,
  opts?: CommonsOptions,
): Promise<number> {
  const [sub, ...rest] = argv;
  if (sub === "wanted") return commonsWanted(rest, logger);
  if (sub !== "status" && sub !== "flush") {
    logger.error("Usage: yakcc commons status [--registry <p>]");
    logger.error("       yakcc commons flush  [--registry <p>] [--sent-from <registry>]");
    logger.error("       yakcc commons wanted [--since <iso-date>] [--top <n>] [--json]");
    return 1;
  }
  let registryPath: string;
  let sentFrom: string | undefined;
  try {
    const parsed = parseArgs({
      args: [...rest],
      options: { registry: { type: "string", short: "r" }, "sent-from": { type: "string" } },
      allowPositionals: false,
      strict: true,
    });
    registryPath = resolve(parsed.values.registry ?? ".yakcc/registry.sqlite");
    sentFrom =
      parsed.values["sent-from"] !== undefined ? resolve(parsed.values["sent-from"]) : undefined;
  } catch (err) {
    logger.error(`error: ${(err as Error).message}`);
    return 1;
  }

  const mode = networkMode(opts?.projectDir);
  const url = commonsUrl();
  let registry: Awaited<ReturnType<typeof openRegistry>>;
  try {
    registry = await openRegistry(registryPath);
  } catch (err) {
    logger.error(`error: failed to open registry at ${registryPath}: ${(err as Error).message}`);
    return 1;
  }
  try {
    const queued = await registry.listUnsubmittedBlocks(QUEUE_LIMIT, "queued");
    const count = queued.length === QUEUE_LIMIT ? `${QUEUE_LIMIT} or more` : `${queued.length}`;

    if (sub === "status") {
      logger.log(`Mode: ${mode}.`);
      logger.log(
        modeSends(mode)
          ? `Commons: ${url}`
          : "Commons: not contacted. Nothing is sent from this project.",
      );
      logger.log(`Queued, not confirmed sent: ${count} atoms.`);
      // Their graphs and module records (DEC-COMMONS-FEED-GRAPHS-001).
      const graphs =
        (await registry.listUnsubmittedDucImplementations?.(QUEUE_LIMIT, "queued")) ?? [];
      const records = (await registry.listUnsubmittedDucModules?.(QUEUE_LIMIT, "queued")) ?? [];
      const catalogs = (await registry.listUnsubmittedRootCatalogs?.()) ?? [];
      logger.log(
        `Queued, not confirmed sent: ${graphs.length} graph implementations, ${records.length} module records, ${catalogs.length} package catalogs.`,
      );
      // What will never be taken, said once (#2306): refused by the commons' checks or for its
      // size; the reason for each was printed by the flush that was refused.
      const refused =
        (await registry.listUnsubmittedDucImplementations?.(QUEUE_LIMIT, "refused")) ?? [];
      if (refused.length > 0)
        logger.log(
          `Refused by the commons, not offered again: ${refused.length === QUEUE_LIMIT ? `${QUEUE_LIMIT} or more` : refused.length} graph implementations (each one's reason is in the flush that sent it).`,
        );
      if (
        (queued.length > 0 || graphs.length > 0 || records.length > 0 || catalogs.length > 0) &&
        modeSends(mode)
      )
        logger.log("Send them with: yakcc commons flush");
      return 0;
    }

    if (!modeSends(mode)) {
      logger.error(
        `error: this project is in ${mode} mode and sends nothing. ${count} atoms stay queued.`,
      );
      return 1;
    }
    // What an earlier registry of the same corpus had the commons answer is not sent again (#1886):
    // the nightly's registry starts empty, so without this it queues every graph it holds each run.
    if (sentFrom !== undefined) {
      const marked = await markAnsweredFrom(registry, sentFrom);
      if (typeof marked === "string") logger.error(`warning: --sent-from: ${marked}`);
      else
        logger.log(
          `Marked ${marked.implementations} graph implementations and ${marked.modules} module records answered in ${sentFrom}.`,
        );
    }
    // An atom the commons answers with a 4xx (one larger than its request limit) stays queued and
    // the rest are still sent; a commons that does not answer stops the atoms. The graphs and
    // catalogs are sent either way: they do not depend on the atoms.
    let sent = 0;
    const unsent: string[] = [];
    for (const root of queued) {
      const row = await registry.getBlock(root);
      if (row === null) continue;
      const result = await sendToCommons(row, url, opts?.fetchImpl);
      if (!result.ok) {
        unsent.push(`${root.slice(0, 12)}: ${result.error}`);
        if (!/HTTP 4\d\d/.test(result.error)) {
          logger.error(`error: could not send to ${url} (${result.error}).`);
          break;
        }
        continue;
      }
      await registry.markBlockSubmitted(root, Date.now());
      sent++;
    }
    logger.log(
      `Sent ${sent} atoms to ${url}${unsent.length > 0 ? `; ${queued.length - sent} stay queued` : ""}.`,
    );
    for (const u of unsent.slice(0, 20)) logger.log(`  not sent ${u}`);
    // Then the graphs and module records (DEC-COMMONS-FEED-GRAPHS-001).
    const deadline = pushDeadline();
    const pushed = await pushDuc(registry, url, {
      ...(opts?.fetchImpl !== undefined ? { fetchImpl: opts.fetchImpl } : {}),
      ...(deadline !== undefined ? { deadline } : {}),
    });
    logger.log(feedLine(pushed, url));
    for (const line of refusalLines(pushed)) logger.log(line);
    // Then the catalogs, which name the graphs just sent (DEC-COMMONS-FEED-CATALOGS-001).
    const catalogs = await pushRoots(
      registry,
      url,
      opts?.fetchImpl !== undefined ? { fetchImpl: opts.fetchImpl } : {},
    );
    if (catalogs.packages > 0) logger.log(catalogLine(catalogs, url));
    return unsent.length > 0 ||
      pushed.failedBatches > 0 ||
      (pushed.notStarted ?? 0) > 0 ||
      catalogs.failed > 0
      ? 1
      : 0;
  } finally {
    await registry.close();
  }
}

/**
 * Graphs per answered batch, seconds per graph, and the answer time by batch size (#2306, the
 * steward 12-23 10:40): whether a slow night is the push's batching or the receiver's machine.
 */
function answeredDetail(a: NonNullable<DucPushReport["answered"]>): string {
  if (a.graphs === undefined || a.graphs === 0) return "";
  const sizes = ["1", "2-4", "5-16", "17+"]
    .filter((k) => (a.bySize?.[k]?.batches ?? 0) > 0)
    .map((k) => {
      const b = a.bySize?.[k] as { batches: number; ms: number };
      return `${k}: ${b.batches} × ${(b.ms / b.batches / 1000).toFixed(1)} s`;
    });
  return ` (${(a.graphs / a.batches).toFixed(1)} graphs per batch, ${(a.ms / a.graphs / 1000).toFixed(1)} s per graph${sizes.length > 0 ? `; answer time by graphs in the batch, ${sizes.join(", ")}` : ""})`;
}

/**
 * Every graph the commons refused and every one left waiting, one line each (the steward, #2306
 * 12-23 11:40: not the first 20), then the contracts the waiting ones need, each with how many
 * wait on it, so the night's log names what to send first.
 */
export function refusalLines(r: Pick<DucPushReport, "refused" | "waiting">): string[] {
  const lines = r.refused.map(
    (x) => `  refused ${x.specHash.slice(0, 12)}/${x.root.slice(0, 12)} at ${x.check}: ${x.reason}`,
  );
  lines.push(
    ...r.waiting.map(
      (w) => `  waiting ${w.specHash.slice(0, 12)}/${w.root.slice(0, 12)}: ${w.reason}`,
    ),
  );
  const needed = new Map<string, number>();
  for (const w of r.waiting)
    for (const h of w.reason.match(/\b[0-9a-f]{64}\b/g) ?? [])
      needed.set(h, (needed.get(h) ?? 0) + 1);
  if (needed.size > 0) {
    const refusedSpecs = new Set(r.refused.map((x) => x.specHash));
    lines.push(
      `  the waiting need ${needed.size} contract${needed.size === 1 ? "" : "s"}: ${[
        ...needed.entries(),
      ]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(
          ([h, n]) =>
            `${h.slice(0, 12)} (${n}${refusedSpecs.has(h) ? ", its graph refused here" : ""})`,
        )
        .join(", ")}`,
    );
  }
  return lines;
}

/** One line for what a feed of graphs sent (DEC-COMMONS-FEED-GRAPHS-001). */
export function feedLine(r: DucPushReport, url: string): string {
  const failed =
    r.failedBatches > 0
      ? `; ${r.failedBatches} batches not answered (${r.error ?? "error"}), left queued`
      : "";
  const waited =
    (r.timeouts ?? 0) > 0
      ? `; ${r.timeouts} submissions timed out (each sent again smaller, or left queued alone)`
      : "";
  const budget =
    (r.notStarted ?? 0) > 0
      ? `; ${r.notStarted} batches not started (stopped at its time budget), left queued`
      : "";
  const rate =
    r.answered !== undefined
      ? `; ${r.answered.batches} batches answered, ${(r.answered.ms / r.answered.batches / 1000).toFixed(1)} s each on average${answeredDetail(r.answered)}`
      : "";
  const lost =
    (r.waitedMs ?? 0) > 0
      ? `; ${Math.round((r.waitedMs ?? 0) / 1000)} s spent on submissions not answered`
      : "";
  return `Sent ${r.accepted} of ${r.queued - r.notOffered - r.held} graph implementations and ${r.modules} module records to ${url}; ${r.refused.length} refused by its checks; ${r.waiting.length} waiting on contracts or a base set it lacks, left queued; ${r.held} it held already${heldFromText(r.heldFrom)}; ${r.notOffered} not offered (fragments a function's whole atom covers)${waited}${failed}${budget}${rate}${lost}.`;
}

/** One line for what a feed of catalogs sent (DEC-COMMONS-FEED-CATALOGS-001). */
export function catalogLine(r: RootsPushReport, url: string): string {
  const failed =
    r.failed > 0 ? `; ${r.failed} not answered (${r.error ?? "error"}), left queued` : "";
  const large =
    (r.tooLarge ?? 0) > 0
      ? `; ${r.tooLarge} entries or module files each larger than it takes in one request, left out`
      : "";
  return `Sent ${r.sent} of ${r.packages} package catalogs to ${url}: ${r.added} entries added, ${r.kept} it held, ${r.unlinked} with no graph it holds${large}${failed}.`;
}

/** How the push learned what the commons holds, for the flush line (#1667 12-24). */
function heldFromText(from: DucPushReport["heldFrom"]): string {
  if (from === undefined) return "";
  if (from.path === "listing") return " (by its listing)";
  if (from.path === "contracts")
    return ` (asked contract by contract, ${from.contracts} contracts: it has no listing)`;
  return " (not known: its listing could not be read, so all were offered)";
}
