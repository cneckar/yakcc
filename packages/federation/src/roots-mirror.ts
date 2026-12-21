// SPDX-License-Identifier: Apache-2.0
/**
 * Mirror a peer's root catalog (#1657, DEC-SHAVE-ROOT-NAMES-001): the named definitions of each
 * package it has shaved, as `GET /v1/roots` serves them, stored for each package this registry has
 * no catalog of. A package shaved here keeps its own catalog: a mirror never replaces it.
 *
 * The catalog is read a package at a time (#2306): `GET /v1/roots/packages` lists them, and each one
 * this registry lacks is fetched with `GET /v1/roots?pkg=`, so a mirror holds one package's catalog
 * at once, not a fed commons' whole. A peer that does not list them (an older one, 404) is read
 * whole, as before.
 */
import type { Registry, RootNameRow } from "@yakcc/registry";

/** What a catalog mirror stored, by package. */
export interface RootsMirrorReport {
  readonly packages: readonly { readonly pkg: string; readonly roots: number }[];
  /** Packages the peer catalogs that this registry already catalogs (kept as they are). */
  readonly kept: readonly string[];
}

interface ServedRoot {
  readonly pkg: string;
  readonly id: string;
  readonly name: string;
  readonly file: string;
  readonly exported: boolean;
  readonly graphRoot: string | null;
  readonly closureSize: number;
  readonly closureChars: number;
  readonly version: number;
  readonly rendered: string;
  readonly source: string;
  readonly record?: string;
}

export async function mirrorRoots(
  baseUrl: string,
  registry: Pick<Registry, "listRootNames" | "replaceRootNames">,
  doFetch: typeof fetch = fetch,
): Promise<RootsMirrorReport> {
  const base = `${baseUrl.replace(/\/+$/, "")}/v1/roots`;
  // (Once more on a network error: a keep-alive socket the peer closed after a long mirror.)
  const get = (url: string) => doFetch(url).catch(() => doFetch(url));
  const listed = await get(`${base}/packages`);
  let pages: { pkg: string; served: () => Promise<readonly ServedRoot[]> }[];
  if (listed.status === 404) {
    await listed.text();
    const roots = await rootsOf(await get(base), "/v1/roots");
    const byPkg = new Map<string, ServedRoot[]>();
    for (const r of roots) byPkg.set(r.pkg, [...(byPkg.get(r.pkg) ?? []), r]);
    pages = [...byPkg].map(([pkg, served]) => ({ pkg, served: async () => served }));
  } else {
    if (!listed.ok) throw new Error(`/v1/roots/packages: ${listed.status} ${await listed.text()}`);
    const { packages: names } = (await listed.json()) as { packages: readonly string[] };
    pages = names.map((pkg) => ({
      pkg,
      served: async () => {
        const path = `/v1/roots?pkg=${encodeURIComponent(pkg)}`;
        // Only that package's entries are stored, whatever else a peer answers with.
        return (await rootsOf(await get(`${base}?pkg=${encodeURIComponent(pkg)}`), path)).filter(
          (r) => r.pkg === pkg,
        );
      },
    }));
  }
  const packages: { pkg: string; roots: number }[] = [];
  const kept: string[] = [];
  for (const { pkg, served } of [...pages].sort((a, b) => (a.pkg < b.pkg ? -1 : 1))) {
    if ((await registry.listRootNames(pkg)).length > 0) {
      kept.push(pkg);
      continue;
    }
    // (A peer that serves no record, an older one, gives its closure as the record's keys.)
    const rows: RootNameRow[] = (await served()).map((r) => ({
      pkg: r.pkg,
      id: r.id,
      name: r.name,
      file: r.file,
      exported: r.exported,
      graphRoot: r.graphRoot,
      closureSize: r.closureSize,
      closureChars: r.closureChars,
      version: r.version,
      record:
        r.record ??
        JSON.stringify({ closureKeys: (r as unknown as { closure?: string[] }).closure ?? [] }),
      rendered: r.rendered,
      source: r.source,
    }));
    if (rows.length === 0) continue;
    await registry.replaceRootNames(pkg, rows);
    packages.push({ pkg, roots: rows.length });
  }
  return { packages, kept };
}

async function rootsOf(res: Response, path: string): Promise<readonly ServedRoot[]> {
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { roots: readonly ServedRoot[] }).roots;
}
