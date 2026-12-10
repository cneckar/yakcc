// SPDX-License-Identifier: Apache-2.0
//
// seed-vectors.ts — reusing the seed registry's vectors (#1656).
//
// @decision DEC-SEED-REUSE-VECTORS-001
// @title A seed reuses the asset's vectors when they come from the same model
// @status accepted (#1656)
// @rationale
//   Seeding stores every block (its contract text is embedded) and every graph implementation (its
//   retrieval signature is embedded): tens of thousands of texts, minutes with the local model on
//   a first `yakcc init`. The asset holds those vectors already, made by its registry's provider.
//   When that provider is the user's model (the same model id and dimension), the vector of a text
//   is the same, so the seed hands them to the target registry's provider through a cache: a text
//   in the cache is not embedded again; any other text is. With a different model nothing is
//   cached and everything is embedded with the user's provider, as before.

import type { EmbeddingProvider } from "@yakcc/contracts";

/** An embedding provider that answers from a cache of vectors first. */
export interface CachingProvider extends EmbeddingProvider {
  /** Text → vector, filled by the seed from a registry embedded with the same model. */
  readonly cache: Map<string, Float32Array>;
  /** How many embeddings the cache answered. */
  readonly hits: () => number;
}

/** Wrap a provider so texts already in its cache are not embedded again. */
export function cachingProvider(base: EmbeddingProvider): CachingProvider {
  const cache = new Map<string, Float32Array>();
  let hits = 0;
  return {
    dimension: base.dimension,
    modelId: base.modelId,
    cache,
    hits: () => hits,
    async embed(text: string): Promise<Float32Array> {
      const v = cache.get(text);
      if (v !== undefined && v.length === base.dimension) {
        hits++;
        return v;
      }
      return base.embed(text);
    },
  };
}

/** The provider `openRegistry` would choose: the environment's, else the local model. */
export async function defaultProvider(airgapped?: boolean): Promise<EmbeddingProvider> {
  const contracts = await import("@yakcc/contracts");
  return (
    contracts.resolveEmbeddingProviderFromEnv() ??
    contracts.createLocalEmbeddingProvider(
      undefined,
      undefined,
      airgapped === undefined ? undefined : { airgapped },
    )
  );
}
