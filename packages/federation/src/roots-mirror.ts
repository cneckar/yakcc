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
 *
 * A package's notice (its licence file and copyright lines, #2960 row 6), where the peer serves one,
 * is stored with its catalog, so that `yakcc emit` here credits the package as it does there.
 */
import type { PackageNoticeRow, Registry, RootNameRow } from "@yakcc/registry";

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
  registry: Pick<Registry, "listRootNames" | "replaceRootNames"> &
    Partial<Pick<Registry, "replaceNotice">>,
  doFetch: typeof fetch = fetch,
): Promise<RootsMirrorReport> {
  const base = `${baseUrl.replace(/\/+$/, "")}/v1/roots`;
  // (Once more on a network error: a keep-alive socket the peer closed after a long mirror.)
  const get = (url: string) => doFetch(url).catch(() => doFetch(url));
  const listed = await get(`${base}/packages`);
  let pages: { pkg: string; served: () => Promise<ServedPage> }[];
  if (listed.status === 404) {
    await listed.text();
    const { roots, notices } = await rootsOf(await get(base), "/v1/roots");
    const byPkg = new Map<string, ServedRoot[]>();
    for (const r of roots) byPkg.set(r.pkg, [...(byPkg.get(r.pkg) ?? []), r]);
    pages = [...byPkg].map(([pkg, served]) => ({
      pkg,
      served: async () => ({ roots: served, notices }),
    }));
  } else {
    if (!listed.ok) throw new Error(`/v1/roots/packages: ${listed.status} ${await listed.text()}`);
    const { packages: names } = (await listed.json()) as { packages: readonly string[] };
    pages = names.map((pkg) => ({
      pkg,
      served: async () => {
        const path = `/v1/roots?pkg=${encodeURIComponent(pkg)}`;
        // Only that package's entries are stored, whatever else a peer answers with.
        const page = await rootsOf(await get(`${base}?pkg=${encodeURIComponent(pkg)}`), path);
        return { roots: page.roots.filter((r) => r.pkg === pkg), notices: page.notices };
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
    const page = await served();
    const rows: RootNameRow[] = page.roots.map((r) => ({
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
    const notice = page.notices[pkg];
    if (isNotice(notice) && registry.replaceNotice !== undefined)
      await registry.replaceNotice(pkg, notice);
    packages.push({ pkg, roots: rows.length });
  }
  return { packages, kept };
}

/** A served notice of the stored shape; anything else from a peer is not stored. */
function isNotice(n: unknown): n is PackageNoticeRow {
  if (typeof n !== "object" || n === null) return false;
  const r = n as Record<string, unknown>;
  const text = (v: unknown) => v === null || typeof v === "string";
  return (
    text(r.file) &&
    text(r.text) &&
    text(r.author) &&
    Array.isArray(r.copyright) &&
    r.copyright.every((c) => typeof c === "string")
  );
}

/** One answer of `GET /v1/roots`: its entries and, from a peer that serves them, its packages' notices. */
interface ServedPage {
  readonly roots: readonly ServedRoot[];
  readonly notices: Readonly<Record<string, unknown>>;
}

async function rootsOf(res: Response, path: string): Promise<ServedPage> {
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as {
    roots: readonly ServedRoot[];
    notices?: Record<string, unknown>;
  };
  // (An older peer serves no notices: the mirror then records none, and emit says so.)
  return { roots: body.roots, notices: body.notices ?? {} };
}
