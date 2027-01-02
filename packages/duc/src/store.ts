// SPDX-License-Identifier: Apache-2.0
/**
 * The stored form of an atom's graph (#1279). An implementation is keyed by the pair (the contract's
 * `specHash`, the graph's identity). What is stored is split three ways:
 *
 * - the structure: the canonical graph with no origin text and no links, in the compact encoding,
 *   brotli-compressed. This is what the identity hashes, so it is the same bytes for the same
 *   structure wherever it was lifted from.
 * - the links: each reference's link to a contract (`spec`), a separate record outside identity
 *   (#1275, 2B). The same structure can be linked differently.
 * - the annotations: origin text (the names and source fragments the lifter saw), also outside
 *   identity, and only useful for showing the atom to a person or a model.
 *
 * `unpackGraph` puts the three back together.
 */
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { constants, brotliCompress, brotliCompressSync, brotliDecompressSync } from "node:zlib";
import { readAtFormat } from "./canonical.js";
import { type CompactGraph, decodeGraph, encodeGraph } from "./compact.js";
// The atom library gives operation references their roots (root.ts) as it loads.
import "./operations.js";
import { GRAPH_FORMAT_VERSION, type StoredLink, linkKey, rootedGraph } from "./root.js";
import type { DiamondLabel, DucGraph, DucNode, NodeOrigin } from "./types.js";

export {
  ducBlockRoot,
  GRAPH_FORMAT_VERSION,
  graphRoot,
  recordRoot,
  type RootedGraph,
  rootedGraph,
  type StoredLink,
} from "./root.js";

/**
 * The version of the lifter whose graphs these are. A change to what the lifter produces for the
 * same source (a new construct lifted, a canonical rule) changes identities, so it bumps this: a
 * stored graph from an older lifter is still valid, but relifting its source may give another.
 */
export const LIFTER_VERSION = 91;

export interface PackedGraph {
  /** The graph's root (#1306): its identity, its links and its format version, committed to. */
  readonly root: string;
  /** The graph's identity: the key, with the contract's specHash, of the implementation. */
  readonly identity: string;
  readonly formatVersion: number;
  readonly lifterVersion: number;
  /** The structure, brotli-compressed. */
  readonly structure: Uint8Array;
  readonly links: readonly StoredLink[];
  /** The origin annotations, brotli-compressed, or undefined when the graph has none. */
  readonly annotations?: Uint8Array;
}

/**
 * The brotli quality structures are stored at (#2128). The compressed bytes are not hashed: the
 * identity and the root are computed from the canonical graph before compressing, and a receiver
 * decodes the bytes and recomputes both. Quality 11 (and 9 over 4 MiB, #1652) was most of a large
 * package's shave: on rollup's 731 structures, 1.6 MB of text, 11 takes 2.2 s and 7 takes 65 ms,
 * for 13% more bytes (9 takes 0.46 s for the same size as 7).
 */
export const BROTLI_QUALITY = 7;

function brotliOptions(_bytes: Buffer) {
  return { params: { [constants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY } };
}

const compress = (text: string): Uint8Array => {
  const bytes = Buffer.from(text, "utf8");
  return new Uint8Array(brotliCompressSync(bytes, brotliOptions(bytes)));
};
const brotliCompressAsync = promisify(brotliCompress);
/** compress, on the thread pool: the same bytes, with the main thread free meanwhile. */
const compressAsync = async (text: string): Promise<Uint8Array> => {
  const bytes = Buffer.from(text, "utf8");
  return new Uint8Array(await brotliCompressAsync(bytes, brotliOptions(bytes)));
};
const decompress = (bytes: Uint8Array): string => brotliDecompressSync(bytes).toString("utf8");

/** The structure alone: no origins, no links, and the same for each closure inside. */
function structureOf(g: DucGraph): DucGraph {
  const nodes = g.nodes.map((n): DucNode => {
    const { origin: _origin, diamond, closure, ...rest } = n;
    const out: DucNode = { ...rest };
    if (diamond !== undefined) {
      const { spec: _spec, ...structural } = diamond;
      (out as { diamond?: DiamondLabel }).diamond = structural;
    }
    if (closure !== undefined) (out as { closure?: DucGraph }).closure = structureOf(closure);
    return out;
  });
  return { ...g, nodes };
}

/** The origins of a graph's nodes, by position, with its closures' nested. */
interface Annotations {
  readonly origins: (NodeOrigin | null)[];
  readonly closures: Record<number, Annotations>;
}

function annotationsOf(g: DucGraph): Annotations {
  const closures: Record<number, Annotations> = {};
  g.nodes.forEach((n, i) => {
    if (n.closure !== undefined) closures[i] = annotationsOf(n.closure);
  });
  return { origins: g.nodes.map((n) => n.origin ?? null), closures };
}

/** Pack a graph for the store: its identity, its compressed structure, its links and annotations. */
export function packGraph(graph: DucGraph): PackedGraph {
  const { canonical, identity, links, root } = rootedGraph(graph);
  const notes = annotationsOf(canonical);
  const hasNotes = JSON.stringify(notes).includes('"kind"');
  return {
    root,
    identity,
    formatVersion: GRAPH_FORMAT_VERSION,
    lifterVersion: LIFTER_VERSION,
    structure: compress(JSON.stringify(encodeGraph(structureOf(canonical)))),
    links,
    ...(hasNotes ? { annotations: compress(JSON.stringify(notes)) } : {}),
  };
}

/**
 * packGraph, with the structure and the annotations compressed together on the thread pool (#1652):
 * the same packed graph, byte for byte. The graph is rooted before this returns, so the caller can
 * work on the main thread while the bytes are compressed; a large graph's are most of its packing.
 */
export async function packGraphAsync(graph: DucGraph): Promise<PackedGraph> {
  const { canonical, identity, links, root } = rootedGraph(graph);
  const notes = annotationsOf(canonical);
  const hasNotes = JSON.stringify(notes).includes('"kind"');
  const [structure, annotations] = await Promise.all([
    compressAsync(JSON.stringify(encodeGraph(structureOf(canonical)))),
    hasNotes ? compressAsync(JSON.stringify(notes)) : undefined,
  ]);
  return {
    root,
    identity,
    formatVersion: GRAPH_FORMAT_VERSION,
    lifterVersion: LIFTER_VERSION,
    structure,
    links,
    ...(annotations !== undefined ? { annotations } : {}),
  };
}

function attach(
  g: DucGraph,
  links: ReadonlyMap<string, string>,
  notes: Annotations | undefined,
): DucGraph {
  const nodes = g.nodes.map((n, i): DucNode => {
    let out: DucNode = n;
    const origin = notes?.origins[i];
    if (origin !== undefined && origin !== null) out = { ...out, origin };
    const d = out.diamond;
    const spec = d !== undefined ? links.get(linkKey(d)) : undefined;
    if (d !== undefined && spec !== undefined) out = { ...out, diamond: { ...d, spec } };
    if (out.closure !== undefined)
      out = { ...out, closure: attach(out.closure, links, notes?.closures[i]) };
    return out;
  });
  return { ...g, nodes };
}

/**
 * Decoded structures, by the sha256 of their compressed bytes: a closure, or a listing of every
 * root's closure (`yakcc roots`), reads the same atoms again and again, and decoding was most of
 * its time (2026-12-12: 52% of `collectClosure` on yakcc's seed). A structure is frozen, so one
 * shared between graphs cannot be changed through either; at most STRUCTURE_CACHE of them are kept.
 */
const STRUCTURE_CACHE = 2048;
const structures = new Map<string, DucGraph>();

function decodedStructure(bytes: Uint8Array): DucGraph {
  const key = createHash("sha256").update(bytes).digest("hex");
  const known = structures.get(key);
  if (known !== undefined) {
    // Most recently used last, so the oldest is the first to go.
    structures.delete(key);
    structures.set(key, known);
    return known;
  }
  const graph = deepFreeze(decodeGraph(JSON.parse(decompress(bytes)) as CompactGraph));
  structures.set(key, graph);
  if (structures.size > STRUCTURE_CACHE) {
    const oldest = structures.keys().next().value;
    if (oldest !== undefined) structures.delete(oldest);
  }
  return graph;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value as object)) deepFreeze(v);
  }
  return value;
}

/**
 * The graph a packed implementation stores: the structure, with its links and, when given, its
 * annotations put back. Throws for a format this does not read.
 */
export function unpackGraph(
  packed: Pick<PackedGraph, "formatVersion" | "structure" | "links" | "annotations">,
): DucGraph {
  // Versions 1 to 5 have the same encoding: their structure is read, under the roots they were
  // stored with. Versions 4 (#1760) and 5 (#1953) changed only which operations are chosen and
  // which stay ordered, and 6 (#1825) added a function's name, which a graph stored before has
  // none of; a graph stored before that the current version lifts differently is refused by a
  // receiver, which lifts again (check 3), and is stored again at the current version by shaving
  // its source again (DEC-DUC-FORMAT-001).
  if (
    packed.formatVersion !== GRAPH_FORMAT_VERSION &&
    packed.formatVersion !== 1 &&
    packed.formatVersion !== 2 &&
    packed.formatVersion !== 3 &&
    packed.formatVersion !== 4 &&
    packed.formatVersion !== 5 &&
    packed.formatVersion !== 6 &&
    packed.formatVersion !== 7 &&
    packed.formatVersion !== 8
  )
    throw new Error(
      `graph format ${packed.formatVersion} is not one this reads (${GRAPH_FORMAT_VERSION})`,
    );
  const structure = decodedStructure(packed.structure);
  const links = new Map(packed.links.map((l) => [linkKey(l), l.spec] as const));
  const notes =
    packed.annotations !== undefined
      ? (JSON.parse(decompress(packed.annotations)) as Annotations)
      : undefined;
  const graph = attach(structure, links, notes);
  if (packed.formatVersion !== GRAPH_FORMAT_VERSION) {
    olderFormat.add(graph);
    // Identified by its own format's canonical rules, so a receiver recomputes the identity it was
    // stored under (#2896: format 9's exit rules do not apply to a graph stored before it).
    readAtFormat(graph, packed.formatVersion);
  }
  return graph;
}

/** The graphs unpackGraph read from a format before the current one. */
const olderFormat = new WeakSet<DucGraph>();

/**
 * Whether a graph was read from a format before the current one (DEC-DUC-FORMAT-001, version 8): an
 * emit holds the text it writes of such a graph to what the emitter's own text of it lifts to under
 * the current rules, not to its stored identity, which the current lift need not give.
 */
export function storedAtOlderFormat(graph: DucGraph): boolean {
  return olderFormat.has(graph);
}

/**
 * `to`, a graph made from `from` (a slice of it, or it with parts left out), marked as read from an
 * older format where `from` is (storedAtOlderFormat).
 */
export function sameFormatAs(to: DucGraph, from: DucGraph): DucGraph {
  if (olderFormat.has(from)) olderFormat.add(to);
  return to;
}
