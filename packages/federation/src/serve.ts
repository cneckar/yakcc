// SPDX-License-Identifier: Apache-2.0
// @decision DEC-SERVE-E-020: serveRegistry — read-only HTTP mirror server (Slice E).
// Status: decided (WI-020 Dispatch E, FEDERATION_PROTOCOL.md §3)
// Title: serve.ts — F1 read-only registry HTTP server (five GET endpoints)
// Rationale:
//   serveRegistry exposes a local Registry over HTTP following FEDERATION_PROTOCOL.md §3.
//   It is strictly GET-only (all non-GET methods → 405). The five endpoints are:
//     GET /schema-version       → { schemaVersion: number }
//     GET /v1/specs             → { specHashes: SpecHash[] }
//     GET /v1/spec/<specHash>   → { specHash, blockMerkleRoots: BlockMerkleRoot[] } | 404
//     GET /v1/block/<root>      → WireBlockTriplet via serializeWireBlockTriplet | 404
//     GET /v1/blocks            → { blocks: BlockMerkleRoot[], nextCursor: BlockMerkleRoot | null }
//     GET /v1/roots[?pkg=<p>]   → { roots: [...] }: the root catalog of shaved packages (#1657)
//     GET /v1/roots/packages    → { packages: [...] }: the packages it catalogs, each read by ?pkg=
//     POST /v1/roots/submit     → { pkg, added, kept, unlinked }: catalog entries, additive
//     GET /v1/behavior?pkg=<p>  → { pkg, version, entries, files }: a package's stored module files
//                               and behavior fingerprints (#1885) | 404
//     POST /v1/behavior/submit  → { pkg, added, kept }: part or all of one, additive (#1885)
//     GET /v1/search?q=<text>[&limit=<n>] → { results: [...] }: atoms whose contracts' words match
//                               the text, best first, with their trust levels (#1658)
//   /v1/blocks shipped in WI-792 (DEC-792-MANIFEST-DEFERRED). Only /v1/manifest
//   remains deferred to Slice F-2.
//   No mutation endpoint exists — not even behind a flag (DEC-V1-WAVE-1-SCOPE-001).
//   port: 0 binds an OS-assigned port (useful for tests). close() shuts down cleanly.
//
// @decision DEC-SERVE-SPECS-ENUMERATION-020: enumerateSpecs via Registry interface (WI-026 closure).
// Status: superseded/closed (WI-026)
// Title: Spec enumeration via Registry.enumerateSpecs()
// Rationale:
//   WI-026 added Registry.enumerateSpecs() as a first-class method on the Registry interface.
//   The former optional callback (ServeOptions.enumerateSpecs) was a workaround because the
//   Registry interface had no enumerate-distinct-specs primitive. Post-WI-026, serveRegistry
//   calls registry.enumerateSpecs() directly. The callback field is removed from ServeOptions.
//   No dual-authority: the old callback path is gone (Sacred Practice #12).
//
// @decision DEC-NO-OWNERSHIP-011: No ownership fields anywhere.
// Status: decided (MASTER_PLAN.md DEC-NO-OWNERSHIP-011)
//
// @decision DEC-V1-WAVE-1-SCOPE-001: F1 read-only mirror only in v1 wave-1.
// Status: decided (MASTER_PLAN.md DEC-V1-WAVE-1-SCOPE-001)
//
// @decision DEC-792-MANIFEST-DEFERRED
// title: /v1/manifest stays deferred to Slice F-2; /v1/blocks shipped in WI-792
// status: accepted (WI-792)
// rationale: /v1/manifest requires computing rootsDigest (full table scan +
//   BLAKE3 over all roots) — separable surface with its own test requirements.
//   /v1/blocks is needed now by yakforge R2RegistryAdapter (cneckar/yakforge#28).
//   Split defers /v1/manifest without blocking /v1/blocks consumers.
//
// @decision DEC-792-LIMITS
// title: Default limit=256, max=1000, min=1; bad input → 400 bad_request
// status: accepted (WI-792)
// rationale: Default 256 is efficient for HTTP/2 multiplexed slots and friendly
//   for debug curl. Max 1000 matches FEDERATION_PROTOCOL.md §3 example as upper
//   sane bound. The server rejects outside [1,1000] with 400 — no silent clamp
//   at the HTTP layer (Registry layer clamps defensively for direct callers).

import * as http from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { BlockMerkleRoot, SpecHash, SpecYak } from "@yakcc/contracts";
import { closureOf, unpackGraph } from "@yakcc/duc";
import type {
  DucImplementationRow,
  PackageNoticeRow,
  Registry,
  RootNameRow,
} from "@yakcc/registry";
import { SCHEMA_VERSION, rootCatalogEntry } from "@yakcc/registry";
import {
  type DefinitionModules,
  definitionModule,
  moduleClosedBlock,
  readDefinitionModules,
} from "./definition-modules.js";
import { receiveDucSubmission, sharedImplementationOf } from "./duc-receive.js";
import { deserializeDucSubmission, serializeDucImplementation } from "./duc-wire.js";
import { deserializeWireBlockTriplet, serializeWireBlockTriplet } from "./wire.js";

// ---------------------------------------------------------------------------
// @decision DEC-COMMONS-SUBMIT-WRITE-ENDPOINT-001 (WI-794 slice 2)
// @title POST /v1/blocks/submit — anonymous unauthenticated write endpoint
// @status accepted (WI-794 slice 2)
// @rationale
//   DEC-COMMONS-NO-AUTH-001 mandates anonymous writes for the commons. This
//   route is the server-side half of the auto-submit flywheel: any client
//   that has captured a novel atom POSTs the JSON wire envelope here, and
//   the server inserts via storeBlock. storeBlock is idempotent on
//   BlockMerkleRoot, so re-submission is a no-op (returns 200 with
//   {accepted: true, novel: false}). All wire-format validation is delegated
//   to deserializeWireBlockTriplet, which throws structured TypeErrors on
//   malformed input — those surface as 400 bad_request to the caller.
//   This slice ships only the server route; the client-side fire-and-forget
//   push wiring at the storeBlock seam is slice 3 (WI-794).
// ---------------------------------------------------------------------------

/** Maximum bytes accepted in a POST /v1/blocks/submit request body. */
const SUBMIT_MAX_BODY_BYTES = 5 * 1024 * 1024; // 5 MiB — generous; typical envelope is < 64 KiB

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

/**
 * Options for serveRegistry.
 */
export interface ServeOptions {
  /**
   * TCP port to listen on. Default 0 (OS-assigned).
   * Pass 0 to let the OS pick an available port; use ServeHandle.url to find it.
   */
  readonly port?: number;
  /**
   * Bind host. Default "127.0.0.1".
   * Pass "0.0.0.0" to accept connections on all interfaces.
   */
  readonly host?: string;
}

// ---------------------------------------------------------------------------
// Response helpers
// ---------------------------------------------------------------------------

/**
 * Send a JSON response with the given status code and Content-Type.
 * All federation endpoints respond with application/json per FEDERATION_PROTOCOL.md §3.
 */
function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(payload, "utf-8"),
  });
  res.end(payload);
}

/**
 * Send a protocol §3 error envelope: { "error": "<code>" }.
 *
 * @param res    - The outgoing HTTP response.
 * @param status - HTTP status code (404, 405, etc.).
 * @param code   - Wire error code string.
 */
function sendError(res: ServerResponse, status: number, code: string): void {
  sendJson(res, status, { error: code });
}

// ---------------------------------------------------------------------------
// Pagination constants for GET /v1/blocks (DEC-792-LIMITS)
// ---------------------------------------------------------------------------

/**
 * Default number of blocks per catalog page when the `?limit=` query param
 * is absent. 256 is efficient for HTTP/2 multiplexed slots and friendly for
 * debug `curl`. (DEC-792-LIMITS)
 */
const DEFAULT_CATALOG_LIMIT = 256;

/**
 * Maximum accepted `?limit=` value. Requests with limit > MAX_CATALOG_LIMIT
 * return 400 `bad_request`. Matches the FEDERATION_PROTOCOL.md §3 example
 * as the upper sane bound. (DEC-792-LIMITS)
 */
const MAX_CATALOG_LIMIT = 1000;

// ---------------------------------------------------------------------------
// Route handlers
// ---------------------------------------------------------------------------

/**
 * GET /schema-version
 *
 * Returns { schemaVersion: SCHEMA_VERSION }.
 * Per DEC-TRANSPORT-SCHEMA-VERSION-020: mirrorRegistry calls this first to abort
 * if the remote schema version exceeds the local one.
 */
function handleSchemaVersion(_req: IncomingMessage, res: ServerResponse): void {
  sendJson(res, 200, { schemaVersion: SCHEMA_VERSION });
}

/**
 * GET /v1/specs
 *
 * Returns { specHashes: SpecHash[] } — all distinct spec hashes served.
 * Calls registry.enumerateSpecs() directly (DEC-SERVE-SPECS-ENUMERATION-020, WI-026 closure).
 *
 * DEC-TRANSPORT-LIST-METHODS-020 (see types.ts): listSpecs maps to this endpoint.
 */
async function handleListSpecs(
  _req: IncomingMessage,
  res: ServerResponse,
  local: Registry,
): Promise<void> {
  const specHashes = await local.enumerateSpecs();
  sendJson(res, 200, { specHashes });
}

/**
 * GET /v1/spec/<specHash>
 *
 * Returns { specHash, blockMerkleRoots: BlockMerkleRoot[] } for the given specHash,
 * or 404 with { error: "spec_not_found" } if no blocks exist for that spec.
 *
 * Per http-transport.ts: the receiver parses `envelope.blockMerkleRoots`.
 */
async function handleGetSpec(
  _req: IncomingMessage,
  res: ServerResponse,
  local: Registry,
  specHashParam: string,
): Promise<void> {
  const roots = await local.selectBlocks(specHashParam as SpecHash);
  if (roots.length === 0) {
    sendError(res, 404, "spec_not_found");
    return;
  }
  sendJson(res, 200, {
    specHash: specHashParam,
    blockMerkleRoots: roots,
  });
}

/**
 * GET /v1/block/<merkleRoot>
 *
 * Returns the WireBlockTriplet for the given merkle root (via serializeWireBlockTriplet),
 * or 404 with { error: "block_not_found" } if the block is not in the registry.
 *
 * Per DEC-V1-FEDERATION-WIRE-ARTIFACTS-002: serializeWireBlockTriplet encodes
 * all artifact bytes into the wire shape. The receiver validates via
 * deserializeWireBlockTriplet before trusting the row.
 */
async function handleGetBlock(
  _req: IncomingMessage,
  res: ServerResponse,
  local: Registry,
  merkleRootParam: string,
): Promise<void> {
  const row = await local.getBlock(merkleRootParam as BlockMerkleRoot);
  if (row === null) {
    sendError(res, 404, "block_not_found");
    return;
  }
  sendJson(res, 200, serializeWireBlockTriplet(row));
}

/**
 * GET /v1/block/<merkleRoot>/l2 (#1421): the L2 verdicts this registry keeps for a block, oldest
 * first, each with its record (`yakcc-l2-record/1`) and the record's BLAKE3. 404 when the block is
 * not here; `{ verdicts: [] }` when it was never verified (its contract states no condition).
 */
async function handleGetL2(res: ServerResponse, local: Registry, root: string): Promise<void> {
  if ((await local.getBlock(root as BlockMerkleRoot)) === null) {
    sendError(res, 404, "block_not_found");
    return;
  }
  sendJson(res, 200, { verdicts: (await local.getL2Verdicts?.(root as BlockMerkleRoot)) ?? [] });
}

/**
 * GET /v1/blocks?limit=<N>&after=<cursor>
 *
 * Returns one page of the block catalog as `{ blocks: BlockMerkleRoot[],
 * nextCursor: BlockMerkleRoot | null }` — the CatalogPage wire shape from
 * FEDERATION_PROTOCOL.md §3 and `@yakcc/federation`'s `types.ts:71`.
 *
 * Query parameters:
 *   - `limit`: integer in [1, 1000]. Absent → DEFAULT_CATALOG_LIMIT (256).
 *     Present-but-invalid (non-integer, ≤ 0, > MAX_CATALOG_LIMIT) → 400.
 *   - `after`: exclusive lower-bound cursor (block_merkle_root value from the
 *     previous page's nextCursor). Absent or empty-string → null (start from
 *     beginning). Present → passed to Registry.listCatalogPage unchanged.
 *
 * The `nextCursor` field is ALWAYS present in the response (never omitted),
 * either as a BlockMerkleRoot string or as JSON `null`. This is load-bearing
 * for `fetchCatalogPage` in `http-transport.ts:176` which parses it directly.
 *
 * @decision DEC-792-METHOD-NAME: calls local.listCatalogPage(after, limit).
 * @decision DEC-792-AFTER-SEMANTICS: `after=` is a strict-GT cursor; empty/absent → null.
 * @decision DEC-792-LIMITS: validates limit before calling Registry layer.
 * @decision DEC-792-RETURN-TYPE-INLINE: returns the CatalogPage structural shape
 *   without importing `CatalogPage` from this package (avoids serve.ts having
 *   an intra-package named-type dependency that could become a maintenance hazard).
 */
async function handleListCatalogPage(
  req: IncomingMessage,
  res: ServerResponse,
  local: Registry,
): Promise<void> {
  // Re-parse the full URL to access query params. The dispatcher already
  // stripped the query string from rawPath for path routing, so we must
  // re-derive it from req.url here. "http://x" is a throwaway base — only
  // the searchParams are used.
  const searchParams = new URL(req.url ?? "/", "http://x").searchParams;

  // Parse `limit` — DEC-792-LIMITS.
  let limit: number;
  const limitRaw = searchParams.get("limit");
  if (limitRaw === null) {
    limit = DEFAULT_CATALOG_LIMIT;
  } else {
    // Must be a whole-number decimal integer, no leading zeros after a minus.
    const limitNum = Number(limitRaw);
    if (!Number.isInteger(limitNum) || limitNum < 1 || limitNum > MAX_CATALOG_LIMIT) {
      sendError(res, 400, "bad_request");
      return;
    }
    limit = limitNum;
  }

  // Parse `after` — DEC-792-AFTER-SEMANTICS.
  // Absent → null (start from beginning). Present-but-empty → 400 bad_request.
  let after: BlockMerkleRoot | null;
  const afterRaw = searchParams.get("after");
  if (afterRaw === null) {
    after = null;
  } else if (afterRaw.length === 0) {
    sendError(res, 400, "bad_request");
    return;
  } else {
    after = afterRaw as BlockMerkleRoot;
  }

  const page = await local.listCatalogPage(after, limit);

  // Explicitly construct the response object so `nextCursor` is always present
  // as `null` (not `undefined`) — JSON.stringify omits undefined properties,
  // which would break fetchCatalogPage's direct property read in http-transport.ts:176.
  sendJson(res, 200, {
    blocks: page.blocks,
    nextCursor: page.nextCursor,
  });
}

// ---------------------------------------------------------------------------
// POST /v1/blocks/submit — anonymous commons-push write endpoint
// (DEC-COMMONS-SUBMIT-WRITE-ENDPOINT-001 / WI-794 slice 2)
// ---------------------------------------------------------------------------

/**
 * Read the request body as a UTF-8 string, bounded by SUBMIT_MAX_BODY_BYTES.
 * Resolves to the body string on success, or rejects with an Error whose
 * .message names the failure mode ("body_too_large" | "read_error").
 */
function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let tooLarge = false;
    req.on("data", (chunk: Buffer) => {
      if (tooLarge) return; // the rest is read and dropped, so the client can read the 413
      total += chunk.length;
      if (total > SUBMIT_MAX_BODY_BYTES) {
        // Destroying the request here would close the socket before the 413 is written: the client
        // would see a reset, not the response. Stop buffering and keep draining instead.
        tooLarge = true;
        chunks.length = 0;
        reject(new Error("body_too_large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf-8"));
    });
    req.on("error", (err) => {
      reject(new Error(`read_error: ${err.message}`));
    });
  });
}

/** The links a submitted atom carries, stored unverified (handleSubmitBlock). */
export async function storeSentLinks(
  local: Registry,
  newRoot: string,
  sent: unknown,
): Promise<number> {
  if (!Array.isArray(sent) || local.storeWrittenInsteadOf === undefined) return 0;
  let stored = 0;
  for (const l of sent.slice(0, 32) as Record<string, unknown>[]) {
    if (l === null || typeof l !== "object") continue;
    if (l.newRoot !== newRoot || typeof l.declinedRoot !== "string" || typeof l.reason !== "string")
      continue;
    const detail =
      l.detail !== null && typeof l.detail === "object"
        ? (l.detail as Record<string, unknown>)
        : {};
    try {
      await local.storeWrittenInsteadOf({
        newRoot,
        declinedRoot: l.declinedRoot.slice(0, 512),
        reason: l.reason.slice(0, 64),
        status: "unverified",
        ...(Array.isArray(l.example) ? { example: l.example } : {}),
        detail: { ...detail, sender: { status: l.status, observedBy: l.observedBy } },
        observedBy: "commons-receiver@1 (as sent)",
      });
      stored++;
    } catch {
      // A link that does not store is dropped; the atom stands.
    }
  }
  return stored;
}

/**
 * POST /v1/blocks/submit handler.
 *
 * Wire format: a WireBlockTriplet JSON body (the same shape returned by
 * GET /v1/block/<root>). On accept: storeBlock is called and 200 is returned.
 * Idempotency: storeBlock dedupes on BlockMerkleRoot, so re-submitting the
 * same atom is a server-side no-op — the response is still 200.
 *
 * Failure modes:
 *   - body > 5 MiB → 413 body_too_large
 *   - malformed JSON → 400 bad_request (with reason="malformed_json")
 *   - wire-format violation → 400 bad_request (with reason from deserializeWireBlockTriplet)
 *   - storeBlock unexpected throw → 500 internal_error
 */
async function handleSubmitBlock(
  req: IncomingMessage,
  res: ServerResponse,
  local: Registry,
): Promise<void> {
  let body: string;
  try {
    body = await readBody(req);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg === "body_too_large") {
      // The connection is closed once the response is sent: the oversized upload is not kept.
      res.setHeader("Connection", "close");
      sendError(res, 413, "body_too_large");
      return;
    }
    sendError(res, 400, "bad_request");
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    sendJson(res, 400, { error: "bad_request", reason: "malformed_json" });
    return;
  }

  let row: import("@yakcc/registry").BlockTripletRow;
  try {
    row = deserializeWireBlockTriplet(parsed);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    sendJson(res, 400, { error: "bad_request", reason });
    return;
  }

  try {
    await local.storeBlock(row);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    sendJson(res, 500, { error: "internal_error", reason });
    return;
  }

  // The written_instead_of links the atom came with (the steward, #1667 14:50 UTC 12-31): kept
  // as the sender's claim, `unverified` here whatever the sender's check said, until this receiver
  // runs both itself. Only links from this atom; a malformed one is dropped, never the atom.
  await storeSentLinks(
    local,
    row.blockMerkleRoot,
    (parsed as { writtenInsteadOf?: unknown }).writtenInsteadOf,
  );

  // 200 OK on accept (or no-op via BlockMerkleRoot dedupe). The wire response
  // is deliberately minimal — no per-atom metadata, no novelty flag — to
  // preserve the anonymous-by-construction property (DEC-COMMONS-NO-AUTH-001).
  sendJson(res, 200, { accepted: true });
}

// ---------------------------------------------------------------------------
// DUC implementations (#1291, DEC-DUC-WIRE-001, DEC-DUC-RECEIVE-001)
// ---------------------------------------------------------------------------

/**
 * POST /v1/duc/submit: a submission of DUC implementations and their module records. It is received
 * through the receiver's checks; what is not refused is stored with the trust level it reached. The
 * response is the verdict, so a submitter learns which check refused what and why.
 */
async function handleSubmitDuc(
  req: IncomingMessage,
  res: ServerResponse,
  local: Registry,
): Promise<void> {
  let body: string;
  try {
    body = await readBody(req);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg === "body_too_large") {
      res.setHeader("Connection", "close");
      sendError(res, 413, "body_too_large");
      return;
    }
    sendError(res, 400, "bad_request");
    return;
  }
  let submission: ReturnType<typeof deserializeDucSubmission>;
  try {
    submission = deserializeDucSubmission(JSON.parse(body));
  } catch (err) {
    const reason =
      err instanceof SyntaxError
        ? "malformed_json"
        : err instanceof Error
          ? err.message
          : String(err);
    sendJson(res, 400, { error: "bad_request", reason });
    return;
  }
  try {
    const verdict = await receiveDucSubmission(local, submission.batch, submission.modules);
    sendJson(res, 200, verdict);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    sendJson(res, 500, { error: "internal_error", reason });
  }
}

/**
 * Whether an implementation is offered for sharing (DEC-SERVE-SHAREABLE-001, #1652). One stored as
 * a block of a shave (an atom of a plan) is offered only when its graph is closed by its links: a
 * fragment that reads its enclosing function's names (#1297) or its module's (`require`,
 * `module`), or a module function no link reaches, is stored for discovery but no receiver can
 * close it, and the function or module it came from travels whole. One with no block (a root, a
 * module's atom with its record, a function stored whole) is always offered.
 */
export function isOffered(row: DucImplementationRow, hasBlock: boolean): boolean {
  if (!hasBlock) return true;
  try {
    const graph = unpackGraph({
      formatVersion: row.formatVersion,
      structure: row.structure,
      links: row.links as unknown as Parameters<typeof unpackGraph>[0]["links"],
    });
    return (
      closureOf(graph, { linked: new Set(row.links.map((l) => l.symbol)) }).unlinked.length === 0
    );
  } catch {
    // A graph this server cannot decode is offered: the receiver decides.
    return true;
  }
}

/**
 * The registry's module records as definitions name them (#2306), read at most once a minute: a
 * mirror's listing and fetches are hundreds of requests, and a stale read only names a module the
 * receiver then checks (a wrong claim is refused, never stored).
 */
const definitionModulesCache = new WeakMap<
  Registry,
  { readonly at: number; readonly read: Promise<DefinitionModules> }
>();
function definitionModulesOf(local: Registry): Promise<DefinitionModules> {
  const cached = definitionModulesCache.get(local);
  if (cached !== undefined && Date.now() - cached.at < 60_000) return cached.read;
  const read = readDefinitionModules(local);
  definitionModulesCache.set(local, { at: Date.now(), read });
  return read;
}

/**
 * Whether a stored implementation is offered on its own: closed by its links, or a block that is
 * its module's statement under another contract and reads only names that module provides (#2306).
 */
async function offeredAlone(
  local: Registry,
  row: DucImplementationRow,
): Promise<"closed" | "module" | false> {
  const hasBlock = row.blockMerkleRoot !== undefined && row.blockMerkleRoot !== null;
  if (isOffered(row, hasBlock)) return "closed";
  const contract = await local.getDucContract(row.specHash);
  if (contract === null) return false;
  const spec = JSON.parse(new TextDecoder().decode(contract)) as SpecYak;
  return moduleClosedBlock(await definitionModulesOf(local), row, spec) !== undefined
    ? "module"
    : false;
}

/** The roots of a contract's implementations that are offered (DEC-SERVE-SHAREABLE-001). */
async function offeredRoots(local: Registry, specHash: string): Promise<string[]> {
  // An atom of a shave that its links do not close is not offered: no receiver can close it, and
  // the function or module it came from travels whole (DEC-SERVE-SHAREABLE-001, #1652). A block
  // its module closes is offered when every contract it links to has an implementation offered on
  // its own here, as the push requires of what it sends (#2306).
  const graphRoots: string[] = [];
  for (const root of await local.listDucImplementations(specHash)) {
    const row = await local.getDucImplementation(specHash, root);
    if (row === null) continue;
    const alone = await offeredAlone(local, row);
    if (alone === "closed") graphRoots.push(root);
    else if (alone === "module" && (await linksOffered(local, row))) graphRoots.push(root);
  }
  return graphRoots;
}

async function linksOffered(local: Registry, row: DucImplementationRow): Promise<boolean> {
  for (const spec of new Set(row.links.map((l) => l.spec))) {
    let any = false;
    for (const root of await local.listDucImplementations(spec)) {
      const target = await local.getDucImplementation(spec, root);
      if (target !== null && (await offeredAlone(local, target)) !== false) {
        any = true;
        break;
      }
    }
    if (!any) return false;
  }
  return true;
}

/**
 * GET /v1/duc/impls?after=<spec:root>&limit=<N> (#1862): every offered implementation as
 * `{ specHash, root }`, ordered by contract then root, `limit` (1–1000, default 256) a page;
 * `nextCursor` is the last one's `spec:root`, null on the last page. What a mirror lists in a few
 * requests instead of one per contract.
 */
async function handleListDucImpls(
  req: IncomingMessage,
  res: ServerResponse,
  local: Registry,
): Promise<void> {
  const query = new URL(req.url ?? "/", "http://x").searchParams;
  const limitRaw = query.get("limit");
  const limit = limitRaw === null ? DEFAULT_CATALOG_LIMIT : Number(limitRaw);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_CATALOG_LIMIT) {
    sendError(res, 400, "bad_request");
    return;
  }
  const afterRaw = query.get("after") ?? "";
  const after = /^([0-9a-f]{64}):([0-9a-f]{64})$/.exec(afterRaw);
  if (afterRaw !== "" && after === null) {
    sendError(res, 400, "bad_request");
    return;
  }
  const specs = [...(await local.enumerateDucSpecs())].sort();
  const impls: { specHash: string; root: string }[] = [];
  let more = false;
  for (const specHash of specs) {
    if (after !== null && specHash < (after[1] as string)) continue;
    const roots = [...(await offeredRoots(local, specHash))].sort();
    for (const root of roots) {
      if (after !== null && specHash === after[1] && root <= (after[2] as string)) continue;
      if (impls.length === limit) {
        more = true;
        break;
      }
      impls.push({ specHash, root });
    }
    if (more) break;
  }
  const last = impls[impls.length - 1];
  sendJson(res, 200, {
    impls,
    nextCursor: more && last !== undefined ? `${last.specHash}:${last.root}` : null,
  });
}

/**
 * GET /v1/duc/<…>: the contracts with DUC implementations, a contract's roots, one implementation,
 * the module records' roots (`modules`), a module record.
 */
async function handleGetDuc(res: ServerResponse, local: Registry, path: string): Promise<boolean> {
  if (path === "/v1/duc/specs") {
    sendJson(res, 200, { specHashes: await local.enumerateDucSpecs() });
    return true;
  }
  const spec = /^\/v1\/duc\/spec\/([0-9a-f]{64})$/.exec(path);
  if (spec !== null) {
    const specHash = spec[1] as string;
    sendJson(res, 200, { specHash, graphRoots: await offeredRoots(local, specHash) });
    return true;
  }
  const impl = /^\/v1\/duc\/impl\/([0-9a-f]{64})\/([0-9a-f]{64})$/.exec(path);
  if (impl !== null) {
    const row = await local.getDucImplementation(impl[1] as string, impl[2] as string);
    const contract = row !== null ? await local.getDucContract(row.specHash) : null;
    if (row === null || contract === null) {
      sendError(res, 404, "implementation_not_found");
      return true;
    }
    const specYak = JSON.parse(new TextDecoder().decode(contract)) as SpecYak;
    const shared = sharedImplementationOf(row, specYak);
    // A definition that is no record's statement names the module whose names it reads, as the
    // push names it for the commons, so a mirror checks it in that module's context (#2306). A
    // claim a receiver stored is served as it was accepted.
    const module = shared.module ?? definitionModule(await definitionModulesOf(local), shared);
    // Its contract's declarations record, served with the contract (DEC-CONTRACT-DECLARATIONS-001).
    const declarations = (await local.getDucDeclarations(row.specHash)) ?? undefined;
    sendJson(
      res,
      200,
      serializeDucImplementation({
        ...shared,
        ...(module !== undefined ? { module } : {}),
        ...(declarations !== undefined ? { declarations } : {}),
      }),
    );
    return true;
  }
  if (path === "/v1/duc/modules") {
    sendJson(res, 200, {
      moduleRoots: (await local.listDucModules()).map((m) => m.moduleRoot).sort(),
    });
    return true;
  }
  const mod = /^\/v1\/duc\/module\/([0-9a-f]{64})$/.exec(path);
  if (mod !== null) {
    const row = await local.getDucModule(mod[1] as string);
    if (row === null) {
      sendError(res, 404, "module_not_found");
      return true;
    }
    sendJson(res, 200, JSON.parse(row.record));
    return true;
  }
  return false;
}

/**
 * GET /v1/roots[?pkg=<package>]: the root catalog (#1657, #1309, DEC-SHAVE-ROOT-NAMES-001): every
 * named definition of the shaved packages (or one package), exported and largest first, with its
 * rendered name, its closure (as `file#name` keys of the same package) and its source.
 */
const SEARCH_MAX = 50;

/**
 * GET /v1/search?q=<text>[&limit=<n>] (#1658, DEC-SERVE-SEARCH-001): the registry's lexical search
 * over its contracts' words (BM25, no embedding, so a client needs no model match with the server),
 * best first, with each atom's trust level. What `yakcc_resolve` asks the commons when the local
 * registry misses. Read-only; q is at most 2000 characters, limit at most 50.
 */
async function handleSearch(
  req: IncomingMessage,
  res: ServerResponse,
  local: Registry,
): Promise<void> {
  const query = new URLSearchParams((req.url ?? "").split("?")[1] ?? "");
  const q = (query.get("q") ?? "").trim();
  if (q === "" || q.length > 2000) {
    sendError(res, 400, "bad_request");
    return;
  }
  const n = Number(query.get("limit") ?? "10");
  const limit = Number.isInteger(n) && n >= 1 ? Math.min(n, SEARCH_MAX) : 10;
  if (local.findCandidatesLexical === undefined) {
    sendError(res, 501, "not_implemented");
    return;
  }
  const hits = await local.findCandidatesLexical(q, limit);
  // Each hit's latest L2 verdict (#1421), where its contract stated conditions.
  const l2 = await Promise.all(
    hits.map(async (h) =>
      (await local.getL2Verdicts?.(h.blockMerkleRoot as BlockMerkleRoot))?.at(-1),
    ),
  );
  sendJson(res, 200, {
    results: hits.map((h, i) => ({
      blockMerkleRoot: h.blockMerkleRoot,
      specHash: h.specHash,
      name: h.name,
      ...(h.behavior !== undefined ? { behavior: h.behavior } : {}),
      ...(h.trust !== undefined ? { trust: h.trust } : {}),
      ...(l2[i] !== undefined ? { l2: l2[i]?.verdict } : {}),
    })),
  });
}

async function handleGetRoots(
  req: IncomingMessage,
  res: ServerResponse,
  local: Registry,
): Promise<void> {
  const query = new URLSearchParams((req.url ?? "").split("?")[1] ?? "");
  const pkg = query.get("pkg") ?? undefined;
  const rows = await local.listRootNames(pkg);
  // Each root's trust level as this registry holds it (#1570), so a reader can rank by it.
  const trust =
    (await local.trustLevelsOf?.(
      rows.flatMap((r) => (r.graphRoot !== null ? [r.graphRoot] : [])),
    )) ?? new Map();
  // Each package's licence as recorded at its shave (#2130 ask 3, schema 34).
  const licences = new Map<string, string>();
  for (const s of (await local.listSources?.(pkg)) ?? [])
    if (s.licence && !licences.has(s.pkg)) licences.set(s.pkg, s.licence);
  // Each package's notice as recorded at its shave (#2960 row 6, schema 39): its licence file, the
  // copyright lines it states and its package.json author, once a package, so that a mirror credits
  // the package as this registry does. Only packages this registry holds a notice for are named.
  const notices: Record<string, PackageNoticeRow> = {};
  if (local.getNotice !== undefined)
    for (const p of new Set(rows.map((r) => r.pkg))) {
      const notice = await local.getNotice(p);
      if (notice !== null) notices[p] = notice;
    }
  sendJson(res, 200, {
    roots: rows.map((r) => ({
      ...rootCatalogEntry(r),
      // The name record whole, so a mirror stores the catalog as it is here (#1657).
      record: r.record,
      trust: r.graphRoot !== null ? (trust.get(r.graphRoot) ?? null) : null,
      ...(licences.has(r.pkg) ? { licence: licences.get(r.pkg) } : {}),
    })),
    notices,
  });
}

/**
 * POST /v1/roots/submit (DEC-COMMONS-FEED-CATALOGS-001): part or all of a package's root catalog,
 * `{ pkg, roots: [...] }` with each entry as `GET /v1/roots` serves it. Additive: an entry this
 * registry holds, by (package, `file#name`), is kept as it is, so nobody replaces another's
 * catalog, and a catalog sent in parts arrives whole. An entry's graph root is kept only when this
 * registry holds that implementation (the submitter sends its graphs first); otherwise the entry
 * is stored as a definition with no atom, as a shave stores one. Answers `{ pkg, added, kept,
 * unlinked }`.
 */
async function handleSubmitRoots(
  req: IncomingMessage,
  res: ServerResponse,
  local: Registry,
): Promise<void> {
  let body: string;
  try {
    body = await readBody(req);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg === "body_too_large") {
      res.setHeader("Connection", "close");
      sendError(res, 413, "body_too_large");
      return;
    }
    sendError(res, 400, "bad_request");
    return;
  }
  if (local.addRootNames === undefined) {
    sendError(res, 501, "not_implemented");
    return;
  }
  let pkg: string;
  let rows: RootNameRow[];
  try {
    ({ pkg, rows } = parseRootsSubmission(JSON.parse(body)));
  } catch (err) {
    const reason = err instanceof SyntaxError ? "malformed_json" : (err as Error).message;
    sendJson(res, 400, { error: "bad_request", reason });
    return;
  }
  const named = rows.flatMap((r) => (r.graphRoot !== null ? [r.graphRoot] : []));
  const held = (await local.trustLevelsOf?.(named)) ?? new Map<string, unknown>();
  let unlinked = 0;
  const stored = rows.map((r) => {
    if (r.graphRoot === null || held.has(r.graphRoot)) return r;
    unlinked++;
    return { ...r, graphRoot: null };
  });
  const { added, kept } = await local.addRootNames(pkg, stored);
  sendJson(res, 200, { pkg, added, kept, unlinked });
}

/**
 * GET /v1/behavior?pkg=<package> (#1885): the package's behavior fragment, as `yakcc shave` stored
 * it (#1658): its definitions' fingerprints (`entries`) and its module files (`files`, each its
 * CommonJS and where its requires resolve). A reader runs a root against its own examples from
 * these files: a root's closure holds definitions, not the module-level values they read (semver's
 * MAX_LENGTH), so it alone cannot run. 404 when the registry holds none for the package.
 */
async function handleGetBehavior(
  req: IncomingMessage,
  res: ServerResponse,
  local: Registry,
): Promise<void> {
  const pkg = new URLSearchParams((req.url ?? "").split("?")[1] ?? "").get("pkg") ?? "";
  if (pkg === "" || pkg.length > 512) {
    sendError(res, 400, "bad_request");
    return;
  }
  if (local.listBehavior === undefined) {
    sendError(res, 501, "not_implemented");
    return;
  }
  const f = (await local.listBehavior(pkg))[0];
  if (f === undefined) {
    sendError(res, 404, "not_found");
    return;
  }
  // The stored strings are JSON already: sent as they are, not parsed and printed again.
  const payload = `{"pkg":${JSON.stringify(f.pkg)},"version":${f.version},"entries":${f.entries},"files":${f.files}}`;
  res.writeHead(200, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(payload, "utf-8"),
  });
  res.end(payload);
}

/**
 * POST /v1/behavior/submit (#1885, as DEC-COMMONS-FEED-CATALOGS-001 for catalogs): part or all of a
 * package's behavior fragment, `{ pkg, entries: [...], files: {...} }`. Additive: an entry this
 * registry holds (by id) and a file it holds (by path) are kept as they are, so nobody replaces
 * another's code, and a fragment sent in parts arrives whole. Answers `{ pkg, added, kept }`.
 */
async function handleSubmitBehavior(
  req: IncomingMessage,
  res: ServerResponse,
  local: Registry,
): Promise<void> {
  let body: string;
  try {
    body = await readBody(req);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg === "body_too_large") {
      res.setHeader("Connection", "close");
      sendError(res, 413, "body_too_large");
      return;
    }
    sendError(res, 400, "bad_request");
    return;
  }
  if (local.listBehavior === undefined || local.replaceBehavior === undefined) {
    sendError(res, 501, "not_implemented");
    return;
  }
  let sub: BehaviorSubmission;
  try {
    sub = parseBehaviorSubmission(JSON.parse(body));
  } catch (err) {
    const reason = err instanceof SyntaxError ? "malformed_json" : (err as Error).message;
    sendJson(res, 400, { error: "bad_request", reason });
    return;
  }
  const held = (await local.listBehavior(sub.pkg))[0];
  const entries = held ? (JSON.parse(held.entries) as { id: string }[]) : [];
  const files = held ? (JSON.parse(held.files) as Record<string, unknown>) : {};
  const ids = new Set(entries.map((e) => e.id));
  let added = 0;
  let kept = 0;
  for (const e of sub.entries) {
    if (ids.has(e.id)) kept++;
    else {
      ids.add(e.id);
      entries.push(e);
      added++;
    }
  }
  for (const [path, file] of Object.entries(sub.files)) {
    if (path in files) kept++;
    else {
      files[path] = file;
      added++;
    }
  }
  if (added > 0)
    await local.replaceBehavior(sub.pkg, {
      pkg: sub.pkg,
      version: 1,
      entries: JSON.stringify(entries),
      files: JSON.stringify(files),
    });
  sendJson(res, 200, { pkg: sub.pkg, added, kept });
}

export interface BehaviorSubmission {
  readonly pkg: string;
  readonly entries: readonly ({ readonly id: string } & Record<string, unknown>)[];
  readonly files: Readonly<
    Record<string, { readonly js: string; readonly deps: Readonly<Record<string, string>> }>
  >;
}

/** At most this many behavior entries, and files, in one request. */
const BEHAVIOR_SUBMIT_MAX = 20_000;

/**
 * The shape of a behavior submission, checked field by field; a bad one throws with the reason.
 * Every entry is of the package, and every file path, and every path a require resolves to, is
 * under it (`<pkg>/…`, as a shave keys them): a submission adds to its own package only.
 */
export function parseBehaviorSubmission(value: unknown): BehaviorSubmission {
  const fail = (why: string): never => {
    throw new Error(`behavior submission: ${why}`);
  };
  if (typeof value !== "object" || value === null) fail("not an object");
  const v = value as { pkg?: unknown; entries?: unknown; files?: unknown };
  if (typeof v.pkg !== "string" || v.pkg === "" || v.pkg.length > 512) fail("pkg");
  const pkg = v.pkg as string;
  const under = (path: unknown): boolean =>
    typeof path === "string" && path.startsWith(`${pkg}/`) && path.length <= 4096;
  if (!Array.isArray(v.entries)) fail("entries is not an array");
  const entries = v.entries as unknown[];
  if (entries.length > BEHAVIOR_SUBMIT_MAX) fail(`more than ${BEHAVIOR_SUBMIT_MAX} entries`);
  entries.forEach((raw, i) => {
    if (typeof raw !== "object" || raw === null) fail(`entries[${i}]`);
    const e = raw as Record<string, unknown>;
    if (e.pkg !== pkg) fail(`entries[${i}].pkg is not ${pkg}`);
    for (const k of ["id", "name", "text"])
      if (typeof e[k] !== "string") fail(`entries[${i}].${k}`);
    if (!under(e.sourceFile)) fail(`entries[${i}].sourceFile is not under ${pkg}/`);
    if (!Number.isSafeInteger(e.arity) || (e.arity as number) < 0) fail(`entries[${i}].arity`);
    if (!Array.isArray(e.probes) || !Array.isArray(e.examples)) fail(`entries[${i}] runs`);
  });
  if (typeof v.files !== "object" || v.files === null || Array.isArray(v.files))
    fail("files is not an object");
  const files = v.files as Record<string, unknown>;
  if (Object.keys(files).length > BEHAVIOR_SUBMIT_MAX)
    fail(`more than ${BEHAVIOR_SUBMIT_MAX} files`);
  for (const [path, raw] of Object.entries(files)) {
    if (!under(path)) fail(`files: ${path.slice(0, 80)} is not under ${pkg}/`);
    const f = raw as { js?: unknown; deps?: unknown } | null;
    if (typeof f !== "object" || f === null || typeof f.js !== "string") fail(`files[${path}].js`);
    const deps = (f as { deps?: unknown }).deps;
    if (typeof deps !== "object" || deps === null || Array.isArray(deps))
      fail(`files[${path}].deps`);
    for (const target of Object.values(deps as Record<string, unknown>))
      if (!under(target)) fail(`files[${path}].deps: a require resolves outside ${pkg}/`);
  }
  return {
    pkg,
    entries: entries as BehaviorSubmission["entries"],
    files: files as BehaviorSubmission["files"],
  };
}

/** At most this many catalog entries in one request. */
const ROOTS_SUBMIT_MAX = 20_000;

/** The shape of a catalog submission, checked field by field; a bad one throws with the reason. */
export function parseRootsSubmission(value: unknown): { pkg: string; rows: RootNameRow[] } {
  const fail = (why: string): never => {
    throw new Error(`roots submission: ${why}`);
  };
  if (typeof value !== "object" || value === null) fail("not an object");
  const v = value as { pkg?: unknown; roots?: unknown };
  if (typeof v.pkg !== "string" || v.pkg === "" || v.pkg.length > 512) fail("pkg");
  const pkg = v.pkg as string;
  if (!Array.isArray(v.roots)) fail("roots is not an array");
  const roots = v.roots as unknown[];
  if (roots.length > ROOTS_SUBMIT_MAX) fail(`more than ${ROOTS_SUBMIT_MAX} roots`);
  const str = (o: Record<string, unknown>, k: string, i: number): string =>
    typeof o[k] === "string" ? (o[k] as string) : fail(`roots[${i}].${k}`);
  const int = (o: Record<string, unknown>, k: string, i: number): number =>
    Number.isSafeInteger(o[k]) && (o[k] as number) >= 0
      ? (o[k] as number)
      : fail(`roots[${i}].${k}`);
  const rows = roots.map((raw, i): RootNameRow => {
    if (typeof raw !== "object" || raw === null) return fail(`roots[${i}]`);
    const o = raw as Record<string, unknown>;
    if (o.pkg !== undefined && o.pkg !== pkg) fail(`roots[${i}].pkg is not ${pkg}`);
    if (typeof o.exported !== "boolean") fail(`roots[${i}].exported`);
    const graphRoot = o.graphRoot === null ? null : str(o, "graphRoot", i);
    if (graphRoot !== null && !/^[0-9a-f]{64}$/.test(graphRoot)) fail(`roots[${i}].graphRoot`);
    const record = str(o, "record", i);
    try {
      JSON.parse(record);
    } catch {
      fail(`roots[${i}].record is not JSON`);
    }
    return {
      pkg,
      id: str(o, "id", i),
      name: str(o, "name", i),
      file: str(o, "file", i),
      exported: o.exported as boolean,
      graphRoot,
      closureSize: int(o, "closureSize", i),
      closureChars: int(o, "closureChars", i),
      version: int(o, "version", i),
      record,
      rendered: str(o, "rendered", i),
      source: str(o, "source", i),
    };
  });
  return { pkg, rows };
}

// ---------------------------------------------------------------------------
// Request dispatcher
// ---------------------------------------------------------------------------

/**
 * Parse the incoming request and route it to the appropriate handler.
 *
 * POST /v1/blocks/submit is the only write endpoint (WI-794 slice 2 /
 * DEC-COMMONS-SUBMIT-WRITE-ENDPOINT-001). All other paths are read-only;
 * non-GET methods on those paths return 405 with the §3 error envelope.
 * Unknown paths return 404 with { error: "not_found" }.
 */
async function dispatch(req: IncomingMessage, res: ServerResponse, local: Registry): Promise<void> {
  // Parse path — strip query string.
  const rawPath = (req.url ?? "/").split("?")[0] ?? "/";

  // POST /v1/blocks/submit is the sole write endpoint
  // (DEC-COMMONS-SUBMIT-WRITE-ENDPOINT-001 / WI-794 slice 2).
  // All other paths are read-only (DEC-V1-WAVE-1-SCOPE-001) — non-GET → 405.
  if (rawPath === "/v1/blocks/submit") {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      sendError(res, 405, "method_not_allowed");
      return;
    }
    await handleSubmitBlock(req, res, local);
    return;
  }

  if (rawPath === "/v1/duc/submit") {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      sendError(res, 405, "method_not_allowed");
      return;
    }
    await handleSubmitDuc(req, res, local);
    return;
  }

  if (rawPath === "/v1/roots/submit") {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      sendError(res, 405, "method_not_allowed");
      return;
    }
    await handleSubmitRoots(req, res, local);
    return;
  }

  if (rawPath === "/v1/behavior/submit") {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      sendError(res, 405, "method_not_allowed");
      return;
    }
    await handleSubmitBehavior(req, res, local);
    return;
  }

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    sendError(res, 405, "method_not_allowed");
    return;
  }

  // Route: GET /schema-version
  if (rawPath === "/schema-version") {
    handleSchemaVersion(req, res);
    return;
  }

  // Route: GET /v1/search (#1658)
  if (rawPath === "/v1/search") {
    await handleSearch(req, res, local);
    return;
  }

  // Route: GET /v1/behavior?pkg=<p> (#1885)
  if (rawPath === "/v1/behavior") {
    await handleGetBehavior(req, res, local);
    return;
  }

  // Route: GET /v1/roots/packages (#2306)
  if (rawPath === "/v1/roots/packages") {
    const packages =
      (await local.listRootPackages?.()) ??
      [...new Set((await local.listRootNames()).map((r) => r.pkg))].sort();
    sendJson(res, 200, { packages });
    return;
  }

  // Route: GET /v1/roots (#1657)
  if (rawPath === "/v1/roots") {
    await handleGetRoots(req, res, local);
    return;
  }

  // Route: GET /v1/specs
  if (rawPath === "/v1/specs") {
    await handleListSpecs(req, res, local);
    return;
  }

  // Route: GET /v1/spec/<specHash>
  const specMatch = /^\/v1\/spec\/([^/]+)$/.exec(rawPath);
  if (specMatch !== null) {
    const specHashParam = specMatch[1];
    if (specHashParam !== undefined && specHashParam.length > 0) {
      await handleGetSpec(req, res, local, specHashParam);
      return;
    }
  }

  // Route: GET /v1/block/<merkleRoot>/l2 (#1421)
  const l2Match = /^\/v1\/block\/([0-9a-f]{64})\/l2$/.exec(rawPath);
  if (l2Match !== null) {
    await handleGetL2(res, local, l2Match[1] as string);
    return;
  }

  // Route: GET /v1/block/<merkleRoot>
  const blockMatch = /^\/v1\/block\/([^/]+)$/.exec(rawPath);
  if (blockMatch !== null) {
    const merkleRootParam = blockMatch[1];
    if (merkleRootParam !== undefined && merkleRootParam.length > 0) {
      await handleGetBlock(req, res, local, merkleRootParam);
      return;
    }
  }

  // Route: GET /v1/blocks?limit=<N>&after=<cursor>  (WI-792, DEC-792-METHOD-NAME)
  if (rawPath === "/v1/blocks") {
    await handleListCatalogPage(req, res, local);
    return;
  }

  // Route: GET /v1/duc/impls?after=<spec:root>&limit=<N>: every offered implementation, paged (#1862).
  if (rawPath === "/v1/duc/impls") {
    await handleListDucImpls(req, res, local);
    return;
  }

  // Routes: GET /v1/duc/… (#1291)
  if (rawPath.startsWith("/v1/duc/") && (await handleGetDuc(res, local, rawPath))) return;

  // Unknown path → 404 not_found.
  sendError(res, 404, "not_found");
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Result of serveRegistry. Carries the resolved URL and a clean-shutdown function.
 */
export interface ServeHandle {
  /** The underlying node:http Server instance. */
  readonly server: Server;
  /**
   * The URL the server is listening on, e.g. "http://127.0.0.1:54321".
   * When opts.port was 0, this reflects the OS-assigned port.
   */
  readonly url: string;
  /** Shut down the HTTP server gracefully. Resolves once the server is fully closed. */
  readonly close: () => Promise<void>;
}

/**
 * Start a read-only HTTP server exposing `registry` as a federation peer.
 *
 * Implements the GET endpoints of FEDERATION_PROTOCOL.md §3:
 *   GET /schema-version                  → { schemaVersion: number }
 *   GET /v1/specs                        → { specHashes: SpecHash[] }
 *   GET /v1/spec/<specHash>              → { specHash, blockMerkleRoots } | 404
 *   GET /v1/block/<merkleRoot>           → WireBlockTriplet | 404
 *   GET /v1/blocks[?limit=N][&after=<cursor>]
 *                                        → { blocks: BlockMerkleRoot[], nextCursor: BlockMerkleRoot | null }
 *
 * /v1/blocks shipped in WI-792 (DEC-792-MANIFEST-DEFERRED). Only /v1/manifest
 * remains deferred to Slice F-2 (rootsDigest computation is a separate surface).
 *
 * All non-GET methods return 405 { error: "method_not_allowed" }.
 * Unknown GET paths return 404 { error: "not_found" }.
 *
 * When opts.port === 0 (the default), the OS picks an available port and the
 * resolved URL is returned in ServeHandle.url.
 *
 * Per DEC-V1-WAVE-1-SCOPE-001: READ-ONLY. No mutation endpoint.
 * Per DEC-SERVE-SPECS-ENUMERATION-020 (WI-026 closure): GET /v1/specs calls
 * registry.enumerateSpecs() directly — no callback needed in options.
 * Per DEC-792-METHOD-NAME: GET /v1/blocks calls registry.listCatalogPage() directly.
 *
 * @param registry - The local Registry to serve blocks from.
 * @param options  - Bind address and port.
 * @returns A ServeHandle with the resolved URL and a close() function.
 */
export async function serveRegistry(
  registry: Registry,
  options?: ServeOptions,
): Promise<ServeHandle> {
  const port = options?.port ?? 0;
  const host = options?.host ?? "127.0.0.1";

  const server = http.createServer((req, res) => {
    dispatch(req, res, registry).catch((err: unknown) => {
      // Last-resort error handler: respond 500 and log, so the server doesn't crash
      // on an unhandled async rejection from a request handler.
      if (!res.headersSent) {
        sendError(res, 500, "internal_error");
      } else {
        res.end();
      }
      console.error("[serveRegistry] Unhandled request error:", err);
    });
  });

  // Wait for the server to bind and resolve the actual port.
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new Error("serveRegistry: unexpected server address type");
  }

  const resolvedUrl = `http://${host}:${address.port}`;

  let closed = false;

  return {
    server,
    url: resolvedUrl,
    close(): Promise<void> {
      // Idempotent: a second call to close() is a no-op.
      if (closed) return Promise.resolve();
      closed = true;
      return new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err !== undefined) {
            // "Server is not running" — already stopped — treat as success.
            if ((err as NodeJS.ErrnoException).code === "ERR_SERVER_NOT_RUNNING") {
              resolve();
            } else {
              reject(err);
            }
          } else {
            resolve();
          }
        });
      });
    },
  };
}
