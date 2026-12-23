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
 *   are cut below the commons' request limit. A module record goes with every batch holding one of
 *   its statements, since the commons provides a statement's `require`, `exports` and `module`
 *   from the record checked with it (#2306); one whose statements were sent before goes alone.
 *
 *   A refusal for what the commons lacks, not for the graph (a contract it links to that the
 *   commons holds no implementation of, or its base set: `refusedForWhatTheStoreLacks`), is not
 *   recorded: the graph stays queued and is offered again by the next push, by when its dependency
 *   may have been accepted. What links to it is held back for the rest of this push. One refused at
 *   closure only for the names its module record provides (`require`, `exports`, `module`:
 *   `refusedForItsModuleNames`) is offered once more by the next push, since the record not being
 *   checked with it is the sender's to mend (#2306); refused again, it is refused for good.
 */
import type { SpecYak } from "@yakcc/contracts";
import { BASE_SETS, closureOf, unpackGraph } from "@yakcc/duc";
import type { DucImplementationRow, Registry } from "@yakcc/registry";
import { DucClientError, createDucClient, peerCatalog } from "./duc-client.js";
import { sharedImplementationOf } from "./duc-receive.js";
import {
  type ModuleRecord,
  type SharedImplementation,
  type SubmissionVerdict,
  moduleProvides,
  refusedForItsModuleNames,
  refusedForWhatTheStoreLacks,
} from "./duc-submission.js";
import { serializeDucImplementation } from "./duc-wire.js";
import { isOffered } from "./serve.js";

/** The commons' request limit is 5 MiB; a batch is cut below it. */
const BATCH_BYTES = 4 * 1024 * 1024;
/**
 * At most this many implementations in one submission. The hosted commons refuses more than 512
 * ("a submission carries at most 512 implementations"), and it runs the receiver's checks at about
 * 0.3 s an implementation (measured 2026-12-07: 32 in 9-15 s), so a batch of 512 outlasts the
 * 100 s its proxy waits (a 524) and the commons answers "busy" until it is done. 64 is about 20 s.
 */
export const BATCH_IMPLEMENTATIONS = 64;
/** A busy commons is asked again after these waits (ms); then the batch stays queued. */
const RETRY_WAITS = [15_000, 30_000, 60_000, 120_000];
/** This many batches in a row not answered stop the push: the commons is down. */
const FAILED_IN_A_ROW = 3;
/**
 * A batch the commons' proxy gave up waiting for (504, 524), or that the client stopped waiting for,
 * is not asked again whole: it is split in two, between components, and each half is sent, down to
 * one component. A component alone that still times out stays queued with what links to it.
 * (2026-12-08: the nightly's last 624 queued graphs came in 10 batches of which the first 3 each
 * timed out five times, about 28 minutes, and the push stopped with nothing sent.)
 *
 * A timeout also sets the size later batches are cut to, in implementations and in bytes: half the
 * batch that timed out, and lower again if a batch of that size times out too. Each timeout costs
 * the proxy's wait (about 100 s), so a size that timed out is not tried again in the push.
 * (2026-12-11: the nightly's flush sent 2,090 graphs in its hour, its batches of 64 timing out.
 * 2026-12-21, #2306: the first fed night's flushes reached their time budgets with 2,732 of 24,445
 * graphs sent and 345 batches left on a 504; splitting then stopped after 32 timeouts.) A cut splits
 * between components; a component larger than the size goes whole.
 */
const TIMEOUTS_IN_A_ROW = 16;
/**
 * A batch answered is timed. One that took longer than this cuts the next to what the commons would
 * check in this long at the rate it just took; one that took less lets the next grow, to twice its
 * size at most, never past a size that timed out. A commons that slows down is sent smaller batches
 * before its proxy gives up on one. The proxy waits about 100 s.
 */
const BATCH_TARGET_MS = 30_000;
/**
 * The cap a timeout set comes back (the steward, #2306 12-23 10:40): after this many batches in a
 * row each answered in under `FAST_MS`, it doubles, up to one below the size that last timed out
 * (or was too large). (2026-12-23: four timeouts early in the commons' packages' push held every
 * later batch to one graph, 150 graphs in 150 batches of 13.6 s, for the rest of its 40 minutes.)
 */
const FAST_IN_A_ROW = 8;
const FAST_MS = 10_000;
/** The client gives up on a submission not answered in this long, as on a proxy's timeout. */
const SUBMIT_TIMEOUT_MS = 150_000;
/** At most this many are sent in one command. */
const PUSH_LIMIT = 200_000;

export interface DucPushReport {
  readonly queued: number;
  readonly accepted: number;
  readonly refused: readonly { specHash: string; root: string; check: string; reason: string }[];
  /**
   * Refused for what the commons lacks (a contract linked to, the base set), not for the graph:
   * left queued, offered again by the next push.
   */
  readonly waiting: readonly { specHash: string; root: string; reason: string }[];
  readonly modules: number;
  /** Queued implementations not sent: what `federation serve` would not offer either. */
  readonly notOffered: number;
  /** Queued implementations the commons lists as held already: marked sent, not sent again. */
  readonly held: number;
  /** Batches the commons did not answer (a network or server error): left queued. */
  readonly failedBatches: number;
  /**
   * Submissions the commons' proxy (or the client) gave up waiting for, each sent again smaller or
   * left queued alone (#2306): the night's log says how much of a push went to waiting.
   */
  readonly timeouts?: number;
  /**
   * Batches not started because the push reached its time budget (`deadline`): left queued, and
   * not counted in `failedBatches`, so a budget is not reported as a commons not answering (#2306:
   * 2026-12-22's "290 batches not answered (504)" was six timeouts and an hour run out).
   */
  readonly notStarted?: number;
  /**
   * Batches the commons answered, and the milliseconds they took altogether: its rate. `graphs` is
   * the implementations in them, and `bySize` the same by how many each held (1, 2-4, 5-16, 17+):
   * the receiver's answer time by batch size (#2306, the steward 12-23 10:40).
   */
  readonly answered?: {
    readonly batches: number;
    readonly ms: number;
    readonly graphs?: number;
    readonly bySize?: Readonly<Record<string, { readonly batches: number; readonly ms: number }>>;
  };
  /** Milliseconds spent on submissions not answered: timeouts, and waits before asking again. */
  readonly waitedMs?: number;
  readonly error?: string;
}

interface Item {
  readonly key: string;
  readonly impl: SharedImplementation;
  readonly bytes: number;
  readonly links: readonly string[];
}

/**
 * A root's or a callee's own graph, which no module record lists as a statement (it is lifted from
 * its typed source, so it is not its statement's graph), names the module it is a top-level
 * definition of, read from the catalog's file for its graph root; a file function, which has no
 * catalog row, names the module whose statement has its graph. That record goes with it:
 * otherwise the commons checks its `exports`, `module`, `require` and imported names as holes
 * (#2306). Each named record is added to `modules` with the definition's key, so it travels in the
 * same batch, and a record sent before goes again only with it.
 */
async function nameDefinitionModules(
  registry: Registry,
  items: Map<string, Item>,
  modules: { root: string; record: ModuleRecord; keys: string[]; sent?: true }[],
): Promise<void> {
  if (items.size === 0) return;
  const records = new Map<string, { root: string; record: ModuleRecord }>();
  const statements = new Set<string>();
  // A statement's graph, by identity, to its module: a file function (DEC-SHAVE-FILE-FUNCTIONS-001)
  // is its statement's graph under another contract, and has no catalog row.
  const moduleOfIdentity = new Map<string, string>();
  for (const row of await registry.listDucModules()) {
    const record = JSON.parse(row.record) as ModuleRecord;
    for (const st of record.statements) statements.add(`${st.specHash}|${st.identity}`);
    // A raised unit's record is not a JavaScript module (DEC-DUC-C-UNIT-RECORD-001).
    if (record.kind === "c-unit") continue;
    records.set(record.id, { root: row.moduleRoot, record });
    for (const st of record.statements)
      if (!moduleOfIdentity.has(st.identity)) moduleOfIdentity.set(st.identity, record.id);
  }
  const filesOf = new Map<string, string[]>();
  for (const n of await registry.listRootNames())
    if (n.graphRoot !== null)
      filesOf.set(n.graphRoot, [...(filesOf.get(n.graphRoot) ?? []), `${n.pkg}/${n.file}`]);
  const byRoot = new Map(modules.map((m) => [m.root, m]));
  for (const [key, item] of items) {
    const own = `${item.impl.specHash}|${item.impl.identity}`;
    if (statements.has(own)) continue;
    const id =
      (filesOf.get(item.impl.root) ?? []).find((f) => records.has(f)) ??
      moduleOfIdentity.get(item.impl.identity) ??
      (item.impl.module !== undefined && records.has(item.impl.module)
        ? item.impl.module
        : undefined);
    if (id === undefined) continue;
    const { root, record } = records.get(id) as { root: string; record: ModuleRecord };
    items.set(key, { ...item, impl: { ...item.impl, module: id } });
    let m = byRoot.get(root);
    if (m === undefined) {
      m = { root, record, keys: [], sent: true };
      modules.push(m);
      byRoot.set(root, m);
    }
    m.keys.push(own);
  }
}

/**
 * A block of a shave that its links do not close (DEC-SERVE-SHAREABLE-001) is still not a fragment
 * when its graph is one of a module's statements, found by identity only, and every name it leaves
 * unlinked is one that module provides: it is that statement's graph under the block's contract,
 * as a file function is (#2306: diff's `diffWordsWithSpace`, `return exports.wordsWithSpaceDiff…`).
 * It is shared naming that module, so the receiver checks it in the module's context. A real
 * fragment (a loop body reading its function's locals) is no module's statement and stays back.
 */
function moduleClosedBlock(
  records: ReadonlyMap<string, ModuleRecord>,
  row: DucImplementationRow,
  spec: SpecYak,
): SharedImplementation | undefined {
  const record = records.get(row.graphIdentity);
  if (record === undefined) return undefined;
  const impl = sharedImplementationOf(row, spec);
  let unlinked: readonly string[];
  try {
    const graph = unpackGraph({
      formatVersion: row.formatVersion,
      structure: row.structure,
      links: row.links as unknown as Parameters<typeof unpackGraph>[0]["links"],
    });
    unlinked = closureOf(graph, { linked: new Set(row.links.map((l) => l.symbol)) }).unlinked;
    const base = BASE_SETS.find(
      (b) => b.target === impl.baseSet.target && b.version === impl.baseSet.version,
    );
    if (base === undefined) return undefined;
    const provided = moduleProvides(record, graph, base);
    if (!unlinked.every((n) => provided.has(n))) return undefined;
  } catch {
    return undefined;
  }
  return { ...impl, module: record.id };
}

/** The JavaScript module records by the identity of each of their statements' graphs. */
async function statementRecords(registry: Registry): Promise<Map<string, ModuleRecord>> {
  const byIdentity = new Map<string, ModuleRecord>();
  for (const row of await registry.listDucModules()) {
    const record = JSON.parse(row.record) as ModuleRecord;
    // A raised unit's record is not a JavaScript module (DEC-DUC-C-UNIT-RECORD-001).
    if (record.kind === "c-unit") continue;
    for (const st of record.statements)
      if (!byIdentity.has(st.identity)) byIdentity.set(st.identity, record);
  }
  return byIdentity;
}

/** Send what the registry queued for the commons at `url`. */
export async function pushDuc(
  registry: Registry,
  url: string,
  options: {
    readonly fetchImpl?: typeof fetch;
    /** At most this many implementations in one submission (default BATCH_IMPLEMENTATIONS). */
    readonly maxImplementations?: number;
    /** How to wait before asking a busy commons again (tests pass one that does not). */
    readonly wait?: (ms: number) => Promise<void>;
    /**
     * A time (epoch ms) after which no batch is started: what is left stays queued, for the next
     * push. A slow commons then costs a command this long at most (2026-12-09: the nightly's push at
     * close took 2 h 38 min of a job limited to 5 h).
     */
    readonly deadline?: number;
    /** The clock, for tests. */
    readonly now?: () => number;
  } = {},
): Promise<DucPushReport> {
  const empty: DucPushReport = {
    queued: 0,
    accepted: 0,
    refused: [],
    waiting: [],
    modules: 0,
    notOffered: 0,
    held: 0,
    failedBatches: 0,
  };
  if (
    registry.listUnsubmittedDucImplementations === undefined ||
    registry.markDucImplementationSubmitted === undefined ||
    registry.listUnsubmittedDucModules === undefined ||
    registry.markDucModuleSubmitted === undefined
  )
    return empty;
  // A graph refused at closure only for its module's own names is offered once more (#2306): back
  // in the queue, and refused for good if the commons refuses it again.
  const retrying = new Set<string>();
  for (const r of await registry.listUnsubmittedDucImplementations(PUSH_LIMIT, "retry")) {
    await registry.markDucImplementationSubmitted(r.specHash, r.graphRoot, 0);
    retrying.add(`${r.specHash}|${r.graphRoot}`);
  }
  const queued = await registry.listUnsubmittedDucImplementations(PUSH_LIMIT, "queued");
  const queuedModules = await registry.listUnsubmittedDucModules(PUSH_LIMIT, "queued");
  if (queued.length === 0 && queuedModules.length === 0) return empty;

  // Each queued implementation as it is shared, with what it links to.
  const items = new Map<string, Item>();
  const bySpec = new Map<string, string[]>();
  let notOffered = 0;
  // Blocks its links do not close, held back as fragments until the module records are read.
  const heldBack: { row: DucImplementationRow; spec: SpecYak }[] = [];
  // What the commons holds already, when it lists its implementations (#1862): a nightly shave
  // stores every graph anew, and each one sent costs the commons its checks (about 0.2 s).
  const clientOptions = options.fetchImpl !== undefined ? { fetch: options.fetchImpl } : {};
  const listing =
    queued.length > 0
      ? await peerCatalog(createDucClient(url, clientOptions)).catch(() => undefined)
      : undefined;
  const commonsHolds = new Set((listing ?? []).map((i) => `${i.specHash}|${i.root}`));
  let held = 0;
  for (const q of queued) {
    if (commonsHolds.has(`${q.specHash}|${q.graphRoot}`)) {
      await registry.markDucImplementationSubmitted(q.specHash, q.graphRoot, Date.now());
      held++;
      continue;
    }
    const row = await registry.getDucImplementation(q.specHash, q.graphRoot);
    const contract = row !== null ? await registry.getDucContract(row.specHash) : null;
    if (row === null || contract === null) continue;
    // What `federation serve` would not offer is not sent: an atom of a shave its links do not
    // close (a fragment of a function body), whose function travels whole (DEC-SERVE-SHAREABLE-001).
    const spec = JSON.parse(new TextDecoder().decode(contract)) as SpecYak;
    if (!isOffered(row, row.blockMerkleRoot !== undefined && row.blockMerkleRoot !== null)) {
      heldBack.push({ row, spec });
      continue;
    }
    const impl = sharedImplementationOf(row, spec);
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
  // A held-back block that is one of its module's statements under another contract, and reads
  // only names that module provides, is not a fragment: it goes, naming the module (#2306). It goes
  // only while every contract it links to is one this push sends or the commons can have: a block
  // linking to a real fragment would wait at the commons for a contract that never comes.
  const records = heldBack.length > 0 ? await statementRecords(registry) : new Map();
  let closed: { row: DucImplementationRow; impl: SharedImplementation }[] = [];
  for (const { row, spec } of heldBack) {
    const impl = moduleClosedBlock(records, row, spec);
    if (impl === undefined) {
      await registry.markDucImplementationSubmitted(row.specHash, row.graphRoot, null);
      notOffered++;
    } else closed.push({ row, impl });
  }
  if (closed.length > 0) {
    const never = new Set(
      (await registry.listUnsubmittedDucImplementations(PUSH_LIMIT, "never-offered")).map(
        (r) => `${r.specHash}|${r.graphRoot}`,
      ),
    );
    const heldSpecs = new Set([...commonsHolds].map((k) => k.slice(0, k.indexOf("|"))));
    const offeredSpecs = (): Set<string> =>
      new Set([...bySpec.keys(), ...closed.map((c) => c.row.specHash)]);
    const available = async (specHash: string, offered: Set<string>): Promise<boolean> =>
      offered.has(specHash) ||
      heldSpecs.has(specHash) ||
      (await registry.listDucImplementations(specHash)).some(
        (root) => !never.has(`${specHash}|${root}`),
      );
    for (let changed = true; changed; ) {
      changed = false;
      const offered = offeredSpecs();
      const keep: typeof closed = [];
      for (const c of closed) {
        let ok = true;
        for (const l of c.row.links)
          if (!(await available(l.spec, offered))) {
            ok = false;
            break;
          }
        if (ok) keep.push(c);
        else {
          await registry.markDucImplementationSubmitted(c.row.specHash, c.row.graphRoot, null);
          never.add(`${c.row.specHash}|${c.row.graphRoot}`);
          notOffered++;
          changed = true;
        }
      }
      closed = keep;
    }
  }
  for (const { row, impl } of closed) {
    const key = `${row.specHash}|${impl.root}`;
    items.set(key, {
      key,
      impl,
      bytes: JSON.stringify(serializeDucImplementation(impl)).length,
      links: row.links.map((l) => l.spec),
    });
    bySpec.set(row.specHash, [...(bySpec.get(row.specHash) ?? []), key]);
  }
  // The module records, keyed by the statements they hold. `sent`: a record the commons was sent
  // before, which goes again only with a definition that names it.
  const modules: { root: string; record: ModuleRecord; keys: string[]; sent?: true }[] = [];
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
  await nameDefinitionModules(registry, items, modules);

  // What is linked to first, each cycle of links together (Tarjan's strongly connected components,
  // which come out in that order); among those free to go, the smallest first (#2306, the steward
  // 12-23 10:40), so a large graph that times out costs only itself, at the end.
  const order = smallestFirst(linkOrder(items, bySpec), bySpec);
  // Each batch keeps its components apart, so one the commons cannot take in time can be split.
  type Batch = { parts: Item[][]; modules: typeof modules };
  const batches: Batch[] = [];
  let current: Item[][] = [];
  let count = 0;
  let size = 0;
  for (const component of order) {
    const bytes = component.reduce((n, i) => n + i.bytes, 0);
    const most = options.maxImplementations ?? BATCH_IMPLEMENTATIONS;
    if (count > 0 && (size + bytes > BATCH_BYTES || count + component.length > most)) {
      batches.push({ parts: current, modules: [] });
      current = [];
      count = 0;
      size = 0;
    }
    current.push(component);
    count += component.length;
    size += bytes;
  }
  if (current.length > 0) batches.push({ parts: current, modules: [] });
  // A module record names its statements by contract and identity.
  const keysOf = (parts: readonly Item[][]) =>
    new Set(parts.flat().map((i) => `${i.impl.specHash}|${i.impl.identity}`));
  const placed = new Set<string>();
  for (const b of batches) {
    const keys = keysOf(b.parts);
    for (const m of modules)
      if (m.keys.some((k) => keys.has(k))) {
        b.modules.push(m);
        placed.add(m.root);
      }
  }
  const alone = modules.filter((m) => !placed.has(m.root) && m.sent === undefined);
  if (alone.length > 0) batches.push({ parts: [], modules: alone });

  const client = createDucClient(url, { ...clientOptions, submitTimeoutMs: SUBMIT_TIMEOUT_MS });
  let accepted = 0;
  const sentModules = new Set<string>();
  let failedBatches = 0;
  let error: string | undefined;
  const refused: DucPushReport["refused"][number][] = [];
  const waiting: DucPushReport["waiting"][number][] = [];
  const wait = options.wait ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  // Contracts whose implementations were not sent in this push: what links to them is not sent
  // either, since without them it would be refused for good. It stays queued.
  const unsent = new Set<string>();
  let failedInARow = 0;
  let timeoutsInARow = 0;
  let timeouts = 0;
  let notStarted = 0;
  let answeredBatches = 0;
  let answeredMs = 0;
  let answeredGraphs = 0;
  const bySize: Record<string, { batches: number; ms: number }> = {};
  // Fast answers in a row, and the size of the batch that last timed out (see FAST_IN_A_ROW).
  let fastInARow = 0;
  let lastTimedOut = { items: Number.POSITIVE_INFINITY, bytes: Number.POSITIVE_INFINITY };
  let waitedMs = 0;
  const pending = [...batches];
  const clock = options.now ?? Date.now;
  // Implementations and bytes per batch since a timeout (see above); none until one times out.
  let cap = Number.POSITIVE_INFINITY;
  let byteCap = Number.POSITIVE_INFINITY;
  // Bytes the next batch is cut to, from how long the last answered one took (see above).
  let byteAim = Number.POSITIVE_INFINITY;
  const bytesOf = (items: readonly Item[]) => items.reduce((n, i) => n + i.bytes, 0);
  // A batch split in two at component `k`, each part with the module records of its statements: a
  // record with statements in both goes with both, as the commons provides a statement's
  // `require`, `exports` and `module` only from the record checked with it (#2306); one with
  // statements in neither goes with the first.
  const splitAt = (parts: Item[][], mods: Batch["modules"], k: number): Batch[] => {
    const first = parts.slice(0, k);
    const second = parts.slice(k);
    const firstKeys = keysOf(first);
    const secondKeys = keysOf(second);
    const inSecond = (m: Batch["modules"][number]) => m.keys.some((key) => secondKeys.has(key));
    const withFirst = mods.filter((m) => m.keys.some((key) => firstKeys.has(key)) || !inSecond(m));
    return [
      { parts: first, modules: withFirst },
      { parts: second, modules: mods.filter(inSecond) },
    ];
  };
  // Two halves of a batch, between components.
  const halves = (parts: Item[][], mods: Batch["modules"]): Batch[] =>
    splitAt(parts, mods, Math.ceil(parts.length / 2));
  // The first components up to a size (at least one), and the rest, each with its module records.
  const cut = (
    parts: Item[][],
    mods: Batch["modules"],
    most: number,
    mostBytes: number,
  ): Batch[] => {
    let n = 0;
    let k = 0;
    let size = 0;
    for (; k < parts.length; k++) {
      const c = parts[k] as Item[];
      const b = bytesOf(c);
      if (k > 0 && (n + c.length > most || size + b > mostBytes)) break;
      n += c.length;
      size += b;
    }
    if (k >= parts.length) return halves(parts, mods);
    return splitAt(parts, mods, k);
  };
  for (let whole = pending.shift(); whole !== undefined; whole = pending.shift()) {
    if (options.deadline !== undefined && clock() >= options.deadline) {
      notStarted = pending.length + 1;
      break;
    }
    // A component that links to a contract not sent is not sent either, all of it together.
    const parts = whole.parts.filter((c) => !c.some((i) => i.links.some((l) => unsent.has(l))));
    for (const c of whole.parts)
      if (!parts.includes(c)) for (const i of c) unsent.add(i.impl.specHash);
    const items = parts.flat();
    if (items.length === 0 && whole.modules.length === 0) continue;
    const bytes = bytesOf(items);
    if ((items.length > cap || bytes > Math.min(byteCap, byteAim)) && parts.length > 1) {
      // Cut to the size, not in half, so a cap that came back is sent at (#2306, 12-23).
      pending.unshift(...cut(parts, whole.modules, cap, Math.min(byteCap, byteAim)));
      continue;
    }
    const b = { items, modules: whole.modules };
    let verdict: SubmissionVerdict | undefined;
    let timedOut = false;
    let tooLarge = false;
    let started = clock();
    const first = started;
    for (let attempt = 0; verdict === undefined; attempt++) {
      started = clock();
      try {
        verdict = await client.submit(
          b.items.map((i) => i.impl),
          b.modules.map((m) => m.record),
        );
      } catch (err) {
        timedOut = timedOutWaiting(err);
        tooLarge = err instanceof DucClientError && err.status === 413;
        // The same work sent again would time out again; it is split below instead.
        const retry = !timedOut && attempt < RETRY_WAITS.length && answerLater(err);
        if (!retry) {
          if (!tooLarge) error ??= err instanceof Error ? err.message.slice(0, 300) : String(err);
          break;
        }
        await wait(RETRY_WAITS[attempt] ?? 0);
      }
    }
    if (verdict === undefined) waitedMs += clock() - first;
    else waitedMs += started - first;
    // Larger than the commons (or a proxy in front of it) takes: split as on a timeout; one
    // component alone that is still too large is recorded refused for its size, and not offered
    // again (#2306: offered every night, and three in a row stopped the push as a commons not there).
    if (verdict === undefined && tooLarge) {
      fastInARow = 0;
      if (parts.length > 1) {
        lastTimedOut = { items: items.length, bytes };
        cap = Math.min(cap, Math.max(1, Math.floor(items.length / 2)));
        byteCap = Math.min(byteCap, Math.max(1, Math.floor(bytes / 2)));
        pending.unshift(...halves(parts, b.modules));
        continue;
      }
      for (const i of b.items) {
        await registry.markDucImplementationSubmitted(i.impl.specHash, i.impl.root, -1);
        unsent.add(i.impl.specHash);
        refused.push({
          specHash: i.impl.specHash,
          root: i.impl.root,
          check: "size",
          reason: `${i.bytes} bytes, more than the commons takes in one request (413)`,
        });
      }
      // Module records alone that are too large stay queued.
      if (b.items.length === 0) {
        failedBatches++;
        error ??= "module records larger than the commons takes in one request (413)";
      }
      continue;
    }
    if (verdict === undefined && timedOut) {
      timeouts++;
      // A commons whose proxy gives up on everything, however small, is not taking anything.
      if (++timeoutsInARow >= TIMEOUTS_IN_A_ROW) {
        failedBatches += pending.length + 1;
        break;
      }
      fastInARow = 0;
      if (parts.length > 1) {
        lastTimedOut = { items: items.length, bytes };
        cap = Math.min(cap, Math.max(1, Math.floor(items.length / 2)));
        byteCap = Math.min(byteCap, Math.max(1, Math.floor(bytes / 2)));
        pending.unshift(...halves(parts, b.modules));
        continue;
      }
      // One component alone the commons cannot check in time: it and what links to it stay
      // queued. The commons is there, so this does not count toward stopping the push.
      failedBatches++;
      for (const i of b.items) unsent.add(i.impl.specHash);
      continue;
    }
    // Not answered, or answered with no verdict: nothing was decided and the batch stays queued.
    // One batch the commons cannot take in time (#1892: a 409 KB function it checked for minutes)
    // does not hold back the rest; a commons that answers none of several in a row is not there.
    if (
      verdict === undefined ||
      !Array.isArray((verdict as Partial<SubmissionVerdict> | null)?.implementations)
    ) {
      if (verdict !== undefined) error ??= "the commons answered with no verdict";
      failedBatches++;
      for (const i of b.items) unsent.add(i.impl.specHash);
      if (++failedInARow >= FAILED_IN_A_ROW) {
        failedBatches += pending.length;
        break;
      }
      continue;
    }
    failedInARow = 0;
    timeoutsInARow = 0;
    const took = clock() - started;
    answeredBatches++;
    answeredMs += took;
    answeredGraphs += items.length;
    const bucket = sizeBucket(items.length);
    bySize[bucket] = {
      batches: (bySize[bucket]?.batches ?? 0) + 1,
      ms: (bySize[bucket]?.ms ?? 0) + took,
    };
    // The cap comes back after a run of fast answers, never to the size that last timed out.
    fastInARow = took < FAST_MS ? fastInARow + 1 : 0;
    if (
      fastInARow >= FAST_IN_A_ROW &&
      (cap !== Number.POSITIVE_INFINITY || byteCap !== Number.POSITIVE_INFINITY)
    ) {
      cap = Math.max(1, Math.min(cap * 2, lastTimedOut.items - 1));
      byteCap = Math.max(1, Math.min(byteCap * 2, lastTimedOut.bytes - 1));
      fastInARow = 0;
    }
    // Slower than the aim: the next is cut to what would have taken the aim. Faster: it may be up to
    // twice this one (a small batch's time is mostly the round trip, not the commons' checks).
    if (items.length > 0)
      byteAim =
        took > BATCH_TARGET_MS
          ? Math.max(1, Math.floor((bytes * BATCH_TARGET_MS) / took))
          : Math.max(byteAim, 2 * bytes);
    const now = Date.now();
    for (const [n, v] of verdict.implementations.entries()) {
      const item = b.items[n];
      if (item === undefined) continue;
      if (v.refused !== undefined && refusedForWhatTheStoreLacks(v.refused)) {
        unsent.add(item.impl.specHash);
        waiting.push({
          specHash: item.impl.specHash,
          root: item.impl.root,
          reason: v.refused.reason,
        });
      } else if (v.refused !== undefined) {
        const again =
          refusedForItsModuleNames(v.refused) &&
          !retrying.has(`${item.impl.specHash}|${item.impl.root}`);
        await registry.markDucImplementationSubmitted(
          item.impl.specHash,
          item.impl.root,
          again ? -2 : -1,
        );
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
    for (const m of b.modules) {
      // A record sent before, again with a definition, is not counted again.
      if (sentModules.has(m.root) || m.sent !== undefined) continue;
      await registry.markDucModuleSubmitted(m.root, now);
      sentModules.add(m.root);
    }
  }
  return {
    queued: queued.length,
    accepted,
    refused,
    waiting,
    modules: sentModules.size,
    notOffered,
    held,
    failedBatches,
    ...(timeouts > 0 ? { timeouts } : {}),
    ...(notStarted > 0 ? { notStarted } : {}),
    ...(answeredBatches > 0
      ? { answered: { batches: answeredBatches, ms: answeredMs, graphs: answeredGraphs, bySize } }
      : {}),
    ...(waitedMs > 0 ? { waitedMs } : {}),
    ...(error !== undefined ? { error } : {}),
  };
}

/** What ordering a component needs of an item: its key, its size, and the contracts it links to. */
export interface ComponentItem {
  readonly key: string;
  readonly bytes: number;
  readonly links: readonly string[];
}

/** The bucket of a batch of `n` implementations, for the answer time by batch size. */
export function sizeBucket(n: number): string {
  return n <= 1 ? "1" : n <= 4 ? "2-4" : n <= 16 ? "5-16" : "17+";
}

/**
 * Components in an order that still sends each after what it links to, taking among those free to
 * go the one with the fewest bytes (ties in link order). Kahn's algorithm over the components.
 */
export function smallestFirst<T extends ComponentItem>(
  order: readonly (readonly T[])[],
  bySpec: ReadonlyMap<string, readonly string[]>,
): T[][] {
  const componentOf = new Map<string, number>();
  order.forEach((c, n) => {
    for (const i of c) componentOf.set(i.key, n);
  });
  const bytes = order.map((c) => c.reduce((n, i) => n + i.bytes, 0));
  const needs = order.map(() => 0);
  const neededBy: number[][] = order.map(() => []);
  order.forEach((c, n) => {
    const on = new Set<number>();
    for (const i of c)
      for (const spec of i.links)
        for (const key of bySpec.get(spec) ?? []) {
          const m = componentOf.get(key);
          if (m !== undefined && m !== n) on.add(m);
        }
    needs[n] = on.size;
    for (const m of on) (neededBy[m] as number[]).push(n);
  });
  // A binary heap of the components free to go, by bytes, then by link order.
  const heap: number[] = [];
  const less = (a: number, b: number) =>
    (bytes[a] as number) < (bytes[b] as number) || (bytes[a] === bytes[b] && a < b);
  const swap = (i: number, j: number) => {
    const t = heap[i] as number;
    heap[i] = heap[j] as number;
    heap[j] = t;
  };
  const push = (n: number) => {
    heap.push(n);
    for (let i = heap.length - 1; i > 0; ) {
      const up = (i - 1) >> 1;
      if (!less(heap[i] as number, heap[up] as number)) break;
      swap(i, up);
      i = up;
    }
  };
  const pop = (): number => {
    const top = heap[0] as number;
    const last = heap.pop() as number;
    if (heap.length > 0) {
      heap[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && less(heap[l] as number, heap[m] as number)) m = l;
        if (r < heap.length && less(heap[r] as number, heap[m] as number)) m = r;
        if (m === i) break;
        swap(i, m);
        i = m;
      }
    }
    return top;
  };
  needs.forEach((k, n) => {
    if (k === 0) push(n);
  });
  const out: T[][] = [];
  while (heap.length > 0) {
    const n = pop();
    out.push([...(order[n] as readonly T[])]);
    for (const m of neededBy[n] as number[]) {
      needs[m] = (needs[m] as number) - 1;
      if (needs[m] === 0) push(m);
    }
  }
  return out;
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

/** The commons' proxy gave up waiting for its answer: the batch was more work than it allows. */
function timedOutWaiting(err: unknown): boolean {
  return err instanceof DucClientError && [504, 524].includes(err.status);
}

/**
 * Whether the commons may take the batch if asked again: it answered that it was busy, or its proxy
 * timed out waiting for it. One that cannot be reached at all is not asked again in this push.
 */
function answerLater(err: unknown): boolean {
  return (
    err instanceof DucClientError &&
    [408, 429, 500, 502, 503, 504, 520, 522, 524].includes(err.status)
  );
}
