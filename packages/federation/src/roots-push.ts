// SPDX-License-Identifier: Apache-2.0
/**
 * Feeding the commons the root catalogs (DEC-COMMONS-FEED-CATALOGS-001): each package's catalog a
 * registry queued, sent to `POST /v1/roots/submit` in parts below the commons' request limit, the
 * reverse of `mirrorRoots`.
 *
 * @decision DEC-COMMONS-FEED-CATALOGS-001
 * @title A global project sends its root catalogs to the commons; the commons adds, never replaces
 * @status accepted
 * @rationale
 *   The catalog names a package's definitions and says which atom covers each (#1657). The commons
 *   was given catalogs once, by its seed; with blocks and graphs fed (DEC-COMMONS-FEED-GRAPHS-001),
 *   the catalogs have to be fed too, or what is found by name goes stale. A shave queues a
 *   package's catalog when it replaces it in a global project; `pushRoots` sends it after the
 *   graphs, so the graph roots it names are already held.
 *
 *   The commons takes no one's word over another's: anyone may submit, so a submission adds the
 *   entries the commons lacks, by (package, `file#name`), and keeps those it holds. A catalog sent
 *   in parts arrives whole, and no one can rename or repoint another's definitions. An entry whose
 *   graph root the commons does not hold is stored with none, as a definition no atom covers. The
 *   cost: a definition renamed or removed upstream stays listed under its old entry; correcting a
 *   held entry needs a decision on who may, which this does not make.
 */
import type { BehaviorFragment, Registry } from "@yakcc/registry";
import { rootCatalogEntry } from "@yakcc/registry";

/** Below the commons' 5 MiB request limit. */
const PART_BYTES = 4 * 1024 * 1024;

export interface RootsPushReport {
  /** Packages whose catalog was queued. */
  readonly packages: number;
  /** Packages the commons answered for every part. */
  readonly sent: number;
  readonly added: number;
  readonly kept: number;
  /** Entries stored with no graph root: the commons does not hold the implementation. */
  readonly unlinked: number;
  /** Packages left queued: a part was not answered. */
  readonly failed: number;
  /**
   * Packages whose behavior fragment (stored module files, #1885) was sent after the catalog; a
   * commons that does not take them (404, 405) is not a failure: the catalog still counts.
   */
  readonly behavior: number;
  /**
   * Catalog entries and module files not sent because each alone is larger than the commons takes
   * in one request (413): left out, said once, and not offered again (#2306).
   */
  readonly tooLarge?: number;
  readonly error?: string;
}

/**
 * A part the commons refused as too large (413), or that its proxy gave up waiting for (504, 524),
 * is cut in two and each half sent, down to one entry or file (#2306: a night's catalogs answered
 * 413 and 524 and stayed queued, offered again every night).
 */
const SPLIT_STATUSES = [413, 504, 524];

/**
 * Send `part`; on a status a smaller part may pass, send `split`'s smaller parts instead. What is
 * still too large alone is counted, not sent; any other refusal throws, leaving the package queued.
 */
async function postSplitting<P>(
  part: P,
  split: (p: P, bytes: number) => P[],
  post: (p: P) => Promise<Response>,
  answered: (text: string) => void,
): Promise<number> {
  const res = await post(part);
  const text = await res.text();
  if (res.ok) {
    answered(text);
    return 0;
  }
  if (SPLIT_STATUSES.includes(res.status)) {
    const smaller = split(part, Math.floor(Buffer.byteLength(JSON.stringify(part)) / 2));
    if (smaller.length > 1) {
      let tooLarge = 0;
      for (const p of smaller) tooLarge += await postSplitting(p, split, post, answered);
      return tooLarge;
    }
    if (res.status === 413) return 1;
  }
  throw new Error(`${res.status} ${text.slice(0, 200)}`);
}

/**
 * The client gives up on a submission not answered in this long, as duc-push does. Without it, one
 * send the commons never answered held a shave's close for 25 minutes (12-23 23:17, B18's registry
 * build): the catalog stays queued for `yakcc commons flush` instead.
 */
export const ROOTS_SUBMIT_TIMEOUT_MS = 150_000;

/** Send the root catalogs the registry queued for the commons at `url`. */
export async function pushRoots(
  registry: Registry,
  url: string,
  options: { readonly fetchImpl?: typeof fetch; readonly timeoutMs?: number } = {},
): Promise<RootsPushReport> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? ROOTS_SUBMIT_TIMEOUT_MS;
  const doFetch = (to: string, init: RequestInit): Promise<Response> =>
    fetchImpl(to, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const endpoint = `${url.replace(/\/+$/, "")}/v1/roots/submit`;
  const queued = (await registry.listUnsubmittedRootCatalogs?.()) ?? [];
  let sent = 0;
  let added = 0;
  let kept = 0;
  let unlinked = 0;
  let failed = 0;
  let behavior = 0;
  let tooLarge = 0;
  let error: string | undefined;
  for (const pkg of queued) {
    try {
      const entries = (await registry.listRootNames(pkg)).map((r) => ({
        ...rootCatalogEntry(r),
        record: r.record,
      }));
      for (const part of parts(entries, PART_BYTES))
        tooLarge += await postSplitting(
          part,
          parts,
          (p) =>
            doFetch(endpoint, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ pkg, roots: p }),
            }),
          (text) => {
            const answer = JSON.parse(text) as {
              added?: unknown;
              kept?: unknown;
              unlinked?: unknown;
            };
            if (![answer.added, answer.kept, answer.unlinked].every(Number.isSafeInteger))
              throw new Error("the commons answered with no counts");
            added += answer.added as number;
            kept += answer.kept as number;
            unlinked += answer.unlinked as number;
          },
        );
      // Then its stored module files (#1885), so a reader can run its roots on examples.
      const fragment = (await registry.listBehavior?.(pkg))?.[0];
      if (fragment !== undefined) {
        const to = `${url.replace(/\/+$/, "")}/v1/behavior/submit`;
        let taken = true;
        // A part cut smaller: its entries and files as a fragment of their own, cut again.
        const resplit = (part: BehaviorPart, bytes: number) =>
          behaviorParts(
            {
              pkg,
              version: fragment.version,
              entries: JSON.stringify(part.entries),
              files: JSON.stringify(part.files),
            },
            Math.max(1, bytes),
          );
        const post = async (part: BehaviorPart): Promise<Response> => {
          const res = await doFetch(to, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ pkg, ...part }),
          });
          // A commons that does not take module files: not a failure (see above).
          if (res.status === 404 || res.status === 405) {
            taken = false;
            await res.text();
            return new Response("{}", { status: 200 });
          }
          return res;
        };
        try {
          for (const part of behaviorParts(fragment)) {
            if (!taken) break;
            tooLarge += await postSplitting(part, resplit, post, () => {});
          }
        } catch (e) {
          throw new Error(`behavior: ${e instanceof Error ? e.message : String(e)}`);
        }
        if (taken) behavior++;
      }
      await registry.markRootCatalogSubmitted?.(pkg, Date.now());
      sent++;
    } catch (e) {
      failed++;
      error ??= e instanceof Error ? e.message : String(e);
    }
  }
  return {
    packages: queued.length,
    sent,
    added,
    kept,
    unlinked,
    failed,
    behavior,
    ...(tooLarge > 0 ? { tooLarge } : {}),
    ...(error !== undefined ? { error } : {}),
  };
}

/** A catalog's entries, as `GET /v1/roots` serves them, cut into parts of at most `limit` bytes. */
function parts(entries: readonly unknown[], limit: number): unknown[][] {
  const out: unknown[][] = [];
  let part: unknown[] = [];
  let bytes = 0;
  for (const entry of entries) {
    const size = Buffer.byteLength(JSON.stringify(entry)) + 1;
    if (part.length > 0 && bytes + size > limit) {
      out.push(part);
      part = [];
      bytes = 0;
    }
    part.push(entry);
    bytes += size;
  }
  if (part.length > 0) out.push(part);
  return out;
}

/**
 * A behavior fragment's entries and files, cut into parts below the request limit: the commons
 * adds each part to what it holds (#1885), so the parts arrive as one fragment.
 */
type BehaviorPart = { entries: unknown[]; files: Record<string, unknown> };

export function behaviorParts(fragment: BehaviorFragment, partBytes = PART_BYTES): BehaviorPart[] {
  const out: { entries: unknown[]; files: Record<string, unknown> }[] = [];
  let part: { entries: unknown[]; files: Record<string, unknown> } = { entries: [], files: {} };
  let bytes = 0;
  const add = (size: number, put: () => void): void => {
    if (bytes > 0 && bytes + size > partBytes) {
      out.push(part);
      part = { entries: [], files: {} };
      bytes = 0;
    }
    put();
    bytes += size;
  };
  for (const e of JSON.parse(fragment.entries) as unknown[])
    add(Buffer.byteLength(JSON.stringify(e)) + 1, () => part.entries.push(e));
  for (const [path, f] of Object.entries(JSON.parse(fragment.files) as Record<string, unknown>))
    add(Buffer.byteLength(JSON.stringify(f)) + path.length + 4, () => {
      part.files[path] = f;
    });
  if (bytes > 0) out.push(part);
  return out;
}
