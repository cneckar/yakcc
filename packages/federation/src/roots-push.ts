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
import type { Registry, RootNameRow } from "@yakcc/registry";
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
  readonly error?: string;
}

/** Send the root catalogs the registry queued for the commons at `url`. */
export async function pushRoots(
  registry: Registry,
  url: string,
  options: { readonly fetchImpl?: typeof fetch } = {},
): Promise<RootsPushReport> {
  const doFetch = options.fetchImpl ?? fetch;
  const endpoint = `${url.replace(/\/+$/, "")}/v1/roots/submit`;
  const queued = (await registry.listUnsubmittedRootCatalogs?.()) ?? [];
  let sent = 0;
  let added = 0;
  let kept = 0;
  let unlinked = 0;
  let failed = 0;
  let error: string | undefined;
  for (const pkg of queued) {
    try {
      for (const part of parts(await registry.listRootNames(pkg))) {
        const res = await doFetch(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ pkg, roots: part }),
        });
        const text = await res.text();
        if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 200)}`);
        const answer = JSON.parse(text) as { added?: unknown; kept?: unknown; unlinked?: unknown };
        if (![answer.added, answer.kept, answer.unlinked].every(Number.isSafeInteger))
          throw new Error("the commons answered with no counts");
        added += answer.added as number;
        kept += answer.kept as number;
        unlinked += answer.unlinked as number;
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
    ...(error !== undefined ? { error } : {}),
  };
}

/** A catalog's entries, as `GET /v1/roots` serves them, cut into parts below the request limit. */
function parts(rows: readonly RootNameRow[]): unknown[][] {
  const out: unknown[][] = [];
  let part: unknown[] = [];
  let bytes = 0;
  for (const r of rows) {
    const entry = { ...rootCatalogEntry(r), record: r.record };
    const size = Buffer.byteLength(JSON.stringify(entry)) + 1;
    if (part.length > 0 && bytes + size > PART_BYTES) {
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
