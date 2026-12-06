// SPDX-License-Identifier: Apache-2.0
/**
 * Feeding the commons (DEC-COMMONS-FEED-GRAPHS-001): the graph implementations and module records a
 * registry queued for the commons, sent to its `POST /v1/duc/submit`, the reverse of `mirrorDuc`.
 *
 * @decision DEC-COMMONS-FEED-GRAPHS-001
 * @title A global project sends its graphs and module records to the commons, not only its blocks
 * @status accepted
 * @rationale
 *   A global project sent each new block to `POST /v1/blocks/submit` (DEC-COMMONS-ALWAYS-ON-001),
 *   but not the graph implementations and module records that make a block searchable by graph,
 *   linkable and emittable from another registry. The commons was seeded with them once, from a
 *   local index; after that, without this, its graphs would only go stale. Each implementation and
 *   module record now has the commons state a block has: never offered (stored while the project
 *   sent nothing; never sent later), queued (stored in a global project), accepted, and refused (the
 *   commons' checks refused it: recorded, not sent again). A send is a submission the commons runs
 *   through the receiver's checks (DEC-DUC-TRUST-MODEL-001), so it decides what it stores.
 *
 *   The checks close an implementation's links over the commons and the same submission, so a
 *   batch carries what it links to or comes after it: the queued implementations are sent in the
 *   order of their links (what is linked to first), each cycle of links in one batch, and batches
 *   are cut below the commons' request limit. A module record goes with the batch holding its
 *   statements; one whose statements were sent before goes alone.
 */
import type { SpecYak } from "@yakcc/contracts";
import type { Registry } from "@yakcc/registry";
import { createDucClient } from "./duc-client.js";
import { sharedImplementationOf } from "./duc-receive.js";
import type { ModuleRecord, SharedImplementation, SubmissionVerdict } from "./duc-submission.js";
import { serializeDucImplementation } from "./duc-wire.js";
import { isOffered } from "./serve.js";

/** The commons' request limit is 5 MiB; a batch is cut below it. */
const BATCH_BYTES = 4 * 1024 * 1024;
/** At most this many are sent in one command. */
const PUSH_LIMIT = 200_000;

export interface DucPushReport {
  readonly queued: number;
  readonly accepted: number;
  readonly refused: readonly { specHash: string; root: string; check: string; reason: string }[];
  readonly modules: number;
  /** Queued implementations not sent: what `federation serve` would not offer either. */
  readonly notOffered: number;
  /** Batches the commons did not answer (a network or server error): left queued. */
  readonly failedBatches: number;
  readonly error?: string;
}

interface Item {
  readonly key: string;
  readonly impl: SharedImplementation;
  readonly bytes: number;
  readonly links: readonly string[];
}

/** Send what the registry queued for the commons at `url`. */
export async function pushDuc(
  registry: Registry,
  url: string,
  options: { readonly fetchImpl?: typeof fetch } = {},
): Promise<DucPushReport> {
  const empty: DucPushReport = {
    queued: 0,
    accepted: 0,
    refused: [],
    modules: 0,
    notOffered: 0,
    failedBatches: 0,
  };
  if (
    registry.listUnsubmittedDucImplementations === undefined ||
    registry.markDucImplementationSubmitted === undefined ||
    registry.listUnsubmittedDucModules === undefined ||
    registry.markDucModuleSubmitted === undefined
  )
    return empty;
  const queued = await registry.listUnsubmittedDucImplementations(PUSH_LIMIT, "queued");
  const queuedModules = await registry.listUnsubmittedDucModules(PUSH_LIMIT, "queued");
  if (queued.length === 0 && queuedModules.length === 0) return empty;

  // Each queued implementation as it is shared, with what it links to.
  const items = new Map<string, Item>();
  const bySpec = new Map<string, string[]>();
  let notOffered = 0;
  for (const q of queued) {
    const row = await registry.getDucImplementation(q.specHash, q.graphRoot);
    const contract = row !== null ? await registry.getDucContract(row.specHash) : null;
    if (row === null || contract === null) continue;
    // What `federation serve` would not offer is not sent: an atom of a shave its links do not
    // close (a fragment of a function body), whose function travels whole (DEC-SERVE-SHAREABLE-001).
    if (!isOffered(row, row.blockMerkleRoot !== undefined && row.blockMerkleRoot !== null)) {
      await registry.markDucImplementationSubmitted(q.specHash, q.graphRoot, null);
      notOffered++;
      continue;
    }
    const impl = sharedImplementationOf(
      row,
      JSON.parse(new TextDecoder().decode(contract)) as SpecYak,
    );
    // By contract and root: one graph can be stored twice under a contract with different links.
    const key = `${q.specHash}|${impl.root}`;
    items.set(key, {
      key,
      impl,
      bytes: JSON.stringify(serializeDucImplementation(impl)).length,
      links: row.links.map((l) => l.spec),
    });
    bySpec.set(q.specHash, [...(bySpec.get(q.specHash) ?? []), key]);
  }
  // The module records, keyed by the statements they hold.
  const modules: { root: string; record: ModuleRecord; keys: string[] }[] = [];
  for (const root of queuedModules) {
    const row = await registry.getDucModule(root);
    if (row === null) continue;
    const record = JSON.parse(row.record) as ModuleRecord;
    modules.push({
      root,
      record,
      keys: record.statements.map((s) => `${s.specHash}|${s.identity}`),
    });
  }

  // What is linked to first, each cycle of links together (Tarjan's strongly connected components,
  // which come out in that order).
  const order = linkOrder(items, bySpec);
  const batches: { items: Item[]; modules: typeof modules }[] = [];
  let current: Item[] = [];
  let size = 0;
  for (const component of order) {
    const bytes = component.reduce((n, i) => n + i.bytes, 0);
    if (current.length > 0 && size + bytes > BATCH_BYTES) {
      batches.push({ items: current, modules: [] });
      current = [];
      size = 0;
    }
    current.push(...component);
    size += bytes;
  }
  if (current.length > 0) batches.push({ items: current, modules: [] });
  const placed = new Set<string>();
  for (const b of batches) {
    // A module record names its statements by contract and identity.
    const keys = new Set(b.items.map((i) => `${i.impl.specHash}|${i.impl.identity}`));
    for (const m of modules)
      if (!placed.has(m.root) && m.keys.some((k) => keys.has(k))) {
        b.modules.push(m);
        placed.add(m.root);
      }
  }
  const alone = modules.filter((m) => !placed.has(m.root));
  if (alone.length > 0) batches.push({ items: [], modules: alone });

  const client = createDucClient(
    url,
    options.fetchImpl !== undefined ? { fetch: options.fetchImpl } : {},
  );
  let accepted = 0;
  let sentModules = 0;
  let failedBatches = 0;
  let error: string | undefined;
  const refused: DucPushReport["refused"][number][] = [];
  for (const b of batches) {
    let verdict: SubmissionVerdict;
    try {
      verdict = await client.submit(
        b.items.map((i) => i.impl),
        b.modules.map((m) => m.record),
      );
    } catch (err) {
      failedBatches++;
      error ??= err instanceof Error ? err.message : String(err);
      continue;
    }
    // A peer that answered without a verdict decided nothing: the batch stays queued.
    if (!Array.isArray((verdict as Partial<SubmissionVerdict> | null)?.implementations)) {
      failedBatches++;
      error ??= "the commons answered with no verdict";
      continue;
    }
    const now = Date.now();
    for (const [n, v] of verdict.implementations.entries()) {
      const item = b.items[n];
      if (item === undefined) continue;
      if (v.refused !== undefined) {
        await registry.markDucImplementationSubmitted(item.impl.specHash, item.impl.root, -1);
        refused.push({
          specHash: item.impl.specHash,
          root: item.impl.root,
          check: v.refused.check,
          reason: v.refused.reason,
        });
      } else {
        await registry.markDucImplementationSubmitted(item.impl.specHash, item.impl.root, now);
        accepted++;
      }
    }
    for (const m of b.modules) await registry.markDucModuleSubmitted(m.root, now);
    sentModules += b.modules.length;
  }
  return {
    queued: queued.length,
    accepted,
    refused,
    modules: sentModules,
    notOffered,
    failedBatches,
    ...(error !== undefined ? { error } : {}),
  };
}

/** The items in link order: each strongly connected component after the ones it links to. */
function linkOrder(
  items: ReadonlyMap<string, Item>,
  bySpec: ReadonlyMap<string, string[]>,
): Item[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const out: Item[][] = [];
  let next = 0;
  const edges = (key: string): string[] =>
    (items.get(key)?.links ?? []).flatMap((spec) => bySpec.get(spec) ?? []);
  // Iterative, so a long chain of links does not exhaust the call stack.
  for (const start of items.keys()) {
    if (index.has(start)) continue;
    const work: { key: string; edges: string[]; at: number }[] = [];
    const open = (key: string) => {
      index.set(key, next);
      low.set(key, next);
      next++;
      stack.push(key);
      onStack.add(key);
      work.push({ key, edges: edges(key), at: 0 });
    };
    open(start);
    while (work.length > 0) {
      const top = work[work.length - 1] as { key: string; edges: string[]; at: number };
      if (top.at < top.edges.length) {
        const to = top.edges[top.at++] as string;
        if (!index.has(to)) open(to);
        else if (onStack.has(to))
          low.set(top.key, Math.min(low.get(top.key) as number, index.get(to) as number));
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent !== undefined)
        low.set(parent.key, Math.min(low.get(parent.key) as number, low.get(top.key) as number));
      if (low.get(top.key) === index.get(top.key)) {
        const component: Item[] = [];
        for (;;) {
          const k = stack.pop() as string;
          onStack.delete(k);
          component.push(items.get(k) as Item);
          if (k === top.key) break;
        }
        out.push(component);
      }
    }
  }
  return out;
}
