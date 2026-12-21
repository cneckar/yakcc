// SPDX-License-Identifier: Apache-2.0
// The client side of the DUC wire (#1291): list a peer's contracts and implementations, fetch one,
// submit a batch, and mirror a peer. Every implementation a mirror takes is received through the
// receiver's checks (DEC-DUC-RECEIVE-001), as a submission is: a peer is not trusted for its word.

import type { Registry } from "@yakcc/registry";
import { receiveDucSubmission } from "./duc-receive.js";
import type {
  ModuleRecord,
  ReceiverOptions,
  SharedImplementation,
  SubmissionVerdict,
} from "./duc-submission.js";
import { deserializeDucImplementation, serializeDucImplementation } from "./duc-wire.js";
import { eachConcurrently } from "./mirror.js";

export interface DucClientOptions {
  /** The fetch to use (default: the global fetch). */
  readonly fetch?: typeof fetch;
  /**
   * A submission not answered in this many ms is given up as a timeout (a DucClientError with status
   * 504, what the commons' proxy answers when it gives up): a connection that never answers does not
   * hold a push for longer than this (#2306). Default: no limit.
   */
  readonly submitTimeoutMs?: number;
}

export interface DucClient {
  listSpecs(): Promise<readonly string[]>;
  listImplementations(specHash: string): Promise<readonly string[]>;
  /**
   * A page of every implementation the peer offers, by contract then root (#1862): `after` is the
   * last page's `nextCursor`. A peer that does not serve the listing answers 404.
   */
  listImplementationPage?(
    after: string | null,
    limit: number,
  ): Promise<{
    readonly impls: readonly { readonly specHash: string; readonly root: string }[];
    readonly nextCursor: string | null;
  }>;
  /** One implementation, checked for shape only: its integrity is the receiver's to check. */
  fetchImplementation(specHash: string, root: string): Promise<SharedImplementation>;
  /** The roots of the module records the peer holds (DEC-SHAVE-MODULE-ATOMS-001, #1652). */
  listModules(): Promise<readonly string[]>;
  fetchModule(moduleRoot: string): Promise<ModuleRecord>;
  submit(
    batch: readonly SharedImplementation[],
    modules?: readonly ModuleRecord[],
  ): Promise<SubmissionVerdict>;
}

export class DucClientError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "DucClientError";
  }
}

/**
 * What an error response says, short enough for one line of a report. A proxy in front of the
 * commons answers a timeout with a whole HTML page; its title is what it says.
 */
export function errorBodySummary(body: string): string {
  const text = body.trim();
  if (/^<(!doctype|html)/i.test(text)) {
    const title = /<title[^>]*>([^<]*)<\/title>/i.exec(text)?.[1]?.replace(/\s+/g, " ").trim();
    return title !== undefined && title !== "" ? `(HTML page: ${title})` : "(HTML page)";
  }
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

export function createDucClient(baseUrl: string, options: DucClientOptions = {}): DucClient {
  const doFetch = options.fetch ?? fetch;
  const base = baseUrl.replace(/\/+$/, "");
  const json = async (path: string, init?: RequestInit): Promise<unknown> => {
    const res = await doFetch(`${base}${path}`, init);
    const body = await res.text();
    if (!res.ok)
      throw new DucClientError(res.status, `${path}: ${res.status} ${errorBodySummary(body)}`);
    return JSON.parse(body) as unknown;
  };
  return {
    listSpecs: async () => ((await json("/v1/duc/specs")) as { specHashes: string[] }).specHashes,
    listImplementations: async (specHash) =>
      ((await json(`/v1/duc/spec/${specHash}`)) as { graphRoots: string[] }).graphRoots,
    listImplementationPage: async (after, limit) =>
      (await json(`/v1/duc/impls?limit=${limit}${after !== null ? `&after=${after}` : ""}`)) as {
        impls: { specHash: string; root: string }[];
        nextCursor: string | null;
      },
    fetchImplementation: async (specHash, root) =>
      deserializeDucImplementation(await json(`/v1/duc/impl/${specHash}/${root}`)),
    listModules: async () =>
      ((await json("/v1/duc/modules")) as { moduleRoots: string[] }).moduleRoots,
    fetchModule: async (moduleRoot) => (await json(`/v1/duc/module/${moduleRoot}`)) as ModuleRecord,
    submit: async (batch, modules = []) => {
      const limit = options.submitTimeoutMs;
      try {
        return (await json("/v1/duc/submit", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            implementations: batch.map(serializeDucImplementation),
            modules,
          }),
          ...(limit !== undefined ? { signal: AbortSignal.timeout(limit) } : {}),
        })) as SubmissionVerdict;
      } catch (err) {
        if (limit !== undefined && err instanceof Error && err.name === "TimeoutError")
          throw new DucClientError(504, `/v1/duc/submit: no answer in ${limit / 1000} s`);
        throw err;
      }
    },
  };
}

export interface DucMirrorReport {
  /** Implementations the peer serves that this registry did not hold. */
  readonly fetched: number;
  /** Of those, the ones the receiver's checks admitted and the registry now holds. */
  readonly stored: number;
  readonly refused: readonly {
    readonly specHash: string;
    readonly root: string;
    readonly check: string;
    readonly reason: string;
  }[];
  /** Implementations that could not be fetched or decoded. */
  readonly failures: readonly {
    readonly specHash: string;
    readonly root: string;
    readonly reason: string;
  }[];
  /** false when the deadline stopped the walk before every contract was listed; absent when done. */
  readonly complete?: false;
}

export interface DucMirrorOptions extends ReceiverOptions {
  /** When to stop listing contracts (ms since the epoch); what was fetched is still received. */
  readonly deadline?: number;
  /** Contracts listed at once (default 8). */
  readonly concurrency?: number;
}

/**
 * Mirror a peer's DUC implementations into a registry: every implementation the registry does not
 * hold, and every module record, is fetched and received, as one batch so that links between them
 * close, through the receiver's checks. What is refused is reported and not stored.
 */
export async function mirrorDuc(
  client: DucClient,
  registry: Registry,
  options: DucMirrorOptions = {},
): Promise<DucMirrorReport> {
  const failures: { specHash: string; root: string; reason: string }[] = [];
  const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
  const stop = (): boolean => options.deadline !== undefined && Date.now() >= options.deadline;
  const concurrency = options.concurrency ?? 8;
  // What the peer offers and this registry lacks (#1862): from the peer's paged listing against
  // the registry's own, or, from a peer without the listing, contract by contract, several at once.
  const missing: { specHash: string; root: string }[] = [];
  let listed = true;
  const catalog = await peerCatalog(client);
  if (catalog !== undefined) {
    const held = new Set<string>();
    for (const specHash of await registry.enumerateDucSpecs())
      for (const root of await registry.listDucImplementations(specHash))
        held.add(`${specHash}:${root}`);
    for (const i of catalog) if (!held.has(`${i.specHash}:${i.root}`)) missing.push(i);
  } else {
    const specs = await client.listSpecs();
    const perSpec: { specHash: string; root: string }[][] = specs.map(() => []);
    const { started } = await eachConcurrently(
      specs.map((specHash, i) => ({ specHash, i })),
      concurrency,
      async ({ specHash, i }) => {
        try {
          const held = new Set(await registry.listDucImplementations(specHash));
          for (const root of await client.listImplementations(specHash))
            if (!held.has(root)) perSpec[i]?.push({ specHash, root });
        } catch (e) {
          failures.push({ specHash, root: "", reason: reasonOf(e) });
        }
      },
      stop,
    );
    listed = started === specs.length;
    missing.push(...perSpec.flat());
  }
  // Fetched several at a time; the batch is in the listing's order whatever order they arrive in,
  // so what is received does not depend on timing.
  const fetched: (SharedImplementation | undefined)[] = missing.map(() => undefined);
  const { started: fetchStarted } = await eachConcurrently(
    missing.map((m, i) => ({ ...m, i })),
    concurrency,
    async ({ specHash, root, i }) => {
      try {
        fetched[i] = await client.fetchImplementation(specHash, root);
      } catch (e) {
        failures.push({ specHash, root, reason: reasonOf(e) });
      }
    },
    stop,
  );
  const batch = fetched.filter((x): x is SharedImplementation => x !== undefined);
  const complete = listed && fetchStarted === missing.length;
  // The module records the registry does not hold, with the implementations: a module's statement
  // atom reads its own `module`, `exports` and the `require`s its record resolves, so without them
  // it is not closed (#1652).
  const modules: ModuleRecord[] = [];
  for (const moduleRoot of await client.listModules()) {
    if ((await registry.getDucModule(moduleRoot)) !== null) continue;
    try {
      modules.push(await client.fetchModule(moduleRoot));
    } catch (e) {
      failures.push({
        specHash: "",
        root: moduleRoot,
        reason: e instanceof Error ? e.message : String(e),
      });
    }
  }
  const partial = complete ? {} : { complete: false as const };
  if (batch.length === 0 && modules.length === 0)
    return { fetched: 0, stored: 0, refused: [], failures, ...partial };
  const verdict = await receiveDucSubmission(registry, batch, modules, options);
  const refused = verdict.implementations.flatMap((v, i) =>
    v.refused !== undefined
      ? [
          {
            specHash: v.specHash,
            root: batch[i]?.root ?? "",
            check: v.refused.check,
            reason: v.refused.reason,
          },
        ]
      : [],
  );
  return {
    fetched: batch.length,
    stored: verdict.implementations.filter((v) => v.level !== undefined).length,
    refused,
    failures,
    ...partial,
  };
}

/** Every implementation a peer lists in its paged catalog; undefined when it has none (a 404). */
export async function peerCatalog(
  client: DucClient,
): Promise<{ specHash: string; root: string }[] | undefined> {
  if (client.listImplementationPage === undefined) return undefined;
  const out: { specHash: string; root: string }[] = [];
  let after: string | null = null;
  try {
    for (;;) {
      const page = await client.listImplementationPage(after, 1000);
      out.push(...page.impls);
      if (page.nextCursor === null || page.impls.length === 0) return out;
      after = page.nextCursor;
    }
  } catch (e) {
    // A peer from before the listing (#1862) is walked by contract; any other failure is real.
    if (e instanceof DucClientError && e.status === 404) return undefined;
    throw e;
  }
}
