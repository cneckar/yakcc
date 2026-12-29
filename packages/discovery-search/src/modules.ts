// SPDX-License-Identifier: Apache-2.0
// @decision DEC-DISCOVERY-MODULES-001
// @title Module discovery: hybrid search over large graph roots, for a composing model to confirm
// @status decided (lane:reuse; evidence in bench/B12-need-to-code and bench/B13-module-discovery)
// @rationale
//   A composing model should reuse whole modules (a CSV parser, a version-range matcher), not
//   look up small helpers: B12 measured that finding a ~60-token helper costs more than writing
//   it, while B13 measured a median 6.4x saving for large roots with real tokens. B13 also
//   measured how to find them: dense embeddings over the roots' descriptive names and one-line
//   descriptions, fused with BM25 by reciprocal rank, over large roots only (top-5 0.82 on
//   needs written from READMEs). The decision stays with the composing model: it reads the top
//   few candidates and picks one or none (B13: 0.95 right when the target was shown; "none"
//   every time it was not). Scores are returned for ordering only; B11 showed retrieval
//   scores do not separate relevant from irrelevant, so no threshold accepts a module here.
//
//   Browser-safe and dependency-free like the rest of this kit: the index is plain data
//   (built offline by scripts/build-module-index.mjs), and the caller supplies the query
//   embedding from the same model the index was built with.
//
//   BM25 is a small local copy of the registry's lexical channel (DEC-RETRIEVAL-LEXICAL-001,
//   packages/registry/src/lexical.ts): importing @yakcc/registry would pull node-only
//   dependencies into this browser-safe kit. Same tokenization, same k1 and b, same 20%
//   relevance floor and the same reciprocal-rank constant (60).

/** One searchable module root in a module index. */
export interface ModuleEntry {
  /** Stable id: "<sourceFile>#<name>@<line>". */
  readonly id: string;
  readonly pkg: string;
  readonly sourceFile: string;
  readonly name: string;
  /** The text the entry is searched by: its descriptive name, plus a description if any. */
  readonly text: string;
  /** Estimated tokens to write the root and its closure (source characters / 4). */
  readonly closureTokens: number;
  /** Ids of the definitions in the root's closure, the root first. */
  readonly closure: readonly string[];
  /**
   * A root its package does not export (#2024): ms's inner `parse`, a module-level helper. It is a
   * candidate only where examples decide (a search asks for it with `inner: true`), since nothing
   * but running can say it is the need; a decision for one says it is not the package's public
   * entry.
   */
  readonly inner?: true;
  /**
   * The receiver's trust level of the root's graph (#1570, DEC-DUC-TRUST-MODEL-001), when the
   * registry has one: corroborated, conforming, or claimed (a peer's word only). Absent or null:
   * not rated (e.g. the project's own shave).
   */
  readonly trust?: TrustLevel | null;
  /**
   * Ids of other entries that running both on the same inputs found equivalent (#1342 ask 4,
   * DEC-REGISTRY-EQUIVALENCE-001): a search folds them into the best-ranked of the group.
   */
  readonly equivalentTo?: readonly string[];
  /**
   * For linked entries that were timed against this one on the same inputs: this entry's time
   * divided by theirs, by id (below 1, this one is faster). What a search ranks equivalents by.
   */
  readonly speedVs?: Readonly<Record<string, number>>;
  /**
   * The licence the entry's package declares, as an SPDX expression (#2130 ask 3,
   * DEC-COMMONS-BREADTH-001), shown wherever the module is offered. Absent or null: not recorded.
   */
  readonly licence?: string | null;
  /**
   * Atoms written instead of this one where the reason was checked by running both (#2793 P5,
   * DEC-REGISTRY-WRITTEN-INSTEAD-OF-001): the id of the atom written, the reason, and the example on
   * which the two differ with what each returns there (this one: `thisOut`). Verified links only.
   */
  readonly writtenInstead?: readonly WrittenInsteadNote[];
}

/** One verified written-instead-of link, as the entry it was declined for carries it. */
export interface WrittenInsteadNote {
  readonly id: string;
  readonly reason: string;
  readonly example?: readonly unknown[];
  readonly thisOut?: unknown;
  readonly thatOut?: unknown;
  readonly detail?: Readonly<Record<string, unknown>>;
}

/** A receiver's trust level (DEC-DUC-TRUST-MODEL-001). */
export type TrustLevel = "corroborated" | "conforming" | "claimed";

/**
 * Order by trust (#1570): corroborated first, then conforming and unrated, then claimed last, so
 * a peer's claimed-only implementation is offered only when nothing better matched. Stable: within
 * a level, the given order (relevance) holds.
 */
export function trustRank(t: TrustLevel | null | undefined): number {
  return t === "corroborated" ? 0 : t === "claimed" ? 2 : 1;
}

/** A module index: entries, their vectors, and the model that produced the vectors. */
export interface ModuleIndex {
  readonly version: number;
  /** Embedding model id; a query must be embedded with the same model. */
  readonly model: string;
  readonly entries: readonly ModuleEntry[];
  /** One vector per entry, in entry order. */
  readonly vectors: readonly Float32Array[];
  /** Source text by definition id, for every definition in some entry's closure. */
  readonly sources: Readonly<Record<string, string>>;
}

export interface ModuleHit {
  readonly entry: ModuleEntry;
  /** Rank fusion score: for ordering only, not a confidence. */
  readonly score: number;
  /** Which channels found it. */
  readonly channels: readonly ("dense" | "lexical")[];
  /**
   * Other builds of the same definition that the search also reached (buildKey), best first:
   * folded into this hit so they do not fill the k places (#1806).
   */
  readonly otherBuilds: readonly ModuleEntry[];
  /**
   * Other definitions linked equivalent to this one (equivalentTo) that the search also reached,
   * smallest closure first: one behavior's implementations, folded into one place (#1342 ask 4).
   */
  readonly equivalents?: readonly ModuleEntry[];
  /**
   * For equivalents timed against the definition the search reached first (the hit's entry, unless
   * a portable build took its place): their time divided by its, by id (below 1, the equivalent is
   * faster).
   */
  readonly equivalentSpeed?: Readonly<Record<string, number>>;
}

/**
 * An equivalent's time relative to the hit's entry, from either side's measurement; undefined when
 * the pair was not timed.
 */
export function speedVsHit(hit: ModuleEntry, e: ModuleEntry): number | undefined {
  const mine = e.speedVs?.[hit.id];
  if (mine !== undefined) return mine;
  const theirs = hit.speedVs?.[e.id];
  return theirs !== undefined && theirs > 0 ? 1 / theirs : undefined;
}

/**
 * The key shared by builds of one definition: package, file name less its extension, and name. A
 * package that ships `dist/cjs/md5.js`, `dist/esm/md5.js` and their browser builds has one md5
 * under four ids, and they differ in what matters (the Node builds call `crypto`, the browser ones
 * do not). zod ships one `toDotPath` as `errors.js`, `errors.cjs` and `src/…/errors.ts` (#1811).
 */
export const buildKey = (e: ModuleEntry): string =>
  `${e.pkg}|${(e.sourceFile.split("/").pop() ?? e.sourceFile).replace(/(\.d)?\.[cm]?[jt]sx?$/, "")}|${e.name}`;

/**
 * The build a folded hit shows first (#1811): one with no host APIs when the best-ranked build
 * uses some. It runs wherever the others do, so it is the one any task can take. Its score and
 * channels stay the group's.
 */
function portableFirst<H extends { entry: ModuleEntry; otherBuilds: ModuleEntry[] }>(hit: H): H {
  if (!hostLine(hit.entry)?.startsWith("uses ")) return hit;
  const i = hit.otherBuilds.findIndex((b) => hostLine(b) === "no host APIs");
  if (i < 0) return hit;
  const portable = hit.otherBuilds[i] as ModuleEntry;
  const others = [hit.entry, ...hit.otherBuilds.filter((_, j) => j !== i)];
  return { ...hit, entry: portable, otherBuilds: others };
}

/** The host-API line of an entry's descriptive name ("no host APIs", "uses node:crypto"), if any. */
export function hostLine(e: ModuleEntry): string | null {
  return /^(no host APIs|uses [^;\n]*)(?:;|$)/m.exec(e.text)?.[1] ?? null;
}

/** Tokenize as the registry's lexical channel does: identifier wholes plus their camelCase, snake and letter/digit parts. */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/[^A-Za-z0-9_$]+/)) {
    if (raw.length === 0) continue;
    const whole = raw.toLowerCase();
    out.push(whole);
    for (const part of raw.split(
      /_+|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])|(?<=[A-Za-z])(?=[0-9])|(?<=[0-9])(?=[A-Za-z])/,
    )) {
      const p = part.toLowerCase();
      if (p.length > 0 && p !== whole) out.push(p);
    }
  }
  return out;
}

/** The words of a definition's name: its parts when it has several (compareLoose: compare, loose). */
export function nameWords(name: string): string[] {
  const t = tokenize(name);
  return t.length > 1 ? t.slice(1) : t;
}

/** A word and its singular, so that "versions" says "version". */
const forms = (w: string): string[] =>
  w.length > 3 && w.endsWith("s") ? [w, w.slice(0, -1)] : [w];

/**
 * The entries whose name the query says (#1885): every word of the name, of three letters or more,
 * is a word of the query. A need for "compare two version strings" names semver's `compare`, which
 * no description distinguishes from `compareLoose` or `neq`, whose cards read the same. Those with
 * more name words first (the more specific name), then in index order. Used to decide among
 * candidates that pass, not to rank: as a ranking channel it put zod's `_email`, `_url` and `uuid`
 * first for needs that say those words (B19 oracle prompt top: 7 of 13 to 5).
 */
export function namedBy(entries: readonly { readonly name: string }[], query: string): number[] {
  const said = new Set(tokenize(query).flatMap(forms));
  const out: { i: number; words: number }[] = [];
  entries.forEach((e, i) => {
    const words = nameWords(e.name);
    if (words.length > 0 && words.every((w) => w.length >= 3 && forms(w).some((f) => said.has(f))))
      out.push({ i, words: words.length });
  });
  return out.sort((a, b) => b.words - a.words || a.i - b.i).map((o) => o.i);
}

/** BM25 ranking of entry indexes for a query (k1 1.2, b 0.75, hits below 20% of the best dropped). */
export function bm25Rank(texts: readonly string[], query: string): number[] {
  const docs = texts.map(tokenize);
  const n = docs.length;
  const df = new Map<string, number>();
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1);
  const avgdl = n === 0 ? 0 : docs.reduce((s, d) => s + d.length, 0) / n;
  const terms = [...new Set(tokenize(query))];
  const scored: { i: number; s: number }[] = [];
  docs.forEach((d, i) => {
    let s = 0;
    for (const term of terms) {
      const tf = d.filter((t) => t === term).length;
      if (tf === 0) continue;
      const dfT = df.get(term) ?? 0;
      const idf = Math.log(1 + (n - dfT + 0.5) / (dfT + 0.5));
      s += idf * ((tf * 2.2) / (tf + 1.2 * (1 - 0.75 + (0.75 * d.length) / (avgdl || 1))));
    }
    if (s > 0) scored.push({ i, s });
  });
  scored.sort((a, b) => b.s - a.s || a.i - b.i);
  const floor = (scored[0]?.s ?? 0) * 0.2;
  return scored.filter((x) => x.s >= floor).map((x) => x.i);
}

/** Dense ranking of entry indexes by dot product (vectors are unit-normalized). */
export function denseRank(query: Float32Array, vectors: readonly Float32Array[]): number[] {
  return vectors
    .map((v, i) => {
      let dot = 0;
      for (let j = 0; j < query.length; j++) dot += (query[j] ?? 0) * (v[j] ?? 0);
      return { i, dot };
    })
    .sort((a, b) => b.dot - a.dot || a.i - b.i)
    .map((x) => x.i);
}

/**
 * The top `k` modules for a need: dense (the query vector) and BM25 (the query text) over the
 * entries' text, fused by reciprocal rank (constant 60, the registry's), best first.
 */
export function searchModules(
  index: ModuleIndex,
  queryVector: Float32Array,
  queryText: string,
  options: {
    readonly k?: number;
    readonly depth?: number;
    /** Inner roots too (true), or only them ("only"); by default none (#2024). */
    readonly inner?: boolean | "only";
  } = {},
): ModuleHit[] {
  const k = options.k ?? 5;
  const depth = options.depth ?? 200;
  const dense = denseRank(queryVector, index.vectors).slice(0, depth);
  const lexical = bm25Rank(
    index.entries.map((e) => e.text),
    queryText,
  ).slice(0, depth);
  const score = new Map<number, number>();
  const channels = new Map<number, Set<"dense" | "lexical">>();
  const add = (list: number[], ch: "dense" | "lexical") =>
    list.forEach((i, rank) => {
      score.set(i, (score.get(i) ?? 0) + 1 / (60 + rank + 1));
      if (!channels.has(i)) channels.set(i, new Set());
      channels.get(i)?.add(ch);
    });
  add(dense, "dense");
  add(lexical, "lexical");
  // Builds of one definition fold into the best-ranked of them (#1806).
  const hits: {
    entry: ModuleEntry;
    score: number;
    channels: ("dense" | "lexical")[];
    otherBuilds: ModuleEntry[];
    equivalents: ModuleEntry[];
  }[] = [];
  const byBuild = new Map<string, (typeof hits)[number]>();
  // Definitions linked equivalent fold the same way, into the hit that reached one first (#1342).
  const byId = new Map<string, (typeof hits)[number]>();
  for (const [i, s] of [...score.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])) {
    const entry = index.entries[i] as ModuleEntry;
    // A package's inner roots only where the caller runs what it finds (#2024).
    if (
      entry.inner === true
        ? options.inner === undefined || options.inner === false
        : options.inner === "only"
    )
      continue;
    const key = buildKey(entry);
    const first = byBuild.get(key);
    if (first) {
      first.otherBuilds.push(entry);
      continue;
    }
    const twin = (entry.equivalentTo ?? []).map((id) => byId.get(id)).find((h) => h !== undefined);
    if (twin) {
      twin.equivalents.push(entry);
      byId.set(entry.id, twin);
      continue;
    }
    if (hits.length >= k) continue;
    const hit = {
      entry,
      score: s,
      channels: [...(channels.get(i) ?? [])].sort(),
      otherBuilds: [],
      equivalents: [],
    };
    hits.push(hit);
    byBuild.set(key, hit);
    byId.set(entry.id, hit);
  }
  // Equivalents rank by measured speed against the hit, fastest first, then the untimed; size
  // breaks ties (#1342 ask 4: "ranked by measured speed and size").
  return hits.map((h) => {
    const speed: Record<string, number> = {};
    for (const e of h.equivalents) {
      const r = speedVsHit(h.entry, e);
      if (r !== undefined) speed[e.id] = r;
    }
    const sorted = [...h.equivalents].sort(
      (a, b) =>
        (speed[a.id] ?? Number.POSITIVE_INFINITY) - (speed[b.id] ?? Number.POSITIVE_INFINITY) ||
        a.closureTokens - b.closureTokens,
    );
    const { equivalents: _e, ...rest } = portableFirst(h);
    if (sorted.length === 0) return rest;
    return {
      ...rest,
      equivalents: sorted,
      ...(Object.keys(speed).length > 0 ? { equivalentSpeed: speed } : {}),
    };
  });
}

/** A module's source: the root's definition and the rest of its closure, root first. */
export function moduleSource(
  index: ModuleIndex,
  id: string,
): { id: string; source: string }[] | null {
  const entry = index.entries.find((e) => e.id === id);
  if (entry === undefined) return null;
  return entry.closure
    .filter((cid) => index.sources[cid] !== undefined)
    .map((cid) => ({ id: cid, source: index.sources[cid] as string }));
}

/** Parse a serialized index (vectors as arrays of numbers) into a ModuleIndex. */
export function parseModuleIndex(json: unknown): ModuleIndex {
  const o = json as {
    version?: unknown;
    model?: unknown;
    entries?: unknown;
    vectors?: unknown;
    sources?: unknown;
  };
  if (typeof o?.model !== "string" || !Array.isArray(o.entries) || !Array.isArray(o.vectors))
    throw new TypeError("not a module index: needs model, entries and vectors");
  if (o.entries.length !== o.vectors.length)
    throw new TypeError("module index: entries and vectors differ in length");
  return {
    version: typeof o.version === "number" ? o.version : 1,
    model: o.model,
    entries: o.entries as ModuleEntry[],
    vectors: (o.vectors as number[][]).map((v) => Float32Array.from(v)),
    sources: (o.sources ?? {}) as Record<string, string>,
  };
}
