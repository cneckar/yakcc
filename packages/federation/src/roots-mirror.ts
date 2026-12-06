// SPDX-License-Identifier: Apache-2.0
/**
 * Mirror a peer's root catalog (#1657, DEC-SHAVE-ROOT-NAMES-001): the named definitions of each
 * package it has shaved, as `GET /v1/roots` serves them, stored for each package this registry has
 * no catalog of. A package shaved here keeps its own catalog: a mirror never replaces it.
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
  const url = `${baseUrl.replace(/\/+$/, "")}/v1/roots`;
  // (Once more on a network error: a keep-alive socket the peer closed after a long mirror.)
  const res = await doFetch(url).catch(() => doFetch(url));
  if (!res.ok) throw new Error(`/v1/roots: ${res.status} ${await res.text()}`);
  const { roots } = (await res.json()) as { roots: readonly ServedRoot[] };
  const byPkg = new Map<string, ServedRoot[]>();
  for (const r of roots) byPkg.set(r.pkg, [...(byPkg.get(r.pkg) ?? []), r]);
  const packages: { pkg: string; roots: number }[] = [];
  const kept: string[] = [];
  for (const [pkg, served] of [...byPkg].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if ((await registry.listRootNames(pkg)).length > 0) {
      kept.push(pkg);
      continue;
    }
    // (A peer that serves no record, an older one, gives its closure as the record's keys.)
    const rows: RootNameRow[] = served.map((r) => ({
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
    await registry.replaceRootNames(pkg, rows);
    packages.push({ pkg, roots: rows.length });
  }
  return { packages, kept };
}
