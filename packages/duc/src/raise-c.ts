// SPDX-License-Identifier: Apache-2.0
/**
 * Shaving C (DEC-DUC-OPERATIONS-AS-ATOMS-001, #1329): a C or C++ translation unit's functions raised
 * to atoms. clang parses the unit (its own preprocessor and type checker: macros expanded, every
 * implicit conversion and integer promotion explicit) and dumps its typed AST; each function is
 * written, mechanically, as the TypeScript the lifter reads, with C's meaning on every value:
 *
 * - `int` (32 bits): a number in [-2^31, 2^31); arithmetic wraps (`| 0`, `__ykI32Mul`).
 * - `unsigned int`: a number in [0, 2^32); arithmetic wraps (`>>> 0`); `>>` is logical.
 * - 64-bit integers: bigints, wrapped by the fixed-width leaves (`__ykU64`, `__ykI64`).
 * - `double`: a number; its arithmetic is IEEE 754's, as JavaScript's.
 * - `bool`: a boolean; conversions to and from integers as C's.
 * - a conversion from `double` to an integer truncates; `bit_cast` is the float64-bits leaf.
 * - a call to another function of the unit is a reference by its name: linked, it is that atom.
 *
 * As the Python raiser (#1298), it is total over what it accepts, and refuses anything else with a
 * reason, never guessing a meaning. It is a front end, not a translation by hand: the same unit
 * always raises to the same graphs.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  statfsSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve as resolvePath } from "node:path";
import { gunzipSync, gzipSync, constants as zlibConstants } from "node:zlib";

export class RaiseCError extends Error {}

/** A node of clang's JSON AST: the fields the raiser reads. */
export interface ClangNode {
  readonly kind: string;
  readonly id?: string;
  readonly name?: string;
  readonly opcode?: string;
  readonly castKind?: string;
  readonly value?: string;
  readonly isPostfix?: boolean;
  readonly storageClass?: string;
  readonly valueCategory?: string;
  readonly type?: { readonly qualType: string; readonly desugaredQualType?: string };
  readonly computeLHSType?: { readonly qualType: string; readonly desugaredQualType?: string };
  readonly computeResultType?: { readonly qualType: string; readonly desugaredQualType?: string };
  readonly referencedDecl?: ClangNode;
  readonly init?: string;
  readonly inner?: readonly ClangNode[];
  readonly array_filler?: readonly ClangNode[];
}

/**
 * The functions a unit defines, by name, from clang's AST of it. `filters` select declarations by
 * qualified name (clang's `-ast-dump-filter`), so only the unit's own code is dumped, not its
 * headers'.
 */
/**
 * A unit's AST, dumped once to a file (SQLite's is 725 MB of JSON) and indexed: each declaration,
 * at any depth, by id (one dump, so a reference's id is its declaration's), and the top-level ones
 * in order and by name. A declaration is parsed when it is asked for.
 */
interface UnitIndex {
  readonly path: string;
  /**
   * The dump, open while the index is (the shave of its unit, or until the index is collected):
   * readable even when another process's cache removes the file.
   */
  readonly fd: number;
  /** The top-level declarations, in order. */
  readonly decls: readonly IndexedDecl[];
  readonly byName: ReadonlyMap<string, readonly IndexedDecl[]>;
  readonly byId: ReadonlyMap<string, IndexedDecl>;
  readonly byMangled: ReadonlyMap<string, IndexedDecl>;
  /** A redeclaration's later declaration (`previousDecl` read backward): toward the definition. */
  readonly next: ReadonlyMap<string, string>;
  readonly previous: ReadonlyMap<string, string>;
}
interface IndexedDecl {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly start: number;
  readonly end: number;
  /** A function with a body (a definition). */
  readonly body: boolean;
  readonly mangled?: string | undefined;
  /** A member's class: its id (the enclosing record, or an out-of-line definition's context). */
  readonly parent?: string | undefined;
  /** A record's tag (struct, class, union). */
  readonly tag?: string | undefined;
  /** The function a declaration is inside (a lambda's closure class), if any. */
  readonly owner?: string | undefined;
}

const RECORD_KINDS = new Set(["CXXRecordDecl", "RecordDecl", "ClassTemplateSpecializationDecl"]);
/** A member typedef's kinds: `typedef T U;` and `using U = T;`. */
const TYPEDEF_KINDS = new Set(["TypedefDecl", "TypeAliasDecl"]);

const FUNCTION_KINDS = new Set([
  "FunctionDecl",
  "CXXMethodDecl",
  "CXXConstructorDecl",
  "CXXDestructorDecl",
  "CXXConversionDecl",
]);

/** Each index's open dump, closed once the index is collected. */
const dumpsOpen = new FinalizationRegistry<{ fd: number }>((box) => {
  try {
    if (box.fd >= 0) closeSync(box.fd);
  } catch {
    // closed already
  }
});

/**
 * An index read back from YAKCC_CLANG_CACHE without its dump (#1664): its declarations, and the
 * bytes of the dump a shave of its unit read last time. A read outside them makes the dump (from
 * the cache) and reads it there, so what is read is the dump's bytes either way.
 */
interface SparseDump {
  /** The dump's path in the cache: its index and its slices are kept beside it. */
  readonly kept: string;
  /**
   * Which dump this is (dumpStamp of the one kept, when the index's dump is that one): clang's
   * dumps of one unit differ run to run (each declaration's id is its address), so an index and
   * slices are of one dump only. Undefined: none is kept of it.
   */
  readonly stamp: string | undefined;
  /** The ranges kept, merged and in order, and their bytes, one after another. */
  store:
    | {
        readonly ranges: readonly (readonly [number, number])[];
        /** Where each range's bytes begin in `bytes`. */
        readonly at: readonly number[];
        readonly bytes: Buffer;
      }
    | undefined;
  /** What was read of the dump, to keep. */
  readonly reads: [number, number][];
  /** Opens the dump, made if it is not; set while the index has none open. */
  materialize: (() => number) | undefined;
  readonly box: { fd: number };
}
const sparseDumps = new WeakMap<object, SparseDump>();
/** The most bytes of a dump kept as slices: a shave that reads more keeps none. */
const SLICES_LIMIT = 256 * 2 ** 20;

/** Reads a dump's bytes (readSync's arguments), from its slices when the index has no dump open. */
function readDump(
  ix: Pick<UnitIndex, "fd">,
  buf: Buffer,
  off: number,
  len: number,
  pos: number,
): number {
  const sp = sparseDumps.get(ix);
  if (sp === undefined) return readSync(ix.fd, buf, off, len, pos);
  if (sp.box.fd < 0 && sp.store !== undefined) {
    const { ranges, at, bytes } = sp.store;
    let lo = 0;
    let hi = ranges.length - 1;
    let base = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const r = ranges[mid] as readonly [number, number];
      if (r[1] <= pos) lo = mid + 1;
      else if (r[0] > pos) hi = mid - 1;
      else {
        if (pos + len <= r[1]) base = mid;
        break;
      }
    }
    if (base >= 0) {
      const from = (at[base] as number) + pos - (ranges[base] as readonly [number, number])[0];
      bytes.copy(buf, off, from, from + len);
      sp.reads.push([pos, pos + len]);
      return len;
    }
  }
  if (sp.box.fd < 0) {
    const open = sp.materialize as () => number;
    sp.box.fd = open();
    sp.materialize = undefined;
  }
  const n = readSync(sp.box.fd, buf, off, len, pos);
  sp.reads.push([pos, pos + n]);
  return n;
}

/** Keeps what a shave read of an index's dump beside it in the cache, if more than is kept. */
function keepSlices(ix: object): void {
  const sp = sparseDumps.get(ix);
  if (sp === undefined || sp.reads.length === 0) return;
  const merge = (list: (readonly [number, number])[]): [number, number][] => {
    const out: [number, number][] = [];
    for (const [a, b] of [...list].sort((x, y) => x[0] - y[0])) {
      const last = out[out.length - 1];
      if (last !== undefined && a <= last[1]) last[1] = Math.max(last[1], b);
      else out.push([a, b]);
    }
    return out;
  };
  if (sp.stamp === undefined) return;
  // (Read from its dump: the slices kept by other shaves of the same dump are kept with these.)
  if (sp.store === undefined) sp.store = loadSlices(sp.kept, sp.stamp);
  const kept = sp.store?.ranges ?? [];
  const covered = (a: number, b: number): boolean => kept.some(([s, e]) => s <= a && b <= e);
  if (sp.reads.every(([a, b]) => covered(a, b))) return;
  // (A read outside them opened the dump: every range is read from it.)
  if (sp.box.fd < 0) return;
  const ranges = merge([...kept, ...sp.reads]);
  const total = ranges.reduce((n, [a, b]) => n + b - a, 0);
  if (total > SLICES_LIMIT) return;
  try {
    const bytes = Buffer.alloc(total);
    let at = 0;
    for (const [a, b] of ranges) {
      readSync(sp.box.fd, bytes, at, b - a, a);
      at += b - a;
    }
    const head = Buffer.from(JSON.stringify({ stamp: sp.stamp, ranges }));
    const len = Buffer.alloc(4);
    len.writeUInt32LE(head.length);
    const path = besideDump(sp.kept, "slices", sp.stamp);
    const part = `${path}.${process.pid}.part`;
    writeFileSync(part, gzipSync(Buffer.concat([len, head, bytes]), { level: 1 }));
    renameSync(part, path);
  } catch {
    // (A cache that cannot be written is not one.)
  }
}

/** The slices kept beside a dump in the cache, if any are of the dump `stamp` names. */
function loadSlices(kept: string, stamp: string): SparseDump["store"] {
  try {
    const all = gunzipSync(readFileSync(besideDump(kept, "slices", stamp)));
    const n = all.readUInt32LE(0);
    const head = JSON.parse(all.subarray(4, 4 + n).toString("utf8")) as {
      stamp?: string;
      ranges?: [number, number][];
    };
    if (head.stamp !== stamp || !Array.isArray(head.ranges)) return undefined;
    const ranges = head.ranges;
    const at: number[] = [];
    let sum = 0;
    for (const [a, b] of ranges) {
      at.push(sum);
      sum += b - a;
    }
    return { ranges, at, bytes: all.subarray(4 + n) };
  } catch {
    return undefined;
  }
}

/** A file kept beside a dump in the cache, of the dump `stamp` names (`index`, `slices`). */
function besideDump(kept: string, what: string, stamp: string): string {
  const h = createHash("sha256").update(stamp).digest("hex").slice(0, 16);
  return kept.replace(/\.gz$/, `.${what}-${h}.gz`);
}
/** Which dump a kept one is: its compressed size and its first compressed bytes; none if not kept. */
function dumpStamp(kept: string): string | undefined {
  try {
    const fd = openSync(kept, "r");
    try {
      const size = fstatSync(fd).size;
      const head = Buffer.alloc(Math.min(size, 1 << 16));
      readSync(fd, head, 0, head.length, 0);
      return `${size}:${createHash("sha256").update(head).digest("hex").slice(0, 32)}`;
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}
/** Whether an open dump is the one kept: its first bytes are the kept one's, decompressed. */
function isKeptDump(fd: number, kept: string): boolean {
  try {
    const z = openSync(kept, "r");
    let packed: Buffer;
    try {
      packed = Buffer.alloc(Math.min(fstatSync(z).size, 1 << 18));
      readSync(z, packed, 0, packed.length, 0);
    } finally {
      closeSync(z);
    }
    const start = gunzipSync(packed, { finishFlush: zlibConstants.Z_SYNC_FLUSH });
    const own = Buffer.alloc(Math.min(start.length, 1 << 16));
    const n = readSync(fd, own, 0, own.length, 0);
    return n > 0 && own.subarray(0, n).equals(start.subarray(0, n));
  } catch {
    return false;
  }
}

/**
 * YAKCC_CLANG_CACHE=<dir>: what clang writes for a unit (a dump, its layouts, its IR), kept and
 * read back by what it is computed from: the toolchain, the command, and the unit's preprocessed
 * text (`clang -E`, its headers in it). A change to the front end changes none of these, so a
 * second shave of the same sources (a CI job's, with the cache restored) runs clang only for -E.
 * Unset, clang is run each time.
 */
const unitTexts = new Map<string, string>();
function unitTextKey(clang: string, args: readonly string[], file: string): string {
  // (Remembered for the process by the command and the file as last changed: a header changed
  // while a process runs, under a file that did not, is not seen.)
  const st = statSync(file);
  const k = JSON.stringify([clang, args, file, st.size, st.mtimeMs]);
  let h = unitTexts.get(k);
  if (h === undefined) {
    h = createHash("sha256")
      .update(
        execFileSync(clang, [...args, "-E", file], {
          maxBuffer: 1 << 30,
          stdio: ["ignore", "pipe", "ignore"],
        }),
      )
      .digest("hex");
    unitTexts.set(k, h);
  }
  return h;
}
/**
 * Where YAKCC_CLANG_CACHE keeps clang's output for `what` (a command over `file`, or a probe of it
 * named by what it asks) over `file`; undefined when unset.
 */
function keptPath(
  clang: string,
  args: readonly string[],
  file: string,
  what: readonly string[],
): string | undefined {
  const dir = process.env.YAKCC_CLANG_CACHE;
  if (dir === undefined || dir === "") return undefined;
  const key = createHash("sha256")
    .update(JSON.stringify([toolchainOf(clang), what, unitTextKey(clang, args, file)]))
    .digest("hex")
    .slice(0, 40);
  return join(dir, key.slice(0, 2), `${key}.gz`);
}
/**
 * `compute()`, clang's output for `what` over `file` (see keptPath), kept by YAKCC_CLANG_CACHE.
 * For a probe whose command names a temporary file: `what` names what it asks instead.
 */
function keptText(
  clang: string,
  args: readonly string[],
  file: string,
  what: readonly string[],
  compute: () => string,
): string {
  const path = keptPath(clang, args, file, what);
  if (path === undefined) return compute();
  try {
    return gunzipSync(readFileSync(path)).toString("utf8");
  } catch {
    // not kept yet
  }
  const out = compute();
  try {
    mkdirSync(dirname(path), { recursive: true });
    const part = `${path}.${process.pid}.part`;
    writeFileSync(part, gzipSync(out, { level: 1 }));
    renameSync(part, path);
  } catch {
    // (A cache that cannot be written is not one: the output stands.)
  }
  return out;
}
/** clang's output for `argv`, a command over `file` compiled with `args` (see YAKCC_CLANG_CACHE). */
export function clangCached(
  clang: string,
  args: readonly string[],
  file: string,
  argv: readonly string[],
): string {
  return keptText(clang, args, file, argv, () =>
    execFileSync(clang, [...argv], {
      encoding: "utf8",
      maxBuffer: 1 << 30,
      stdio: ["ignore", "pipe", "ignore"],
    }),
  );
}

/**
 * The toolchain a clang command means: its version and the GCC installation (whose libstdc++
 * and headers it compiles against) it selects. A dump depends on them as much as on its file.
 */
const toolchains = new Map<string, string>();
function toolchainOf(clang: string): string {
  let t = toolchains.get(clang);
  if (t === undefined) {
    // (clang -v writes them to stderr.)
    const r = spawnSync(clang, ["-v"], { encoding: "utf8" });
    t = `${r.stderr ?? ""}`
      .split("\n")
      .filter((l) => /version|^Selected/.test(l))
      .join("\n");
    toolchains.set(clang, t);
  }
  return t;
}

/** Dump a unit's AST to a file and index its declarations. */
export function indexUnit(clang: string, args: readonly string[], file: string): UnitIndex {
  // One dump per unit (its command and its file, as last changed), kept in a shared cache and
  // reused: SQLite's is 725 MB, and a process that ends without its exit handlers (a test
  // worker) would leave one behind each run. Dumps unused for a day are removed.
  const dir = join(tmpdir(), "yakcc-ast");
  mkdirSync(dir, { recursive: true });
  const st = statSync(file);
  const key = createHash("sha256")
    .update(JSON.stringify([clang, toolchainOf(clang), args, file, st.size, st.mtimeMs]))
    .digest("hex")
    .slice(0, 32);
  // (With YAKCC_CLANG_CACHE, the dump made from the one kept there, or kept there when made, by
  // the kept one's key: an index or slices kept are of that dump, see keptPath below.)
  const argv = [...args, "-fsyntax-only", "-Xclang", "-ast-dump=json", file];
  const keptDump = keptPath(clang, args, file, argv);
  const path = join(
    dir,
    `${keptDump !== undefined ? `kept-${keptDump.replace(/^.*\//, "").replace(/\.gz$/, "")}` : key}.json`,
  );
  // (And past 8 GB in all, the least recently used: ICU's 456 dumps are 80 MB each, node/src's
  // up to 350 MB, and two shaves at once must fit a session's disk.)
  const kept: { file: string; size: number; used: number }[] = [];
  for (const old of readdirSync(dir))
    try {
      const o = statSync(join(dir, old));
      const used = Math.max(o.atimeMs, o.mtimeMs);
      // (A partial dump an hour old is a killed process's: one takes under a minute.)
      if (Date.now() - used > (old.endsWith(".part") ? 3_600_000 : 86_400_000))
        rmSync(join(dir, old), { force: true });
      else if (old.endsWith(".json")) kept.push({ file: join(dir, old), size: o.size, used });
    } catch {
      // another process's, gone
    }
  let total = kept.reduce((n, k) => n + k.size, 0);
  // And the disk's free space kept above a reserve, the size of the largest dump kept and 4 GB
  // more (#1896): a CI runner has about 14 GB free, and the nightly's runner died when this cache
  // and a shard's other files filled it (V8's units dump 0.6 to 2.7 GB each). YAKCC_AST_CACHE_GB
  // lowers the cap.
  const capGb = Number(process.env.YAKCC_AST_CACHE_GB);
  const cap = Number.isFinite(capGb) && capGb > 0 ? Math.min(capGb, 8) * 2 ** 30 : 8 * 2 ** 30;
  let free = Number.POSITIVE_INFINITY;
  try {
    const fs = statfsSync(dir);
    free = fs.bavail * fs.bsize;
  } catch {
    // no statfs here: the cap alone
  }
  const reserve = 4 * 2 ** 30 + kept.reduce((m, k) => Math.max(m, k.size), 0);
  for (const k of kept.sort((a, b) => a.used - b.used)) {
    if (total <= cap && free >= reserve) break;
    // (Not one used in the last minute: another process may be between finding it and opening
    // it. Once open, it stays readable.)
    if (k.file === path || Date.now() - k.used < 60_000) continue;
    rmSync(k.file, { force: true });
    total -= k.size;
    free += k.size;
  }
  // (With YAKCC_CLANG_CACHE, a dump is also kept there by what it is computed from, compressed,
  // and read back from there: the local cache above is keyed by the file's time, which a fresh
  // checkout changes. Its index and the slices of it a shave read are kept beside it.)
  const dump = (): void => {
    const part = `${path}.${process.pid}.part`;
    const out = openSync(part, "w");
    try {
      if (keptDump !== undefined && existsSync(keptDump))
        execFileSync("gzip", ["-dc", keptDump], { stdio: ["ignore", out, "ignore"] });
      else
        execFileSync(clang, argv, {
          stdio: ["ignore", out, "ignore"],
          maxBuffer: 1 << 30,
        });
    } finally {
      closeSync(out);
    }
    if (keptDump !== undefined && !existsSync(keptDump))
      try {
        mkdirSync(dirname(keptDump), { recursive: true });
        const kpart = `${keptDump}.${process.pid}.part`;
        const z = openSync(kpart, "w");
        try {
          execFileSync("gzip", ["-1", "-c", part], { stdio: ["ignore", z, "ignore"] });
        } finally {
          closeSync(z);
        }
        renameSync(kpart, keptDump);
      } catch {
        // (A cache that cannot be written is not one: the dump stands.)
      }
    renameSync(part, path);
  };
  const open = (): number => {
    if (!existsSync(path)) dump();
    else {
      // (Used now: kept before older ones.)
      const now = new Date();
      try {
        utimesSync(path, now, now);
      } catch {
        // removed meanwhile by another process: made again below
      }
    }
    // (Opened once, and kept: removed by another process before this, made again.)
    let fd: number;
    try {
      fd = openSync(path, "r");
    } catch {
      dump();
      fd = openSync(path, "r");
    }
    // A dump larger than the cache's cap is not kept (#1896: one of V8's units dumps 5.3 GB): it
    // is unlinked now, while open, and its space comes back when the index lets go of it.
    try {
      if (fstatSync(fd).size > cap) rmSync(path, { force: true });
    } catch {
      // gone already
    }
    return fd;
  };
  const decls: IndexedDecl[] = [];
  const byName = new Map<string, IndexedDecl[]>();
  const byId = new Map<string, IndexedDecl>();
  const byMangled = new Map<string, IndexedDecl>();
  const next = new Map<string, string>();
  const previous = new Map<string, string>();
  /** A declaration indexed, in the dump's order (the same whether read from the dump or kept). */
  const accept = (d: IndexedDecl, top: boolean, before: string | undefined): void => {
    // A template's specialization is dumped in full once, and as a reference elsewhere.
    const seen = byId.get(d.id);
    if (seen !== undefined && seen.end - seen.start > d.end - d.start) return;
    byId.set(d.id, d);
    if (d.mangled !== undefined && d.body) byMangled.set(d.mangled, d);
    if (before !== undefined) {
      next.set(before, d.id);
      previous.set(d.id, before);
    }
    if (top) decls.push(d);
    const named = byName.get(d.name);
    if (named === undefined) byName.set(d.name, [d]);
    else named.push(d);
  };
  type KeptDecl = [
    string,
    string,
    string,
    number,
    number,
    0 | 1,
    string | null,
    string | null,
    string | null,
    string | null,
    0 | 1,
    string | null,
  ];

  const made = (
    box: { fd: number },
    materialize: (() => number) | undefined,
    stamp: string | undefined,
  ): UnitIndex => {
    const ix: UnitIndex = {
      path,
      get fd() {
        return box.fd;
      },
      decls,
      byName,
      byId,
      byMangled,
      next,
      previous,
    };
    if (keptDump !== undefined)
      sparseDumps.set(ix, {
        kept: keptDump,
        stamp,
        store:
          materialize !== undefined && stamp !== undefined
            ? loadSlices(keptDump, stamp)
            : undefined,
        reads: [],
        materialize,
        box,
      });
    // (Closed when the shave that opened it is done, see shaveCUnit; one made outside a shave,
    // when it is collected. Never both: an fd closed twice may be another file's by then.)
    dumpsOpen.register(ix, box, ix);
    openIndexes.push(ix);
    return ix;
  };
  // Kept in the cache, and no dump here: the index as kept, its dump made only if a shave reads
  // what was not kept of it.
  const stampNow = keptDump !== undefined ? dumpStamp(keptDump) : undefined;
  if (keptDump !== undefined && stampNow !== undefined && !existsSync(path)) {
    const indexPath = besideDump(keptDump, "index", stampNow);
    let stored: KeptDecl[] | undefined;
    try {
      const k = JSON.parse(gunzipSync(readFileSync(indexPath)).toString("utf8")) as {
        stamp?: string;
        decls?: KeptDecl[];
      };
      // (Of the dump kept now, or of none.)
      stored = k.stamp === stampNow && Array.isArray(k.decls) ? k.decls : undefined;
    } catch {
      stored = undefined;
    }
    if (stored !== undefined) {
      for (const [
        id,
        kind,
        name,
        start,
        end,
        body,
        mangled,
        parent,
        tag,
        owner,
        top,
        before,
      ] of stored)
        accept(
          {
            id,
            kind,
            name,
            start,
            end,
            body: body === 1,
            mangled: mangled ?? undefined,
            parent: parent ?? undefined,
            tag: tag ?? undefined,
            owner: owner ?? undefined,
          },
          top === 1,
          before ?? undefined,
        );
      // (The dump made for a read outside the slices is the kept one, decompressed: checked,
      // since another process may have kept another meanwhile.)
      return made(
        { fd: -1 },
        () => {
          const fd = open();
          if (dumpStamp(keptDump as string) !== stampNow || !isKeptDump(fd, keptDump as string)) {
            closeSync(fd);
            throw new RaiseCError(
              `${file}: the dump kept in YAKCC_CLANG_CACHE changed while its index was read`,
            );
          }
          return fd;
        },
        stampNow,
      );
    }
  }
  const fd = open();
  // (This dump's stamp, if it is the one kept: an index and slices are kept only of that one.)
  const stamp =
    keptDump !== undefined && dumpStamp(keptDump) !== undefined && isKeptDump(fd, keptDump)
      ? dumpStamp(keptDump)
      : undefined;
  const indexPath =
    keptDump !== undefined && stamp !== undefined
      ? besideDump(keptDump, "index", stamp)
      : undefined;
  const keep: KeptDecl[] | undefined =
    indexPath !== undefined && !existsSync(indexPath) ? [] : undefined;
  // The open containers: an object's start, its id, kind, name and previous declaration as they
  // are read, whether a child of it is a body; an array is null.
  interface Frame {
    start: number;
    key: string | undefined;
    expectKey: boolean;
    id?: string;
    kind?: string;
    name?: string;
    previous?: string;
    mangled?: string;
    context?: string;
    tag?: string;
    body: boolean;
  }
  const stack: (Frame | null)[] = [];
  // For each open array, the key it is the value of: a declaration is an element of an `inner`
  // (a reference to one, `"referencedDecl": {"id", "kind", "name"}`, is not).
  const arrayKeys: (string | undefined)[] = [];
  let functions = 0; // open function declarations: their locals are not indexed
  let ok = false;
  try {
    const size = fstatSync(fd).size;
    const chunk = Buffer.alloc(1 << 24);
    let inString = false;
    let escaped = false;
    let text: number[] | undefined; // a string's bytes, when it may be a key or a wanted value
    for (let at = 0; at < size; ) {
      const n = readSync(fd, chunk, 0, chunk.length, at);
      for (let i = 0; i < n; i++) {
        const c = chunk[i] as number;
        // A string not read (most of a dump's bytes): to its closing quote at once.
        if (inString && text === undefined && !escaped) {
          let q = chunk.indexOf(0x22, i);
          while (q !== -1) {
            let k = q - 1;
            while (k >= i && chunk[k] === 0x5c) k--;
            if ((q - 1 - k) % 2 === 0) break;
            q = chunk.indexOf(0x22, q + 1);
          }
          if (q === -1) {
            let k = n - 1;
            while (k >= i && chunk[k] === 0x5c) k--;
            escaped = (n - 1 - k) % 2 === 1;
            i = n;
            continue;
          }
          // (Its closing quote: the string ends, nothing of it kept.)
          inString = false;
          i = q;
          continue;
        }
        if (inString) {
          if (escaped) escaped = false;
          else if (c === 0x5c) escaped = true;
          else if (c === 0x22) {
            inString = false;
            const top = stack[stack.length - 1];
            if (top !== null && top !== undefined && text !== undefined) {
              const value = Buffer.from(text).toString("utf8");
              if (top.expectKey) top.key = value;
              else if (top.key === "id" && top.id === undefined) top.id = value;
              else if (top.key === "kind" && top.kind === undefined) {
                top.kind = value === VAR_INSTANCE ? "VarDecl" : value;
                if (FUNCTION_KINDS.has(value)) functions++;
              } else if (top.key === "name" && top.name === undefined) top.name = value;
              else if (top.key === "previousDecl" && top.previous === undefined)
                top.previous = value;
              else if (top.key === "mangledName" && top.mangled === undefined) top.mangled = value;
              else if (top.key === "parentDeclContextId" && top.context === undefined)
                top.context = value;
              else if (top.key === "tagUsed" && top.tag === undefined) top.tag = value;
            }
            text = undefined;
            continue;
          }
          if (text !== undefined && text.length < 4096) text.push(c);
          continue;
        }
        if (c === 0x22) {
          inString = true;
          const top = stack[stack.length - 1];
          text =
            top !== null &&
            top !== undefined &&
            (top.expectKey ||
              [
                "id",
                "kind",
                "name",
                "previousDecl",
                "mangledName",
                "parentDeclContextId",
                "tagUsed",
              ].includes(top.key ?? ""))
              ? []
              : undefined;
        } else if (c === 0x3a) {
          const top = stack[stack.length - 1];
          if (top !== null && top !== undefined) top.expectKey = false;
        } else if (c === 0x2c) {
          const top = stack[stack.length - 1];
          if (top !== null && top !== undefined) {
            top.expectKey = true;
            top.key = undefined;
          }
        } else if (c === 0x7b)
          stack.push({ start: at + i, key: undefined, expectKey: true, body: false });
        else if (c === 0x5b) {
          const top = stack[stack.length - 1];
          arrayKeys.push(top === null || top === undefined ? undefined : top.key);
          stack.push(null);
        } else if (c === 0x7d || c === 0x5d) {
          const f = stack.pop();
          if (f === null) arrayKeys.pop();
          if (f === null || f === undefined) continue;
          if (FUNCTION_KINDS.has(f.kind ?? "")) functions--;
          const inInner =
            stack[stack.length - 1] === null && arrayKeys[arrayKeys.length - 1] === "inner";
          if (!inInner) continue;
          // The body of the function whose `inner` this object is in.
          const parent = stack[stack.length - 2];
          if (f.kind === "CompoundStmt" && parent !== null && parent !== undefined)
            parent.body = true;
          if (f.id === undefined || f.kind === undefined || !/Decl$/.test(f.kind)) continue;
          const top = stack.length === 2;
          // A local is not indexed; a function or a record inside a function (a lambda's) is.
          if (!top && functions > 0 && !FUNCTION_KINDS.has(f.kind) && !RECORD_KINDS.has(f.kind))
            continue;
          // (A declaration a friend declaration holds is not the befriending class's: clang dumps a
          // class template's specializations under its first declaration, which may be a friend in
          // a class, `template <class D, class S, class P> friend class PrimitiveArrayBase;` in
          // V8's `FactoryBase<Factory>`; it is in the namespace the class is in.)
          let enclosing: string | undefined;
          for (let k = stack.length - 1; k >= 0 && enclosing === undefined; k--) {
            const o = stack[k];
            if (o === null || o === undefined) continue;
            if (o.kind === "FriendDecl") break;
            if (RECORD_KINDS.has(o.kind ?? "")) enclosing = o.id;
          }
          let owner: string | undefined;
          for (let k = stack.length - 1; k >= 0 && owner === undefined; k--) {
            const o = stack[k];
            if (o !== null && o !== undefined && FUNCTION_KINDS.has(o.kind ?? "")) owner = o.id;
          }
          const d: IndexedDecl = {
            id: f.id,
            kind: f.kind,
            name: f.name ?? "",
            start: f.start,
            end: at + i + 1,
            body: f.body,
            mangled: f.mangled,
            parent: f.context ?? enclosing,
            tag: f.tag,
            owner,
          };
          accept(d, top, f.previous);
          keep?.push([
            d.id,
            d.kind,
            d.name,
            d.start,
            d.end,
            d.body ? 1 : 0,
            d.mangled ?? null,
            d.parent ?? null,
            d.tag ?? null,
            d.owner ?? null,
            top ? 1 : 0,
            f.previous ?? null,
          ]);
        }
      }
      at += n;
    }
    ok = true;
  } finally {
    if (!ok) closeSync(fd);
  }
  if (keep !== undefined && indexPath !== undefined)
    try {
      mkdirSync(dirname(indexPath), { recursive: true });
      const part = `${indexPath}.${process.pid}.part`;
      writeFileSync(part, gzipSync(JSON.stringify({ stamp, decls: keep }), { level: 1 }));
      renameSync(part, indexPath);
    } catch {
      // (A cache that cannot be written is not one: the index stands.)
    }
  return made({ fd }, undefined, stamp);
}

/** A table's own entry for a name from the source: a type or function named `toString` or
 * `__proto__` finds nothing, as any name the table lacks (#1667). */
function ownEntry<T>(table: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

/** Itanium's mangling of C++'s fundamental types, as clang spells them (a type_info's name). */
const FUNDAMENTAL_MANGLING: Readonly<Record<string, string>> = {
  void: "v",
  bool: "b",
  char: "c",
  "signed char": "a",
  "unsigned char": "h",
  short: "s",
  "unsigned short": "t",
  int: "i",
  "unsigned int": "j",
  long: "l",
  "unsigned long": "m",
  "long long": "x",
  "unsigned long long": "y",
  __int128: "n",
  "unsigned __int128": "o",
  float: "f",
  double: "d",
  "long double": "e",
  wchar_t: "w",
  char8_t: "Du",
  char16_t: "Ds",
  char32_t: "Di",
  "std::nullptr_t": "Dn",
};
/** The functions that do not return: a call of one ends its statement's path. */
/** Whether a function's type (C++) says it throws nothing: `noexcept`, `noexcept(true)`, `throw()`. */
function nonThrowing(type: string): boolean {
  return /(?:\bnoexcept(?:\(true\))?|\bthrow\(\))$/.test(type.trim());
}
const NO_RETURN = new Set(["__builtin_unreachable", "__builtin_trap", "abort", "exit", "_Exit"]);

/** The name of the function a call statement calls directly (`__builtin_trap()`'s), if any. */
function calleeName(s: ClangNode): string | undefined {
  if (s.kind !== "CallExpr") return undefined;
  let callee = s.inner?.[0];
  while (callee?.kind === "ImplicitCastExpr" || callee?.kind === "ParenExpr")
    callee = callee.inner?.[0];
  if (callee?.kind !== "DeclRefExpr") return undefined;
  return (callee as { referencedDecl?: { name?: string } }).referencedDecl?.name;
}

/**
 * Whether C can reach the end of a statement (it completes normally). False only when each path
 * through it returns, jumps away, calls a function that does not return, or loops for ever; true
 * whenever that is not plain from its shape.
 */
function completes(s: ClangNode): boolean {
  const kids = s.inner ?? [];
  switch (s.kind) {
    case "ReturnStmt":
    case "GotoStmt":
    case "CXXThrowExpr":
      return false;
    case "CompoundStmt": {
      // (Its end is reached only from its last statement: no break leaves a block.)
      const last = kids.filter((k) => k.kind !== "NullStmt").at(-1);
      return last === undefined || completes(last);
    }
    case "LabelStmt":
    case "AttributedStmt":
    case "CaseStmt":
    case "DefaultStmt":
      // (A case's or default's statement is its last child, after a case's value.)
      return kids.length === 0 || completes(kids[kids.length - 1] as ClangNode);
    case "SwitchStmt": {
      // Its end is reached when no case matches (no default), when its body falls off its end,
      // or when a break leaves it.
      const body = kids[kids.length - 1];
      return body === undefined || !hasDefault(body) || completes(body) || breaksOut(body);
    }
    case "IfStmt": {
      if ((s as { hasElse?: boolean }).hasElse !== true) return true;
      const [then, otherwise] = kids.slice(-2) as [ClangNode, ClangNode];
      return completes(then) || completes(otherwise);
    }
    case "ExprWithCleanups":
    case "ParenExpr":
    case "CStyleCastExpr":
    case "ImplicitCastExpr":
      return kids.length !== 1 || completes(kids[0] as ClangNode);
    case "CallExpr": {
      let callee = kids[0];
      while (callee?.kind === "ImplicitCastExpr" || callee?.kind === "ParenExpr")
        callee = callee.inner?.[0];
      const name = (callee as { referencedDecl?: { name?: string } } | undefined)?.referencedDecl
        ?.name;
      return callee?.kind !== "DeclRefExpr" || !NO_RETURN.has(name ?? "");
    }
    case "ForStmt":
    case "WhileStmt":
    case "DoStmt":
      // (A do's body is its first child; a for's and a while's, their last.)
      return !(forEver(s) && !breaksOut(s.kind === "DoStmt" ? kids[0] : kids[kids.length - 1]));
    default:
      return true;
  }
}

/** A loop whose condition is absent (`for (;;)`) or a nonzero integer literal (`while (1)`). */
function forEver(s: ClangNode): boolean {
  const kids = s.inner ?? [];
  // (ForStmt's inner: init, condition variable, condition, increment, body, absent ones as {};
  // WhileStmt's: its condition before its body; DoStmt's: its body, then its condition.)
  let c = s.kind === "ForStmt" ? kids[2] : s.kind === "WhileStmt" ? kids[kids.length - 2] : kids[1];
  if (s.kind === "ForStmt" && (c === undefined || c.kind === undefined)) return true;
  while (c?.kind === "ImplicitCastExpr" || c?.kind === "ParenExpr") c = c.inner?.[0];
  return (
    c?.kind === "IntegerLiteral" &&
    (c as { value?: string }).value !== undefined &&
    BigInt((c as { value: string }).value) !== 0n
  );
}

/** Whether a switch's body has its own default (not one of a switch inside it). */
function hasDefault(s: ClangNode): boolean {
  if (s.kind === "DefaultStmt") return true;
  if (s.kind === "SwitchStmt") return false;
  return (s.inner ?? []).some(hasDefault);
}

/** Whether a break in a loop's body leaves that loop (one not inside a loop or switch of its own). */
function breaksOut(s: ClangNode | undefined): boolean {
  if (s === undefined) return false;
  if (s.kind === "BreakStmt") return true;
  if (["ForStmt", "WhileStmt", "DoStmt", "SwitchStmt"].includes(s.kind)) return false;
  return (s.inner ?? []).some(breaksOut);
}

/** Whether reading a `<=>` operand has no effect (it may be read more than once). */
function threeWayPure(n: ClangNode): boolean {
  return [
    "DeclRefExpr",
    "ImplicitCastExpr",
    "ParenExpr",
    "MemberExpr",
    "ArraySubscriptExpr",
    "CStyleCastExpr",
    "IntegerLiteral",
    "FloatingLiteral",
    "CharacterLiteral",
    "CXXBoolLiteralExpr",
    "CXXThisExpr",
    "YkText",
  ].includes(n.kind) ||
    (n.kind === "UnaryOperator" && ["*", "&", "-", "+", "~", "!"].includes(n.opcode ?? ""))
    ? (n.inner ?? []).every(threeWayPure)
    : false;
}

/**
 * C++20's `a <=> b` of two scalars as the library's comparison category constants chosen by
 * comparing them: `a < b ? C::less : a == b ? C::equal : C::greater` (floats: `a > b ? C::greater
 * : C::unordered`, a partial ordering). The constants are the library's own static members, so
 * their representation is its. The operands are read more than once: ones whose reading has an
 * effect are read once into temporaries first (see place).
 */
function threeWay(e: ClangNode): ClangNode {
  const [a, b] = (e.inner ?? []) as [ClangNode, ClangNode];
  const name = (e.type?.desugaredQualType ?? e.type?.qualType ?? "").replace(
    /^(?:const )?(?:struct |class )?/,
    "",
  );
  const cat = /(?:^|::)(strong|weak|partial)_ordering$/.exec(name)?.[1];
  if (cat === undefined || a === undefined || b === undefined)
    throw new RaiseCError(`"<=>" of ${name}`);
  if (!threeWayPure(a) || !threeWayPure(b)) throw new RaiseCError(`"<=>" of operands with effects`);
  const ref = (member: string): ClangNode => {
    const r = unitStaticMember(name, member);
    if (r === undefined) throw new RaiseCError(`"<=>": ${name}::${member} not found`);
    return r;
  };
  const test = (opcode: string): ClangNode =>
    ({
      kind: "BinaryOperator",
      opcode,
      type: { qualType: "bool" },
      valueCategory: "prvalue",
      inner: [a, b],
    }) as unknown as ClangNode;
  const pick = (c: ClangNode, x: ClangNode, y: ClangNode): ClangNode =>
    ({
      kind: "ConditionalOperator",
      type: { qualType: `const ${name}` },
      valueCategory: "lvalue",
      inner: [c, x, y],
    }) as unknown as ClangNode;
  const floating = [a, b].some((x) =>
    /^(?:const )?(?:float|double|long double)$/.test(x.type?.qualType ?? ""),
  );
  const last = floating ? pick(test(">"), ref("greater"), ref("unordered")) : ref("greater");
  return pick(
    test("<"),
    ref("less"),
    pick(test("=="), ref(cat === "strong" ? "equal" : "equivalent"), last),
  );
}

/** The longest string V8 makes: a declaration's JSON longer than this is not read whole. */
const STRING_LIMIT =
  // (YAKCC_RAISE_STRING_LIMIT: lower, for a test to reach what is past it with a small unit.)
  Number(process.env.YAKCC_RAISE_STRING_LIMIT) > 0
    ? Number(process.env.YAKCC_RAISE_STRING_LIMIT)
    : 0x1fffffe8;

/** The node standing for an initializer too long to read (see oversizedDecl). */
const OVERSIZED_INIT = "YkOversizedInitializer";

/** Clang node kinds of classes, whose members an oversized one's are read one by one. */
const OVERSIZED_RECORDS = new Set([
  "CXXRecordDecl",
  "RecordDecl",
  "ClassTemplateSpecializationDecl",
  "ClassTemplatePartialSpecializationDecl",
]);

/**
 * A declaration whose JSON is longer than a string (V8's `Builtins`, a gigabyte of clang's tree,
 * for its `kBuiltinCount`, `0 BUILTIN_LIST(+1 ...)`, each `+1` a macro expansion's locations): its
 * own fields, read up to its children; then a class's children, each read on its own (one as long
 * again, the same way), and a variable's initializer as OVERSIZED_INIT, whose value
 * constexprValue takes from clang (a constant integer) or refuses. Anything else is refused.
 */
export function oversizedDecl(
  ix: Pick<UnitIndex, "fd">,
  d: Pick<IndexedDecl, "kind" | "name" | "start" | "end">,
): ClangNode {
  const size = d.end - d.start;
  const refuse = (why: string): never => {
    throw new RaiseCError(
      `${d.kind} ${d.name}: ${size} bytes of clang's JSON, longer than a string${why}`,
    );
  };
  const record = OVERSIZED_RECORDS.has(d.kind);
  if (d.kind !== "VarDecl" && !record) refuse("");
  // One pass over its bytes: where `"inner"` is, at the top level of its object, and each of its
  // elements' ranges.
  const children: [number, number][] = [];
  let cut = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let key: number[] | undefined;
  let child = -1;
  let inner = false;
  let pending = -1;
  const chunk = Buffer.alloc(Math.min(size, 1 << 24));
  for (let at = d.start; at < d.end; ) {
    const n = readDump(ix, chunk, 0, Math.min(chunk.length, d.end - at), at);
    if (n <= 0) break;
    for (let i = 0; i < n; i++) {
      const c = chunk[i] as number;
      if (inString) {
        if (escaped) escaped = false;
        else if (c === 0x5c) escaped = true;
        else if (c === 0x22) {
          inString = false;
          // (A key, when a colon follows it.)
          if (key !== undefined && Buffer.from(key).toString("utf8") === "inner" && depth === 1)
            pending = at + i - 6 - d.start;
          key = undefined;
        } else if (key !== undefined && key.length < 8) key.push(c);
        continue;
      }
      if (pending >= 0 && c !== 0x20 && c !== 0x0a && c !== 0x0d && c !== 0x09) {
        if (c === 0x3a) {
          cut = pending;
          inner = true;
        }
        pending = -1;
      }
      if (c === 0x22) {
        inString = true;
        key = depth === 1 && cut < 0 ? [] : undefined;
      } else if (c === 0x7b || c === 0x5b) {
        if (inner && depth === 2 && c === 0x7b) child = at + i;
        depth++;
      } else if (c === 0x7d || c === 0x5d) {
        depth--;
        if (inner && depth === 2 && child >= 0 && c === 0x7d) {
          children.push([child, at + i + 1]);
          child = -1;
        }
      }
    }
    // (A variable's children are not read: only where they begin.)
    if (cut >= 0 && !record) break;
    at += n;
  }
  if (cut < 0) refuse(", its children not found");
  const b = Buffer.alloc(cut);
  readDump(ix, b, 0, cut, d.start);
  const head = parseClang(`${b.toString("utf8").replace(/,\s*$/, "")}}`);
  if (!record) return { ...head, inner: [{ kind: OVERSIZED_INIT } as ClangNode] } as ClangNode;
  return {
    ...head,
    inner: children.map(([start, end]) => {
      if (end - start < STRING_LIMIT) {
        const t = Buffer.alloc(end - start);
        readDump(ix, t, 0, t.length, start);
        return parseClang(t.toString("utf8"));
      }
      const k = Buffer.alloc(Math.min(end - start, 4096));
      readDump(ix, k, 0, k.length, start);
      const text = k.toString("utf8");
      const field = (f: string): string => new RegExp(`"${f}":\\s*"([^"]*)"`).exec(text)?.[1] ?? "";
      return oversizedDecl(ix, { kind: field("kind"), name: field("name"), start, end });
    }),
  } as ClangNode;
}

/** One indexed declaration, parsed. */
function readDecl(ix: UnitIndex, d: IndexedDecl): ClangNode {
  if (d.end - d.start >= STRING_LIMIT) return oversizedDecl(ix, d);
  const b = Buffer.alloc(d.end - d.start);
  readDump(ix, b, 0, b.length, d.start);
  const text = b.toString("utf8");
  if (text.includes('"SourceLocExpr"') || text.includes('"TypeTraitExpr"'))
    sourceLocations(ix, d.start, text);
  return parseClang(text);
}

/** Each index's declarations by the record they are members of (built when first asked). */
const membersByIndex = new WeakMap<UnitIndex, Map<string, IndexedDecl[]>>();

/**
 * A record's own member declarations of the given kinds, parsed one by one, without reading the
 * record whole: V8's `Builtins` is over 512 MiB of JSON, more than a string holds. Its own: one
 * inside another of its members (an alias template's `TypeAliasDecl`) is not.
 */
function membersOf(ix: UnitIndex, record: IndexedDecl, kinds: ReadonlySet<string>): ClangNode[] {
  let byParent = membersByIndex.get(ix);
  if (byParent === undefined) {
    byParent = new Map();
    for (const d of ix.byId.values()) {
      if (d.parent === undefined) continue;
      const list = byParent.get(d.parent);
      if (list === undefined) byParent.set(d.parent, [d]);
      else list.push(d);
    }
    for (const list of byParent.values()) list.sort((a, b) => a.start - b.start);
    membersByIndex.set(ix, byParent);
  }
  const inside = (byParent.get(record.id) ?? []).filter(
    (d) => d.start > record.start && d.end <= record.end,
  );
  return inside
    .filter((d) => kinds.has(d.kind))
    .filter((d) => !inside.some((o) => o !== d && o.start <= d.start && d.end <= o.end))
    .map((d) => readDecl(ix, d));
}

/**
 * Where each `__builtin_LINE()`/`__builtin_FILE()` (clang's SourceLocExpr, glibc's C++ `assert`)
 * is, by node id: the file and line its expansion begins at, and that begin's offset when it is
 * in a macro (its value is where the macro's invocation ends). Clang's JSON leaves out a
 * location's file and line when they are the previous location's, so they are read in the
 * dump's order, from the last ones written before the declaration. `presumed` when a `#line`
 * makes the file or line clang reports another than the one it read.
 */
interface SourceLoc {
  readonly file: string | undefined;
  readonly line: number | undefined;
  readonly macro: boolean;
  readonly offset: number | undefined;
  readonly presumed: boolean;
}
const sourceLocs = new Map<string, SourceLoc>();
/** Where each type trait (`__is_pod(T)`, clang's TypeTraitExpr) is written, by node id. */
const traitLocs = new Map<
  string,
  { file: string | undefined; begin: number | undefined; end: number | undefined }
>();

/**
 * The value of a type trait of the unit's types, as clang evaluates it (a probe compiled with the
 * unit), or undefined when the probe does not compile. Set by the unit being shaved.
 */
let unitTraitValue: (trait: string) => boolean | undefined = () => undefined;

/**
 * A variable template's parameters' names (`is_same_v`'s `_Tp`, `_Up`), by its name and its number
 * of arguments; undefined when the unit has none, or more than one that differ. Set by the unit.
 */
let unitTemplateParams: (name: string, count: number) => readonly string[] | undefined = () =>
  undefined;

/**
 * A name in a variable template's instance being raised (`std::is_same_v<int, long>`, read in a
 * constant): its template's parameter's argument, `_Tp` the type `int`.
 */
function instanceArgument(name: string): string | undefined {
  for (const c of [...raisingConstants].reverse()) {
    const args = (c.inner ?? []).filter((k) => k.kind === "TemplateArgument");
    if (args.length === 0) continue;
    const at = unitTemplateParams(c.name ?? "", args.length)?.indexOf(name) ?? -1;
    if (at >= 0) return args[at]?.type?.qualType;
  }
  return undefined;
}

/**
 * A type trait's value (`__is_pod(_ValueType)` in libstdc++'s std::rotate). Clang's JSON gives
 * neither the trait nor its types nor the value, so its text is read from the source, each type
 * named there resolved through the function's local typedefs (its instance's types), and the trait
 * of those types evaluated by clang with the unit. Refused when a name is not a local typedef or a
 * builtin type, or the trait is written in a macro.
 */
function typeTraitValue(e: ClangNode): boolean {
  const at = e.id === undefined ? undefined : traitLocs.get(e.id);
  if (at?.file === undefined || at.begin === undefined || at.end === undefined)
    throw new RaiseCError("a type trait whose text is not found (in a macro)");
  // (Its file as the dump left it can be another header's: see typeTraitText.)
  const text = typeTraitText(at.file, at.begin, at.end, unitIncludes);
  const m = TRAIT_TEXT.exec(text);
  if (m === null) throw new RaiseCError(`the type trait ${JSON.stringify(text)}`);
  const resolved = (m[2] as string).replace(/\b[A-Za-z_]\w*\b/g, (name) => {
    const local = localTypedefs.get(name);
    if (local !== undefined) return local;
    if (TRAIT_WORDS.has(name)) return name;
    const argument = instanceArgument(name);
    if (argument !== undefined) return argument;
    throw new RaiseCError(`the type trait ${JSON.stringify(text)}: ${name} not resolved`);
  });
  const v = unitTraitValue(`${m[1]}(${resolved})`);
  if (v === undefined) throw new RaiseCError(`the type trait ${JSON.stringify(text)}`);
  return v;
}

const TRAIT_TEXT = /^(__\w+)\s*\(([\s\S]*)\)$/;

/** A list's items split at its top-level commas (`pair<A, B>, C`: two). */
export function topLevelArguments(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "<" || c === "(" || c === "[") depth++;
    else if (c === ">" || c === ")" || c === "]") depth--;
    else if (c === "," && depth === 0) {
      out.push(text.slice(from, i).trim());
      from = i + 1;
    }
  }
  const last = text.slice(from).trim();
  if (last !== "" || out.length > 0) out.push(last);
  return out;
}

/**
 * A type trait's text, `__is_same(_Tp, _Up)`: in its file from its begin to its end; else, when
 * that is no trait (the file clang's dump left as the last one written is another header's), at
 * the same offsets in the unit's headers, where every one that has a trait there has the same.
 * Otherwise its file's text, which is refused.
 */
export function typeTraitText(
  file: string,
  begin: number,
  end: number,
  headers: () => readonly string[],
): string {
  const text = sliceOf(file, begin, end);
  if (TRAIT_TEXT.test(text)) return text;
  const found = new Set(
    headers()
      .map((f) => sliceOf(f, begin, end))
      .filter((t) => TRAIT_TEXT.test(t)),
  );
  return found.size === 1 ? ([...found][0] as string) : text;
}

/** A file's text from one offset to another ("" when it cannot be read). */
function sliceOf(file: string, begin: number, end: number): string {
  try {
    return readFileSync(file, "utf8").slice(begin, end);
  } catch {
    return "";
  }
}

/** The files the unit being shaved includes (its headers). Set by the unit. */
let unitIncludes: () => readonly string[] = () => [];

/** The words a type trait's types may be written with besides typedefs: builtin types. */
const TRAIT_WORDS = new Set([
  "void",
  "bool",
  "char",
  "signed",
  "unsigned",
  "short",
  "int",
  "long",
  "float",
  "double",
  "const",
  "volatile",
  "wchar_t",
  "char8_t",
  "char16_t",
  "char32_t",
]);

/**
 * Whether the text before `at` ends with `"includedFrom": {` (and whitespace): read backward from
 * it, not matched from the text's start, which for a megabyte read back is most of a C++ unit's raise.
 */
function afterIncludedFrom(text: string, at: number): boolean | undefined {
  let k = at - 1;
  const space = (c: string | undefined): boolean =>
    c === " " || c === "\n" || c === "\t" || c === "\r";
  while (k >= 0 && space(text[k])) k--;
  if (k < 0) return undefined;
  if (text[k] !== "{") return false;
  k--;
  while (k >= 0 && space(text[k])) k--;
  const key = '"includedFrom":';
  // (Undefined where what would be the key runs past the text's start: an earlier read decides.)
  if (k + 1 < key.length) return undefined;
  return text.slice(k + 1 - key.length, k + 1) === key;
}

/**
 * The state of a dump before `start`: the last file and line written, and whether any location
 * was presumed (`#line`), read backward from it a `chunk` at a time. `read(from, length)` gives
 * the dump's text there. A key whose context begins before a chunk (`"includedFrom": {` then
 * `"file":` across the boundary) is left to the earlier chunk, which reads past its own end.
 */
export function locationBefore(
  read: (from: number, length: number) => string,
  start: number,
  chunk = 1 << 20,
): { file: string | undefined; line: number | undefined; presumed: boolean } {
  let file: string | undefined;
  let line: number | undefined;
  let presumed = false;
  for (let end = start; end > 0 && (file === undefined || line === undefined); ) {
    const from = Math.max(0, end - chunk);
    const back = read(from, Math.min(end - from + 4096, start - from));
    const keys = [
      ...back.matchAll(/"(file|line|presumedFile|presumedLine)": ("(?:[^"\\]|\\.)*"|\d+)/g),
    ];
    for (let i = keys.length - 1; i >= 0; i--) {
      const [, key, value] = keys[i] as RegExpMatchArray;
      if (key === "presumedFile" || key === "presumedLine") presumed = true;
      else if (key === "line" && line === undefined) line = Number(value);
      else if (key === "file" && file === undefined) {
        // (Not an include's: `"includedFrom": { "file": ... }`.)
        const included = afterIncludedFrom(back, (keys[i] as RegExpMatchArray).index ?? 0);
        if (included === undefined && from > 0) continue;
        if (included !== true) file = JSON.parse(value as string) as string;
      }
    }
    if (from === 0) break;
    end = from;
  }
  return { file, line, presumed };
}

function sourceLocations(ix: UnitIndex, start: number, text: string): void {
  // (The state before the declaration: the last file and line written, backward from it.)
  let { file, line, presumed } = locationBefore((from, length) => {
    const b = Buffer.alloc(length);
    const n = readDump(ix, b, 0, length, from);
    return b.subarray(0, n).toString("utf8");
  }, start);
  // Forward through the declaration, in the dump's order: at each SourceLocExpr, its range's
  // begin applied to the state (a macro's: its spelling's, then its expansion's).
  const apply = (l: Record<string, unknown> | undefined): void => {
    if (l === undefined) return;
    if (typeof l.file === "string") file = l.file;
    if (typeof l.line === "number") line = l.line;
    if (l.presumedFile !== undefined || l.presumedLine !== undefined) presumed = true;
  };
  const token =
    /"(id|kind|file|line|presumedFile|presumedLine|includedFrom)": ("(?:[^"\\]|\\.)*"|-?\d+|\{)/g;
  let id = "";
  let included = false;
  for (let m = token.exec(text); m !== null; m = token.exec(text)) {
    const key = m[1] as string;
    const value = m[2] as string;
    if (key === "id") id = JSON.parse(value) as string;
    else if (key === "includedFrom") included = true;
    else if (key === "presumedFile" || key === "presumedLine") presumed = true;
    else if (key === "file") {
      if (included) included = false;
      else file = JSON.parse(value) as string;
    } else if (key === "line") line = Number(value);
    else if (key === "kind" && value === '"TypeTraitExpr"') {
      // (Where its text is: the file it begins in, from its begin to its end token's end.)
      const r = /"range":\s*/g;
      r.lastIndex = token.lastIndex;
      const at = r.exec(text);
      if (at === null) continue;
      const [range] = readJsonValue(text, r.lastIndex) as [
        { begin?: Record<string, unknown>; end?: Record<string, unknown> },
        number,
      ];
      const begin = range.begin ?? {};
      const end = range.end ?? {};
      const macro = begin.expansionLoc !== undefined || end.expansionLoc !== undefined;
      let at0 = file;
      if (!macro && typeof begin.file === "string") at0 = begin.file;
      traitLocs.set(id, {
        file: macro ? undefined : at0,
        begin: begin.offset as number | undefined,
        end:
          typeof end.offset === "number" && typeof end.tokLen === "number"
            ? end.offset + end.tokLen
            : undefined,
      });
    } else if (key === "kind" && value === '"SourceLocExpr"') {
      const r = /"range":\s*/g;
      r.lastIndex = token.lastIndex;
      const at = r.exec(text);
      if (at === null) continue;
      const [range] = readJsonValue(text, r.lastIndex) as [
        { begin?: Record<string, unknown> },
        number,
      ];
      const begin = range.begin ?? {};
      const macro = begin.expansionLoc !== undefined;
      const saved: { file: string | undefined; line: number | undefined; presumed: boolean } = {
        file,
        line,
        presumed,
      };
      if (macro) {
        apply(begin.spellingLoc as Record<string, unknown>);
        apply(begin.expansionLoc as Record<string, unknown>);
      } else apply(begin);
      const where = (macro ? begin.expansionLoc : begin) as { offset?: number };
      sourceLocs.set(id, { file, line, macro, offset: where.offset, presumed });
      // (The scan reads these keys again, in order: the state is what it was.)
      ({ file, line, presumed } = saved);
    }
  }
}

/**
 * A `__builtin_LINE()` or `__builtin_FILE()`'s value, as clang computes it: the line, or the file,
 * where the expansion holding it ends (in a macro, its invocation's closing parenthesis). Throws
 * for the others (`__builtin_COLUMN`, `__builtin_FUNCTION`, `std::source_location`), and where
 * clang's report is not the file it read (`#line`).
 */
function sourceLocValue(e: ClangNode): { line: number } | { file: string } {
  const begin = (e as { range?: { begin?: Record<string, unknown> } }).range?.begin ?? {};
  const spelled = (begin.spellingLoc ?? begin) as { tokLen?: number };
  const type = e.type?.qualType ?? "";
  const which =
    spelled.tokLen === 14 && type === "unsigned int"
      ? "line"
      : spelled.tokLen === 14 && type === "const char *"
        ? "file"
        : undefined;
  const at = e.id === undefined ? undefined : sourceLocs.get(e.id);
  if (which === undefined || at === undefined)
    throw new RaiseCError("the expression SourceLocExpr is not raised yet");
  if (at.presumed || at.file === undefined || at.line === undefined)
    throw new RaiseCError("a SourceLocExpr whose file or line a #line changes");
  if (which === "file") return { file: at.file };
  if (!at.macro) return { line: at.line };
  // In a macro: the line its invocation ends on, from the source (`assert(\n x)`).
  if (at.offset === undefined) throw new RaiseCError("a SourceLocExpr in a macro, its offset");
  const src = readFileSync(at.file, "utf8");
  return { line: at.line + newlinesIn(src.slice(at.offset, invocationEnd(src, at.offset))) };
}

const newlinesIn = (s: string): number => s.split("\n").length - 1;

/** Where a macro's invocation at `at` (its name) ends: after its arguments' `)`, or its name. */
function invocationEnd(src: string, at: number): number {
  const name = /^[A-Za-z_]\w*/.exec(src.slice(at));
  if (name === null) throw new RaiseCError("a SourceLocExpr in a macro not invoked by name");
  let i = at + name[0].length;
  const skip = (): void => {
    for (;;) {
      if (/\s/.test(src[i] ?? "")) i++;
      else if (src.startsWith("/*", i)) i = src.indexOf("*/", i + 2) + 2;
      else if (src.startsWith("//", i)) i = src.indexOf("\n", i);
      else if (src.startsWith("\\\n", i)) i += 2;
      else return;
      if (i < 1) throw new RaiseCError("a SourceLocExpr's macro invocation, unterminated");
    }
  };
  skip();
  if (src[i] !== "(") return at + name[0].length;
  let depth = 0;
  for (; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'") {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === "\\") i++;
    } else if (src.startsWith("/*", i)) i = src.indexOf("*/", i + 2) + 1;
    else if (src.startsWith("//", i)) i = src.indexOf("\n", i);
    else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i;
    if (i < 0) break;
  }
  throw new RaiseCError("a SourceLocExpr's macro invocation, unterminated");
}

/**
 * A piece of clang's JSON AST, parsed. Documentation comments are left out, and each C11
 * _Generic (resolved by clang at compile time) becomes the association clang selected.
 */
/**
 * A variable template's instance (`std::is_same_v<T, int>`, read in a class template's constant):
 * a variable, with its initializer, as any other.
 */
const VAR_INSTANCE = "VarTemplateSpecializationDecl";

function parseClang(source: string): ClangNode {
  const text = source.includes(VAR_INSTANCE)
    ? source.replaceAll(`"kind": "${VAR_INSTANCE}"`, '"kind": "VarDecl"')
    : source;
  const comments = text.includes('"FullComment"');
  const generic = text.includes('"GenericSelectionExpr"');
  if (!comments && !generic) return JSON.parse(text) as ClangNode;
  return JSON.parse(text, (_k, v: unknown) => {
    if (comments && Array.isArray(v))
      return v.some((x) => (x as { kind?: string } | null)?.kind === "FullComment")
        ? v.filter((x) => (x as { kind?: string } | null)?.kind !== "FullComment")
        : v;
    // C11's _Generic is resolved by clang at compile time: it is the association clang selected.
    if (generic && (v as ClangNode | null)?.kind === "GenericSelectionExpr") {
      const chosen = (v as ClangNode).inner?.find(
        (a) => (a as { selected?: boolean }).selected === true,
      );
      const result = chosen?.inner?.[chosen.inner.length - 1];
      if (result === undefined)
        throw new RaiseCError("a _Generic selection with no association selected");
      return result;
    }
    return v;
  }) as ClangNode;
}

/** A declaration's definition (its body), through its redeclarations, by id. */
function definitionIn(ix: UnitIndex, id: string): IndexedDecl | undefined {
  // Back to the first declaration, then forward through every later one.
  let first = id;
  for (let guard = 0; ix.previous.has(first) && guard < 1000; guard++)
    first = ix.previous.get(first) as string;
  for (let at: string | undefined = first, guard = 0; at !== undefined && guard < 1000; guard++) {
    const d = ix.byId.get(at);
    if (d?.body) return d;
    at = ix.next.get(at);
  }
  return undefined;
}

/** A declaration's symbol (its mangled name), from any of its declarations in the index. */
function symbolIn(ix: UnitIndex, id: string): string | undefined {
  let first = id;
  for (let guard = 0; ix.previous.has(first) && guard < 1000; guard++)
    first = ix.previous.get(first) as string;
  for (let at: string | undefined = first, guard = 0; at !== undefined && guard < 1000; guard++) {
    const m = ix.byId.get(at)?.mangled;
    if (m !== undefined) return m;
    at = ix.next.get(at);
  }
  return undefined;
}

/** clang's output for `args` (an AST dump). */
export function clangDump(
  clang: string,
  args: readonly string[],
  /** The unit it is over and the unit's own arguments: kept by YAKCC_CLANG_CACHE. */
  unit?: { readonly args: readonly string[]; readonly file: string },
): string {
  if (unit !== undefined) return clangCached(clang, unit.args, unit.file, args);
  return execFileSync(clang, [...args], {
    encoding: "utf8",
    maxBuffer: 1 << 30,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

export function clangFunctions(
  file: string,
  filters: readonly string[],
  args: readonly string[] = [],
  clang = "clang++",
): Map<string, ClangNode> {
  const out = new Map<string, ClangNode>();
  for (const filter of filters) {
    const json = clangDump(
      clang,
      [
        ...args,
        "-fsyntax-only",
        "-Xclang",
        "-ast-dump=json",
        "-Xclang",
        `-ast-dump-filter=${filter}`,
        file,
      ],
      { args, file },
    );
    // The filtered dump is a sequence of JSON values, one per matching declaration.
    let i = 0;
    while (i < json.length) {
      while (i < json.length && /\s/.test(json[i] as string)) i++;
      if (i >= json.length) break;
      const [node, next] = readJsonValue(json, i);
      i = next;
      const n = node as ClangNode;
      if (n.kind === "FunctionDecl" && n.name !== undefined && body(n) !== undefined)
        out.set(n.name, n);
    }
  }
  return out;
}

/** One JSON value starting at `at`, and where it ends. */
function readJsonValue(text: string, at: number): [unknown, number] {
  let depth = 0;
  let inString = false;
  for (let i = at; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") {
      depth--;
      if (depth === 0) return [parseClang(text.slice(at, i + 1)), i + 1];
    }
  }
  throw new RaiseCError("clang's AST dump ended inside a value");
}

/**
 * An initializer list's explicit items. clang's JSON puts a list that has an array filler (the
 * value of the elements past the list: zero) as `array_filler: [filler, ...items]`, with no
 * `inner`.
 */
const initItems = (n: ClangNode): readonly ClangNode[] =>
  (n.array_filler !== undefined ? n.array_filler.slice(1) : (n.inner ?? [])).map(unbrace);

/** A character array's string in braces (`char x[16] = {"0123.."}`) is the string. */
const unbrace = (n: ClangNode): ClangNode => {
  if (n.kind !== "InitListExpr" || n.array_filler !== undefined) return n;
  const only = n.inner?.length === 1 ? (n.inner[0] as ClangNode) : undefined;
  if (only?.kind === "StringLiteral" && /\[\d*\]$/.test(n.type?.qualType ?? "")) return only;
  // A scalar in braces (C++'s `uint64_t v{a | b}`) is its value; empty braces, zero.
  let scalar = false;
  try {
    const k = ctype(n.type).k;
    scalar = k !== "rec" && k !== "arr";
  } catch {
    scalar = false;
  }
  if (!scalar) return n;
  return only ?? ({ kind: "ImplicitValueInitExpr", type: n.type } as ClangNode);
};

/** A variable declaration's initializer: its child that is not an attribute (`__attribute__((visibility))` comes first). */
const initOf = (d: ClangNode): ClangNode | undefined => {
  // (A variable template's instance lists its template's arguments first.)
  const i = (d.inner ?? []).find(
    (c) => !c.kind.endsWith("Attr") && c.kind !== "FullComment" && c.kind !== "TemplateArgument",
  );
  return i === undefined ? undefined : (constexprValue(d, i) ?? unbrace(i));
};

/**
 * The value clang computed for a constant the unit defines, by its mangled name: the initializer
 * of its global in the unit's LLVM IR (`internal constant [256 x i8] c"..."`), or undefined when
 * the IR has none. Set by the unit being shaved.
 */
let unitConstantIR: (mangled: string) => string | undefined = () => undefined;

/**
 * The value clang computes for an integer constant the unit can name, by its mangled name: a probe
 * compiled with the unit, `extern "C" const long long __yk_value = (long long)(name);`, its IR's
 * initializer. Undefined when the probe does not compile (a private member). Set by the unit.
 */
let unitConstantValue: (mangled: string) => bigint | undefined = () => undefined;

/** How deep an expression nests, counted without recursion (V8's `+1 +1 ...` chains). */
function depthOf(n: ClangNode, limit: number): number {
  let deepest = 0;
  const stack: [ClangNode, number][] = [[n, 1]];
  while (stack.length > 0) {
    const [at, d] = stack.pop() as [ClangNode, number];
    if (d > deepest) deepest = d;
    if (deepest > limit) return deepest;
    for (const k of at.inner ?? []) stack.push([k, d + 1]);
  }
  return deepest;
}

/** Deeper than this, a constant's initializer is not raised but its value taken from clang. */
const DEEP_CONSTANT = 64;

/** Words that spell a builtin type, which no typedef of a unit names. */
const BUILTIN_TYPE_WORDS = new Set([
  "_Bool",
  "bool",
  "char",
  "wchar_t",
  "char8_t",
  "char16_t",
  "char32_t",
  "short",
  "int",
  "long",
  "signed",
  "unsigned",
  "float",
  "double",
  "void",
  "__int128",
]);

const CALLS = /"kind":\s*"(?:CallExpr|CXXMemberCallExpr|CXXOperatorCallExpr)"/;
const folded = new WeakMap<ClangNode, ClangNode | null>();

/**
 * A `constexpr` variable whose initializer calls functions (V8's `kOneByteCharFlags`, 256 calls of
 * `BuildOneByteCharFlags` that C++ evaluates as it compiles): its value as clang evaluated it, the
 * initializer of its global in the unit's IR, as a literal of its type: an integer, or an array of
 * integers. Otherwise (no calls, another type, not in the IR: a scalar clang folds where it is read
 * has no global) undefined: the initializer is raised.
 */
function constexprValue(d: ClangNode, init: ClangNode): ClangNode | undefined {
  const memo = folded.get(d);
  if (memo !== undefined) return memo ?? undefined;
  let out: ClangNode | undefined;
  const mangled = (d as { mangledName?: string }).mangledName;
  if ((d as { constexpr?: boolean }).constexpr === true && mangled !== undefined) {
    let t: CType | undefined;
    try {
      t = ctype(d.type);
    } catch {
      t = undefined;
    }
    const intKind = (x: CType | undefined): boolean =>
      x !== undefined && /^(?:bool|[iu](?:8|16|32|64))$/.test(x.k);
    const element = t?.k === "arr" ? t.of : t;
    // (An integer whose initializer nests too deep to raise, V8's `kBuiltinsReferenceCount`, a
    // macro's `+1` for each builtin, or is too long to read: its value as clang computes it.)
    if (
      intKind(t) &&
      (init.kind === OVERSIZED_INIT || depthOf(init, DEEP_CONSTANT) > DEEP_CONSTANT)
    ) {
      const v = unitConstantValue(mangled);
      if (v !== undefined) {
        const bits = (t as CType).k === "bool" ? 1 : Number((t as CType).k.slice(1));
        const signed = (t as CType).k.startsWith("i");
        out = {
          kind: "IntegerLiteral",
          type: { qualType: cTypeName(t as CType) },
          value: String(signed ? BigInt.asIntN(bits, v) : BigInt.asUintN(Math.max(bits, 1), v)),
        } as unknown as ClangNode;
      }
    } else if (intKind(element) && CALLS.test(JSON.stringify(init))) {
      const ir = unitConstantIR(mangled);
      const values = ir === undefined ? undefined : irIntegers(ir);
      const elemType = { qualType: cTypeName(element as CType) };
      const lit = (v: bigint): ClangNode =>
        ({ kind: "IntegerLiteral", type: elemType, value: String(v) }) as unknown as ClangNode;
      const bits = (element as CType).k === "bool" ? 1 : Number((element as CType).k.slice(1));
      const signed = (element as CType).k.startsWith("i");
      const asType = (v: bigint): bigint =>
        signed ? BigInt.asIntN(bits, v) : BigInt.asUintN(Math.max(bits, 1), v);
      if (values !== undefined && t?.k === "arr" && values.length === t.size)
        out = {
          kind: "InitListExpr",
          type: d.type,
          inner: values.map((v) => lit(asType(v))),
        } as unknown as ClangNode;
      else if (values !== undefined && t?.k !== "arr" && values.length === 1)
        out = lit(asType(values[0] as bigint));
    }
  }
  if (out === undefined && init.kind === OVERSIZED_INIT)
    throw new RaiseCError(
      `${d.name}: an initializer longer than a string, not a constant integer clang evaluates`,
    );
  folded.set(d, out ?? null);
  return out;
}

/** The C name of an integer kind, for a literal's type. */
function cTypeName(t: CType): string {
  const names: Record<string, string> = {
    bool: "bool",
    i8: "signed char",
    u8: "unsigned char",
    i16: "short",
    u16: "unsigned short",
    i32: "int",
    u32: "unsigned int",
    i64: "long long",
    u64: "unsigned long long",
  };
  return names[t.k] ?? "int";
}

/**
 * The integers of an LLVM IR constant: `i32 7`, `[3 x i8] c"\01\02a"`, `[2 x i16] [i16 1, i16 -2]`,
 * `[4 x i32] zeroinitializer`. Undefined for anything else (a record, a float, an expression).
 */
export function irIntegers(text: string): bigint[] | undefined {
  const t = text.trim();
  const scalar = /^i\d+ (-?\d+|true|false)$/.exec(t);
  if (scalar !== null)
    return [scalar[1] === "true" ? 1n : scalar[1] === "false" ? 0n : BigInt(scalar[1] as string)];
  const arr = /^\[(\d+) x i(\d+)\] (.*)$/s.exec(t);
  if (arr === null) return undefined;
  const n = Number(arr[1]);
  const body = (arr[3] as string).trim();
  if (body === "zeroinitializer") return Array.from({ length: n }, () => 0n);
  if (body.startsWith('c"') && body.endsWith('"') && arr[2] === "8") {
    const bytes: bigint[] = [];
    const str = body.slice(2, -1);
    for (let i = 0; i < str.length; i++) {
      if (str[i] === "\\" && /^[0-9A-Fa-f]{2}$/.test(str.slice(i + 1, i + 3))) {
        bytes.push(BigInt(Number.parseInt(str.slice(i + 1, i + 3), 16)));
        i += 2;
      } else bytes.push(BigInt(str.charCodeAt(i)));
    }
    return bytes.length === n ? bytes : undefined;
  }
  if (body.startsWith("[") && body.endsWith("]")) {
    const items = body
      .slice(1, -1)
      .split(",")
      .map((x) => x.trim());
    const out: bigint[] = [];
    for (const item of items) {
      const m = /^i\d+ (-?\d+|true|false)$/.exec(item);
      if (m === null) return undefined;
      out.push(m[1] === "true" ? 1n : m[1] === "false" ? 0n : BigInt(m[1] as string));
    }
    return out.length === n ? out : undefined;
  }
  return undefined;
}

/**
 * A variable's type. (One a class template's scope spells, `std::unordered_map<std::string,
 * OptionInfo> &` of a range-for's `auto &`, which clang gives without a desugared type: its
 * initializer's, which has the instance's, `..OptionsParser<Opts>::OptionInfo>`.)
 */
const varType = (d: ClangNode): ClangNode["type"] => {
  const t = d.type;
  if (t === undefined || t.desugaredQualType !== undefined) return t;
  const init = initOf(d);
  const it = init?.type;
  if (it?.desugaredQualType === undefined) return t;
  const plain = (x: string): string =>
    x
      .replace(/\s*&&?$/, "")
      .replace(/^const /, "")
      .replace(/\s+/g, "");
  if (plain(t.qualType) !== plain(it.qualType)) return t;
  const ref = /\s*(&&?)$/.exec(t.qualType)?.[1];
  const cv = /^const /.test(t.qualType) && !/^const /.test(it.desugaredQualType) ? "const " : "";
  return {
    ...t,
    desugaredQualType: `${cv}${it.desugaredQualType}${ref === undefined ? "" : ` ${ref}`}`,
  };
};

const body = (fn: ClangNode): ClangNode | undefined =>
  fn.inner?.find((c) => c.kind === "CompoundStmt");

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * The value kinds the raiser represents (LP64): C's integers by width and sign, double, bool,
 * arrays, pointers (an address: an integer in the flat byte memory of the memory leaves), function
 * pointers (the function itself), and records (structs and unions, by clang's layout).
 */
type CType =
  | { readonly k: "f64" }
  | { readonly k: "f32" }
  | { readonly k: "i8" }
  | { readonly k: "u8" }
  | { readonly k: "i16" }
  | { readonly k: "u16" }
  | { readonly k: "i32" }
  | { readonly k: "u32" }
  | { readonly k: "i64" }
  | { readonly k: "u64" }
  // (GCC's and clang's 128-bit integers, `__int128`: SQLite's 64x64 multiplications.)
  | { readonly k: "i128" }
  | { readonly k: "u128" }
  | { readonly k: "bool" }
  | { readonly k: "void" }
  | { readonly k: "fn" }
  | { readonly k: "ptr"; readonly to: CType }
  | { readonly k: "rec"; readonly name: string }
  | { readonly k: "arr"; readonly of: CType; readonly size?: number };

const F64: CType = { k: "f64" };

/** A record's layout as clang computes it for the target: size, alignment, each field's offset. */
export interface RecordLayout {
  readonly size: number;
  readonly align: number;
  /** C++: each base class's offset (by its record key), and the vtable pointer's. */
  readonly bases?: ReadonlyMap<string, number>;
  readonly vptr?: number;
  /** A union (the dump's own tag: a name's spelled tag may be another, and a lookup ignores it). */
  readonly union?: true;
  /**
   * Its data size where it is less than its size (C++: a class whose tail padding a derived
   * class's members can take): what an assignment of it copies.
   */
  readonly dsize?: number;
  /**
   * Its unnamed fields (a lambda's captures), each by its offset and type as the dump prints it:
   * what a record's bytes hold, for evidence; no member expression names them.
   */
  readonly unnamed?: readonly { readonly offset: number; readonly type: string }[];
  /** Each field's byte offset and type; a bit-field also its first bit (from the record's start) and width. */
  readonly fields: ReadonlyMap<
    string,
    {
      readonly offset: number;
      readonly type: string;
      readonly bit?: { readonly start: number; readonly width: number };
    }
  >;
}
/**
 * A class's vtable group as clang dumps it (Itanium's): its rows (offset-to-top, RTTI, entries; a
 * secondary table's entry with the `this` adjustment its thunk makes), and each subobject's
 * address point, by its offset in the object, as a row index.
 */
interface VtableGroup {
  readonly rows: { readonly text: string; adjust?: number }[];
  readonly points: { readonly offset: number; readonly row: number }[];
}
/** The type a typedef names, as clang spells it, when the unit has the typedef. */
export type TypedefResolver = (name: string) => string | undefined;
/** A record's layout by its name (`struct P`), when clang laid it out. */
export type LayoutResolver = (name: string) => RecordLayout | undefined;

// The unit being raised: its typedefs (a function's own are added as it is raised) and layouts.
let unitTypedef: TypedefResolver = () => undefined;
/** A class's static data member, as a reference to it (C++, by the class's last name; indexed units). */
let unitStaticMember: (record: string, member: string) => ClangNode | undefined = () => undefined;
let unitLayout: LayoutResolver = () => undefined;
// Whether the unit is parsed with -mlong-double-64 (long double is IEEE double).
let unitLongDouble64 = false;
/**
 * Whether the unit's target is ILP32 (32-bit arm, i386): a pointer and a long are 4 bytes, where
 * every other target here is LP64.
 */
let unitPointer32 = false;
/** The unit's variable-argument model (UnitTypes.vaModel), while one of its functions is raised. */
let unitVaModel: VaModel | undefined;
/** The unit's enumeration constants, by name (UnitTypes.enumValue). */
let unitEnumValue: (name: string, id?: string) => bigint | undefined = () => undefined;
/** The unit's classes (UnitTypes.cxx). */
let unitCxx: CxxUnit | undefined;
/**
 * The namespaces of the function being raised: a class named without its namespaces is looked up
 * from them outward (C++'s unqualified lookup), when several namespaces have a class of the name.
 */
let contextSpaces = "";
/** The unit's offsetof values (UnitTypes.offsetOf). */
let unitOffsetOf: (e: ClangNode, fn?: ClangNode) => number | undefined = () => undefined;
/** The declarations being raised, innermost last (a function, a static in it): an offsetof's, in a
 * large unit, is found in the innermost that has it. */
let raisingFn: ClangNode | undefined;
/**
 * Of records alike but for the arguments of a class template that scopes them
 * (`OptionsParser<Opts>::OptionInfo`, `OptionsParser<Opts2>::OptionInfo`), the ones the function
 * being raised is of: each such argument's name in its symbol (`OptionsParserINS1_5Opts2EE`).
 */
/**
 * The argument lists of each instance of a class template the symbol of the function being raised
 * names, by the template's name (`_Hash_node_value` in `_Hashtable_base<..>::_M_key_equals(..,
 * _Hash_node_value<.., true> const&)`: `[[.., "true"]]`), as c++filt spells them.
 */
const demangledSymbols = new Map<string, string>();
function symbolInstances(template: string): string[][] {
  const symbol = (raisingFn as { mangledName?: string } | undefined)?.mangledName ?? "";
  if (symbol === "" || !/^[A-Za-z_]\w*$/.test(template)) return [];
  let text = demangledSymbols.get(symbol);
  if (text === undefined) {
    try {
      text = execFileSync("c++filt", [symbol], { encoding: "utf8" }).trim();
    } catch {
      text = "";
    }
    demangledSymbols.set(symbol, text);
  }
  const out: string[][] = [];
  for (const m of text.matchAll(new RegExp(`\\b${template}<`, "g"))) {
    const from = (m.index ?? 0) + m[0].length;
    let depth = 1;
    let i = from;
    for (; i < text.length && depth > 0; i++) {
      if (text[i] === "<") depth++;
      else if (text[i] === ">") depth--;
    }
    if (depth === 0) out.push(splitTemplateArgs(text.slice(from, i - 1)));
  }
  return out;
}

function ofRaisingSymbol(keys: readonly string[]): string[] {
  const symbol = (raisingFn as { mangledName?: string } | undefined)?.mangledName ?? "";
  if (symbol === "") return [];
  // (Each scoping argument's place in the symbol: none, not of this function.)
  const at = (k: string): number => {
    let first = Number.POSITIVE_INFINITY;
    for (const m of k.matchAll(/\b[A-Za-z_]\w*<([^<>]*(?:<[^<>]*>[^<>]*)*)>::\w+/g))
      for (const a of splitTemplateArgs(m[1] as string)) {
        const name = a.trim().split("::").pop()?.replace(/\W/g, "") ?? "";
        if (name === "" || /^\d+$/.test(name)) continue;
        const i = symbol.indexOf(`${name.length}${name}`);
        if (i < 0) return -1;
        first = Math.min(first, i);
      }
    return first;
  };
  const mine = keys.filter((k) => at(k) >= 0);
  if (mine.length <= 1) return mine;
  // (Several, a function of `OptionsParser<Opts>` whose arguments name `Opts2` too: the one its
  // own class names, first in its symbol.)
  const best = Math.min(...mine.map(at));
  const first = mine.filter((k) => at(k) === best);
  return first.length === 1 ? first : mine;
}
let raisingOuter: ClangNode[] = [];
let unitAsmText: (s: ClangNode, fn?: ClangNode) => string | undefined = () => undefined;
/**
 * The constants whose initializers are being raised into the function (`HeapObject::kMapOffset`,
 * `offsetof(HeapObjectLayout, map_)`), innermost last: an offsetof in one is found in its
 * declaration, not the function's.
 */
let raisingConstants: ClangNode[] = [];
/** A constant's initializer raised (f) with its declaration searched first for an offsetof. */
function inConstant<T>(decl: ClangNode, f: () => T): T {
  const saved = raisingConstants;
  raisingConstants = [...raisingConstants, decl];
  try {
    return f();
  } finally {
    raisingConstants = saved;
  }
}
const offsetInContexts = (e: ClangNode): number | undefined => {
  for (const fn of [
    ...[...raisingConstants].reverse(),
    raisingFn,
    ...[...raisingOuter].reverse(),
  ]) {
    const v = unitOffsetOf(e, fn);
    if (v !== undefined) return v;
  }
  return undefined;
};

/** A node's source range as offsets only (clang's JSON leaves out a location's repeated parts). */
export function rangeKey(e: ClangNode): string {
  const r = (e as { range?: Record<string, Record<string, unknown>> }).range ?? {};
  const at = (l: Record<string, unknown> | undefined): string =>
    [
      l?.offset,
      (l?.spellingLoc as { offset?: number })?.offset,
      (l?.expansionLoc as { offset?: number })?.offset,
    ].join(",");
  return `${at(r.begin)};${at(r.end)}`;
}

/** The offset of `struct x, a.b[2].c` (as clang's -ast-print writes offsetof) from the layouts. */
function offsetOfDesignator(type: string, path: string): number | undefined {
  let t = parseType(type.trim());
  let offset = 0;
  for (const part of path.trim().match(/\.?[A-Za-z_]\w*|\[\s*\d+\s*\]/g) ?? []) {
    if (part.startsWith("[")) {
      if (t.k !== "arr") return undefined;
      t = t.of;
      offset += Number(part.slice(1, -1)) * sizeOf(t);
      continue;
    }
    if (t.k !== "rec") return undefined;
    const field = memberOf(t.name, part.replace(/^\./, ""));
    if (field === undefined) return undefined;
    offset += field.offset;
    t = parseType(field.type);
  }
  return offset;
}

/**
 * A record's member by name, its own or one of an anonymous member's (C11's anonymous struct and
 * union: QuickJS's `offsetof(JSVarRef, var_ref_link)`), with its offset in the record.
 */
function memberOf(record: string, name: string): { offset: number; type: string } | undefined {
  const fields = unitLayout(record)?.fields;
  const own = fields?.get(name);
  if (own !== undefined) return own;
  for (const [key, f] of fields ?? []) {
    if (!key.startsWith("(anonymous) ")) continue;
    const t = parseType(f.type);
    if (t.k !== "rec") continue;
    const inner = memberOf(t.name, name);
    if (inner !== undefined) return { offset: f.offset + inner.offset, type: inner.type };
  }
  return undefined;
}
const localTypedefs = new Map<string, string>();
/** The classes a member function is in, innermost first (C++: names in them need no scope). */
let localScopes: readonly string[] = [];

/** The C library's fixed typedefs on LP64, for a unit whose headers clang did not show. */
const LP64_TYPEDEFS: Readonly<Record<string, string>> = {
  int8_t: "signed char",
  uint8_t: "unsigned char",
  int16_t: "short",
  uint16_t: "unsigned short",
  int32_t: "int",
  uint32_t: "unsigned int",
  int64_t: "long",
  uint64_t: "unsigned long",
  size_t: "unsigned long",
  ssize_t: "long",
  uintptr_t: "unsigned long",
  intptr_t: "long",
  ptrdiff_t: "long",
};

const BUILTIN: Readonly<Record<string, CType>> = {
  char: { k: "i8" },
  "signed char": { k: "i8" },
  "unsigned char": { k: "u8" },
  short: { k: "i16" },
  "short int": { k: "i16" },
  "signed short": { k: "i16" },
  "unsigned short": { k: "u16" },
  "unsigned short int": { k: "u16" },
  // C++'s character types (x86-64 Linux: wchar_t is a signed 32-bit integer).
  char8_t: { k: "u8" },
  char16_t: { k: "u16" },
  char32_t: { k: "u32" },
  wchar_t: { k: "i32" },
  int: { k: "i32" },
  signed: { k: "i32" },
  "signed int": { k: "i32" },
  unsigned: { k: "u32" },
  "unsigned int": { k: "u32" },
  long: { k: "i64" },
  "long int": { k: "i64" },
  "signed long": { k: "i64" },
  "long long": { k: "i64" },
  "long long int": { k: "i64" },
  "unsigned long": { k: "u64" },
  "unsigned long int": { k: "u64" },
  "unsigned long long": { k: "u64" },
  "unsigned long long int": { k: "u64" },
  __int128: { k: "i128" },
  __int128_t: { k: "i128" },
  "unsigned __int128": { k: "u128" },
  __uint128_t: { k: "u128" },
  double: F64,
  float: { k: "f32" },
  bool: { k: "bool" },
  // (C++'s type of nullptr: a pointer's worth, always null.)
  "std::nullptr_t": { k: "ptr", to: { k: "void" } },
  nullptr_t: { k: "ptr", to: { k: "void" } },
  _Bool: { k: "bool" },
  void: { k: "void" },
};

function ctype(t: { qualType: string; desugaredQualType?: string } | undefined): CType {
  if (t === undefined) throw new RaiseCError("a node with no type");
  // (A desugared type with its default arguments left out, `std::_Sp_counted_base<>` for
  // `_Sp_counted_base<(_Lock_policy)2U>`: the written one, whose arguments say which instance.)
  if (/<>/.test(t.desugaredQualType ?? "") && /<[^>]/.test(t.qualType))
    return ctype({ qualType: t.qualType });
  // (C++: a member alias desugared one step, `const value_type *`: its names in the class that
  // declares it, `basic_string_view<char>`.)
  const alias = (t as { typeAliasDeclId?: string }).typeAliasDeclId;
  const scope = alias === undefined ? undefined : unitCxx?.typedefsOf(alias);
  if (scope === undefined || scope.size === 0) return parseType(t.desugaredQualType ?? t.qualType);
  const saved = new Map(localTypedefs);
  for (const [k, v] of scope) localTypedefs.set(k, v);
  try {
    return parseType(t.desugaredQualType ?? t.qualType);
  } finally {
    localTypedefs.clear();
    for (const [k, v] of saved) localTypedefs.set(k, v);
  }
}

/** A C type as clang spells it, typedefs resolved through the unit. */
/**
 * The name of a class, a pointer or reference to which is an address only when the unit does not
 * lay the class out: a name (`MicroProps`, `icu::UnicodeSet`), or a class template's instance or a
 * class it declares (`Deserializer<Isolate>::UnresolvedForwardRef`, which V8's units only point
 * to: `Deserializer<Isolate>` is instantiated in deserializer.cc, its members not laid out in the
 * units that destroy one, #1983).
 */
function opaqueName(name: string): boolean {
  return /^[A-Za-z_][\w:]*(?:<.*>(?:::[A-Za-z_]\w*)*)?$/.test(name);
}

function parseType(spelled: string, depth = 0): CType {
  if (depth > 32) throw new RaiseCError(`the type "${spelled}" does not resolve`);
  const raw = spelled
    .replace(/\s*\[\[[^\]]*\]\]/g, "")
    // A vector (`__m128i`: `__attribute__((__vector_size__(2 * sizeof(long long)))) long long`):
    // an object of its bytes.
    .replace(
      /__attribute__\(\(__vector_size__\((\d+)(?:\s*\*\s*sizeof\(([^()]*)\))?\)(?:,\s*__aligned__\(\d+\))?\)\)\s*((?:(?:unsigned|signed|long|short|int|char|float|double)\b\s*)+)/g,
      (_m, n: string, of: string | undefined) =>
        `struct __yk_vector<${Number(n) * (of === undefined ? 1 : (VECTOR_LANE[of.trim()] ?? 0))}> `,
    )
    .replace(/__attribute__\(\(.*?\)\)\s*/g, "")
    // An atomic object (C11, `_Atomic(int)`, `_Atomic int`): laid out as its type is, on x86-64.
    .replace(/\b_Atomic\s*\(([^()]*)\)/g, "$1")
    .replace(/\b_Atomic\b\s*/g, "")
    // (Qualifiers inside a template's arguments are part of its name: `<const char *>`.)
    .replace(/<[\s\S]*>|\b(?:const|volatile|restrict|__restrict)\b/g, (m) =>
      m.startsWith("<") ? m : "",
    )
    .replace(/\s*\bnoexcept\b(\([^)]*\))?/g, "")
    .replace(/\s*\bthrow\b\s*(\(\s*\))?/g, "")
    // (A template's argument qualified from the global scope, `unique_ptr< ::v8::PageAllocator::
    // SharedMemoryMapping>` as V8 writes it: the name, as the layout dump names it.)
    .replace(/([<,]\s*)::(?=[A-Za-z_])/g, "$1")
    .replace(/\s+/g, " ")
    // (`int (*const *)(int)` without its qualifier is `int (**)(int)`.)
    .replace(/\*\s+(?=[*)\[])/g, "*")
    .replace(/\(\s+\*/g, "(*")
    .trim();
  // A pointer to a data member (C++, `int N::*`, `char (N::*)[12]`): its offset, a ptrdiff_t.
  if (
    /^[^(]*\s[A-Za-z_][\w:<>, ]*::\*$|^[^(]*\((?:[A-Za-z_][\w:<>, ]*)::\*\)\s*(\[\d*\])+$/.test(raw)
  )
    return { k: "i64" };
  // A pointer to a member function (C++, `const char *(Locale::*)()`): a function's address.
  if (/^[^(]*\((?:[A-Za-z_][\w:<>, ]*)::\*\)\s*\(.*\)$/.test(raw))
    return { k: "ptr", to: { k: "fn" } };
  // A pointer to a function, and a pointer to one (`void (**)(int)`).
  // (The declarator at the top level: a function's parameters can be such pointers too, `int
  // (const H *, int (*)(void *))` is a function.)
  const fnPtr = [...raw.matchAll(/\((\*+)((?:\[\d*\])*)\)\s*\(.*\)$/g)].find((m) => {
    let depth = 0;
    for (let i = 0; i < (m.index ?? 0); i++)
      if (raw[i] === "(" || raw[i] === "<") depth++;
      else if (raw[i] === ")" || raw[i] === ">") depth--;
    return depth === 0;
  });
  // (A declarator nested in one, `void (*(*)(A))(void)`: a pointer to a function returning a
  // function's pointer, a pointer to a function as an object.)
  if (fnPtr === undefined) {
    for (let i = 0, depth = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (ch === "(" && depth === 0 && raw[i + 1] === "*") {
        let close = i;
        for (let d = 0; close < raw.length; close++) {
          if (raw[close] === "(") d++;
          else if (raw[close] === ")" && --d === 0) break;
        }
        const inner = raw.slice(i + 1, close).replace(/^\*+/, "");
        if (/^\(\*+\)\s*\(.*\)$/.test(inner) && /^\s*\(.*\)$/.test(raw.slice(close + 1)))
          return { k: "ptr", to: { k: "fn" } };
      }
      if (ch === "(" || ch === "<") depth++;
      else if (ch === ")" || ch === ">") depth--;
    }
  }
  if (fnPtr !== undefined) {
    let t: CType = { k: "fn" };
    for (let i = 0; i < (fnPtr[1] as string).length; i++) t = { k: "ptr", to: t };
    // An array of them (`void (*[3])(int)`): its dimensions, outermost first.
    const dims = [...(fnPtr[2] as string).matchAll(/\[(\d*)\]/g)].map((m) => m[1] as string);
    for (const d of dims.reverse())
      t = d === "" ? { k: "arr", of: t } : { k: "arr", of: t, size: Number(d) };
    return t;
  }
  // libstdc++'s <cmath> promotion of arithmetic arguments (`std::pow(double, int)`'s
  // `__gnu_cxx::__promote_2<..>::__type`): double, for the integers and doubles it promotes.
  if (/^(?:typename )?__gnu_cxx::__promote(?:_\d)?<.*>::__type$/.test(raw)) return F64;
  // std::enable_if<C, T>::type, and enable_if_t (an instance exists only where C holds): T. (So
  // libstdc++'s own, `__gnu_cxx::__enable_if<C, T>::__type`.)
  const enable =
    /^(?:typename )?(?:std::)?enable_if(?:_t)?<(.*)>(?:::type)?$/.exec(raw) ??
    /^(?:typename )?__gnu_cxx::__enable_if<(.*)>::__type$/.exec(raw);
  if (enable !== null) {
    const args = splitTemplateArgs(enable[1] as string);
    return parseType(args.length > 1 ? (args[args.length - 1] as string) : "void", depth + 1);
  }
  // libstdc++'s: tuple_element<N, pair<A, B>>::type is A or B (a structured binding's); an
  // aligned_storage<sizeof(T), alignof(T)>::type is T's bytes (a hash node's storage);
  // _Build_index_tuple<..>::__type is an _Index_tuple, empty (piecewise construction's).
  {
    const te =
      /^(?:typename )?(?:std::)?tuple_element<(\d+)[uUlL]*, (?:const )?(?:std::)?pair<(.*)>>::type$/.exec(
        raw,
      );
    if (te !== null) {
      const parts = splitTemplateArgs(te[2] as string);
      const k = Number(te[1]);
      if (parts.length === 2 && k < 2) return parseType(parts[k] as string, depth + 1);
    }
    const as =
      /^(?:typename )?(?:std::)?aligned_storage<sizeof\((.*)\), (?:__alignof|alignof)\((.*)\)>::type$/.exec(
        raw,
      );
    if (as !== null) {
      const of = parseType(as[1] as string, depth + 1);
      return { k: "arr", of: { k: "u8" }, size: sizeOf(of) };
    }
    // (std::array<T, N>'s storage, `__array_traits<T, N>::_Type`: T[N]; for no elements, an
    // empty struct of libstdc++'s, left to its layout.)
    const at = /^(?:typename )?(?:std::)?__array_traits<(.*)>::_Type$/.exec(raw);
    if (at !== null) {
      const parts = splitTemplateArgs(at[1] as string);
      const n = /^(\d+)[uUlL]*$/.exec((parts[1] ?? "").trim());
      if (parts.length === 2 && n !== null && Number(n[1]) > 0)
        return { k: "arr", of: parseType(parts[0] as string, depth + 1), size: Number(n[1]) };
    }
    if (/^(?:typename )?(?:std::)?_Build_index_tuple<.*>::__type$/.test(raw))
      return parseType("struct std::_Index_tuple<>", depth + 1);
  }
  // std::add_lvalue_reference<T>::type is T & (unique_ptr<T[]>::operator[]'s), remove_reference
  // and remove_cv give T.
  const meta =
    /^(?:typename )?(?:std::)?(add_lvalue_reference|remove_reference|remove_cv|remove_const)(?:_t)?<(.*)>(?:::type)?$/.exec(
      raw,
    );
  if (meta !== null) {
    const arg = (meta[2] as string).trim();
    return meta[1] === "add_lvalue_reference"
      ? parseType(`${arg} &`, depth + 1)
      : parseType(arg.replace(/\s*&+$/, ""), depth + 1);
  }
  // A lambda's closure (C++): a class.
  if (/^(class )?\(lambda at .*\)$/.test(raw))
    return { k: "rec", name: raw.startsWith("class ") ? raw : `class ${raw}` };
  // A function type with a ref-qualifier or a trailing return type (C++): a function.
  if (/\)\s*&{1,2}$/.test(raw) || /^auto\s*\(.*\)\s*->/.test(raw)) return { k: "fn" };
  // A reference is an address (C++): `T &`, `T &&`.
  const ref = /^(.*?)\s*&&?$/.exec(raw);
  if (ref !== null && !/\)$/.test(ref[1] as string)) {
    // (To an opaque type, a class only declared here, `MicroProps &`: an address only.)
    try {
      return { k: "ptr", to: parseType(ref[1] as string, depth + 1) };
    } catch (e) {
      if (
        e instanceof RaiseCError &&
        /is not raised yet$/.test(e.message) &&
        opaqueName((ref[1] as string).trim())
      )
        return { k: "ptr", to: { k: "void" } };
      throw e;
    }
  }
  // A reference or a pointer to an array (`int (&)[5]`, `char (*)[16]`): its address.
  const toArr = /^(.*?)\s*\((&&?|\*)\)\s*((?:\[\d*\])+)$/.exec(raw);
  if (toArr !== null)
    return { k: "ptr", to: parseType(`${toArr[1] as string} ${toArr[3] as string}`, depth + 1) };
  // An array, of arrays: `T [8000][2]` is 8000 arrays of 2 (the first dimension outermost).
  // (A variable-length array's bound, `char[buf ? 1 : 4096]`, is not a number: an array of unknown
  // size, as `T[]` is; its declaration allocates it, see vlaBound.)
  const arr = /^(.*?)\s*((?:\[[^[\]]*\])+)$/.exec(raw);
  if (arr !== null) {
    let t = parseType(arr[1] as string, depth + 1);
    const dims = [...(arr[2] as string).matchAll(/\[([^[\]]*)\]/g)].map((m) =>
      /^\d*$/.test((m[1] as string).trim()) ? (m[1] as string).trim() : "",
    );
    for (const d of dims.reverse())
      t = d === "" ? { k: "arr", of: t } : { k: "arr", of: t, size: Number(d) };
    return t;
  }
  const ptr = /^(.*?)\s*\*$/.exec(raw);
  if (ptr !== null) {
    // (A pointer to an opaque type, `const UNormalizer2 *` of a declared, undefined struct: an
    // address only, as a void * is.)
    try {
      return { k: "ptr", to: parseType(ptr[1] as string, depth + 1) };
    } catch (e) {
      if (
        e instanceof RaiseCError &&
        /is not raised yet$/.test(e.message) &&
        opaqueName((ptr[1] as string).trim())
      )
        return { k: "ptr", to: { k: "void" } };
      throw e;
    }
  }
  const builtin = ownEntry(BUILTIN, raw);
  // (ILP32: a long is 4 bytes, as a pointer is; a long long is still 8.)
  if (unitPointer32 && builtin !== undefined && /^(?:signed |unsigned )?long(?: int)?$/.test(raw))
    return { k: builtin.k === "u64" ? "u32" : "i32" };
  if (builtin !== undefined) return builtin;
  if (/^(struct|union|class) /.test(raw)) {
    // (An enumeration a layout's field spells with a class's tag, `class StandardPlural::Form`:
    // its underlying type, when no record is laid out by that name.)
    if (unitLayout(raw) === undefined) {
      const asEnum = unitTypedef(raw.replace(/^(struct|class|union) /, "enum "));
      if (asEnum !== undefined) return parseType(asEnum, depth + 1);
    }
    return { k: "rec", name: raw };
  }
  if (/^enum /.test(raw)) {
    const e = unitTypedef(raw);
    if (e !== undefined) return parseType(e, depth + 1);
    // An unnamed enumeration (`enum (unnamed enum at f.c:68:5)`, not a function type): an int, as
    // clang lays one out (unsigned when no enumerator is negative, as the reads convert it).
    if (/^enum (?:[\w:]*::)?\((?:unnamed|anonymous)(?: enum)? at [^()]*\)$/.test(raw))
      return { k: "u32" };
  }
  // An anonymous member record (C++), desugared (`std::basic_string<char>::(anonymous union at
  // f.h:204:7)`): the record, tagged as its spelling says.
  // (C++: a name qualified from the global scope, `::v8::base::Use`: the name.)
  if (raw.startsWith("::")) return parseType(raw.slice(2), depth + 1);
  const anon = /\((?:anonymous|unnamed) (struct|union|class) at [^()]*\)$/.exec(raw);
  if (anon !== null) return { k: "rec", name: `${anon[1]} ${raw}` };
  // (C23's bit-precise integers, `unsigned _BitInt(128)` as CORE-MATH's u128 under clang: those of
  // a standard width are that integer.)
  const bitInt = /^(unsigned |signed )?_BitInt\((\d+)\)$/.exec(raw);
  if (bitInt !== null) {
    const n = Number(bitInt[2]);
    if (![8, 16, 32, 64, 128].includes(n))
      throw new RaiseCError(`the C type "${raw}" is not raised yet`);
    return { k: `${bitInt[1] === "unsigned " ? "u" : "i"}${n}` } as CType;
  }
  if (/\)$/.test(raw)) return { k: "fn" };
  if (raw === "long double" && unitLongDouble64) return F64;
  if (raw === "long double") throw new RaiseCError(`the C type "${raw}" is not raised yet`);
  if (raw === "__builtin_va_list") return parseType("struct __va_list_tag[1]", depth + 1);
  const local = localTypedefs.get(raw);
  if (local !== undefined) return parseType(local, depth + 1);
  // (An enumeration of the class or a namespace it is in, `error_code` in simdjson's
  // `ondemand::value`: that, before a class laid out by the name elsewhere, libstdc++'s
  // std::error_code, which layouts found by their last name would give.)
  if (
    /^[A-Za-z_]\w*$/.test(raw) &&
    ["class", "struct", "union"].some((tag) => unitLayout(`${tag} ${raw}`) !== undefined)
  )
    for (const scope of localScopes) {
      const parts = scope.replace(/<.*$/, "").split("::");
      for (let k = parts.length; k > 0; k--) {
        const asEnum = unitTypedef(`enum ${parts.slice(0, k).join("::")}::${raw}`);
        if (asEnum !== undefined) return parseType(asEnum, depth + 1);
      }
    }
  // C++: a name in a member function is looked up in its class's scope first. The class's own
  // name (`Representation` in `Representation::Smi()`), and a class or enumeration it declares,
  // before any other of that name the unit has (V8's wasm `ValueTypeBase::Representation`).
  if (/^[A-Za-z_]\w*$/.test(raw))
    for (const scope of localScopes) {
      if (scope.split("::").pop()?.replace(/<.*$/, "") === raw)
        for (const tag of ["class", "struct", "union"])
          if (unitLayout(`${tag} ${scope}`) !== undefined)
            return { k: "rec", name: `${tag} ${scope}` };
      for (const tag of ["class", "struct", "union"])
        if (unitLayout(`${tag} ${scope}::${raw}`) !== undefined)
          return { k: "rec", name: `${tag} ${scope}::${raw}` };
    }
  // (A qualified name a class is laid out by, `v8::internal::Representation`, is that class: the
  // unit's typedefs are found by their last name, and V8's wasm has an enumeration of that one.)
  // (Unless an enumeration has that qualified name, `ada::scheme::type`: layouts are found by
  // their last name, and libstdc++ lays out a `type` of its own.)
  if (/^[A-Za-z_][\w:]*::\w+$/.test(raw)) {
    const asEnum = unitTypedef(`enum ${raw}`);
    if (asEnum !== undefined) return parseType(asEnum, depth + 1);
  }
  if (/^[A-Za-z_][\w:]*::\w+$/.test(raw))
    for (const tag of ["class", "struct", "union"])
      if (unitLayout(`${tag} ${raw}`) !== undefined) return { k: "rec", name: `${tag} ${raw}` };
  const named = unitTypedef(raw) ?? ownEntry(LP64_TYPEDEFS, raw);
  if (named !== undefined) return parseType(named, depth + 1);
  // A C++ class by its name alone (`yk::Point`): a record clang laid out.
  for (const tag of ["struct", "class", "union"])
    if (unitLayout(`${tag} ${raw}`) !== undefined) return { k: "rec", name: `${tag} ${raw}` };
  // A class named in the scope of the member function's class (`_Storage<int>`).
  for (const scope of localScopes) {
    // (An enumeration of the class first, `StandardPlural::Form`: its underlying type.)
    const asEnum = unitTypedef(`enum ${scope}::${raw}`);
    if (asEnum !== undefined) return parseType(asEnum, depth + 1);
    for (const tag of ["struct", "class", "union"])
      if (unitLayout(`${tag} ${scope}::${raw}`) !== undefined)
        return { k: "rec", name: `${tag} ${scope}::${raw}` };
  }
  // (Its template's arguments spelled with typedefs, `optional<std::string_view>`: the types.)
  const parts = templateParts(raw);
  if (parts !== undefined && depth < 16) {
    // (An argument a typedef with a pointer or qualifier, `DetachableVector<Address *>`: the
    // typedef's type in it, `unsigned long *`.)
    const argOf = (a: string): string => {
      // (An enumeration is an argument of its own, not its underlying type's: `expected<T,
      // errors>` is another instance than `expected<T, int>`.)
      if (/^[A-Za-z_][\w:]*$/.test(a.trim()) && unitTypedef(`enum ${a.trim()}`) !== undefined)
        return a;
      // (An argument itself an instance, `std::vector<std::string>`: its arguments' types.)
      const inner = templateParts(a.trim());
      if (inner !== undefined && depth < 16) {
        const xs = inner.args.map(argOf);
        if (xs.some((x, i) => x !== inner.args[i]))
          return `${inner.head}<${xs.join(", ")}>${inner.tail}`;
      }
      const whole = unitTypedef(a);
      if (whole !== undefined) return whole;
      const m = /^((?:const |volatile )*)([A-Za-z_][\w:]*)((?:\s*(?:\*|&|const|volatile))*)$/.exec(
        a.trim(),
      );
      if (m === null) return a;
      const base = unitTypedef(m[2] as string);
      return base === undefined
        ? a
        : `${m[1]}${base}${(m[3] ?? "").startsWith(" ") ? "" : " "}${(m[3] ?? "").trim()}`.trim();
    };
    const args = parts.args.map(argOf);
    if (args.some((a, i) => a !== parts.args[i]))
      return parseType(`${parts.head}<${args.join(", ")}>${parts.tail}`, depth + 1);
    // (An argument clang spells as written, not as its value, a dependent constant: `__hash_cached
    // ::value` in `_Hash_node_value<.., __hash_cached::value>`, a `_Hashtable_base` instance's.
    // Its value as the symbol of the function being raised gives it, `_Hash_node_value<.., true>`,
    // when every instance of the template there has the same one.)
    const dependent = parts.args.map((a) => /^[A-Za-z_][\w:]*::value$/.test(a.trim()));
    const named = symbolInstances(parts.head.split("::").pop() ?? "").filter(
      (xs) => xs.length === parts.args.length,
    );
    if (dependent.some((d) => d) && named.length > 0) {
      const values = parts.args.map((_, i) => new Set(named.map((xs) => (xs[i] ?? "").trim())));
      if (values.every((v, i) => !dependent[i] || v.size === 1))
        return parseType(
          `${parts.head}<${parts.args.map((a, i) => (dependent[i] ? [...(values[i] as Set<string>)][0] : a)).join(", ")}>${parts.tail}`,
          depth + 1,
        );
    }
  }
  // A record named without its tag (C++: `impl::DecNum`, partly qualified; `div_t`, a C typedef's
  // unnamed struct, which takes the typedef's name).
  if (/^[A-Za-z_][\w:]*$/.test(raw)) {
    // (An enumeration a class declares, `StandardPlural::Form`: its underlying type; a typedef
    // one declares, `Bignum::Chunk`: its type.)
    const asEnum = unitTypedef(`enum ${raw}`);
    if (asEnum !== undefined) return parseType(asEnum, depth + 1);
    const last = raw.split("::").pop() ?? raw;
    if (last !== raw) {
      // (A class's own, `FixedDoubleArray::Super`, before any of that last name: V8 has a
      // `Super` in many classes.)
      const own = unitTypedef(`typename ${raw}`);
      if (own !== undefined && own !== raw && own !== `typename ${raw}`)
        return parseType(own, depth + 1);
      const member = unitTypedef(last);
      if (member !== undefined && member !== raw) return parseType(member, depth + 1);
    }
    for (const tag of ["class", "struct", "union"])
      if (unitLayout(`${tag} ${raw}`) !== undefined) return { k: "rec", name: `${tag} ${raw}` };
    // (A C typedef's unnamed record, which the layout dump names by the typedef alone:
    // `pthread_mutex_t`.)
    if (unitLayout(raw) !== undefined) return { k: "rec", name: raw };
    // (A class only declared here, `struct MicroProps;`: one known by its address, its layout
    // asked of it fails where it is needed.)
    if (/::|^[A-Z]/.test(raw) && isCxxUnit) return { k: "rec", name: `struct ${raw}` };
  }
  // A dependent member type with its class's tag substituted in (libstdc++'s `typename
  // __rehash_type::_State`, of `struct _Prime_rehash_policy`): the member as named.
  // (Not a template instance's, `__1st_type<..>::type`: its member typedefs are resolved by
  // their instance, and the last name alone is any class's `type`.)
  const dependent = /^typename (?:(?:struct|class|union) )?([A-Za-z_][\w:]*::\w+)$/.exec(raw);
  if (dependent !== null) {
    // (The class's own member typedef first, `_Prime_rehash_policy::_State` a `size_t`: by its
    // last name the layouts find any class's, `std::thread::_State`.)
    const own = unitTypedef(`typename ${dependent[1]}`);
    if (own !== undefined && own !== dependent[1]) return parseType(own, depth + 1);
    return parseType(dependent[1] as string, depth + 1);
  }
  throw new RaiseCError(`the C type "${raw}" is not raised yet`);
}

/**
 * A target's variable arguments, as its C calling convention passes them and its `va_list` reads
 * them (#2225). A raised variadic function's `__va` is the address of a `va_list` in the target's
 * layout, so the C entry point of a variadic definition passes the list its own `va_start` made,
 * and a function given a C caller's `va_list` reads it as C does.
 * - `sysv64`: x86-64 System V, a 24-byte `__va_list_tag`: `gp_offset` (u32), `fp_offset` (u32),
 *   `overflow_arg_area`, `reg_save_area`. An integer or pointer is read from the register save area
 *   while `gp_offset` < 48, a double while `fp_offset` < 176 (16 bytes each), else from the
 *   overflow area, 8 bytes each.
 * - `aapcs64`: AArch64's (not Apple's), a 32-byte record: `__stack`, `__gr_top`, `__vr_top`,
 *   `__gr_offs` (i32), `__vr_offs` (i32). An offset below 0 reads the registers' area below its
 *   top (8 bytes for an integer, 16 for a double), else the stack, 8 bytes each.
 * - `slots8`: a pointer to 8-byte slots in call order (riscv64, whose doubles travel in integer
 *   registers; Apple's arm64).
 * - `slots4`: a pointer to 4-byte slots, an 8-byte value at an 8-aligned address (32-bit arm, riscv32).
 * An internal call of a variadic function builds such a list with the register areas used up, its
 * arguments the stack's 8-byte (or 4-byte) slots in call order.
 */
export type VaModel = "sysv64" | "aapcs64" | "slots8" | "slots4";

/** The variable-argument model of a target, from clang's predefined macros (`-dM -E`). */
export function vaModelOf(macros: string): VaModel | undefined {
  const has = (m: string): boolean => new RegExp(`#define ${m}\\b`).test(macros);
  if (has("_WIN32") || !has("__LITTLE_ENDIAN__")) return undefined;
  if (has("__x86_64__")) return "sysv64";
  if (has("__aarch64__")) return has("__APPLE__") ? "slots8" : "aapcs64";
  if (has("__riscv")) return /#define __riscv_xlen 64\b/.test(macros) ? "slots8" : "slots4";
  if (has("__arm__")) return "slots4";
  return undefined;
}

/** A raised `va_list`'s fields, by offset (raiseCFunction's vaList). */
interface VaList {
  readonly prepare: string;
  /** Its address, where it is in memory (a riscv cursor in a variable is not). */
  readonly addr?: string;
  readonly get: (offset: number, t: CType) => string;
  readonly set: (offset: number, t: CType, v: string) => string;
}
/** A `va_list`'s size on each model, as va_start and va_copy copy it. */
const VA_LIST_BYTES: Readonly<Record<VaModel, number>> = {
  sysv64: 24,
  aapcs64: 32,
  slots8: 8,
  slots4: 4,
};
/** The kinds va_arg reads as an integer (a double is the other; nothing else is passed). */
const VA_INTS: ReadonlySet<string> = new Set(["i32", "u32", "i64", "u64", "ptr"]);

/**
 * x86-64's `va_list` element (`struct __va_list_tag`, 24 bytes), as the System V ABI lays it out
 * and the raised va_arg reads it (VaModel `sysv64`; its addresses as 8-byte integers).
 */
const VA_LIST_TAG: RecordLayout = {
  size: 24,
  align: 8,
  fields: new Map([
    ["gp_offset", { offset: 0, type: "unsigned int" }],
    ["fp_offset", { offset: 4, type: "unsigned int" }],
    ["overflow_arg_area", { offset: 8, type: "unsigned long" }],
    ["reg_save_area", { offset: 16, type: "unsigned long" }],
  ]),
};

/** A vector's lane sizes, by the type its size is counted in. */
const VECTOR_LANE: Readonly<Record<string, number>> = {
  char: 1,
  "signed char": 1,
  "unsigned char": 1,
  short: 2,
  "unsigned short": 2,
  int: 4,
  "unsigned int": 4,
  long: 8,
  "long long": 8,
  "unsigned long long": 8,
  float: 4,
  double: 8,
};

const layoutOf = (t: CType): RecordLayout => {
  if (t.k !== "rec") throw new RaiseCError(`${t.k} is not a record`);
  if (t.name === "struct __va_list_tag") return VA_LIST_TAG;
  const vector = /^struct __yk_vector<(\d+)>$/.exec(t.name);
  if (vector !== null)
    return { size: Number(vector[1]), align: Number(vector[1]), fields: new Map() };
  const l = unitLayout(t.name);
  if (l === undefined) throw new RaiseCError(`no layout from clang for "${t.name}"`);
  return l;
};

/** A type's size in bytes on LP64 (records: clang's layout). */
function sizeOf(t: CType): number {
  switch (t.k) {
    case "i8":
    case "u8":
    case "bool":
      return 1;
    case "i16":
    case "u16":
      return 2;
    case "i32":
    case "u32":
    case "f32":
      return 4;
    case "i64":
    case "u64":
    case "f64":
      return 8;
    case "ptr":
      return unitPointer32 ? 4 : 8;
    case "i128":
    case "u128":
      return 16;
    case "arr":
      if (t.size === undefined) throw new RaiseCError("the size of an array of unknown length");
      return t.size * sizeOf(t.of);
    case "rec":
      return layoutOf(t).size;
    default:
      throw new RaiseCError(`the size of ${t.k}`);
  }
}
const alignOf = (t: CType): number =>
  t.k === "arr" ? alignOf(t.of) : t.k === "rec" ? layoutOf(t).align : sizeOf(t);

const wide = (t: CType): boolean =>
  t.k === "i64" || t.k === "u64" || t.k === "i128" || t.k === "u128";
/** A bigint wrapped to 128 bits, unsigned or signed (two's complement), by JavaScript's own &. */
const M128 = "0xffffffffffffffffffffffffffffffffn";
const wrap128 = (e: string, signed: boolean): string =>
  signed
    ? `((((${e}) + 0x80000000000000000000000000000000n) & ${M128}) - 0x80000000000000000000000000000000n)`
    : `((${e}) & ${M128})`;
const narrow = (t: CType): boolean =>
  t.k === "i8" || t.k === "u8" || t.k === "i16" || t.k === "u16";
const integral = (t: CType): boolean =>
  narrow(t) || t.k === "i32" || t.k === "u32" || wide(t) || t.k === "bool";
const zeroOf = (t: CType): string =>
  t.k === "f64" || t.k === "f32" || t.k === "i32" || t.k === "u32" || narrow(t) || t.k === "ptr"
    ? "0"
    : wide(t)
      ? "0n"
      : t.k === "bool"
        ? "false"
        : t.k === "arr"
          ? `[${Array.from({ length: t.size ?? 0 }, () => zeroOf(t.of)).join(", ")}]`
          : "undefined";

/** An int (a number in [-2^31, 2^31)) narrowed to a C type of 8 or 16 bits. */
function toNarrow(e: string, to: CType): string {
  switch (to.k) {
    case "i8":
      return `((${e} << 24) >> 24)`;
    case "u8":
      return `(${e} & 255)`;
    case "i16":
      return `((${e} << 16) >> 16)`;
    case "u16":
      return `(${e} & 65535)`;
    default:
      throw new RaiseCError(`${to.k} is not narrow`);
  }
}

/** C's conversion of a value of type `from` to type `to`. */
function convert(e: string, from: CType, to: CType): string {
  if (from.k === to.k || to.k === "void") return e;
  // float (binary32): a number rounded to binary32 by its leaf. To double, exact; from double or
  // from a 32-bit integer, one rounding; from a 64-bit integer, refused (two roundings can differ).
  if (to.k === "f32") {
    if (from.k === "f64" || narrow(from) || from.k === "i32" || from.k === "u32")
      return `__ykF32(${e})`;
    if (from.k === "bool") return `(${e} ? 1 : 0)`;
    throw new RaiseCError(`a conversion from ${from.k} to float`);
  }
  if (from.k === "f32") return convert(e, F64, to);
  if (to.k === "bool") return wide(from) ? `(${e} !== 0n)` : `(${e} !== 0)`;
  if (from.k === "bool") return wide(to) ? `(${e} ? 1n : 0n)` : `(${e} ? 1 : 0)`;
  if (to.k === "f64") {
    if (from.k === "ptr") throw new RaiseCError("a conversion of a pointer to double");
    return wide(from) ? `__ykBigToF64(${e})` : e;
  }
  if (from.k === "f64") {
    // Truncation toward zero; out of range is undefined in C.
    if (to.k === "i32") return `(${e} | 0)`;
    if (to.k === "u32") return `(${e} >>> 0)`;
    if (narrow(to)) return toNarrow(`(${e} | 0)`, to);
    if (to.k === "ptr") throw new RaiseCError("a conversion of a double to a pointer");
    return to.k === "i64" ? `__ykF64ToI64(${e})` : `__ykU64(__ykF64ToI64(${e}))`;
  }
  // A pointer is an address (an integer below 2^53); to and from integers, its value. The high
  // addresses (MAP_FAILED, (void *)-1) are negative, whatever integer type they came from.
  // (ILP32: an address is the integer's low 32 bits, unsigned, as a load of one reads it back.)
  if (to.k === "ptr" && unitPointer32)
    return wide(from) ? `(__ykBigToI32(${e}) >>> 0)` : from.k === "ptr" ? e : `(${e} >>> 0)`;
  if (to.k === "ptr") return wide(from) ? `__ykBigToF64(/*ykPtr*/__ykI64(${e}))` : e;
  if (from.k === "ptr") {
    if (to.k === "i64") return `__ykNumToBig(${e})`;
    if (to.k === "u64") return `__ykU64(__ykNumToBig(${e}))`;
    if (to.k === "i32") return `(${e} | 0)`;
    if (to.k === "u32") return `(${e} >>> 0)`;
    if (narrow(to)) return toNarrow(`(${e} | 0)`, to);
  }
  if (narrow(to)) return toNarrow(wide(from) ? `__ykBigToI32(${e})` : e, to);
  switch (to.k) {
    case "i128":
    case "u128":
      return wrap128(wide(from) ? e : `__ykNumToBig(${e})`, to.k === "i128");
    case "i32":
      return wide(from) ? `__ykBigToI32(${e})` : `(${e} | 0)`;
    case "u32":
      return wide(from) ? `__ykBigToU32(${e})` : `(${e} >>> 0)`;
    case "i64":
      return wide(from) ? `__ykI64(${e})` : `__ykNumToBig(${e})`;
    case "u64":
      return wide(from) ? `__ykU64(${e})` : `__ykU64(__ykNumToBig(${e}))`;
    default:
      throw new RaiseCError(`a conversion from ${from.k} to ${to.k} is not raised yet`);
  }
}

/** A binary operation on two values of type `t` (clang has converted both), as C means it. */
function arith(op: string, a: string, b: string, t: CType, rhs: CType): string {
  if (["<", "<=", ">", ">="].includes(op)) return `(${a} ${op} ${b})`;
  if (op === "==") return `(${a} === ${b})`;
  if (op === "!=") return `(${a} !== ${b})`;
  if (t.k === "f64") {
    if (!["+", "-", "*", "/"].includes(op)) throw new RaiseCError(`"${op}" on double`);
    return `(${a} ${op} ${b})`;
  }
  // float arithmetic: computed in double and rounded once to binary32, which is exact for these.
  if (t.k === "f32") {
    if (!["+", "-", "*", "/"].includes(op)) throw new RaiseCError(`"${op}" on float`);
    return `__ykF32(${a} ${op} ${b})`;
  }
  if (t.k === "bool") throw new RaiseCError(`"${op}" on bool`);
  // C promotes 8- and 16-bit operands to int; an operation in a narrow type (++ on a char) is
  // computed as int and narrowed.
  // A shift's count has its own type (`1 << (h & 7)` with h 64-bit): the count as a number.
  if ((op === "<<" || op === ">>") && !wide(t) && wide(rhs))
    return arith(op, a, `__ykBigToI32(${b})`, t, { k: "i32" });
  if (narrow(t)) return toNarrow(arith(op, a, b, { k: "i32" }, { k: "i32" }), t);
  if (t.k === "i32" || t.k === "u32") {
    // Each wrapped in its own parentheses: `a & b >>> 0` would bind as `a & (b >>> 0)`.
    const fix = t.k === "i32" ? (x: string) => `((${x}) | 0)` : (x: string) => `((${x}) >>> 0)`;
    switch (op) {
      case "+":
      case "-":
      case "/":
      case "%":
      case "&":
      case "|":
      case "^":
      case "<<":
        return fix(`${a} ${op} ${b}`);
      case "*":
        return fix(`__ykI32Mul(${a}, ${b})`);
      case ">>":
        return t.k === "i32" ? `(${a} >> ${b})` : `(${a} >>> ${b})`;
      default:
        throw new RaiseCError(`"${op}" on ${t.k}`);
    }
  }
  if (wide(t)) {
    const fix =
      t.k === "i128" || t.k === "u128"
        ? (x: string) => wrap128(x, t.k === "i128")
        : t.k === "i64"
          ? (x: string) => `__ykI64(${x})`
          : (x: string) => `__ykU64(${x})`;
    // A shift's count is its own type: as a bigint here.
    const count = wide(rhs) ? b : `__ykNumToBig(${b})`;
    switch (op) {
      case "+":
      case "-":
      case "*":
        return fix(`${a} ${op} ${b}`);
      case "/":
      case "%":
      case "&":
      case "|":
      case "^":
        return `(${a} ${op} ${b})`;
      case "<<":
        return fix(`${a} << ${count}`);
      case ">>":
        return `(${a} >> ${count})`;
      default:
        throw new RaiseCError(`"${op}" on ${t.k}`);
    }
  }
  throw new RaiseCError(`"${op}" on ${t.k}`);
}

// ---------------------------------------------------------------------------
// The raiser
// ---------------------------------------------------------------------------

/**
 * Calls that are leaves (DEC-DUC-OPERATIONS-AS-ATOMS-001): the C library functions clang knows as
 * builtins and that are exact IEEE 754 operations, and the compiler's own builtins.
 */
const clz64 = (x: string): string =>
  `(__ykBigToU32(${x} >> 32n) !== 0 ? Math.clz32(__ykBigToU32(${x} >> 32n)) : 32 + Math.clz32(__ykBigToU32(${x})))`;
const ctz32 = (x: string): string => `(31 - Math.clz32((${x}) & -(${x})))`;
const ctz64 = (x: string): string =>
  `(__ykBigToU32(${x}) !== 0 ? ${ctz32(`__ykBigToU32(${x})`)} : 32 + ${ctz32(`__ykBigToU32(${x} >> 32n)`)})`;

/** The bits set in a 32-bit value (SWAR: pairs, nibbles, bytes summed by a multiply). */
const popcount32 = (x: string): string => {
  const v1 = `((${x}) - (((${x}) >>> 1) & 0x55555555))`;
  const v2 = `((${v1} & 0x33333333) + ((${v1} >>> 2) & 0x33333333))`;
  const v3 = `((${v2} + (${v2} >>> 4)) & 0x0f0f0f0f)`;
  return `(Math.imul(${v3}, 0x01010101) >>> 24)`;
};

const LEAF_CALLS: Readonly<Record<string, (args: readonly string[]) => string>> = {
  // Bits set (an unsigned int's; an unsigned long's or long long's, a bigint, by its halves).
  __builtin_popcount: (a) => popcount32(`(${a[0]}) >>> 0`),
  __builtin_popcountl: (a) =>
    `(${popcount32(`__ykBigToU32(${a[0]})`)} + ${popcount32(`__ykBigToU32((${a[0]}) >> 32n)`)})`,
  __builtin_popcountll: (a) =>
    `(${popcount32(`__ykBigToU32(${a[0]})`)} + ${popcount32(`__ykBigToU32((${a[0]}) >> 32n)`)})`,
  // Bit counts (undefined for 0 in C; as x86's tzcnt/lzcnt would give otherwise).
  __builtin_clz: (a) => `Math.clz32(${a[0]})`,
  __builtin_ctz: (a) => ctz32(a[0] as string),
  __builtin_clzl: (a) => clz64(a[0] as string),
  __builtin_clzll: (a) => clz64(a[0] as string),
  __builtin_ctzl: (a) => ctz64(a[0] as string),
  __builtin_ctzll: (a) => ctz64(a[0] as string),
  // (C++: no constant evaluation at run time; nothing reaches an unreachable point.)
  __builtin_is_constant_evaluated: () => "false",
  __builtin_constant_p: () => "0",
  __builtin_unreachable: () => "undefined",
  // A full memory barrier: nothing to order in one thread of the leaves' memory.
  __sync_synchronize: () => "undefined",
  // (Its size is a size_t: a bigint.)
  __builtin_operator_new: (a) => `__ykAlloc(__ykBigToF64(${a[0]}), 16)`,
  __builtin_operator_delete: (a) => `__ykFree(${a[0]})`,
  // (The allocation functions called by name, `::operator new(n)`, as the builtins.)
  "operator new": (a) => `__ykAlloc(__ykBigToF64(${a[0]}), 16)`,
  "operator new[]": (a) => `__ykAlloc(__ykBigToF64(${a[0]}), 16)`,
  "operator delete": (a) => `__ykFree(${a[0]})`,
  "operator delete[]": (a) => `__ykFree(${a[0]})`,
  fabs: (a) => `Math.abs(${a[0]})`,
  fabsl: (a) => `Math.abs(${a[0]})`,
  __builtin_fabsl: (a) => `Math.abs(${a[0]})`,
  __builtin_huge_vall: () => "Infinity",
  __builtin_infl: () => "Infinity",
  __builtin_nanl: () => "NaN",
  __builtin_fabs: (a) => `Math.abs(${a[0]})`,
  sqrt: (a) => `Math.sqrt(${a[0]})`,
  __builtin_sqrt: (a) => `Math.sqrt(${a[0]})`,
  floor: (a) => `Math.floor(${a[0]})`,
  __builtin_floor: (a) => `Math.floor(${a[0]})`,
  ceil: (a) => `Math.ceil(${a[0]})`,
  __builtin_ceil: (a) => `Math.ceil(${a[0]})`,
  trunc: (a) => `Math.trunc(${a[0]})`,
  __builtin_trunc: (a) => `Math.trunc(${a[0]})`,
  __builtin_huge_val: () => "Infinity",
  __builtin_huge_valf: () => "Infinity",
  __builtin_inff: () => "Infinity",
  __builtin_nanf: () => "NaN",
  __builtin_inf: () => "Infinity",
  __builtin_nan: () => "NaN",
  __builtin_nans: () => "NaN",
  __builtin_signbit: (a) => `__ykBigToI32(__ykF64Bits(${a[0]}) >> 63n)`,
  // A branch hint: its value is its first argument's.
  __builtin_expect: (a) => `${a[0]}`,
  // An assumption (V8's `V8_ASSUME`): a hint whose argument is never evaluated.
  __builtin_assume: () => "undefined",
  __builtin_isnan: (a) => `(${a[0]} !== ${a[0]} ? 1 : 0)`,
  __builtin_isfinite: (a) => `(Number.isFinite(${a[0]}) ? 1 : 0)`,
  // 1 for either infinity, 0 otherwise; with its sign, -1 for -Infinity (#1564: V8's StringStream).
  __builtin_isinf: (a) => `(${a[0]} === Infinity || ${a[0]} === -Infinity ? 1 : 0)`,
  __builtin_isinf_sign: (a) => `(${a[0]} === Infinity ? 1 : ${a[0]} === -Infinity ? -1 : 0)`,
  __builtin_labs: (a) => `(${a[0]} < 0n ? -(${a[0]}) : ${a[0]})`,
  // A prefetch is a hint; every atomic of a size up to 8 bytes is lock-free here.
  __builtin_prefetch: () => "undefined",
  // A fence orders one thread's memory against others': one thread here.
  __c11_atomic_thread_fence: () => "undefined",
  __c11_atomic_signal_fence: () => "undefined",
  __atomic_thread_fence: () => "undefined",
  __atomic_signal_fence: () => "undefined",
  __atomic_is_lock_free: (a) => `(${a[0]} <= 8n ? 1 : 0)`,
  __atomic_always_lock_free: (a) => `(${a[0]} <= 8n ? 1 : 0)`,
  // alloca's memory, from the heap (it outlives the call: never freed, as no frame frees it here).
  __builtin_alloca: (a) => `__ykAlloc(__ykBigToF64(${a[0]}), 16)`,
};

/** A callee: the declaration a call refers to. */
export interface Callee {
  readonly name: string;
  readonly kind: string;
  readonly type: string;
  /**
   * Where the call is: its caller's symbol, and which call of a function of this name it is, in
   * the order code generation emits them. It tells template instances apart that have the same
   * name and type (simdutf's `convert<LITTLE>` and `convert<BIG>`): the unit's IR names the
   * instance each call calls.
   */
  readonly at?: { readonly caller: string; readonly index: number } | undefined;
  /** The declaration's id in the unit's dump (an indexed unit's: one dump, so it is exact). */
  readonly id?: string | undefined;
}

/**
 * What a call is: the identifier of the atom it references (a function of the unit, or one of a
 * header whose body clang has), or undefined when the unit has no body for it: an external
 * reference by its name, linked to an atom another unit shaves (a C library's `scalbn`).
 */
export type CalleeResolver = (callee: Callee) => string | undefined;

/** A variable at namespace or file scope, by name and type: its declaration, when clang has it. */
export type GlobalResolver = (name: string, type: string, id?: string) => ClangNode | undefined;

const RESERVED = new Set([
  "arguments",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "eval",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "new",
  "null",
  "package",
  "private",
  "protected",
  "public",
  "return",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield",
  "f",
  "Math",
  "NaN",
  "Infinity",
  "undefined",
]);
const OPERATOR_NAMES: Readonly<Record<string, string>> = {
  "+": "plus",
  "-": "minus",
  "*": "star",
  "/": "slash",
  "%": "percent",
  "^": "caret",
  "&": "amp",
  "|": "pipe",
  "~": "tilde",
  "!": "not",
  "=": "assign",
  "<": "lt",
  ">": "gt",
  "+=": "plus_assign",
  "-=": "minus_assign",
  "*=": "star_assign",
  "/=": "slash_assign",
  "%=": "percent_assign",
  "^=": "caret_assign",
  "&=": "amp_assign",
  "|=": "pipe_assign",
  "<<": "shl",
  ">>": "shr",
  "<<=": "shl_assign",
  ">>=": "shr_assign",
  "==": "eq",
  "!=": "ne",
  "<=": "le",
  ">=": "ge",
  "<=>": "cmp",
  "&&": "and",
  "||": "or",
  "++": "inc",
  "--": "dec",
  ",": "comma",
  "->*": "arrow_star",
  "->": "arrow",
  "()": "call",
  "[]": "index",
  " new": "new",
  " delete": "delete",
};
/**
 * A C or C++ name as a JavaScript identifier: reserved words suffixed; a C++ operator, destructor
 * or qualified name spelled out (`operator+` is operator_plus, `~Guard` is Guard_dtor).
 */
const ident = (name: string): string => {
  if (/^[A-Za-z_$][\w$]*$/.test(name)) return RESERVED.has(name) ? `${name}_` : name;
  const op = /^operator\s*(.*)$/.exec(name);
  if (op !== null) {
    const spelled =
      ownEntry(OPERATOR_NAMES, (op[1] as string).trim()) ??
      ownEntry(OPERATOR_NAMES, ` ${(op[1] as string).trim()}`);
    if (spelled !== undefined) return `operator_${spelled}`;
  }
  const bare = name.split("::").pop() ?? name;
  if (bare.startsWith("~")) return `${ident(bare.slice(1))}_dtor`;
  return bare.replace(/[^\w$]/g, "_") || "f";
};

/** The rest of what raising a function needs from its unit: typedefs and record layouts. */
export interface UnitTypes {
  readonly typedef?: TypedefResolver;
  readonly layout?: LayoutResolver;
  /**
   * A variable with static storage that the function writes or takes the address of (module
   * state): its key for `__ykStatic`, its definition recorded by the unit. `fn` names the function
   * for a static local. Undefined when the unit cannot define it (then it is refused).
   */
  /**
   * A static's key, defined; `dynamic`, a function's static initialized when its declaration is
   * first reached (C++): its memory zero, and a guard byte beside it (its key, `#guard`).
   */
  readonly static?: (decl: ClangNode, fn?: string, dynamic?: boolean) => string | undefined;
  /** The unit is parsed with clang's -mlong-double-64: long double is double. */
  readonly longDouble64?: boolean;
  /** The unit's target is ILP32: a pointer and a long are 4 bytes. */
  readonly pointer32?: boolean;
  /**
   * How the unit's target passes variable arguments, so that a raised `va_list` is the target's
   * own (#2225; see VaModel). Undefined when the target's is not one of these: va_start, va_arg,
   * va_copy and a call that passes variable arguments are refused.
   */
  readonly vaModel?: VaModel;
  /** An enumeration constant's value, by its name (one scope in C; ids differ between dumps). */
  /** An enumeration constant's value, by its declaration's id when known (C++'s scoped
   * enumerations reuse names: `state::FILE`, `scheme::FILE`), else by its name. */
  readonly enumValue?: (name: string, id?: string) => bigint | undefined;
  /** An offsetof expression's value (clang's JSON does not say which member), in the function
   * being raised. */
  readonly offsetOf?: (e: ClangNode, fn?: ClangNode) => number | undefined;
  /** An asm statement's text (clang's JSON has none), in the function being raised. */
  readonly asmText?: (s: ClangNode, fn?: ClangNode) => string | undefined;
  /** C++: a unit's classes (an indexed unit's). */
  readonly cxx?: CxxUnit;
  /** Told the function's C signature as it is raised (see CSignature). */
  readonly signature?: (s: CSignature) => void;
  /** Told the C signatures of what it calls that is not raised with it (see CCalls). */
  readonly calls?: (c: CCalls) => void;
  /**
   * Told, for each `__ykBigToF64(` in the text in order, whether the 64-bit value it converts is a
   * C pointer (#2153): an address the lowering can hold as an integer. Only when one is; `false` is
   * "not known to be one" (a C integer converted to a double raises to the same text). Not part of
   * the atom's text, so not of its identity.
   */
  readonly pointerConversions?: (p: readonly boolean[]) => void;
}

/**
 * The C signatures of what a raised function calls that is not raised with it, for a backend
 * that calls at the C ABI (#2153). Not part of the atom's text, so not of its identity.
 */
export interface CCalls {
  /** Each external it calls or takes the address of (a C library function's), by its name. */
  readonly externals?: Readonly<Record<string, CSignature>>;
  /**
   * Each call through a function pointer in its text (`__ykFnAt(..)(..)`), in the text's order:
   * the pointee's signature (a method's, `method`, its object first); undefined where unknown.
   */
  readonly indirect?: readonly (CSignature | undefined)[];
}

/**
 * A raised function's C signature, each type by its kind (`i32`, `u64`, `f64`, `ptr`, `rec`, ...):
 * what a caller passes and gets back, for vectors computed against the native original (#1652).
 * `method` when it takes its object's address first.
 */
export interface CSignature {
  readonly params: readonly string[];
  readonly ret: string;
  readonly method: boolean;
  /** The function's type as clang spells it. */
  readonly spelled: string;
  /** Each parameter's record, by its position, where it is one (kind `rec`): how it is passed. */
  readonly records?: readonly (CRecordAbi | undefined)[];
  /**
   * The record it returns, where it returns one (kind `rec`) in C++: made in the caller's slot,
   * the atom's `__ret`, first.
   */
  readonly result?: CRecordAbi;
  /**
   * For each pointer parameter to a record (or to a bool), the offsets of the bools in what it
   * points to; for a method, `thisBools`, its object's. A buffer of random bytes holds a bool's
   * only values (0, 1) there: any other byte is no bool, and a call given one, undefined.
   */
  readonly bools?: readonly (readonly number[] | undefined)[];
  readonly thisBools?: readonly number[];
  /**
   * The size of what each pointer parameter points to (a reference's too), where it is a complete
   * type; and the method's object's. The evidence's ranges are whole elements of it.
   */
  readonly pointees?: readonly (number | undefined)[];
  readonly thisPointee?: number;
  /**
   * A destructor whose atom is its body alone: the members' and bases' destructions after it are
   * its caller's (`destroy`), where the symbol of the same name runs them too.
   */
  readonly bodyOnly?: true;
  /**
   * A method's class's default constructor (its symbol), where the unit has one: an object it
   * makes is a `this` a vector can call the method on, besides one of random bytes.
   */
  readonly made?: string;
}

/** A record passed by value: what a call passes, and what is in it (see c-evidence). */
export interface CRecordAbi {
  readonly size: number;
  readonly align: number;
  /**
   * Passed as the ABI passes a C struct (in registers, or a copy on the stack): a C record, or a
   * C++ one clang can pass in registers. Otherwise, by an invisible reference to a copy the caller
   * makes with the class's copy constructor.
   */
  readonly byValue: boolean;
  /**
   * Its scalars, through its bases, members and arrays, each by its offset and kind (a scalar
   * kind or `ptr`; a reference member is a `ptr`). Absent when it has a union that can hold a
   * pointer or a bool, a bit-field not of an integer, or a type that is not one.
   */
  readonly scalars?: readonly { readonly offset: number; readonly kind: string }[];
}

/**
 * Whether every value of a type's bytes is one of its values: integers and floats, through arrays,
 * records and unions (no pointer, bool, reference or enum, whose bytes need not be one).
 */
function plainBytes(u: CType, depth: number): boolean {
  if (depth > 16) return false;
  if (["i8", "u8", "i16", "u16", "i32", "u32", "i64", "u64", "f32", "f64"].includes(u.k))
    return true;
  if (u.k === "arr") return u.size !== undefined && plainBytes(u.of, depth + 1);
  if (u.k !== "rec") return false;
  const l = layoutOf(u);
  if (l.vptr !== undefined) return false;
  for (const [base] of l.bases ?? [])
    if (!plainBytes({ k: "rec", name: base }, depth + 1)) return false;
  for (const f of [...l.fields.values(), ...(l.unnamed ?? [])]) {
    if (isReferenceType(f.type)) return false;
    if (!plainBytes(parseType(f.type), depth + 1)) return false;
  }
  return true;
}

/** A record's ABI as a parameter (see CRecordAbi); undefined when clang gave no layout. */
function recordAbi(t: CType): CRecordAbi | undefined {
  if (t.k !== "rec") return undefined;
  let layout: RecordLayout;
  try {
    layout = layoutOf(t);
  } catch {
    return undefined;
  }
  const scalars: { offset: number; kind: string }[] = [];
  let whole = true;
  const walk = (u: CType, at: number, depth: number): void => {
    if (!whole) return;
    if (depth > 16 || scalars.length > 512) {
      whole = false;
      return;
    }
    if (u.k === "rec") {
      const l = layoutOf(u);
      // (A union of integers and floats alone, std::string's `{ _M_local_buf, _M_allocated_capacity }`:
      // its bytes, whichever member is read. One that can hold a pointer or a bool: none.)
      if (l.union === true) {
        if (!plainBytes(u, depth)) whole = false;
        return;
      }
      for (const [base, off] of l.bases ?? []) walk({ k: "rec", name: base }, at + off, depth + 1);
      if (l.vptr !== undefined) scalars.push({ offset: at + l.vptr, kind: "ptr" });
      for (const f of l.fields.values()) {
        // (A reference member is a pointer to its object; an integer bit-field, its bits of the
        // bytes, which every value of them is.)
        if (isReferenceType(f.type)) scalars.push({ offset: at + f.offset, kind: "ptr" });
        else if (f.bit !== undefined) {
          const b = parseType(f.type);
          if (!["i8", "u8", "i16", "u16", "i32", "u32", "i64", "u64"].includes(b.k)) {
            whole = false;
            return;
          }
        } else walk(parseType(f.type), at + f.offset, depth + 1);
      }
      // (A lambda's captures: by reference, a pointer; by copy, its type.)
      for (const f of l.unnamed ?? []) {
        if (isReferenceType(f.type)) scalars.push({ offset: at + f.offset, kind: "ptr" });
        else walk(parseType(f.type), at + f.offset, depth + 1);
      }
      return;
    }
    if (u.k === "arr") {
      if (u.size === undefined) {
        whole = false;
        return;
      }
      const each = sizeOf(u.of);
      for (let i = 0; i < u.size && whole; i++) walk(u.of, at + i * each, depth + 1);
      return;
    }
    if (u.k === "ptr" || u.k === "fn") {
      scalars.push({ offset: at, kind: "ptr" });
      return;
    }
    if (
      ["i8", "u8", "i16", "u16", "i32", "u32", "i64", "u64", "f32", "f64", "bool"].includes(u.k)
    ) {
      scalars.push({ offset: at, kind: u.k });
      return;
    }
    whole = false;
  };
  try {
    walk(t, 0, 0);
  } catch {
    whole = false;
  }
  // (A C++ class whose declaration is not found, as a template's spelling names it, has no
  // passing known: none, rather than a guess.)
  const byValue = unitCxx === undefined ? true : unitCxx.passInRegisters(t.name);
  if (byValue === undefined) return undefined;
  return { size: layout.size, align: layout.align, byValue, ...(whole ? { scalars } : {}) };
}

/** A lambda's closure (C++): its type, and each capture's field, in order. */
export interface Lambda {
  readonly record: string;
  readonly captures: readonly {
    readonly id: string;
    readonly byRef: boolean;
    readonly type: string;
  }[];
}

/** What the raiser asks of a C++ unit about its classes. */
export interface CxxUnit {
  /**
   * A function's symbol (its mangled name), through its redeclarations, by its id: how a unit
   * names a function another unit defines, as a linker does.
   */
  readonly mangledOf: (fnId: string) => string | undefined;
  /** A member function's class, as a record type (`struct Point`), by the function's id. */
  readonly classOf: (fnId: string) => string | undefined;
  /** The namespaces a function is in, outermost first (`simdjson::fallback::ondemand`). */
  readonly namespaceOf: (fnId: string) => string;
  /**
   * Whether a member function is static: its declaration in the class says so (an out-of-line
   * definition does not).
   */
  readonly isStaticMember: (fnId: string) => boolean;
  /** The constructor of a class (by its record type) of a type (`void (int, int)`). */
  readonly constructorOf: (
    record: string,
    type: string,
  ) =>
    | {
        readonly id: string;
        readonly body: boolean;
        /** Declared by the class (not implicit nor defaulted): defined here, or in another unit. */
        readonly provided?: boolean;
      }
    | undefined;
  /** A class's destructor, if it declares one. */
  readonly destructorOf: (record: string) =>
    | {
        readonly id: string;
        readonly body: boolean;
        /** Declared by the class (not implicit nor defaulted). */
        readonly provided?: boolean;
      }
    | undefined;
  /** Whether a member function is virtual. */
  readonly isVirtual: (methodId: string) => boolean;
  /** A class's type_info (RTTI): its static's key. */
  readonly typeinfoOf: (record: string) => string;
  /**
   * The type_info of a type not a class (`typeid(int)`, `typeid(const char *)`), by its type's
   * spelling: its static's key, or undefined for a type whose name is not written here.
   */
  readonly typeinfoOfType: (spelling: string) => string | undefined;
  /**
   * Whether code generation calls a method directly from a function (by their symbols and the
   * method's id): a qualified call, `Format::operator==(that)`, which the AST does not mark.
   */
  readonly calledDirectly: (callerSymbol: string, methodId: string) => boolean;
  /** Whether a member function is final, or its class is (a call of it is not dispatched). */
  readonly isFinal: (methodId: string) => boolean;
  /** A function's parameter's default argument (its expression), by the function's id. */
  readonly defaultArgOf: (fnId: string, index: number) => ClangNode | undefined;
  /**
   * The member typedefs and aliases in scope in a member function, by its id (its class's, then
   * the classes it is nested in): each name's type, as the class template's instance has it.
   */
  readonly typedefsOf: (fnId: string) => ReadonlyMap<string, string>;
  /** A member's default initializer (`bool has = false;`), by the member's id. */
  readonly fieldInitOf: (fieldId: string) => ClangNode | undefined;
  /** A member's type as its declaration has it (with clang's desugared type), by the member's id. */
  readonly fieldTypeOf?: (fieldId: string) => ClangNode["type"];
  /** A static data member (a class's static variable, V8's read-only flags), by its id. */
  readonly staticMemberOf?: (memberId: string) => ClangNode | undefined;
  /**
   * A class's move constructor (`move`) or copy constructor, when not trivial: an object moved or
   * copied to another place runs it (std::string's points into itself).
   */
  readonly copyCtorOf: (
    record: string,
    move: boolean,
  ) => { readonly id: string; readonly body: boolean } | undefined;
  /** Whether a function of the unit has this name (a local of the name would hide it). */
  readonly isFunctionName: (name: string) => boolean;
  /** Whether a class's copy and move assignments are trivial (an assignment is its bytes). */
  readonly trivialAssign: (record: string) => boolean;
  /** Whether a class's copy and move constructors are trivial (a copy is its bytes). */
  readonly trivialCopy: (record: string) => boolean;
  /**
   * Whether a class is passed by value as the ABI passes a C struct (clang's
   * `canPassInRegisters`), not by an invisible reference to a copy the caller makes; undefined
   * when its declaration is not found.
   */
  readonly passInRegisters: (record: string) => boolean | undefined;
  /** Whether a class is made and destroyed by nothing (trivial default constructor and destructor). */
  readonly trivialMade: (record: string) => boolean;
  /**
   * Whether a class's destructor of an empty body leaves its vptr as it is, as clang's code does
   * (`CanSkipVTablePointerInitialization`): each field's destructor, through its fields and bases,
   * has an empty body too, so nothing it runs can call through the vptr.
   */
  readonly fieldsDestroyTrivially: (record: string) => boolean;
  /** A class's default constructor's symbol (one of no parameters, not deleted), if it has one. */
  readonly defaultConstructorOf: (record: string) => string | undefined;
  /** Whether each of a class's members and bases is trivially destructible (false if not found). */
  readonly partsTrivial: (record: string) => boolean;
  /** A member's default initializer, by its class's name and its own. */
  readonly memberInitOf: (record: string, field: string) => ClangNode | undefined;
  /**
   * A member's type as its class's declaration has it, with clang's desugared type (a class
   * template's instance's `pointer _M_start`: `int **`), by its class's name and its own.
   */
  readonly memberTypeOf?: (record: string, field: string) => ClangNode["type"] | undefined;
  /**
   * A lambda's call operator, by its id: the closure's type, and its captures (each captured
   * variable's id, in the closure's field order, by reference or by copy).
   */
  readonly lambdaOf: (methodId: string) => Lambda | undefined;
  /**
   * A captureless lambda's static invoker (`__invoke`, what its conversion to a function pointer
   * gives; clang leaves its body empty): its closure's call operator's id.
   */
  readonly invokedBy: (methodId: string) => string | undefined;
  /** A virtual member function's slot in its class's vtable; a destructor's, `deleting`. */
  readonly slotOf: (methodId: string, objectClass?: string) => number | undefined;
  /** Whether a class has a pure virtual function, of its own or not overridden. */
  readonly isAbstract: (record: string) => boolean;
  readonly deletingSlotOf: (record: string) => number | undefined;
  /**
   * A class's own `operator delete` for one object (`void (void *)`, or with its size), declared
   * by the class itself (not a base's), if any.
   */
  readonly operatorDeleteOf?: (record: string) => ClangNode | undefined;
  /**
   * A class's vtable, as module state: its static's key (the functions' addresses, from the
   * address point). Its destructor entries are made from `destroy` (complete, and deleting: then
   * freed).
   */
  /**
   * A thrown object's destroying and freeing, of a class whose destructor is not virtual (a
   * handler finds a virtual one in the vtable): an atom's key, a function of its address.
   */
  readonly dropOf?: (record: string, destroy: (addr: string, t: CType) => string[]) => string;
  readonly vtableOf: (
    record: string,
    destroy: (addr: string, t: CType) => string[],
    /** The deleting destructor's freeing of the object at `addr`: by its class's operator delete. */
    free: (addr: string, t: CType) => string,
    /** The class's declaration (a constructor's), which a local class's vtable is of alone. */
    classId?: string,
  ) => string;
  /**
   * A class's secondary vtable pointers (C++, a polymorphic base after the first): each one's
   * offset in the object, and its address point's offset in the class's vtable static.
   */
  readonly secondaryVtables: (
    record: string,
  ) => readonly { readonly offset: number; readonly at: number }[];
  /** A member function's class's declaration id. */
  readonly classIdOf: (fnId: string) => string | undefined;
}

/**
 * Where a C object lives. A local whose address is taken or that is passed as an array, every
 * record, and everything reached through a pointer, is memory (`mem`: an address expression); any
 * other local is a JavaScript variable (`reg`), an array only indexed is a JavaScript array.
 */
type Place =
  | { readonly k: "reg"; readonly e: string; readonly t: CType }
  | { readonly k: "mem"; readonly addr: string; readonly t: CType }
  /** A bit-field: `width` bits from bit `shift` of the storage unit (an unsigned `unit`) at `addr`. */
  | {
      readonly k: "bits";
      readonly addr: string;
      readonly t: CType;
      readonly unit: CType;
      readonly shift: number;
      readonly width: number;
    };

const SIGNED = new Set(["i8", "i16", "i32", "i64"]);

/**
 * A bit-field of a record at `addr`: in a storage unit the size of its type, aligned, holding all
 * its bits (else a 64-bit unit from its first byte).
 */
function bitsPlace(
  addr: string,
  bit: { readonly start: number; readonly width: number },
  t: CType,
): Place & { k: "bits" } {
  const size = sizeOf(t);
  const unitBits = size * 8;
  let unitOff = Math.floor(bit.start / unitBits) * size;
  let unit: CType = { k: size === 1 ? "u8" : size === 2 ? "u16" : size === 4 ? "u32" : "u64" };
  if (bit.start - unitOff * 8 + bit.width > unitBits) {
    unitOff = Math.floor(bit.start / 8);
    unit = { k: "u64" };
    if (bit.start - unitOff * 8 + bit.width > 64)
      throw new RaiseCError("a bit-field straddles its storage");
  }
  return {
    k: "bits",
    addr: unitOff === 0 ? addr : `(${addr} + ${unitOff})`,
    t,
    unit,
    shift: bit.start - unitOff * 8,
    width: bit.width,
  };
}

/** A bit-field's value, from its storage unit's address `a`. */
function bitsRead(a: string, p: Place & { k: "bits" }): string {
  const { unit, shift, width, t } = p;
  if (unit.k === "u64") {
    const raw = `((__ykLoad64(${a}) >> ${shift}n) & ${(1n << BigInt(width)) - 1n}n)`;
    const v =
      SIGNED.has(t.k) && width < 64 ? `(__ykI64(${raw} << ${64 - width}n) >> ${64 - width}n)` : raw;
    return convert(v, { k: SIGNED.has(t.k) ? "i64" : "u64" }, t);
  }
  const raw = `((${loadAt(a, unit)} >>> ${shift}) & ${width === 32 ? 0xffffffff : 2 ** width - 1})`;
  const v =
    SIGNED.has(t.k) && width < 32
      ? `((${raw} << ${32 - width}) >> ${32 - width})`
      : `(${raw} >>> 0)`;
  return convert(v, { k: SIGNED.has(t.k) ? "i32" : "u32" }, t);
}

/** The storage unit's new value with the bit-field set to `v` (of the field's type), at `a`. */
function bitsMerge(a: string, p: Place & { k: "bits" }, v: string): string {
  const { unit, shift, width, t } = p;
  if (unit.k === "u64") {
    const mask = ((1n << BigInt(width)) - 1n) << BigInt(shift);
    const bits = wide(t) ? `__ykU64(${v})` : convert(v, t, { k: "u64" });
    return `((__ykLoad64(${a}) & ${~mask & ((1n << 64n) - 1n)}n) | ((${bits} << ${shift}n) & ${mask}n))`;
  }
  const mask = (width === 32 ? 0xffffffff : 2 ** width - 1) * 2 ** shift;
  const keep = (~mask >>> 0) & (unit.k === "u8" ? 0xff : unit.k === "u16" ? 0xffff : 0xffffffff);
  const bits = convert(v, t, { k: "u32" });
  return `(((${loadAt(a, unit)} & ${keep}) | ((${bits} << ${shift}) & ${mask >>> 0})) >>> 0)`;
}

/** A value of type `t` loaded from memory at `a` (DEC-DUC-OPERATIONS-AS-ATOMS-001's memory leaves). */
function loadAt(a: string, t: CType): string {
  switch (t.k) {
    case "u8":
      return `__ykLoad8(${a})`;
    case "i8":
      return toNarrow(`__ykLoad8(${a})`, t);
    case "u16":
      return `__ykLoad16(${a})`;
    case "i16":
      return toNarrow(`__ykLoad16(${a})`, t);
    case "u32":
      return `__ykLoad32(${a})`;
    case "i32":
      return `(__ykLoad32(${a}) | 0)`;
    case "u64":
      return `__ykLoad64(${a})`;
    case "i64":
      return `__ykI64(__ykLoad64(${a}))`;
    case "f64":
      return `__ykLoadF64(${a})`;
    case "f32":
      return `__ykLoadF32(${a})`;
    case "bool":
      return `(__ykLoad8(${a}) !== 0)`;
    case "ptr":
      return unitPointer32
        ? `(__ykLoad32(${a}) >>> 0)`
        : `__ykBigToF64(/*ykPtr*/__ykI64(__ykLoad64(${a})))`;
    // (A 128-bit integer, a bigint: its two 64-bit halves, the low one first.)
    case "u128":
    case "i128":
      return `((p) => ${wrap128("__ykLoad64(p) | (__ykLoad64(p + 8) << 64n)", t.k === "i128")})(${a})`;
    default:
      throw new RaiseCError(`a load of ${t.k} (a ${t.k === "rec" ? "struct by value" : t.k})`);
  }
}

/** Store `v` (already of type `t`) at `a`; its value is `v`, as an assignment's is. */
function storeAt(a: string, t: CType, v: string): string {
  switch (t.k) {
    case "u8":
    case "i8":
      return `__ykStore8(${a}, ${v})`;
    case "u16":
    case "i16":
      return `__ykStore16(${a}, ${v})`;
    case "u32":
    case "i32":
      return `__ykStore32(${a}, ${v})`;
    case "u64":
    case "i64":
      return `__ykStore64(${a}, ${v})`;
    case "f64":
      return `__ykStoreF64(${a}, ${v})`;
    case "f32":
      return `__ykStoreF32(${a}, ${v})`;
    case "bool":
      return `(__ykStore8(${a}, (${v}) ? 1 : 0) !== 0)`;
    case "ptr":
      return unitPointer32
        ? `(__ykStore32(${a}, ${v}) >>> 0)`
        : `__ykBigToF64(/*ykPtr*/__ykI64(__ykStore64(${a}, __ykNumToBig(${v}))))`;
    case "u128":
    case "i128":
      return `((p, x) => (__ykStore64(p, x & 0xffffffffffffffffn), __ykStore64(p + 8, (x >> 64n) & 0xffffffffffffffffn), x))(${a}, ${v})`;
    default:
      throw new RaiseCError(`a store of ${t.k}`);
  }
}

/** An index or offset as a number of elements (a 64-bit one read as signed: addresses wrap). */
const indexNum = (e: string, t: CType): string => (wide(t) ? `__ykBigToF64(__ykI64(${e}))` : e);
const scaled = (e: string, size: number): string => (size === 1 ? e : `(${e} * ${size})`);

/** The bytes of a C string literal's value as clang prints it (C escapes), with its NUL. */
/**
 * A string literal's code units, with its NUL, and their kind: a narrow (or u8) literal's bytes,
 * its UTF-8; a `u"..."` literal's UTF-16 units; a `U"..."` or (Linux) `L"..."` literal's code points.
 * clang spells a character outside ASCII as itself or as `\u`/`\U`; an escape `\x` or octal is
 * one unit.
 */
function cStringUnits(literal: string): { kind: "u8" | "u16" | "u32"; values: number[] } {
  const prefix = /^(u8|u|U|L)?"/.exec(literal)?.[1] ?? "";
  const kind = prefix === "u" ? "u16" : prefix === "U" || prefix === "L" ? "u32" : "u8";
  const mask = kind === "u8" ? 0xff : kind === "u16" ? 0xffff : 0xffffffff;
  const body = literal.replace(/^(?:u8|u|U|L)?"/, "").replace(/"$/, "");
  const out: number[] = [];
  const point = (cp: number): void => {
    if (kind === "u8") out.push(...Buffer.from(String.fromCodePoint(cp), "utf8"));
    else if (kind === "u32") out.push(cp);
    else if (cp > 0xffff)
      out.push(0xd800 + ((cp - 0x10000) >> 10), 0xdc00 + ((cp - 0x10000) & 0x3ff));
    else out.push(cp);
  };
  const simple: Record<string, number> = {
    n: 10,
    t: 9,
    r: 13,
    "0": 0,
    a: 7,
    b: 8,
    f: 12,
    v: 11,
    e: 27,
  };
  for (let i = 0; i < body.length; i++) {
    const c = body.codePointAt(i) as number;
    if (c !== 0x5c) {
      point(c);
      if (c > 0xffff) i++;
      continue;
    }
    const n = body[++i] as string;
    if (n === "x") {
      const m = /^[0-9a-fA-F]+/.exec(body.slice(i + 1)) as RegExpExecArray;
      out.push(Number.parseInt(m[0], 16) & mask);
      i += m[0].length;
    } else if (n === "u" || n === "U") {
      const digits = n === "u" ? 4 : 8;
      point(Number.parseInt(body.slice(i + 1, i + 1 + digits), 16));
      i += digits;
    } else if (/[0-7]/.test(n)) {
      const m = /^[0-7]{1,3}/.exec(body.slice(i)) as RegExpExecArray;
      out.push(Number.parseInt(m[0], 8) & mask);
      i += m[0].length - 1;
    } else if (simple[n] !== undefined && !(n === "0" && /[0-7]/.test(body[i + 1] ?? ""))) {
      out.push(simple[n] as number);
    } else out.push(n.charCodeAt(0));
  }
  out.push(0);
  return { kind, values: out };
}

/** The element kind the data leaf lays out (little-endian): C's scalar kinds. */
const dataKind = (t: CType): string =>
  t.k === "ptr" ? (unitPointer32 ? "u32" : "u64") : t.k === "bool" ? "u8" : t.k;

/** An array's innermost element type (an array of arrays' scalars). */
const elementOf = (t: CType): CType => (t.k === "arr" ? elementOf(t.of) : t);

/**
 * A nested array literal (`[[1, 2], [3, 4]]`) as one flat one (`[1, 2, 3, 4]`): the brackets inside
 * the outer pair, outside any parentheses, dropped (an element is a constant expression).
 */
function flatLiteral(literal: string): string {
  let out = "";
  let parens = 0;
  let brackets = 0;
  for (const c of literal) {
    if (c === "(") parens++;
    else if (c === ")") parens--;
    else if (parens === 0 && c === "[") {
      brackets++;
      if (brackets > 1) continue;
    } else if (parens === 0 && c === "]") {
      brackets--;
      if (brackets > 0) continue;
    }
    out += c;
  }
  return out;
}

/**
 * A function of the unit as the TypeScript the lifter reads: `export function f(..)`. A call to
 * another function of the unit is a call of that name, a reference the link makes an atom.
 */
/**
 * A member function's key within its class: its name and its parameters and qualifiers, without
 * namespaces or spaces (`area() const`, as a declaration's type or clang's vtable dump spells it).
 */
/** A class's own name, without its tag, scopes and template arguments (`StringByteSink`). */
const simpleClass = (record: string): string => {
  let t = record.replace(/^(struct|class|union) /, "");
  for (let prev = ""; prev !== t; ) {
    prev = t;
    t = t.replace(/<[^<>]*>/g, "");
  }
  return t.split("::").pop() ?? "";
};

/**
 * The instance of a class template a vtable dump's rows name (`ns::Holder<char>`, of
 * `int ns::Holder<char>::get(int) const`), by the template's own name; none for a class that is
 * not one.
 */
function instanceIn(rows: readonly string[], simple: string): string | undefined {
  const head = `${simple}<`;
  for (const t of rows)
    for (let i = t.indexOf(head); i >= 0; i = t.indexOf(head, i + 1)) {
      if (i > 0 && /\w/.test(t[i - 1] as string)) continue;
      let depth = 0;
      let end = -1;
      for (let j = i + simple.length; j < t.length; j++) {
        if (t[j] === "<") depth++;
        else if (t[j] === ">" && --depth === 0) {
          end = j;
          break;
        }
      }
      if (end < 0 || !t.startsWith("::", end + 1)) continue;
      let start = i;
      while (start > 0 && /[\w:]/.test(t[start - 1] as string)) start--;
      return t.slice(start, end + 1);
    }
  return undefined;
}

/** A class's whole name as a vtable dump spells it, without its tag or spaces (`ns::Holder<int>`). */
const vtableName = (record: string): string =>
  record
    .replace(/^(struct|class|union) /, "")
    .replace(/\(anonymous namespace\)::/g, "")
    .replace(/\s+/g, "");

const memberKey = (name: string, signature: string): string =>
  name +
  signature
    .slice(signature.indexOf("("))
    .replace(/\s*\bnoexcept\b(\([^)]*\))?/g, "")
    .replace(/\s*\bthrow\b\s*(\(\s*\))?/g, "")
    .replace(/\(anonymous namespace\)::/g, "")
    .replace(/\b[A-Za-z_]\w*::/g, "")
    .replace(/\s+/g, "");

/** A template's arguments, split at its top-level commas. */
function splitTemplateArgs(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  // (Inside parentheses, `decltype(a() > b())`, an angle bracket can be an operator.)
  let parens = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "(" || c === "[") parens++;
    else if (c === ")" || c === "]") parens--;
    else if (parens === 0 && c === "<") depth++;
    else if (parens === 0 && c === ">") depth--;
    else if (c === "," && depth === 0 && parens === 0) {
      out.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(text.slice(start).trim());
  return out;
}

/** A function type's return type: what is before its parameter list (the last parenthesis). */
export function returnTypeOf(spelled: string): string {
  // (Attributes after the parameters, `[[clang::lifetimebound]]`, are not the type.)
  const fnType = spelled
    .replace(/\s*\[\[[^\]]*\]\]/g, "")
    .replace(/\s*__attribute__\(\((?:[^()]|\([^()]*\))*\)\)/g, "");
  // A trailing return type (C++: `auto (uint32_t) -> std::string`): the one it trails.
  if (/^auto\s*\(/.test(fnType)) {
    const open = fnType.indexOf("(");
    for (let i = open, depth = 0; i < fnType.length; i++) {
      if (fnType[i] === "(") depth++;
      else if (fnType[i] === ")" && --depth === 0) {
        const arrow = /^[^>]*?->\s*(.*)$/.exec(fnType.slice(i + 1));
        if (arrow !== null) return returnTypeOf(`${arrow[1] as string} ()`);
        break;
      }
    }
  }
  // (Every qualifier after the parameters: `() const noexcept`.)
  let t = fnType.trim();
  for (let prev = ""; prev !== t; ) {
    prev = t;
    t = t.replace(/\s*(const|volatile|noexcept(\([^)]*\))?|&&?)\s*$/, "").trim();
    // (A noexcept of an expression with parentheses in it, `noexcept(noexcept(*declval<T>()))`.)
    if (t.endsWith(")")) {
      let depth = 0;
      for (let i = t.length - 1; i >= 0; i--) {
        if (t[i] === ")") depth++;
        else if (t[i] === "(" && --depth === 0) {
          if (/\bnoexcept\s*$/.test(t.slice(0, i)))
            t = t
              .slice(0, i)
              .replace(/\s*\bnoexcept\s*$/, "")
              .trim();
          break;
        }
      }
    }
  }
  if (!t.endsWith(")")) return t;
  let depth = 0;
  for (let i = t.length - 1; i >= 0; i--) {
    if (t[i] === ")") depth++;
    else if (t[i] === "(" && --depth === 0) return t.slice(0, i).trim();
  }
  return t;
}

/**
 * Whether a variable of this type is itself constant: `const int`, `const char [4]`,
 * `char *const`; not `const char *` (a pointer to constants, itself writable).
 */
const constVariable = (qualType: string): boolean => {
  const star = qualType.lastIndexOf("*");
  return star < 0 ? /\bconst\b/.test(qualType) : /\bconst\b/.test(qualType.slice(star));
};

/** Whether two clang types are one C type (as raised). */
const sameType = (
  a: { qualType: string } | undefined,
  b: { qualType: string } | undefined,
): boolean => {
  try {
    return JSON.stringify(ctype(a)) === JSON.stringify(ctype(b));
  } catch {
    return false;
  }
};

/** A record type's name as parseType names it (a lambda's closure: `class (lambda at ..)`). */
const parseRecordName = (spelled: string): string => {
  const t = parseType(spelled);
  return t.k === "rec" ? t.name : spelled;
};

/** A lambda's closure fields (C++): each capture's offset, by reference an address (8 bytes). */
function closureFields(
  caps: readonly { readonly byRef: boolean; readonly type: string }[],
): { offset: number; byRef: boolean }[] {
  let at = 0;
  return caps.map((c) => {
    const t = c.byRef ? undefined : parseType(c.type);
    const size = t === undefined ? 8 : sizeOf(t);
    const align = t === undefined ? 8 : alignOf(t);
    at = Math.ceil(at / align) * align;
    const offset = at;
    at += size;
    return { offset, byRef: c.byRef };
  });
}

/** Where a class's vtable pointer is (C++): its own, or its primary base's. */
function vptrOf(record: string): number | undefined {
  const l = unitLayout(record);
  if (l?.vptr !== undefined) return l.vptr;
  for (const [b, o] of l?.bases ?? []) {
    const v = vptrOf(b);
    if (v !== undefined) return o + v;
  }
  return undefined;
}

/** A base class's offset in a derived one (C++), through intermediate bases. */
/**
 * Whether a record is a union: by its tag, or by its layout whatever tag its name was spelled with
 * (a type's `struct icu_78::Locale::Payload` for ICU's `union Payload`).
 */
function isUnion(name: string): boolean {
  if (/^union /.test(name)) return true;
  // (An unnamed record says which it is in its name, `(unnamed struct at ..)`; the layouts' keys
  // do not.)
  if (/\((?:unnamed|anonymous)/.test(name)) return /\((?:unnamed|anonymous) union\b/.test(name);
  // (Otherwise by its layout, which knows its tag whatever this name's is: a lookup finds a
  // record under any tag, so two lookups' identity says nothing.)
  return unitLayout(name)?.union === true;
}

function baseOffset(derived: string, base: string): number | undefined {
  // (One record whatever its tag is spelled: the dump's `class`, a type's `struct`.)
  const untagged = (n: string): string => recordKey(n).replace(/^(?:struct|class|union) /, "");
  if (untagged(derived) === untagged(base)) return 0;
  // (Or one layout under two spellings: an enumeration's argument as a cast in a type,
  // `_Sp_counted_base<(_Lock_policy)2U>`, and as its enumerator in the dump; a template's default
  // arguments spelled, `allocator<basic_string<char, char_traits<char>, allocator<char>>>`, and
  // left out.)
  const l = unitLayout(derived);
  if (l !== undefined) {
    const bl = ["struct", "class", "union"]
      .map((t) => unitLayout(`${t} ${base.replace(/^(?:struct|class|union) /, "")}`))
      .find((x) => x !== undefined);
    if (bl === l) return 0;
  }
  for (const [b, o] of l?.bases ?? []) {
    const rest = baseOffset(b, base);
    if (rest !== undefined) return o + rest;
  }
  return undefined;
}

/**
 * A function's return type. One a template's instance spells through a member of a dependent type
 * (`typename std::conditional_t<std::is_enum<T>::value, ..>::type`, V8's
 * CastToUnderlyingTypeIfEnum; `typename Map::Bits1::HasPrototypeSlotBit::FieldType`), which the
 * function's type leaves unresolved, or an alias template's: the type its return statements'
 * values have, which clang
 * gives desugared.
 */
function returnTypeIn(fn: ClangNode, fnType: string): CType {
  const written = returnTypeOf(fnType);
  try {
    // (A decltype, std::begin's `auto (const C &) -> decltype(__cont.begin())`, which the
    // instance's type leaves as written: its return statements' type.)
    if (/^decltype\s*\(/.test(written.trim())) throw new RaiseCError(`the return type ${written}`);
    return ctype({ qualType: written });
  } catch (e) {
    // (Or through an alias template, V8's `UnderlyingTypeIfEnum<ScopeType>`: any the unit does
    // not resolve.)
    let found: ClangNode | undefined;
    const walk = (n: ClangNode): void => {
      if (found !== undefined) return;
      if (n.kind === "ReturnStmt" && (n.inner ?? [])[0] !== undefined) {
        found = (n.inner as ClangNode[])[0];
        return;
      }
      // (Not a lambda's own returns.)
      if (n.kind === "LambdaExpr") return;
      for (const k of n.inner ?? []) walk(k);
    };
    walk(fn);
    if (found?.type === undefined) throw e;
    return ctype(found.type);
  }
}

/** A class's own allocation function (`operator new`, `operator delete[]`): static, written so or not. */
const allocationMember = (fn: ClangNode): boolean =>
  fn.kind === "CXXMethodDecl" && /^operator (?:new|delete)(?:\[\])?$/.test(fn.name ?? "");

/** A function's symbol: its mangled name (C++), or its name (C). */
export const symbolOf = (fn: ClangNode): string =>
  (fn as { mangledName?: string }).mangledName ?? fn.name ?? "";

/**
 * V8's public API (`v8::String::NewFromUtf8`, `v8::Local<T>::IsEmpty`, ..): the boundary node/src
 * is written against, the runtime's leaves (raise-cpp-v8.ts), never raised, even where its header
 * defines it inline (its inline functions read V8's heap layout). Not V8's own implementation
 * (`v8::base`, `v8::internal`, `v8::bigint`), which is shaved.
 */
export const isV8Api = (symbol: string): boolean =>
  /^_ZNK?2v8/.test(symbol) && !/^_ZNK?2v8(?:4base|8internal|6bigint)/.test(symbol);

/**
 * Each direct call in a function, numbered among the calls of functions of the same name, in
 * the order code generation emits them: a call's arguments (and their calls) before it, a for
 * loop's body before its increment.
 */
function emissionOrder(fn: ClangNode): Map<ClangNode, number> {
  const out = new Map<ClangNode, number>();
  const counts = new Map<string, number>();
  const walk = (n: ClangNode): void => {
    const kids = n.inner ?? [];
    if (n.kind === "ForStmt") {
      const [init, condVar, c, inc, b] = kids;
      for (const k of [init, condVar, c, b, inc]) if (k?.kind !== undefined) walk(k);
      return;
    }
    for (const k of kids) walk(k);
    if (n.kind === "CallExpr") {
      const name = stripCasts(kids[0] as ClangNode).referencedDecl?.name;
      if (name !== undefined) {
        const i = counts.get(name) ?? 0;
        counts.set(name, i + 1);
        out.set(n, i);
      }
    }
  };
  walk(fn);
  return out;
}

/** The function being raised's calls' signatures (see CCalls), while it is raised. */
let callSigs: { externals: Map<string, CSignature>; indirect: CSignature[] } | undefined;
/**
 * A call through a function pointer, `__ykFnAt(addr)`, marked with its signature for CCalls:
 * the mark, a comment, is taken out of the text when the function is done.
 */
function markedFnAt(addr: string, sig: CSignature | undefined): string {
  if (callSigs === undefined || sig === undefined) return `__ykFnAt(${addr})`;
  callSigs.indirect.push(sig);
  return `__ykFnAt(/*ykSig:${callSigs.indirect.length - 1}*/${addr})`;
}
/**
 * A function type's signature, by its spelling (a pointer's, `int (*)(int)`, or a member
 * pointer's, `int (C::*)(int)`: its pointee's): each type by its kind, a reference a pointer, as
 * a raised function's own; a variadic one's fixed parameters. Undefined when not a function type.
 */
function fnTypeSignature(spelled: string, method = false): CSignature | undefined {
  // (Attributes are not the type: `void (void) __attribute__((noreturn))` takes no parameters.)
  const t = spelled
    .replace(/\s*__attribute__\(\((?:[^()]|\([^()]*\))*\)\)/g, "")
    .replace(/\(\s*(?:[\w:<>, ]+::)?\*\s*(?:const\s*)?\)/, "")
    .trim();
  const bare = t.replace(/\s*noexcept\b.*$/, "").replace(/(?:\s*(?:const|volatile|&&?))+\s*$/, "");
  const m = /\(([^()]*(?:\([^()]*\)[^()]*)*)\)\s*$/.exec(bare);
  if (m === null) return undefined;
  const list = (m[1] as string).replace(/,?\s*\.\.\.\s*$/, "").trim();
  const kindOf = (x: string): string => {
    if (/&&?$/.test(x.trim())) return "ptr";
    try {
      return parseType(x).k;
    } catch {
      return "?";
    }
  };
  const params = list === "" || list === "void" ? [] : splitTemplateArgs(list);
  return { params: params.map(kindOf), ret: kindOf(returnTypeOf(bare)), method, spelled: t };
}
/** A function's signature, by its declaration (an external's: see CCalls). */
function declSignature(d: ClangNode): CSignature | undefined {
  const spelled = d.type?.desugaredQualType ?? d.type?.qualType ?? "";
  const sig = fnTypeSignature(spelled);
  return sig === undefined ? undefined : { ...sig, spelled: d.type?.qualType ?? spelled };
}
/** An external's signature, for CCalls. */
function noteExternal(name: string, sig: CSignature | undefined): void {
  if (callSigs !== undefined && sig !== undefined && !callSigs.externals.has(name))
    callSigs.externals.set(name, sig);
}
const ABORT_SIGNATURE: CSignature = {
  params: [],
  ret: "void",
  method: false,
  spelled: "void (void)",
};
/** A deleting or complete destructor through a vtable, or a thrown object's drop function. */
const DESTRUCTOR_SIGNATURE: CSignature = {
  params: [],
  ret: "void",
  method: true,
  spelled: "void ()",
};
const DROP_SIGNATURE: CSignature = {
  params: ["ptr"],
  ret: "void",
  method: false,
  spelled: "void (void *)",
};

export function raiseCFunction(
  fn: ClangNode,
  resolve: CalleeResolver,
  externals: Set<string> = new Set(),
  resolveGlobal: GlobalResolver = () => undefined,
  types: UnitTypes = {},
): string {
  const saved = [unitTypedef, unitLayout, unitLongDouble64, unitPointer32, unitVaModel] as const;
  unitTypedef = types.typedef ?? (() => undefined);
  unitLayout = types.layout ?? (() => undefined);
  unitLongDouble64 = types.longDouble64 === true;
  unitPointer32 = types.pointer32 === true;
  unitVaModel = types.vaModel;
  const savedEnum = [unitEnumValue, unitOffsetOf, unitCxx] as const;
  unitCxx = types.cxx;
  unitEnumValue = types.enumValue ?? (() => undefined);
  unitOffsetOf = types.offsetOf ?? (() => undefined);
  const savedAsm = unitAsmText;
  unitAsmText = types.asmText ?? (() => undefined);
  const savedFn = raisingFn;
  raisingFn = fn;
  localTypedefs.clear();
  const savedCalls = callSigs;
  callSigs = { externals: new Map(), indirect: [] };
  try {
    const marked = raiseBody(fn, resolve, externals, resolveGlobal, types.static);
    // (Each call through a pointer's signature, by its place in the text: the marks taken out.)
    const indirect: (CSignature | undefined)[] = [];
    const sigs = callSigs.indirect;
    const source = marked.replace(/__ykFnAt\((?:\/\*ykSig:(\d+)\*\/)?/g, (_, k?: string) => {
      indirect.push(k === undefined ? undefined : sigs[Number(k)]);
      return "__ykFnAt(";
    });
    const ext = [...callSigs.externals].filter(([n]) => externals.has(n));
    if (types.calls !== undefined && (ext.length > 0 || indirect.some((x) => x !== undefined)))
      types.calls({
        ...(ext.length > 0 ? { externals: Object.fromEntries(ext) } : {}),
        ...(indirect.some((x) => x !== undefined) ? { indirect } : {}),
      });
    if (types.signature !== undefined) {
      const params = (fn.inner ?? []).filter((c) => c.kind === "ParmVarDecl");
      const method =
        ["CXXMethodDecl", "CXXConstructorDecl", "CXXDestructorDecl", "CXXConversionDecl"].includes(
          fn.kind,
        ) &&
        fn.storageClass !== "static" &&
        !allocationMember(fn) &&
        unitCxx?.isStaticMember(fn.id ?? "") !== true;
      const kind = (t: () => CType): string => {
        try {
          return t().k;
        } catch {
          return "?";
        }
      };
      const spelled = fn.type?.qualType ?? "";
      const records = params.map((p) => {
        try {
          return recordAbi(ctype(p.type));
        } catch {
          return undefined;
        }
      });
      const retType = () =>
        ctype({
          qualType: returnTypeOf(spelled),
          ...(fn.type?.desugaredQualType !== undefined
            ? { desugaredQualType: returnTypeOf(fn.type.desugaredQualType) }
            : {}),
        });
      let returned: CRecordAbi | undefined;
      if (unitCxx !== undefined)
        try {
          returned = recordAbi(retType());
        } catch {
          returned = undefined;
        }
      // (The bools of a record a pointer parameter points to, or of the method's object.)
      const boolsOf = (t: CType): number[] | undefined => {
        if (t.k === "bool") return [0];
        if (t.k !== "rec") return undefined;
        const offsets = (recordAbi(t)?.scalars ?? [])
          .filter((x) => x.kind === "bool")
          .map((x) => x.offset);
        return offsets.length > 0 ? offsets : undefined;
      };
      const bools = params.map((p) => {
        try {
          const t = ctype(p.type);
          return t.k === "ptr" ? boolsOf(t.to) : undefined;
        } catch {
          return undefined;
        }
      });
      const sized = (t: CType): number | undefined => {
        try {
          const n = sizeOf(t);
          return n > 0 ? n : undefined;
        } catch {
          return undefined;
        }
      };
      const pointees = params.map((p) => {
        try {
          const t = ctype(p.type);
          return t.k === "ptr" ? sized(t.to) : undefined;
        } catch {
          return undefined;
        }
      });
      let thisPointee: number | undefined;
      let thisBools: number[] | undefined;
      if (method && unitCxx !== undefined) {
        const cls = unitCxx.classOf(fn.id ?? "");
        thisPointee = cls === undefined ? undefined : sized({ k: "rec", name: cls });
      }
      if (method && unitCxx !== undefined) {
        const cls = unitCxx.classOf(fn.id ?? "");
        try {
          thisBools = cls === undefined ? undefined : boolsOf({ k: "rec", name: cls });
        } catch {
          thisBools = undefined;
        }
      }
      types.signature({
        params: params.map((p) => kind(() => ctype(p.type))),
        ...(bools.some((b) => b !== undefined) ? { bools } : {}),
        ...(thisBools !== undefined ? { thisBools } : {}),
        ...(pointees.some((n) => n !== undefined) ? { pointees } : {}),
        ...(thisPointee !== undefined ? { thisPointee } : {}),
        ...(records.some((r) => r !== undefined) ? { records } : {}),
        ...(returned !== undefined ? { result: returned } : {}),
        ...(() => {
          if (!method || fn.kind !== "CXXMethodDecl" || unitCxx === undefined) return {};
          const made = unitCxx.defaultConstructorOf(unitCxx.classOf(fn.id ?? "") ?? "");
          return made !== undefined ? { made } : {};
        })(),
        ...(fn.kind === "CXXDestructorDecl" &&
        unitCxx !== undefined &&
        !unitCxx.partsTrivial(unitCxx.classOf(fn.id ?? "") ?? "")
          ? { bodyOnly: true as const }
          : {}),
        ret: kind(retType),
        method,
        spelled,
      });
    }
    // (Which conversions are of pointers, by their place in the text: the marks taken out.)
    const pointers: boolean[] = [];
    const text = source.replace(/__ykBigToF64\((\/\*ykPtr\*\/)?/g, (_, mark?: string) => {
      pointers.push(mark !== undefined);
      return "__ykBigToF64(";
    });
    if (types.pointerConversions !== undefined && pointers.some((x) => x))
      types.pointerConversions(pointers);
    return text;
  } finally {
    [unitTypedef, unitLayout, unitLongDouble64, unitPointer32, unitVaModel] = saved;
    [unitEnumValue, unitOffsetOf, unitCxx] = savedEnum;
    unitAsmText = savedAsm;
    raisingFn = savedFn;
    callSigs = savedCalls;
    localTypedefs.clear();
    localScopes = [];
  }
}

function raiseBody(
  asWritten: ClangNode,
  resolve: CalleeResolver,
  externals: Set<string>,
  resolveGlobal: GlobalResolver,
  unitStatic: UnitTypes["static"],
): string {
  // (C++: a range-based for is the for loop clang spells it as.)
  const fn = lowerIndirectGotos(flattenEnteredSwitches(lowerRangeFor(asWritten)));
  raisingSymbol = symbolOf(fn);
  /** Whether a declaration is named outside a static_assert in the function. */
  const readAtRunTime = (id: string): boolean => {
    const walk = (n: ClangNode): boolean =>
      n.kind !== "StaticAssertDecl" &&
      ((n.kind === "DeclRefExpr" && n.referencedDecl?.id === id) || (n.inner ?? []).some(walk));
    return walk(fn);
  };
  // Each direct call's place among the calls of functions of its name (see Callee.at).
  const callOrder = emissionOrder(fn);
  // The constants at namespace or file scope the function reads: each a const at its top.
  const globals = new Map<string, string>(); // decl id -> its const's line
  const globalNames = new Map<string, string>();
  const globalDecls = new Map<string, ClangNode>(); // decl id -> its declaration (initializer)
  const globalData = new Map<string, string>(); // decl id -> its constant memory's name
  const params = (fn.inner ?? []).filter((c) => c.kind === "ParmVarDecl");
  // A member function (not a static one) takes its object's address first, `__this`.
  const method =
    ["CXXMethodDecl", "CXXConstructorDecl", "CXXDestructorDecl", "CXXConversionDecl"].includes(
      fn.kind,
    ) &&
    fn.storageClass !== "static" &&
    !allocationMember(fn) &&
    unitCxx?.isStaticMember(fn.id ?? "") !== true;
  const lambda = method ? unitCxx?.lambdaOf(fn.id ?? "") : undefined;
  contextSpaces = unitCxx?.namespaceOf(fn.id ?? "") ?? "";
  const thisRecord = method
    ? lambda !== undefined
      ? parseRecordName(lambda.record)
      : unitCxx?.classOf(fn.id ?? "")
    : undefined;
  // A lambda's captures, as its closure's fields: each captured variable's offset.
  const captured = new Map<string, { offset: number; byRef: boolean }>();
  if (lambda !== undefined)
    closureFields(lambda.captures).forEach((f, i) =>
      captured.set((lambda.captures[i] as { id: string }).id, f),
    );
  if (method && thisRecord === undefined) throw new RaiseCError(`the class of ${fn.name}`);
  // `this` (C++): the object's address; in a lambda, the enclosing object's, as it captured it
  // (`[this]`, `[&]`: the pointer in its field; `[*this]`: its copy, the field).
  const thisAt = (): string => {
    if (lambda === undefined) return "__this";
    const ptr = captured.get("this");
    const copy = captured.get("*this");
    const at = (o: number): string => (o === 0 ? "__this" : `(__this + ${o})`);
    if (ptr !== undefined) return `__ykBigToF64(/*ykPtr*/__ykI64(__ykLoad64(${at(ptr.offset)})))`;
    if (copy !== undefined) return at(copy.offset);
    throw new RaiseCError("`this` in a lambda that does not capture it");
  };
  // A member function's class's typedefs (`char_type`): the instance's, before the unit's.
  for (const [n, t] of unitCxx?.typedefsOf(fn.id ?? "") ?? []) localTypedefs.set(n, t);
  {
    const cls = thisRecord ?? unitCxx?.classOf(fn.id ?? "");
    const scopes: string[] = [];
    if (cls !== undefined) {
      let at = cls.replace(/^(struct|class|union) /, "");
      for (let guard = 0; at !== "" && guard < 8; guard++) {
        scopes.push(at);
        // (Up one class: its scope's last `::` outside a template's arguments.)
        let depth = 0;
        let last = -1;
        for (let i = 0; i < at.length; i++) {
          if (at[i] === "<") depth++;
          else if (at[i] === ">") depth--;
          else if (depth === 0 && at[i] === ":" && at[i + 1] === ":") last = i;
        }
        at = last < 0 ? "" : at.slice(0, last);
      }
    }
    localScopes = scopes;
  }
  // A variadic function takes its variable arguments' address as a last parameter, `__va`.
  const variadic = variadicParams(fn.type?.qualType ?? "") !== undefined;
  // (A template instance's type spelled as written can be `typename enable_if<..>::type (T)`: its
  // desugared form is the type.)
  const fnType = fn.type?.desugaredQualType ?? fn.type?.qualType ?? "";
  const result = returnTypeIn(fn, fnType);
  // C++: a record returned is made in the caller's slot, `__ret` (copy elision); a variable that
  // is the named return value lives there.
  const sret = unitCxx !== undefined && result.k === "rec";
  const vars = new Map<string, CType>();
  const names = new Map<string, string>();
  // The functions the body names (a local of one of their names would hide it).
  const calledNames = new Set<string>();
  {
    const walk = (n: ClangNode): void => {
      const d = n.referencedDecl;
      if (n.kind === "DeclRefExpr" && d !== undefined && FUNCTION_KINDS.has(d.kind))
        calledNames.add(d.name ?? "");
      for (const k of n.inner ?? []) walk(k);
    };
    walk(fn);
  }
  const declName = (n: ClangNode): string => {
    const id = n.id ?? "";
    let nm = names.get(id);
    if (nm === undefined) {
      // (C++: not a function's name, which a call in the same body would then name.)
      let base = ident(n.name ?? "v");
      if (calledNames.has(n.name ?? "") && unitCxx?.isFunctionName(n.name ?? "") === true)
        base = `${base}_v`;
      nm = [...names.values()].includes(base) ? `${base}_${names.size}` : base;
      names.set(id, nm);
    }
    return nm;
  };
  for (const p of params) vars.set(p.id ?? "", ctype(p.type));
  // (An implicit copy or move assignment: clang's, which the class does not declare.)
  const implicitCopy =
    fn.kind === "CXXMethodDecl" &&
    fn.name === "operator=" &&
    (fn as { isImplicit?: boolean }).isImplicit === true;

  // Which locals live in memory: their address is taken (other than `*&x`), they are an array
  // used as a pointer (passed, assigned, offset), or they are records.
  const b0 = body(fn);
  if (b0 === undefined) throw new RaiseCError(`${fn.name} has no body`);
  // A body's own typedefs and aliases (libstdc++'s `using _Sp_cd_type = ..;` in a constructor):
  // in scope for its locals' types, which are laid out before its statements are raised.
  {
    const walk = (n: ClangNode): void => {
      if (n.kind === "DeclStmt")
        for (const d of n.inner ?? [])
          if (
            (d.kind === "TypedefDecl" || d.kind === "TypeAliasDecl") &&
            !localTypedefs.has(d.name ?? "")
          )
            localTypedefs.set(d.name ?? "", d.type?.desugaredQualType ?? d.type?.qualType ?? "");
      if (n.kind === "LambdaExpr") return;
      for (const k of n.inner ?? []) walk(k);
    };
    walk(b0);
  }
  const inMemory = new Set<string>();
  // C++: an object a reference binds to (an lvalue argument, a reference's initializer) is in
  // memory: the reference is its address.
  {
    const bind = (x: ClangNode | undefined): void => {
      let n = x;
      // (C++: `++x` is x.)
      while (
        n !== undefined &&
        ((n.kind === "ImplicitCastExpr" && n.castKind === "NoOp") ||
          n.kind === "ParenExpr" ||
          (n.kind === "UnaryOperator" &&
            (n.opcode === "++" || n.opcode === "--") &&
            n.isPostfix !== true))
      )
        n = (n.inner ?? [])[0];
      // (A reference is already an address: what it names is in memory, not it.)
      if (
        n?.kind === "DeclRefExpr" &&
        (n as { valueCategory?: string }).valueCategory === "lvalue" &&
        !isReferenceType(n.referencedDecl?.type?.qualType ?? "")
      )
        inMemory.add(n.referencedDecl?.id ?? "");
    };
    const walk = (n: ClangNode): void => {
      const kids = n.inner ?? [];
      // (Not `bit_cast`'s argument: it is raised as the value's bits, never through memory.)
      if (
        (n.kind === "CallExpr" || n.kind === "CXXOperatorCallExpr") &&
        stripCasts(kids[0] as ClangNode).referencedDecl?.name !== "bit_cast"
      )
        for (const a of kids.slice(1)) bind(a);

      if (
        n.kind === "CXXMemberCallExpr" ||
        n.kind === "CXXConstructExpr" ||
        n.kind === "CXXTemporaryObjectExpr"
      )
        for (const a of kids.slice(n.kind === "CXXMemberCallExpr" ? 1 : 0)) bind(a);
      if (n.kind === "LambdaExpr") for (const a of kids.slice(1, -1)) bind(a);
      if (n.kind === "VarDecl" && isReferenceType(n.type?.qualType ?? ""))
        bind(kids.find((k) => !k.kind.endsWith("Attr")));
      for (const k of kids) walk(k);
    };
    const b = body(fn);
    if (b !== undefined) walk(b);
    for (const init of (fn.inner ?? []).filter((c) => c.kind === "CXXCtorInitializer")) walk(init);
  }
  // Variables the function writes: a `static` local it never writes is a constant, not state.
  const written = new Set<string>();
  // `viaDeref`: inside `*(cast)&x` (fdlibm's `*(volatile double *)&a[3]`), which is x itself.
  const scan = (n: ClangNode, parent: ClangNode | undefined, viaDeref = false): void => {
    const derefOfAddr =
      n.kind === "UnaryOperator" &&
      n.opcode === "*" &&
      (() => {
        const s = stripCasts((n.inner ?? [])[0] as ClangNode);
        return (
          s.kind === "UnaryOperator" &&
          s.opcode === "&" &&
          sameType(n.type, ((s.inner ?? [])[0] as ClangNode).type)
        );
      })();
    if (n.kind === "UnaryOperator" && n.opcode === "&" && !viaDeref) {
      // The address of a variable, or of an element or member of one (`&buf[12]`, `&s.f`).
      let target = stripParens((n.inner ?? [])[0] as ClangNode);
      for (;;) {
        const base = (target.inner ?? [])[0];
        if (
          target.kind === "ArraySubscriptExpr" &&
          base?.kind === "ImplicitCastExpr" &&
          base.castKind === "ArrayToPointerDecay"
        )
          target = stripParens((base.inner ?? [])[0] as ClangNode);
        else if (
          target.kind === "MemberExpr" &&
          (target as { isArrow?: boolean }).isArrow !== true &&
          base !== undefined
        )
          target = stripParens(base);
        else break;
      }
      // (A reference's address is what it binds to: the reference itself stays an address.)
      if (
        target.kind === "DeclRefExpr" &&
        !isReferenceType(target.referencedDecl?.type?.qualType ?? "")
      ) {
        inMemory.add(target.referencedDecl?.id ?? "");
      }
    }
    const writes =
      (n.kind === "BinaryOperator" && n.opcode === "=") ||
      n.kind === "CompoundAssignOperator" ||
      (n.kind === "UnaryOperator" && (n.opcode === "++" || n.opcode === "--"));
    if (writes) {
      // (The variable an element or member written belongs to: `fns[i] = ..`, `s.f++`.)
      let target = stripParens((n.inner ?? [])[0] as ClangNode);
      for (;;) {
        const base = (target.inner ?? [])[0];
        if (
          target.kind === "ArraySubscriptExpr" &&
          base?.kind === "ImplicitCastExpr" &&
          base.castKind === "ArrayToPointerDecay"
        )
          target = stripParens((base.inner ?? [])[0] as ClangNode);
        else if (
          target.kind === "MemberExpr" &&
          (target as { isArrow?: boolean }).isArrow !== true &&
          base !== undefined
        )
          target = stripParens(base);
        else break;
      }
      if (target.kind === "DeclRefExpr") written.add(target.referencedDecl?.id ?? "");
    }
    if (n.kind === "ImplicitCastExpr" && n.castKind === "ArrayToPointerDecay") {
      const target = stripParens((n.inner ?? [])[0] as ClangNode);
      const indexed = parent?.kind === "ArraySubscriptExpr" && (parent.inner ?? [])[0] === n;
      if (
        target.kind === "DeclRefExpr" &&
        !indexed &&
        !isReferenceType(target.referencedDecl?.type?.qualType ?? "")
      )
        inMemory.add(target.referencedDecl?.id ?? "");
    }
    const passThrough =
      derefOfAddr ||
      (viaDeref &&
        [
          "ParenExpr",
          "ImplicitCastExpr",
          "CStyleCastExpr",
          "CXXStaticCastExpr",
          "CXXConstCastExpr",
          "CXXReinterpretCastExpr",
        ].includes(n.kind));
    for (const k of n.inner ?? []) scan(k, n, passThrough);
  };
  scan(b0, undefined);

  // Memory locals: allocated at entry (one slot each, as a stack frame), freed at every return.
  const frame: string[] = [];
  const top: string[] = [];
  const mems = new Map<string, Place & { k: "mem" }>(); // decl id -> its place
  // (C++: the named return value, made in the caller's slot.)
  if (sret) {
    const walk = (n: ClangNode): void => {
      if (n.kind === "VarDecl" && (n as { nrvo?: boolean }).nrvo === true && n.id !== undefined)
        mems.set(n.id, { k: "mem", addr: "__ret", t: ctype(n.type) });
      for (const k of n.inner ?? []) walk(k);
    };
    walk(fn);
  }
  // C++'s return slot: a call of a function returning a record passes, first, where the record is
  // made (copy elision): a destination copyFrom names (`pendingRet`), else a slot of this frame.
  let pendingRet: string | undefined;
  const claimRet = (e: ClangNode): Ret => {
    const mine = pendingRet;
    pendingRet = undefined;
    const t = e.type === undefined ? undefined : typeOf(e);
    const applies =
      unitCxx !== undefined && t?.k === "rec" && (e.valueCategory ?? "prvalue") === "prvalue";
    let slot: string | undefined;
    return {
      applies,
      slot: () => {
        if (!applies || t === undefined) return [];
        if (slot === undefined) {
          slot = mine;
          if (slot === undefined) {
            slot = `__ret${temps++}`;
            top.push(
              `const ${slot} = __ykAlloc(${Math.max(8, sizeOf(t))}, ${Math.max(8, alignOf(t))});`,
            );
            frame.push(slot);
          }
        }
        return [slot];
      },
    };
  };
  const memOf = (d: ClangNode, t: CType): Place & { k: "mem" } => {
    const id = d.id ?? "";
    let p = mems.get(id);
    if (p === undefined) {
      const name = `${declName(d)}_p`;
      top.push(`const ${name} = __ykAlloc(${sizeOf(t)}, ${alignOf(t)});`);
      frame.push(name);
      p = { k: "mem", addr: name, t };
      mems.set(id, p);
    }
    return p;
  };
  /** Whether a type is a record, or an array (of arrays) of them. */
  const ofRecords = (t: CType): boolean => t.k === "rec" || (t.k === "arr" && ofRecords(t.of));
  const isMem = (d: ClangNode, t: CType): boolean => inMemory.has(d.id ?? "") || ofRecords(t);

  /**
   * A variable-length array's element count (a number), from its bound as its type spells it
   * (clang's JSON has no node for it): the C expression parsed, its names the function's own
   * declarations before it, raised as a long. Undefined when it is not one of these.
   */
  const vlaBytes = new Map<string, string>(); // a variable-length array's id -> its bytes' variable
  const vlaBound = (d: ClangNode): string | undefined => {
    const m = /\[([^[\]]*)\]/.exec(d.type?.qualType ?? "");
    const text = m?.[1]?.trim();
    if (text === undefined || text === "") return undefined;
    // The declarations before it, by name (the last one: the one in scope, for C's usual code).
    const named = new Map<string, ClangNode>();
    let reached = false;
    const walk = (x: ClangNode): void => {
      if (reached) return;
      if (x === d || (x.id !== undefined && x.id === d.id)) {
        reached = true;
        return;
      }
      if ((x.kind === "ParmVarDecl" || x.kind === "VarDecl") && x.name !== undefined)
        named.set(x.name, x);
      for (const k of x.inner ?? []) walk(k);
    };
    walk(fn);
    const node = parseBound(text, named);
    return node === undefined ? undefined : `__ykBigToF64(${expr(node)})`;
  };

  // Temporaries for read-modify-write of memory (`*p += 1`, `s[i]++`): declared at the top.
  let temps = 0;
  const temp = (t: CType): string => {
    const name = `__t${temps++}`;
    top.push(`let ${name} = ${wide(t) ? "0n" : "0"};`);
    return name;
  };

  // A variable of namespace or file scope: a constant is its value, raised once at the top; a
  // variable that is written is module state, not raised here.
  const globalDecl = (d: ClangNode): ClangNode => {
    const id = d.id ?? "";
    let decl = globalDecls.get(id);
    if (decl === undefined) {
      decl = resolveGlobal(d.name ?? "", normType(d.type?.qualType ?? ""), d.id);
      if (decl === undefined || initOf(decl) === undefined)
        throw new RaiseCError(
          `the variable "${d.name}" outside the function, with no initializer clang has`,
        );
      if (
        !/\bconst\b/.test(decl.type?.qualType ?? "") &&
        !/\bconstexpr\b/.test(decl.type?.qualType ?? "")
      )
        throw new RaiseCError(
          `the variable "${d.name}" outside the function is not constant: it is state`,
        );
      globalDecls.set(id, decl);
    }
    return decl;
  };
  const globalRef = (d: ClangNode): string => {
    const id = d.id ?? "";
    const known = globalNames.get(id);
    if (known !== undefined) return known;
    const decl = globalDecl(d);
    // A constant with external linkage is also defined as a static: another unit that declares it
    // without its initializer reads it from static memory.
    if (decl.storageClass !== "static") unitStatic?.(d);
    // (Two constants of one name, `value` of two class instances: the second numbered.)
    const base = `${ident(d.name ?? "g")}_g`;
    const taken = new Set(globalNames.values());
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base}${n}`;
    globalNames.set(id, name);
    vars.set(id, ctype(decl.type));
    globals.set(id, `const ${name} = ${inConstant(decl, () => expr(initOf(decl) as ClangNode))};`);
    return name;
  };
  // A constant array used as a pointer: its elements laid out in constant memory, once.
  const constData = (d: ClangNode, viaGlobal: boolean): string => {
    const id = d.id ?? "";
    const known = globalData.get(id);
    if (known !== undefined) return known;
    const t = ctype((viaGlobal ? globalDecl(d) : d).type);
    if (t.k !== "arr") throw new RaiseCError(`constant memory for ${t.k}`);
    const name = `${ident(d.name ?? "g")}_d`;
    if (viaGlobal)
      globals.set(`${id}:data`, `const ${name} = __ykData("${dataKind(t.of)}", ${globalRef(d)});`);
    else {
      // (A function's static constant, declared in a block the data, made before the body, cannot
      // see: its initializer's values, constants, flattened row by row as C lays them out.)
      const find = (n: ClangNode): ClangNode | undefined => {
        if (n.kind === "VarDecl" && n.id === id) return n;
        for (const k of n.inner ?? []) {
          const f = find(k);
          if (f !== undefined) return f;
        }
        return undefined;
      };
      const decl = d.inner !== undefined ? d : find(fn);
      const init = decl === undefined ? undefined : initOf(decl);
      if (init === undefined)
        throw new RaiseCError(`a static array without an initializer: ${d.name}`);
      globals.set(
        `${id}:data`,
        `const ${name} = __ykData("${dataKind(elementOf(t))}", ${flatLiteral(inConstant(decl as ClangNode, () => expr(init)))});`,
      );
    }
    globalData.set(id, name);
    return name;
  };
  const typeOf = (e: ClangNode): CType => {
    if (e.type === undefined) throw new RaiseCError(`the ${e.kind} node has no type`);
    // (An address taken in a template's instance, which clang spells as the template does and
    // does not desugar, while its operand has the instance's type: `&inline_storage_` in V8's
    // `SmallVector<char, 128>`, `typename std::aligned_storage<sizeof(char) * kInlineSize,
    // ..>::type *` of a `std::aligned_storage<128, 1>::type`; `&allocator` in V8's
    // `FormatDate<..>`, `SmallStringOptimizedAllocator<DateBuffer::kInlineSize> *` of a
    // `SmallStringOptimizedAllocator<128>`; `&cache->at(i)` in V8's IterateObjectCache, `value_type
    // *`, a name other classes of the unit have, of a `Tagged<Object>`. The address of the
    // operand's type, which `&x` is.)
    const operand = e.inner?.[0];
    if (
      e.kind === "UnaryOperator" &&
      (e as { opcode?: string }).opcode === "&" &&
      e.type.desugaredQualType === undefined &&
      !/::\*/.test(e.type.qualType) &&
      operand?.type?.desugaredQualType !== undefined
    )
      return { k: "ptr", to: ctype(operand.type) };
    return ctype(e.type);
  };
  const isGlobal = (d: ClangNode): boolean =>
    d.kind === "VarDecl" && (globalNames.has(d.id ?? "") || !vars.has(d.id ?? ""));
  /** Whether a global is a constant read as a value (not module state, its address not taken). */
  const constGlobal = (d: ClangNode): boolean => {
    if (inMemory.has(d.id ?? "")) return false;
    // A record, or an array of records, is memory (its members are at offsets): static memory.
    const t = ctype(d.type);
    if (t.k === "rec" || (t.k === "arr" && t.of.k === "rec")) return false;
    const decl = resolveGlobal(d.name ?? "", normType(d.type?.qualType ?? ""), d.id);
    return (
      decl !== undefined &&
      initOf(decl) !== undefined &&
      (constVariable(decl.type?.qualType ?? "") || /\bconstexpr\b/.test(decl.type?.qualType ?? ""))
    );
  };
  /** Whether this unit has a global's initializer. */
  const hasInit = (d: ClangNode): boolean => {
    const decl = resolveGlobal(d.name ?? "", normType(d.type?.qualType ?? ""), d.id);
    return decl !== undefined && initOf(decl) !== undefined;
  };
  /** A global that is module state: its static memory. */
  const staticPlace = (d: ClangNode, t: CType): (Place & { k: "mem" }) | undefined => {
    const key = unitStatic?.(d);
    return key === undefined
      ? undefined
      : { k: "mem", addr: `__ykStatic(${JSON.stringify(key)})`, t };
  };

  /** Where an lvalue expression's object is. */
  const place = (e: ClangNode): Place => {
    const kids = e.inner ?? [];
    const k0 = kids[0] as ClangNode;
    switch (e.kind) {
      case "ParenExpr":
        return place(k0);
      // typeid (C++ RTTI): the type_info of a type, or of a polymorphic object's dynamic type, the
      // one before its vtable's address point (see typeinfoOf).
      case "CXXTypeidExpr": {
        const ti = typeOf(e);
        // (Its type as written in a scope, `typeid(_Sp_make_shared_tag)` in libstdc++'s `std`: the
        // qualified name, which the unit's layouts and declarations are found by.)
        const typeArg = (e as { typeArg?: { qualType?: string; desugaredQualType?: string } })
          .typeArg;
        const arg = typeArg?.desugaredQualType ?? typeArg?.qualType;
        const of = arg !== undefined ? parseType(arg) : typeOf(k0);
        if (unitCxx === undefined) throw new RaiseCError("a typeid outside C++");
        // (Of a type not a class, `typeid(int)` or `typeid(p)` of a `const char *`: by its
        // spelling, as the operand's static type.)
        if (of.k !== "rec") {
          const spelled = arg ?? k0.type?.desugaredQualType ?? k0.type?.qualType;
          const key = spelled === undefined ? undefined : unitCxx.typeinfoOfType(spelled);
          if (key === undefined)
            throw new RaiseCError(`a typeid of the type "${spelled ?? "?"}" is not raised yet`);
          return { k: "mem", addr: `__ykStatic(${JSON.stringify(key)})`, t: ti };
        }
        if (arg === undefined && unitLayout(of.name)?.vptr !== undefined) {
          const o = place(k0);
          if (o.k !== "mem") throw new RaiseCError("a typeid of an object not in memory");
          const vptr = `__ykBigToF64(/*ykPtr*/__ykI64(__ykLoad64(${o.addr})))`;
          return {
            k: "mem",
            addr: `__ykBigToF64(/*ykPtr*/__ykI64(__ykLoad64(${vptr} - 8)))`,
            t: ti,
          };
        }
        return {
          k: "mem",
          addr: `__ykStatic(${JSON.stringify(unitCxx.typeinfoOf(of.name))})`,
          t: ti,
        };
      }
      // A braced list of one, as a reference or a scalar is initialized from it (`parser{_parser}`):
      // what its element names.
      case "InitListExpr":
        if (
          kids.length === 1 &&
          typeOf(e).k !== "arr" &&
          // (A record's list is a new object, unless it is itself an lvalue: a reference's.)
          (typeOf(e).k !== "rec" || e.valueCategory === "lvalue") &&
          (k0 as ClangNode).valueCategory === "lvalue"
        )
          return place(k0);
        break;
      case "SubstNonTypeTemplateParmExpr":
        return place(kids[kids.length - 1] as ClangNode);
      // A user-defined literal (`"abcd"sv`): a call of its operator (`operator""sv("abcd", 4)`).
      case "UserDefinedLiteral":
        return place({ ...e, kind: "CallExpr" });
      // A std::initializer_list made of braces (`{a, 2, 3}`): its array in a frame slot, and the
      // list, libstdc++'s, that array's address and its length.
      case "CXXStdInitializerListExpr": {
        const t = typeOf(e);
        const array = stripParens(k0);
        const at = typeOf(array);
        if (at.k !== "arr" || at.size === undefined)
          throw new RaiseCError("an initializer list not of an array");
        let items = (array.kind === "MaterializeTemporaryExpr" ? (array.inner ?? [])[0] : array) as
          | ClangNode
          | undefined;
        // (An array of objects with destructors, `{"a", "bc"}` of std::strings, bound as a
        // temporary: each destroyed after the full expression, unless a reference extends it.)
        const bound = items?.kind === "CXXBindTemporaryExpr";
        if (bound) items = (items?.inner ?? [])[0];
        const arr = `__tmp${temps++}`;
        top.push(
          `const ${arr} = __ykAlloc(${Math.max(8, sizeOf(at))}, ${Math.max(8, alignOf(at))});`,
        );
        frame.push(arr);
        const list = `__tmp${temps++}`;
        top.push(`const ${list} = __ykAlloc(16, 8);`);
        frame.push(list);
        const steps = initialize(arr, at, items as ClangNode)
          .filter((x) => x.replace(/;$/, "").trim() !== "")
          .map((x) => `(${x.replace(/;$/, "")})`);
        if (
          bound &&
          at.of.k === "rec" &&
          cleanups.length > 0 &&
          armDepth === 0 &&
          (array as { extendingDecl?: unknown }).extendingDecl === undefined
        ) {
          const size = sizeOf(at.of);
          const of = at.of;
          for (let i = 0; i < at.size; i++)
            (cleanups[cleanups.length - 1] as string[]).unshift(
              ...destroy(i === 0 ? arr : `(${arr} + ${i * size})`, of),
            );
        } else if (bound && at.of.k === "rec" && extended !== undefined && armDepth === 0) {
          // (One a declaration extends, `for (auto& s : {..})`'s range, `std::initializer_list<S>
          // l = {..}`: each element destroyed when its block is left, the last first.)
          const size = sizeOf(at.of);
          for (let i = 0; i < at.size; i++)
            extended.push(destroy(i === 0 ? arr : `(${arr} + ${i * size})`, at.of).join(", "));
        }
        return {
          k: "mem",
          addr: `(${[...steps, `__ykStore64(${list}, __ykNumToBig(${arr}))`, `__ykStore64((${list} + 8), ${at.size}n)`, list].join(", ")})`,
          t,
        };
      }
      // A call that returns a reference (an lvalue): the object at the address it returns.
      case "CallExpr":
      case "CXXMemberCallExpr":
      case "CXXOperatorCallExpr":
        return { k: "mem", addr: expr(e), t: typeOf(e) };
      case "CXXThisExpr":
        return { k: "reg", e: thisAt(), t: typeOf(e) };
      case "ImplicitCastExpr":
      case "CStyleCastExpr":
      case "CXXConstCastExpr":
      case "CXXStaticCastExpr":
      case "CXXFunctionalCastExpr":
      case "CXXReinterpretCastExpr":
        // A cast that keeps an lvalue (a qualification): the same object; a record read as a
        // value (to be copied), the record itself.
        if (e.castKind === "NoOp") return place(k0);
        // An object seen as another type (`reinterpret_cast<const type_info &>(x)`): its bytes,
        // as that type's.
        if (e.castKind === "LValueBitCast") {
          const p = place(k0);
          if (p.k === "mem") return { k: "mem", addr: p.addr, t: typeOf(e) };
          // (An array held as a constant, libstdc++'s `static constexpr char __tag[]` seen as a
          // type_info: its address, as the array decays to it.)
          const from = typeOf(k0);
          if (from.k === "arr") {
            const decay = {
              kind: "ImplicitCastExpr",
              castKind: "ArrayToPointerDecay",
              type: { qualType: `${(k0.type?.qualType ?? "char").replace(/\s*\[\d*\]$/, "")} *` },
              valueCategory: "prvalue",
              inner: [k0],
            } as ClangNode;
            return { k: "mem", addr: expr(decay), t: typeOf(e) };
          }
          break;
        }
        if (e.castKind === "LValueToRValue" && typeOf(e).k === "rec") return place(k0);
        // A record made by a conversion (C++: a converting constructor, a conversion operator):
        // a temporary in a frame slot.
        if (
          (e.castKind === "ConstructorConversion" || e.castKind === "UserDefinedConversion") &&
          typeOf(e).k === "rec"
        ) {
          const t = typeOf(e);
          const slot = `__tmp${temps++}`;
          top.push(
            `const ${slot} = __ykAlloc(${Math.max(8, sizeOf(t))}, ${Math.max(8, alignOf(t))});`,
          );
          frame.push(slot);
          return { k: "mem", addr: `(${[...copyFrom(slot, t, e), slot].join(", ")})`, t };
        }
        // An object as its base's subobject (C++): at the base's offset.
        if (e.castKind === "DerivedToBase" || e.castKind === "UncheckedDerivedToBase") {
          const from = typeOf(k0);
          const to = typeOf(e);
          const p = place(k0);
          if (from.k !== "rec" || to.k !== "rec" || p.k !== "mem") break;
          const off = baseOffset(from.name, to.name);
          if (off === undefined) throw new RaiseCError(`${to.name} as a base of ${from.name}`);
          return { k: "mem", addr: off === 0 ? p.addr : `(${p.addr} + ${off})`, t: to };
        }
        // A base's subobject as the derived object it is in (`static_cast<Derived &>(base)`): back
        // by the base's offset.
        if (e.castKind === "BaseToDerived") {
          const from = typeOf(k0);
          const to = typeOf(e);
          const p = place(k0);
          if (from.k !== "rec" || to.k !== "rec" || p.k !== "mem") break;
          const off = baseOffset(to.name, from.name);
          if (off === undefined) throw new RaiseCError(`${from.name} as a base of ${to.name}`);
          return { k: "mem", addr: off === 0 ? p.addr : `(${p.addr} - ${off})`, t: to };
        }
        // A conversion operator returning a reference (`operator const UnicodeString &()`): the
        // object at the address it returns.
        if (e.castKind === "UserDefinedConversion" && typeOf(e).k !== "ptr")
          return { k: "mem", addr: expr(k0), t: typeOf(e) };
        break;
      case "DeclRefExpr": {
        const d = e.referencedDecl as ClangNode;
        const t = typeOf(e);
        const mem = mems.get(d.id ?? "");
        if (mem !== undefined) return mem;
        // A lambda's capture (C++): its closure's field; by reference, the address held there.
        const cap = captured.get(d.id ?? "");
        if (cap !== undefined) {
          const at = cap.offset === 0 ? "__this" : `(__this + ${cap.offset})`;
          return {
            k: "mem",
            addr: cap.byRef ? `__ykBigToF64(/*ykPtr*/__ykI64(__ykLoad64(${at})))` : at,
            t,
          };
        }
        // A reference (C++): its value is the address of the object it names.
        if (isReferenceType(d.type?.qualType ?? "") && !isGlobal(d))
          return { k: "mem", addr: declName(d), t };
        if (isGlobal(d)) {
          if (constGlobal(d)) return { k: "reg", e: globalRef(d), t };
          const sp = staticPlace(d, t);
          if (sp !== undefined) return sp;
          return { k: "reg", e: globalRef(d), t };
        }
        return { k: "reg", e: declName(d), t };
      }
      case "UnaryOperator": {
        // (GNU's `__extension__ x` is x.)
        if (e.opcode === "__extension__") return place(k0);
        // (C++: `++x` is x itself, after the increment; an object in memory, its address.)
        if ((e.opcode === "++" || e.opcode === "--") && e.isPostfix !== true) {
          const p = place(k0);
          if (p.k === "mem") {
            const a = temp({ k: "f64" });
            return { k: "mem", addr: `((${a} = ${p.addr}), ${expr(e)}, ${a})`, t: typeOf(e) };
          }
          return { k: "reg", e: expr(e), t: typeOf(e) };
        }
        if (e.opcode !== "*") break;
        // *&x is x (fdlibm writes `*(volatile double *)&a[3]` to stop a compiler folding).
        // (Only as the same type: `*(u16 *)&c[2]` reads two chars as one u16, in memory.)
        const inner = stripCasts(k0);
        if (
          inner.kind === "UnaryOperator" &&
          inner.opcode === "&" &&
          sameType(e.type, ((inner.inner as ClangNode[])[0] as ClangNode).type)
        )
          return place((inner.inner as ClangNode[])[0] as ClangNode);
        return { k: "mem", addr: expr(k0), t: typeOf(e) };
      }
      case "ArraySubscriptExpr": {
        const [x, y] = kids as [ClangNode, ClangNode];
        const t = typeOf(e);
        // An array that is a JavaScript array (only ever indexed): its element.
        const arr = stripParens(x).kind === "ImplicitCastExpr" ? valueArray(x) : undefined;
        if (arr !== undefined) return { k: "reg", e: `${arr}[${indexNum(expr(y), typeOf(y))}]`, t };
        // Otherwise base + index * size: C allows the index first.
        const [base, idx] = typeOf(x).k === "ptr" ? [x, y] : [y, x];
        return {
          k: "mem",
          addr: `(${expr(base)} + ${scaled(indexNum(expr(idx), typeOf(idx)), sizeOf(t))})`,
          t,
        };
      }
      case "ConditionalOperator": {
        // Each arm placed once, as an arm: a temporary it makes is destroyed only if it ran (its
        // flag, cleared where the outermost such operator starts).
        const c = cond(k0);
        const outermost = armDepth === 0;
        const flagged = armFlags.length;
        let a: Place | string;
        let b: Place | string;
        // (A throw, an arm with no place: the conditional is the other arm's, the throw
        // evaluated in the throw's arm.)
        const arm = (n: ClangNode): Place | string =>
          stripParens(n).kind === "CXXThrowExpr" ? expr(n) : place(n);
        armDepth++;
        try {
          a = arm(kids[1] as ClangNode);
          b = arm(kids[2] as ClangNode);
        } finally {
          armDepth--;
        }
        const cleared = outermost ? armFlags.splice(flagged).map((f) => `(${f} = 0), `) : [];
        if (typeof a === "string" || typeof b === "string") {
          const other = typeof a === "string" ? b : a;
          if (typeof other === "string")
            return { k: "reg", e: `(${cleared.join("")}${c} ? ${a} : ${b})`, t: typeOf(e) };
          const pick = (x: Place | string, own: string): string =>
            typeof x === "string" ? x : own;
          if (other.k === "mem")
            return {
              k: "mem",
              addr: `(${cleared.join("")}${c} ? ${pick(a, other.addr)} : ${pick(b, other.addr)})`,
              t: typeOf(e),
            };
          const v = read(other);
          return {
            k: "reg",
            e: `(${cleared.join("")}${c} ? ${pick(a, v)} : ${pick(b, v)})`,
            t: typeOf(e),
          };
        }
        // A conditional of two objects in memory (records): the chosen one, by address.
        if (a.k === "mem" && b.k === "mem")
          return {
            k: "mem",
            addr: `(${cleared.join("")}${c} ? ${a.addr} : ${b.addr})`,
            t: typeOf(e),
          };
        // C++: a conditional of two lvalues is an lvalue; read, it is the chosen one's value.
        return {
          k: "reg",
          e: `(${cleared.join("")}${c} ? ${read(a)} : ${read(b)})`,
          t: typeOf(e),
        };
      }
      case "BinaryOperator":
      case "CompoundAssignOperator":
        // C++20's `a <=> b` of scalars: the comparison category's own constant (`std::
        // strong_ordering::less`, ...), as the library defines it, chosen by comparing them.
        if (e.kind === "BinaryOperator" && e.opcode === "<=>") {
          const [a, b] = kids as [ClangNode, ClangNode];
          if (threeWayPure(a) && threeWayPure(b)) return place(threeWay(e));
          // (Operands with effects, `*opt <=> v` through std::optional's operator*: each read
          // once, in order, into a temporary the comparisons read.)
          const ta = temp(typeOf(a));
          const tb = temp(typeOf(b));
          const read = `${ta} = ${expr(a)}, ${tb} = ${expr(b)}`;
          const text = (n: ClangNode, t: string): ClangNode =>
            ({ kind: "YkText", text: t, type: n.type, valueCategory: "prvalue" }) as ClangNode;
          const p = place(threeWay({ ...e, inner: [text(a, ta), text(b, tb)] } as ClangNode));
          if (p.k !== "mem") throw new RaiseCError(`"<=>": a category not in memory`);
          return { k: "mem", addr: `(${read}, ${p.addr})`, t: p.t };
        }
        // A member through a pointer to a data member (C++, `that->*FIELD`): the object's address
        // and the member's offset.
        if (e.kind === "BinaryOperator" && (e.opcode === "->*" || e.opcode === ".*")) {
          const obj = e.opcode === "->*" ? undefined : place(k0);
          if (obj !== undefined && obj.k !== "mem")
            throw new RaiseCError("a member pointer's object not in memory");
          const base = obj === undefined ? expr(k0) : (obj as { addr: string }).addr;
          return {
            k: "mem",
            addr: `(${base} + __ykBigToF64(${expr(kids[1] as ClangNode)}))`,
            t: typeOf(e),
          };
        }

        // A comma ending in an object in memory (a record, `(d.AcceptSideEffects(), m)`): its left
        // side for what it does, then that object, where it is.
        // (Only a record or an array: a scalar's comma is read as before, by its value.)
        if (
          e.kind === "BinaryOperator" &&
          e.opcode === "," &&
          (typeOf(e).k === "rec" || typeOf(e).k === "arr")
        ) {
          const p = place(kids[1] as ClangNode);
          if (p.k === "mem") return { k: "mem", addr: `(${expr(k0)}, ${p.addr})`, t: p.t };
        }
        // C++: an assignment (or a comma ending in an lvalue) is an lvalue; read, its value.
        return { k: "reg", e: expr(e), t: typeOf(e) };
      case "MemberExpr": {
        const t = typeOf(e);
        const pun = punOf(e);
        if (pun !== undefined)
          return {
            k: "reg",
            e:
              pun.field.k === "f64"
                ? `__ykF64FromBits(${pun.word})`
                : pun.field.k === "i64"
                  ? `__ykI64(${pun.word})`
                  : pun.word,
            t,
          };
        // A static data member (`v8_flags.single_generation`, a read-only flag V8 declares
        // `static constexpr FlagValue<bool>`): the class's variable, the object's never read.
        const staticMember = unitCxx?.staticMemberOf?.(
          (e as { referencedMemberDecl?: string }).referencedMemberDecl ?? "",
        );
        if (staticMember !== undefined) {
          const p = place({
            kind: "DeclRefExpr",
            referencedDecl: staticMember,
            type: e.type,
            valueCategory: "lvalue",
          } as ClangNode);
          if (/^(DeclRefExpr|MemberExpr|CXXThisExpr|ImplicitCastExpr|ParenExpr)$/.test(k0.kind))
            return p;
          // (Its base evaluated all the same, `table->kElementsStartOffset` through a smart
          // pointer's operator->, a call: for what it does, then the class's variable.)
          const base = expr(k0);
          if (p.k === "reg") return { ...p, e: `(${base}, ${p.e})` };
          return { ...p, addr: `(${base}, ${p.addr})` };
        }
        const arrow = (e as { isArrow?: boolean }).isArrow === true;
        let baseT = arrow ? (typeOf(k0) as CType & { k: "ptr" }).to : typeOf(k0);
        // (A base whose type clang leaves as a member typedef of a template's instance,
        // shared_ptr<PerProcessOptions>::operator->'s `element_type *`: the field's own class.)
        if (baseT.k !== "rec") {
          const owner = unitCxx?.classOf(
            (e as { referencedMemberDecl?: string }).referencedMemberDecl ?? "",
          );
          if (owner !== undefined && unitLayout(owner) !== undefined)
            baseT = { k: "rec", name: owner };
        }
        if (baseT.k !== "rec")
          throw new RaiseCError(
            `the member ${e.name} of a ${baseT.k} (${JSON.stringify(k0.type)})`,
          );
        let field = layoutOf(baseT).fields.get(memberName(e));
        // (A type named as its class's scope spells it, `SerializeInfo` in AsyncHooks', which is
        // one of several: the class the member is declared in.)
        if (field === undefined) {
          const owner = unitCxx?.classOf(
            (e as { referencedMemberDecl?: string }).referencedMemberDecl ?? "",
          );
          const l = owner === undefined ? undefined : unitLayout(owner);
          if (owner !== undefined && l?.fields.has(memberName(e)) === true) {
            baseT = { k: "rec", name: owner };
            field = l.fields.get(memberName(e));
          }
        }
        if (field === undefined) throw new RaiseCError(`the field "${e.name}" of ${baseT.name}`);
        let addr: string;
        if (arrow) addr = expr(k0);
        else {
          const p = place(k0);
          if (p.k !== "mem")
            throw new RaiseCError(
              `a member of a record that is not in memory (${`${stripCasts(k0).kind} ${stripCasts(k0).referencedDecl?.name ?? stripCasts(k0).name ?? ""}`})`,
            );
          addr = p.addr;
        }
        if (field.bit !== undefined) return bitsPlace(addr, field.bit, t);
        const at = field.offset === 0 ? addr : `(${addr} + ${field.offset})`;
        // A reference member (`dom_parser_implementation &parser;`) holds the address of what it
        // refers to: that object.
        if (isReferenceType(field.type))
          return { k: "mem", addr: `__ykBigToF64(/*ykPtr*/__ykI64(__ykLoad64(${at})))`, t };
        return { k: "mem", addr: at, t };
      }
      case "CompoundLiteralExpr": {
        // An object of its own (musl's `((union {double _f; uint64_t _i;}){x})._i`): a frame
        // slot, initialized where the expression is evaluated.
        const t = typeOf(e);
        const slot = `__lit${temps++}`;
        top.push(`const ${slot} = __ykAlloc(${sizeOf(t)}, ${alignOf(t)});`);
        frame.push(slot);
        const steps = (
          t.k === "rec" || t.k === "arr" ? initialize(slot, t, k0) : [storeAt(slot, t, expr(k0))]
        )
          .filter((x) => x.replace(/;$/, "").trim() !== "")
          .map((x) => `(${x.replace(/;$/, "")})`);
        return { k: "mem", addr: `(${[...steps, slot].join(", ")})`, t };
      }
      // `__func__`, `__PRETTY_FUNCTION__`: their string.
      case "PredefinedExpr":
      // (C++: a constant expression clang evaluated, `0` as `__cmp_cat::__unspec` in `(a <=> b)
      // < 0`: the expression it evaluated.)
      case "ConstantExpr":
      // (C++: a full expression, and a temporary to destroy: the object; temporaries are not
      // destroyed.)
      case "ExprWithCleanups":
      case "CXXBindTemporaryExpr":
        return place(k0);
      // A temporary object (C++: `std::string_view(p, n).size()`): constructed in a frame slot.
      case "CXXConstructExpr":
      case "CXXTemporaryObjectExpr": {
        const t = typeOf(e);
        if (t.k !== "rec") break;
        const slot = `__tmp${temps++}`;
        top.push(
          `const ${slot} = __ykAlloc(${Math.max(8, sizeOf(t))}, ${Math.max(8, alignOf(t))});`,
        );
        frame.push(slot);
        return { k: "mem", addr: `(${construct(slot, e)}, ${slot})`, t };
      }
      // A temporary bound to a reference (C++): an object of its own, in a frame slot,
      // initialized where it is evaluated.
      case "MaterializeTemporaryExpr": {
        const t = typeOf(e);
        if (typeOf(k0).k === "rec" && /lvalue|xvalue/.test(k0.valueCategory ?? ""))
          return place(k0);
        const slot = `__tmp${temps++}`;
        top.push(
          `const ${slot} = __ykAlloc(${Math.max(1, sizeOf(t))}, ${Math.max(1, alignOf(t))});`,
        );
        frame.push(slot);
        const steps = (
          t.k === "rec" || t.k === "arr" ? initialize(slot, t, k0) : [storeAt(slot, t, expr(k0))]
        )
          .filter((x) => x.replace(/;$/, "").trim() !== "")
          .map((x) => `(${x.replace(/;$/, "")})`);
        // (A class's temporary, `make(a).v`'s: destroyed at the end of its full expression, unless
        // a reference extends it (#1564).)
        const mark =
          (e as { extendingDecl?: unknown }).extendingDecl === undefined
            ? temporary(slot, t, k0)
            : extend(slot, t, k0);
        return { k: "mem", addr: `(${[...steps, ...mark, slot].join(", ")})`, t };
      }
      case "StringLiteral":
        return {
          k: "mem",
          addr: (() => {
            const u = cStringUnits(e.value ?? '""');
            return `__ykData("${u.kind}", [${u.values.join(", ")}])`;
          })(),
          t: typeOf(e),
        };
    }
    throw new RaiseCError(
      `the lvalue ${e.kind}${e.castKind !== undefined ? ` (${e.castKind})` : ""} is not raised yet`,
    );
  };
  /** The JavaScript array an array expression is (a local only indexed, or a constant table). */
  const valueArray = (decay: ClangNode): string | undefined => {
    const n = stripParens(decay);
    if (n.kind !== "ImplicitCastExpr" || n.castKind !== "ArrayToPointerDecay") return undefined;
    const target = stripParens((n.inner ?? [])[0] as ClangNode);
    // A row of a JavaScript array of arrays (`tab[i][j]` of a constant table): its element.
    if (target.kind === "ArraySubscriptExpr") {
      const row = place(target);
      return row.k === "reg" && row.t.k === "arr" ? row.e : undefined;
    }
    if (target.kind !== "DeclRefExpr") return undefined;
    const d = target.referencedDecl as ClangNode;
    if (mems.has(d.id ?? "") || inMemory.has(d.id ?? "")) return undefined;
    // (A reference to an array, `for (auto &row : table)`'s: the array it names, in memory.)
    if (isReferenceType(d.type?.qualType ?? "")) return undefined;
    if (isGlobal(d)) return constGlobal(d) ? globalRef(d) : undefined;
    return declName(d);
  };
  const read = (p: Place): string =>
    p.k === "reg" ? p.e : p.k === "bits" ? bitsRead(p.addr, p) : loadAt(p.addr, p.t);
  const write = (p: Place, v: string): string => {
    if (p.k === "reg") return `(${p.e} = ${v})`;
    if (p.k === "mem") return storeAt(p.addr, p.t, v);
    // A bit-field: the unit read, merged and written (once for the address); its value, the field's.
    const a = temp({ k: "f64" });
    const at = { ...p, addr: a };
    return `((${a} = ${p.addr}), ${storeAt(a, p.unit, bitsMerge(a, at, v))}, ${bitsRead(a, at)})`;
  };
  /** Read, compute, write back (once for the address): `x op= v`, `++x`, `x++`. */
  const modify = (p: Place, next: (old: string) => string, postfix: boolean): string => {
    if (p.k === "bits") {
      const a = temp({ k: "f64" });
      const at = { ...p, addr: a };
      const old = temp(p.t);
      const set = `${storeAt(a, p.unit, bitsMerge(a, at, next(old)))}`;
      return `((${a} = ${p.addr}), (${old} = ${bitsRead(a, at)}), ${set}, ${postfix ? old : bitsRead(a, at)})`;
    }
    if (p.k === "reg") {
      if (!postfix) return `(${p.e} = ${next(p.e)})`;
      const old = temp(p.t);
      return `((${old} = ${p.e}), (${p.e} = ${next(old)}), ${old})`;
    }
    const a = temp({ k: "f64" });
    const at: Place = { k: "mem", addr: a, t: p.t };
    if (!postfix) return `((${a} = ${p.addr}), ${storeAt(a, p.t, next(loadAt(a, p.t)))})`;
    const old = temp(p.t);
    return `((${a} = ${p.addr}), (${old} = ${read(at)}), ${storeAt(a, p.t, next(old))}, ${old})`;
  };
  /** A pointer `p` (to `to`) moved by `n` elements of `nt`; `sign` is "+" or "-". */
  const offset = (p: string, n: string, nt: CType, to: CType, sign: string): string => {
    const size = to.k === "void" ? 1 : sizeOf(to);
    return `(${p} ${sign} ${scaled(indexNum(n, nt), size)})`;
  };

  // C++: the temporaries of the full expression being raised as a value (an ExprWithCleanups):
  // each one's destruction, run once its value is taken, last made first. (Not one a reference
  // extends.) One an arm of a ?:, && or || makes is destroyed only if that arm ran: a flag, set
  // when it is made, cleared where the outermost such operator of the full expression starts.
  const cleanups: string[][] = [];
  let armDepth = 0;
  const armFlags: string[] = [];
  // C++: the temporaries a local reference being declared extends (`const Res& r = Res(k)`): each
  // one's destruction, which its block runs when left, as it does its objects' (#1564). Unset
  // outside such a declaration.
  let extended: string[] | undefined;
  /**
   * Registers an extended temporary's destruction; what to run where it is made. One an arm of a
   * ?:, && or || makes (`c ? static_cast<const Res&>(Res(1)) : ..`) is destroyed only if that arm
   * ran: its flag, set where it is made, as a full expression's temporaries' are.
   */
  const extend = (slot: string, t: CType, made: ClangNode | undefined): string[] => {
    if (extended === undefined || t.k !== "rec" || !destroyed(made)) return [];
    const steps = destroy(slot, t).join(", ");
    if (armDepth === 0) {
      extended.push(steps);
      return [];
    }
    const flag = temp({ k: "i32" });
    armFlags.push(flag);
    extended.push(`(${flag} ? (${steps}, undefined) : undefined)`);
    return [`(${flag} = 1)`];
  };
  /** Registers a temporary's destruction; what to run where it is made (its arm's flag set). */
  const temporary = (slot: string, t: CType, made: ClangNode | undefined): string[] => {
    if (cleanups.length === 0 || t.k !== "rec" || !destroyed(made)) return [];
    const steps = destroy(slot, t);
    const last = cleanups[cleanups.length - 1] as string[];
    if (armDepth === 0) {
      last.unshift(...steps);
      return [];
    }
    const flag = temp({ k: "i32" });
    armFlags.push(flag);
    last.unshift(`(${flag} ? (${steps.join(", ")}, undefined) : undefined)`);
    return [`(${flag} = 1)`];
  };
  /**
   * A temporary with a destructor to run, as clang marks it: through its casts, a functional
   * one's, `__shared_count<_Lp>(std::move(__r))`.
   */
  const destroyed = (made: ClangNode | undefined): boolean => {
    if (made === undefined) return false;
    let n = made;
    while (
      [
        "ImplicitCastExpr",
        "ParenExpr",
        "ConstantExpr",
        "CXXFunctionalCastExpr",
        "CXXStaticCastExpr",
      ].includes(n.kind) &&
      n.inner?.[0] !== undefined
    )
      n = n.inner[0] as ClangNode;
    return n.kind === "CXXBindTemporaryExpr";
  };
  const expr = (e: ClangNode): string => {
    const arms =
      e.kind === "ConditionalOperator" ||
      e.kind === "BinaryConditionalOperator" ||
      (e.kind === "BinaryOperator" && (e.opcode === "&&" || e.opcode === "||"));
    if (!arms) return exprOf(e);
    const outermost = armDepth === 0;
    const flagged = armFlags.length;
    armDepth++;
    let code: string;
    try {
      code = exprOf(e);
    } finally {
      armDepth--;
    }
    if (!outermost || armFlags.length === flagged) return code;
    const cleared = armFlags.splice(flagged).map((f) => `(${f} = 0)`);
    return `(${[...cleared, code].join(", ")})`;
  };
  const exprOf = (e: ClangNode): string => {
    const kids = e.inner ?? [];
    const k0 = kids[0] as ClangNode;
    switch (e.kind) {
      case "ExprWithCleanups": {
        // (A record's value is its temporary's address: left as it was, not destroyed.)
        if (typeOf(e).k === "rec") return `(${expr(k0)})`;
        cleanups.push([]);
        let code: string;
        let steps: string[];
        const depth = armDepth;
        armDepth = 0;
        try {
          code = expr(k0);
        } finally {
          steps = cleanups.pop() as string[];
          armDepth = depth;
        }
        if (steps.length === 0) return `(${code})`;
        const t = typeOf(e);
        if (t.k === "void") return `(${code}, ${steps.join(", ")}, undefined)`;
        const v = temp(t);
        return `((${v} = ${code}), ${steps.join(", ")}, ${v})`;
      }
      case "UserDefinedLiteral":
        return expr({ ...e, kind: "CallExpr" });
      case "CXXStdInitializerListExpr":
        return (place(e) as Place & { k: "mem" }).addr;
      case "ParenExpr":
      case "ConstantExpr":
      case "MaterializeTemporaryExpr":
        return `(${expr(k0)})`;
      // A template argument's value where its parameter is used: the argument (the last child).
      case "SubstNonTypeTemplateParmExpr":
        return `(${expr(kids[kids.length - 1] as ClangNode)})`;
      // An atomic access: one thread (the raised code has no other), so a plain load or store.
      case "AtomicExpr": {
        const op = e.name ?? "";
        const pt = typeOf(k0);
        if (pt.k !== "ptr") throw new RaiseCError(`${op} on a ${pt.k}`);
        if (op === "__atomic_load_n" || op === "__c11_atomic_load") return loadAt(expr(k0), pt.to);
        if (op === "__atomic_store_n" || op === "__c11_atomic_store") {
          const v = kids[2] as ClangNode;
          return `(${storeAt(expr(k0), pt.to, convert(expr(v), typeOf(v), pt.to))}, undefined)`;
        }
        // The generic forms (through a pointer to the value, `__atomic_load(p, &ret, order)`): the
        // object copied to or from it.
        if (op === "__atomic_load" || op === "__atomic_store") {
          const there = expr(kids[2] as ClangNode);
          // (Of a class, `std::atomic<ThreadId>`'s: its bytes.)
          if (pt.to.k === "rec") {
            const to = temp({ k: "f64" });
            const from = temp({ k: "f64" });
            const [dst, src] = op === "__atomic_load" ? [there, expr(k0)] : [expr(k0), there];
            return `(${[`(${to} = ${dst})`, `(${from} = ${src})`, ...copyBytes(to, from, sizeOf(pt.to)), "undefined"].join(", ")})`;
          }
          return op === "__atomic_load"
            ? `(${storeAt(there, pt.to, loadAt(expr(k0), pt.to))}, undefined)`
            : `(${storeAt(expr(k0), pt.to, loadAt(there, pt.to))}, undefined)`;
        }
        // The read-modify-writes, in one thread of the leaves' memory: read, compute, write.
        const T = pt.to;
        const a = temp({ k: "f64" });
        const old = temp(T);
        const at = `(${a} = ${expr(k0)})`;
        const valOf = (x: ClangNode): string => convert(expr(x), typeOf(x), T);
        const rmw =
          /^__(?:atomic|c11_atomic)_(fetch_(add|sub|and|or|xor)|(add|sub|and|or|xor)_fetch)$/.exec(
            op,
          );
        if (rmw !== null) {
          if (!integral(T)) throw new RaiseCError(`${op} on a ${T.k}`);
          const sym = { add: "+", sub: "-", and: "&", or: "|", xor: "^" }[
            (rmw[2] ?? rmw[3]) as string
          ] as string;
          const nu = temp(T);
          return `(${at}, (${old} = ${loadAt(a, T)}), (${nu} = ${arith(sym, old, valOf(kids[2] as ClangNode), T, T)}), ${storeAt(a, T, nu)}, ${rmw[2] !== undefined ? old : nu})`;
        }
        if (op === "__atomic_exchange_n" || op === "__c11_atomic_exchange")
          return `(${at}, (${old} = ${loadAt(a, T)}), ${storeAt(a, T, valOf(kids[2] as ClangNode))}, ${old})`;
        if (
          op === "__atomic_compare_exchange_n" ||
          op === "__c11_atomic_compare_exchange_strong" ||
          op === "__c11_atomic_compare_exchange_weak"
        ) {
          // (Its operands: the object, the order, the expected value's address, the failure's
          // order, the desired value.) Equal: the desired one stored, true; else the expected
          // value updated to the object's, false.
          const e2 = temp({ k: "f64" });
          const eq = arith("==", old, loadAt(e2, T), T, T);
          return `(${at}, (${e2} = ${expr(kids[2] as ClangNode)}), (${old} = ${loadAt(a, T)}), ${eq} ? (${storeAt(a, T, valOf(kids[4] as ClangNode))}, true) : (${storeAt(e2, T, old)}, false))`;
        }
        // The generic form (`std::atomic<double>`'s): the expected and desired values through
        // pointers, compared as the builtin does, by their bytes (a NaN equal to itself), as an
        // unsigned integer of their size.
        if (op === "__atomic_compare_exchange") {
          const bits = { 1: "u8", 2: "u16", 4: "u32", 8: "u64" }[sizeOf(T)] as
            | "u8"
            | "u16"
            | "u32"
            | "u64"
            | undefined;
          if (bits === undefined) throw new RaiseCError(`${op} of ${sizeOf(T)} bytes`);
          const U = { k: bits } as CType;
          const e2 = temp({ k: "f64" });
          const d2 = temp({ k: "f64" });
          const bitsOld = temp(U);
          const eq = arith("==", bitsOld, loadAt(e2, U), U, U);
          return `(${at}, (${e2} = ${expr(kids[2] as ClangNode)}), (${d2} = ${expr(kids[4] as ClangNode)}), (${bitsOld} = ${loadAt(a, U)}), ${eq} ? (${storeAt(a, U, loadAt(d2, U))}, true) : (${storeAt(e2, U, bitsOld)}, false))`;
        }
        throw new RaiseCError(`the atomic operation ${op}`);
      }
      case "IntegerLiteral":
        return wide(typeOf(e)) ? `${e.value}n` : String(Number(e.value));
      case "TypeTraitExpr":
        return typeTraitValue(e) ? "true" : "false";
      // GNU C's `&&label`: the label's number (see lowerIndirectGotos).
      case "AddrLabelExpr":
        return String(labelValue(e.name ?? ""));
      // (Raised text the raiser made, a temporary: itself.)
      case "YkText":
        return (e as { text?: string }).text ?? "";
      // `__builtin_LINE()`, `__builtin_FILE()` (glibc's C++ `assert`): where it is.
      case "SourceLocExpr": {
        const v = sourceLocValue(e);
        if ("line" in v) return String(v.line);
        const u = cStringUnits(JSON.stringify(v.file));
        return `__ykData("${u.kind}", [${u.values.join(", ")}])`;
      }
      case "CharacterLiteral":
        return String(Number(e.value));
      case "FloatingLiteral": {
        const v = Number(e.value);
        if (Number.isNaN(v)) throw new RaiseCError(`the floating literal ${e.value}`);
        return Object.is(v, -0) ? "-0" : String(v);
      }
      case "StringLiteral": {
        // A string as an array's value (an initializer): its units, with the NUL, as many as the
        // array it initializes has (clang types it so, `const char[12]`): the rest zero, or the
        // NUL left out of one it fills (`char s[3] = "abc"`), as C lays it out (#2263).
        const units = cStringUnits(e.value ?? '""').values;
        const n = /\[(\d+)\]$/.exec(e.type?.qualType ?? "")?.[1];
        const length = n === undefined ? units.length : Number(n);
        const laid = units.slice(0, length);
        while (laid.length < length) laid.push(0);
        return `[${laid.join(", ")}]`;
      }
      case "CXXBoolLiteralExpr":
        return e.value === "true" || (e as { value?: unknown }).value === true ? "true" : "false";
      case "ImplicitValueInitExpr":
      case "CXXScalarValueInitExpr":
        return zeroOf(typeOf(e));
      case "UnaryExprOrTypeTraitExpr": {
        const arg = (e as { argType?: { qualType: string; desugaredQualType?: string } }).argType;
        // (A variable-length array's size: its bytes, fixed when it was declared.)
        const named = arg === undefined && k0 !== undefined ? stripParens(k0) : undefined;
        const vla =
          named?.kind === "DeclRefExpr" ? vlaBytes.get(named.referencedDecl?.id ?? "") : undefined;
        if (e.name === "sizeof" && vla !== undefined)
          return wide(typeOf(e)) ? `__ykNumToBig(${vla})` : vla;
        const t = arg !== undefined ? ctype(arg) : typeOf(k0);
        const v = e.name === "sizeof" ? sizeOf(t) : alignOf(t);
        return wide(typeOf(e)) ? `${v}n` : String(v);
      }
      case "SizeOfPackExpr": {
        // `sizeof...(args)` in a template's instance (the dump gives no value): a function
        // parameter pack's, its expanded parameters (each named as the pack); a type pack's, the
        // instance's one pack argument.
        const named = params.filter((p) => p.name === e.name).length;
        const packs = (fn.inner ?? []).filter(
          (c) => c.kind === "TemplateArgument" && (c as { isPack?: boolean }).isPack === true,
        );
        const v =
          named > 0
            ? named
            : packs.length === 1
              ? ((packs[0] as ClangNode).inner ?? []).length
              : undefined;
        if (v === undefined) throw new RaiseCError(`sizeof...(${e.name}) is not known`);
        return wide(typeOf(e)) ? `${v}n` : String(v);
      }
      // C++20's rewritten comparison (`a != b` as `!(a == b)`, `a < b` through `<=>`): its form.
      case "CXXRewrittenBinaryOperator":
        return expr(k0);
      case "OffsetOfExpr": {
        const v = offsetInContexts(e);
        if (v === undefined) throw new RaiseCError("an offsetof whose member is not known");
        return wide(typeOf(e)) ? `${v}n` : String(v);
      }
      case "DeclRefExpr": {
        const d = e.referencedDecl as ClangNode;
        if (d.kind === "FunctionDecl") {
          // A function as a value (passed as a function pointer): a reference to its atom.
          const key = resolve({
            name: d.name ?? "",
            kind: d.kind,
            type: normType(d.type?.qualType ?? ""),
            id: d.id,
          });
          if (key !== undefined) return `__ykFnAddr(${key})`;
          const there = outside(d.id);
          if (there !== undefined) return `__ykFnAddr(${there})`;
          externals.add(d.name ?? "");
          noteExternal(d.name ?? "", declSignature(d));
          return `__ykFnAddr(${ident(d.name ?? "")})`;
        }
        // A static member function as a value (`umtx_initOnce(initOnce, CollationRoot::load, ..)`):
        // as `&CollationRoot::load`, its address.
        if (d.kind === "CXXMethodDecl") {
          const key =
            resolve({ name: d.name ?? "", kind: "CXXMethodDecl", type: "", id: d.id }) ??
            outside(d.id);
          if (key === undefined) throw new RaiseCError(`the method ${d.name} is not in the unit`);
          return `__ykFnAddr(${key})`;
        }
        if (d.kind === "EnumConstantDecl") {
          const v = unitEnumValue(d.name ?? "", d.id);
          if (v === undefined)
            throw new RaiseCError(`the enumeration constant ${d.name} has no value`);
          return wide(typeOf(e)) ? `${v}n` : String(v);
        }
        return read(place(e));
      }
      case "ImplicitCastExpr":
      case "CStyleCastExpr":
      case "CXXStaticCastExpr":
      case "CXXConstCastExpr":
      case "CXXReinterpretCastExpr":
      case "CXXFunctionalCastExpr": {
        const ck = e.castKind ?? "";
        if (ck === "LValueToRValue") return read(place(k0));
        if (ck === "ArrayToPointerDecay") {
          // An array used as a pointer: its address in memory (a local, a string, a constant).
          const target = stripParens(k0);
          if (target.kind === "StringLiteral") return (place(target) as Place & { k: "mem" }).addr;
          if (target.kind === "DeclRefExpr") {
            const d = target.referencedDecl as ClangNode;
            const mem = mems.get(d.id ?? "");
            if (mem !== undefined) return mem.addr;
            // (A reference to an array, C++'s `T (&a)[N]`: the address it holds.)
            if (isReferenceType(d.type?.qualType ?? "")) {
              const p = place(target);
              if (p.k === "mem") return p.addr;
            }
            const global = isGlobal(d);
            // A global that is state, or a constant whose initializer this unit lacks (an extern
            // declaration): static memory.
            // An array of records is memory too (its members are at offsets).
            const at = typeOf(target);
            const records = at.k === "arr" && at.of.k === "rec";
            // (A global's address is the same from every function: `zName == row_numberName`
            // compares them. Its static memory, then, constant or not.)
            if (global) {
              const sp = staticPlace(d, at);
              if (sp !== undefined) return sp.addr;
            }
            if (!records && (global || /\bconst\b/.test(d.type?.qualType ?? "")))
              return constData(d, global);
          }
          // (One of two arrays: the one chosen, as a pointer; a row of an array of arrays: the
          // array's address, the row's offset on.)
          const decayOf = (x: ClangNode): ClangNode =>
            ({
              kind: "ImplicitCastExpr",
              castKind: "ArrayToPointerDecay",
              type: e.type,
              valueCategory: "prvalue",
              inner: [x],
            }) as ClangNode;
          if (target.kind === "ConditionalOperator") {
            const [c, x, y] = target.inner as [ClangNode, ClangNode, ClangNode];
            return `(${cond(c)} ? ${expr(decayOf(x))} : ${expr(decayOf(y))})`;
          }
          if (target.kind === "ArraySubscriptExpr") {
            const [b, i] = target.inner as [ClangNode, ClangNode];
            const bt = typeOf(b);
            if (bt.k === "ptr" && bt.to.k === "arr")
              return `(${expr(b)} + ${scaled(indexNum(expr(i), typeOf(i)), sizeOf(bt.to))})`;
          }
          const p = place(k0);
          if (p.k !== "mem")
            throw new RaiseCError(
              `an array used as a pointer that is not in memory (${target.kind} ${target.referencedDecl?.name ?? target.name ?? ""} ${target.referencedDecl?.kind ?? ""})`,
            );
          return p.addr;
        }
        if (
          [
            "NoOp",
            "FunctionToPointerDecay",
            "BitCast",
            "NonAtomicToAtomic",
            "AtomicToNonAtomic",
          ].includes(ck)
        )
          return expr(k0);
        // A pointer to a derived class as one to its base (C++), and back: the base's offset.
        if (ck === "DerivedToBase" || ck === "UncheckedDerivedToBase" || ck === "BaseToDerived") {
          const from = typeOf(k0);
          const to = typeOf(e);
          if (from.k !== "ptr" || to.k !== "ptr" || from.to.k !== "rec" || to.to.k !== "rec")
            throw new RaiseCError(
              `the cast ${ck} of a ${from.k} (${k0.type?.qualType} to ${e.type?.qualType})`,
            );
          const [d, b] =
            ck === "BaseToDerived" ? [to.to.name, from.to.name] : [from.to.name, to.to.name];
          const off = baseOffset(d, b);
          if (off === undefined) throw new RaiseCError(`${b} as a base of ${d}`);
          if (off === 0) return expr(k0);
          const p = temp({ k: "f64" });
          return `(((${p} = ${expr(k0)}) !== 0) ? ${p} ${ck === "BaseToDerived" ? "-" : "+"} ${off} : 0)`;
        }
        if (ck === "NullToPointer") return "0";
        // A null pointer to a member (C++): a member function's, 0; a data member's, its
        // offset's -1 (Itanium's).
        if (ck === "NullToMemberPointer") return typeOf(e).k === "i64" ? "-1n" : "0";
        // A conversion operator's call (C++), or a record a conversion makes: its value.
        if (ck === "UserDefinedConversion" && typeOf(e).k !== "rec") return expr(k0);
        if (
          (ck === "UserDefinedConversion" || ck === "ConstructorConversion") &&
          typeOf(e).k === "rec"
        )
          return (place(e) as Place & { k: "mem" }).addr;
        // (A record cast to void, `(void)u.minor;`, is not read.)
        // (A record's or an array's value is not read: `(void)arr`, V8's USE().)
        if (ck === "ToVoid")
          return typeOf(k0).k === "rec" || typeOf(k0).k === "arr" ? "undefined" : expr(k0);
        if (
          [
            "IntegralCast",
            "IntegralToFloating",
            "FloatingToIntegral",
            "IntegralToBoolean",
            "FloatingToBoolean",
            "PointerToIntegral",
            "IntegralToPointer",
            "PointerToBoolean",
          ].includes(ck)
        )
          return convert(expr(k0), typeOf(k0), typeOf(e));
        if (ck === "FloatingCast") return convert(expr(k0), typeOf(k0), typeOf(e));
        throw new RaiseCError(
          `the cast ${ck} is not raised yet (to ${typeOf(e).k}, ${e.type?.qualType ?? ""})`,
        );
      }
      case "ArraySubscriptExpr":
      case "MemberExpr": {
        const pun = e.kind === "MemberExpr" ? punOf(e) : undefined;
        if (pun !== undefined)
          return pun.field.k === "f64"
            ? `__ykF64FromBits(${pun.word})`
            : pun.field.k === "i64"
              ? `__ykI64(${pun.word})`
              : pun.word;
        return read(place(e));
      }
      case "UnaryOperator": {
        const op = e.opcode ?? "";
        // A pointer to a member function (C++, `&Locale::getLanguage`): the function's address (a
        // non-virtual one's; a virtual one's would be its vtable slot).
        {
          const m = op === "&" ? stripParens(k0) : undefined;
          const md = m?.kind === "DeclRefExpr" ? (m.referencedDecl as ClangNode) : undefined;
          // (A pointer to a data member, `&N::lang`: its offset in its class.)
          if (md?.kind === "FieldDecl") {
            const cls = /([A-Za-z_][\w:]*(?:<.*>)?)::\*/.exec(e.type?.qualType ?? "")?.[1];
            const field =
              cls === undefined
                ? undefined
                : (unitLayout(`class ${cls}`) ?? unitLayout(`struct ${cls}`));
            const f = field?.fields.get(md.name ?? "");
            if (f === undefined) throw new RaiseCError(`the member pointer ${e.type?.qualType}`);
            return `${f.offset}n`;
          }
          if (md?.kind === "CXXMethodDecl") {
            if (unitCxx?.isVirtual(md.id ?? "") === true)
              throw new RaiseCError("a pointer to a virtual member function");
            const key =
              resolve({ name: md.name ?? "", kind: "CXXMethodDecl", type: "", id: md.id }) ??
              outside(md.id);
            if (key === undefined)
              throw new RaiseCError(`the method ${md.name} is not in the unit`);
            return `__ykFnAddr(${key})`;
          }
        }
        const t = typeOf(e);
        if (op === "++" || op === "--") {
          const p = place(k0);
          const sign = op === "++" ? "+" : "-";
          const next =
            t.k === "ptr"
              ? (old: string) => offset(old, "1", { k: "i32" }, t.to, sign)
              : (old: string) => arith(sign, old, wide(t) ? "1n" : "1", t, t);
          return modify(p, next, e.isPostfix === true);
        }
        if (op === "-")
          return t.k === "f64" || t.k === "f32"
            ? `(-${expr(k0)})`
            : arith("-", wide(t) ? "0n" : "0", expr(k0), t, t);
        if (op === "+") return expr(k0);
        // GNU's marker on an extension (glibc's assert under -std=gnu11): the operand.
        if (op === "__extension__") return expr(k0);
        if (op === "~")
          return t.k === "i32"
            ? `(~${expr(k0)})`
            : t.k === "u32"
              ? `((~${expr(k0)}) >>> 0)`
              : convert(`(~${expr(k0)})`, { k: "i64" }, t);
        if (op === "!") return t.k === "bool" ? `(!${cond(k0)})` : `(${cond(k0)} ? 0 : 1)`;
        // A function through its pointer (`(*xFunc)`, as a callee decays it back): the address.
        if (op === "*" && typeOf(e).k === "fn") return expr(k0);
        if (op === "*") return read(place(e));
        if (op === "&") {
          // A function's address (`&f`, C's `f` written out): the function as a value.
          const f = stripCasts(k0);
          if (f.kind === "DeclRefExpr" && f.referencedDecl?.kind === "FunctionDecl") return expr(f);
          const p = place(k0);
          if (p.k === "mem") return p.addr;
          throw new RaiseCError(
            `the address of an object that is not in memory (${stripCasts(k0).kind} ${stripCasts(stripCasts(k0).inner?.[0] ?? k0).referencedDecl?.name ?? stripCasts(k0).referencedDecl?.name ?? ""})`,
          );
        }
        throw new RaiseCError(`the unary operator "${op}" is not raised yet`);
      }
      case "BinaryOperator": {
        const op = e.opcode ?? "";
        const a = kids[0] as ClangNode;
        const b = kids[1] as ClangNode;
        // A long double comparison of integers (x86-64's is 80-bit, not raised; ICU's
        // `result <= 1e18L`): exact, as bigints.
        if (
          !unitLongDouble64 &&
          ["<", "<=", ">", ">=", "==", "!="].includes(op) &&
          (a.type?.qualType === "long double" || b.type?.qualType === "long double")
        ) {
          const exact = (n: ClangNode): string | undefined => {
            const x = stripParens(n);
            if (x.kind === "ImplicitCastExpr" && x.castKind === "IntegralToFloating") {
              const i = (x.inner ?? [])[0] as ClangNode;
              const it = typeOf(i);
              const v = expr(i);
              return wide(it)
                ? it.k === "u64"
                  ? `BigInt.asUintN(64, ${v})`
                  : v
                : `__ykNumToBig(${v})`;
            }
            if (x.kind === "FloatingLiteral") {
              const m = /^(-?)(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(String(x.value ?? ""));
              if (m === null) return undefined;
              const digits = `${m[2]}${m[3] ?? ""}`;
              const exp = Number(m[4] ?? "0") - (m[3] ?? "").length;
              if (exp < 0 && !/^0*$/.test(digits.slice(digits.length + exp))) return undefined;
              const n0 =
                exp >= 0
                  ? BigInt(digits) * 10n ** BigInt(exp)
                  : BigInt(digits.slice(0, digits.length + exp) || "0");
              return `${m[1] === "-" ? "-" : ""}${n0}n`;
            }
            return undefined;
          };
          const x = exact(a);
          const y = exact(b);
          if (x === undefined || y === undefined)
            throw new RaiseCError("a long double operation (x86-64's 80-bit)");
          return `((${x} ${op === "==" ? "===" : op === "!=" ? "!==" : op} ${y}) ? 1 : 0)`;
        }
        if (op === "=") {
          const pun = punOf(stripCasts(a));
          if (pun !== undefined) {
            const v = expr(b);
            const bits =
              pun.field.k === "f64"
                ? `__ykF64Bits(${v})`
                : pun.field.k === "i64"
                  ? `__ykU64(${v})`
                  : v;
            return `(${pun.word} = ${bits})`;
          }
          if (typeOf(a).k === "rec") return assignRecord(place(a), b);
          // An implicit copy or move assignment (one the class does not declare) copies a bool
          // member as its byte, as clang does (with memcpy), never reading it as a bool (#1652).
          if (implicitCopy && typeOf(a).k === "bool") {
            const from = stripCasts(b);
            if (from.kind === "MemberExpr") {
              const to = place(a);
              const src = place(from);
              if (to.k === "mem" && src.k === "mem")
                return `(__ykStore8(${to.addr}, __ykLoad8(${src.addr})) !== 0)`;
            }
          }
          return write(place(a), expr(b));
        }
        // A comparison or logical operator is a bool in C++ and an int (1 or 0) in C.
        const truth = (x: string): string => (typeOf(e).k === "bool" ? x : `(${x} ? 1 : 0)`);
        if (op === "&&" || op === "||") return truth(`(${cond(a)} ${op} ${cond(b)})`);
        if (op === ",") return `(${expr(a)}, ${expr(b)})`;
        const ta = typeOf(a);
        const tb = typeOf(b);
        if (["<", "<=", ">", ">=", "==", "!="].includes(op))
          return truth(arith(op, expr(a), expr(b), ta, tb));
        // Pointer arithmetic: an address moved by whole elements; two addresses' distance.
        if ((op === "+" || op === "-") && ta.k === "ptr" && tb.k !== "ptr")
          return offset(expr(a), expr(b), tb, ta.to, op);
        if (op === "+" && tb.k === "ptr") return offset(expr(b), expr(a), ta, tb.to, "+");
        if (op === "-" && ta.k === "ptr" && tb.k === "ptr") {
          const size = ta.to.k === "void" ? 1 : sizeOf(ta.to);
          const d =
            size === 1 ? `(${expr(a)} - ${expr(b)})` : `((${expr(a)} - ${expr(b)}) / ${size})`;
          // (A ptrdiff_t: a long, 4 bytes on an ILP32 target.)
          return wide(typeOf(e)) ? `__ykNumToBig(${d})` : `(${d} | 0)`;
        }
        return arith(op, expr(a), expr(b), typeOf(e), tb);
      }
      case "CompoundAssignOperator": {
        // a op= b: computed in the computation type, then converted to a's.
        const op = (e.opcode ?? "").slice(0, -1);
        const a = kids[0] as ClangNode;
        const b = kids[1] as ClangNode;
        const lhs = typeOf(a);
        const p = place(a);
        if (lhs.k === "ptr") {
          if (op !== "+" && op !== "-") throw new RaiseCError(`"${op}=" on a pointer`);
          const n = expr(b);
          return modify(p, (old) => offset(old, n, typeOf(b), lhs.to, op), false);
        }
        const comp = ctype(e.computeLHSType);
        const res = ctype(e.computeResultType);
        const v = expr(b);
        return modify(
          p,
          (old) => convert(arith(op, convert(old, lhs, comp), v, res, typeOf(b)), res, lhs),
          false,
        );
      }
      case "CXXThisExpr":
        return thisAt();
      // new (C++): memory for the object, constructed there; its address.
      case "CXXNewExpr": {
        // The object made at a from its initializer: a record by its constructor, its aggregate
        // braces, or, made by a call (`new MeasureUnitImpl(other.copy(status))`), in place, C++17's
        // elision, no constructor between; a scalar, stored.
        const madeAt = (a: string, to: CType, init: ClangNode): string => {
          if (to.k !== "rec") return storeAt(a, to, expr(init));
          const madeBy = stripParens(init);
          if (
            madeBy.kind !== "CXXConstructExpr" &&
            madeBy.kind !== "CXXTemporaryObjectExpr" &&
            madeBy.kind !== "InitListExpr" &&
            madeBy.kind !== "ParenListExpr"
          )
            return copyFrom(a, to, init).join(", ");
          // (An aggregate's braces, `new B{x, 2}`: its members, as a variable's.)
          if (madeBy.kind === "InitListExpr")
            return (
              initialize(a, to, init)
                .filter((x) => x.replace(/;$/, "").trim() !== "")
                .map((x) => `(${x.replace(/;$/, "")})`)
                .join(", ") || "undefined"
            );
          return construct(a, init);
        };
        // A placement new (`::new (p) T(..)`, the standard placement operator): constructed at p.
        const placement = e as {
          isPlacement?: boolean;
          initStyle?: string;
          operatorNewDecl?: { type?: { qualType?: string } };
        };
        if (
          placement.isPlacement === true &&
          (e as { isArray?: boolean }).isArray !== true &&
          /^void \*\((std::)?size_t, void \*\)/.test(
            placement.operatorNewDecl?.type?.qualType ?? "",
          )
        ) {
          const t = typeOf(e);
          if (t.k !== "ptr") throw new RaiseCError("a new of a non-pointer");
          // (Its initializer first, when it has one: an explicit one, or the default constructor
          // `new (storage) std::mutex` calls, which has no initStyle; the placement after it.)
          const hasInit = placement.initStyle !== undefined || kids.length > 1;
          const where = kids[hasInit ? 1 : 0] as ClangNode;
          const a = temp({ k: "f64" });
          const init = hasInit ? kids[0] : undefined;
          const made =
            init === undefined
              ? "undefined"
              : t.to.k === "rec"
                ? construct(a, init)
                : storeAt(a, t.to, expr(init));
          return `((${a} = ${expr(where)}), ${made}, ${a})`;
        }
        // A class's own operator new (`void *operator new(size_t, int)`, V8's `new (capacity)
        // StringTable::Data(capacity)`): called, as any of its static members, with the object's
        // size and the placement arguments; the object made in what it returns.
        const ownNew = placement.operatorNewDecl as ClangNode | undefined;
        if ((e as { isArray?: boolean }).isArray !== true && ownNew?.kind === "CXXMethodDecl") {
          const t = typeOf(e);
          if (t.k !== "ptr") throw new RaiseCError("a new of a non-pointer");
          const hasInit = placement.initStyle !== undefined;
          const init = hasInit ? kids[0] : undefined;
          const call = ownAllocation(ownNew, [
            {
              kind: "IntegerLiteral",
              type: { qualType: "unsigned long" },
              valueCategory: "prvalue",
              value: String(sizeOf(t.to)),
            } as ClangNode,
            ...kids.slice(hasInit ? 1 : 0),
          ]);
          const a = temp({ k: "f64" });
          const made = init === undefined ? "undefined" : madeAt(a, t.to, init);
          return `((${a} = ${expr(call)}), ${made}, ${a})`;
        }
        // An array of scalars or pointers (`new T[n]`, `new (std::nothrow) T[n]`, `new T[n]()`):
        // n elements of memory, zeroed (a value-initialized array's, and an indeterminate one's
        // as good as any); none fails. (Its delete[] frees it: no cookie, nothing to destroy.)
        if ((e as { isArray?: boolean }).isArray === true) {
          const t = typeOf(e);
          const placed = (e as { isPlacement?: boolean }).isPlacement === true;
          const op = (e as { operatorNewDecl?: { type?: { qualType?: string } } }).operatorNewDecl
            ?.type?.qualType;
          if (
            t.k === "ptr" &&
            (t.to.k !== "rec" || unitCxx?.trivialMade(t.to.name) === true) &&
            t.to.k !== "arr" &&
            (!placed || /nothrow_t/.test(op ?? ""))
          ) {
            const n = kids[0] as ClangNode;
            const count = wide(typeOf(n)) ? `__ykBigToF64(${expr(n)})` : expr(n);
            return `__ykAlloc(Math.max(1, ${count} * ${sizeOf(t.to)}), ${Math.max(8, alignOf(t.to))})`;
          }
        }
        // An array of class objects (`new UnicodeString[n]`): each made by the default
        // constructor; with a destructor to run, a cookie before the first, its count (Itanium's
        // C++ ABI), which delete[] reads.
        if (
          (e as { isArray?: boolean }).isArray === true &&
          (e as { isPlacement?: boolean }).isPlacement !== true
        ) {
          const t = typeOf(e);
          if (t.k === "ptr" && t.to.k === "rec") {
            const n = kids[0] as ClangNode;
            const count = temp({ k: "f64" });
            const base = temp({ k: "f64" });
            const size = sizeOf(t.to);
            const cookie = destroy("0", t.to).length > 0 ? Math.max(8, alignOf(t.to)) : 0;
            const init = kids.find((k) => k.kind === "CXXConstructExpr");
            const recName = t.to.name;
            const one = (at: string): string =>
              init === undefined
                ? "undefined"
                : construct(at, { ...init, type: { qualType: recName } } as ClangNode);
            const i = temp({ k: "f64" });
            const each = `(() => { for (${i} = 0; ${i} < ${count}; ${i}++) ${one(`(${base} + ${cookie} + ${i} * ${size})`)}; })()`;
            return `((${count} = ${wide(typeOf(n)) ? `__ykBigToF64(${expr(n)})` : expr(n)}), (${base} = __ykAlloc(Math.max(1, ${cookie} + ${count} * ${size}), ${Math.max(8, alignOf(t.to))})), ${cookie > 0 ? `__ykStore64(${base}, __ykNumToBig(${count})), ` : ""}${each}, (${base} + ${cookie}))`;
          }
        }
        // (`new (std::nothrow) T(..)`: the plain new, which does not fail here.)
        const nothrow = /nothrow_t/.test(
          (e as { operatorNewDecl?: { type?: { qualType?: string } } }).operatorNewDecl?.type
            ?.qualType ?? "",
        );
        if (
          (e as { isArray?: boolean }).isArray === true ||
          ((e as { isPlacement?: boolean }).isPlacement === true && !nothrow)
        )
          throw new RaiseCError("an array or placement new");
        const t = typeOf(e);
        if (t.k !== "ptr") throw new RaiseCError("a new of a non-pointer");
        const a = temp({ k: "f64" });
        // (Its initializer, before the placement argument: none, when that comes first.)
        const init = /nothrow_t/.test(kids[0]?.type?.qualType ?? "") ? undefined : kids[0];
        const made = init === undefined ? "undefined" : madeAt(a, t.to, init);
        return `((${a} = __ykAlloc(${Math.max(1, sizeOf(t.to))}, ${Math.max(8, alignOf(t.to))})), ${made}, ${a})`;
      }
      // delete (C++): a null pointer, nothing; an object with a virtual destructor, its deleting
      // destructor from its vtable; any other, destroyed and freed.
      case "CXXDeleteExpr": {
        const t = typeOf(k0);
        if (t.k !== "ptr") throw new RaiseCError("a delete of a non-pointer");
        const p = temp({ k: "f64" });
        let gone: string;
        // delete[] of class objects with a destructor to run: each, last first, then the block
        // from its cookie (see the array new).
        if ((e as { isArrayAsWritten?: boolean }).isArrayAsWritten === true && t.to.k === "rec") {
          const one = destroy("__ykEl", t.to);
          if (one.length > 0) {
            const cookie = Math.max(8, alignOf(t.to));
            const n = temp({ k: "f64" });
            const i = temp({ k: "f64" });
            const size = sizeOf(t.to);
            const each = one
              .map((x) => x.replaceAll("__ykEl", `(${p} + ${i} * ${size})`))
              .join(", ");
            return `(((${p} = ${expr(k0)}) !== 0) ? ((${n} = __ykBigToF64(__ykI64(__ykLoad64(${p} - ${cookie})))), (() => { for (${i} = ${n} - 1; ${i} >= 0; ${i}--) { ${each}; } })(), __ykFree(${p} - ${cookie}), undefined) : undefined)`;
          }
        }
        const slot = t.to.k === "rec" ? unitCxx?.deletingSlotOf(t.to.name) : undefined;
        if (slot !== undefined) {
          const vt = `__ykBigToF64(/*ykPtr*/__ykI64(__ykLoad64(${p})))`;
          gone = `${markedFnAt(`__ykBigToF64(/*ykPtr*/__ykI64(__ykLoad64(${vt} + ${8 * slot})))`, DESTRUCTOR_SIGNATURE)}(${p})`;
        } else {
          // (A class's own operator delete, called with the object's size when it takes one.)
          const ownDelete = (e as { operatorDeleteDecl?: ClangNode }).operatorDeleteDecl;
          const freed =
            ownDelete?.kind === "CXXMethodDecl" &&
            (e as { isArrayAsWritten?: boolean }).isArrayAsWritten !== true
              ? expr(
                  ownAllocation(ownDelete, [
                    {
                      kind: "YkText",
                      text: p,
                      type: { qualType: "void *" },
                      valueCategory: "prvalue",
                    },
                    ...(/^void \(void \*, (?:std::)?size_t/.test(ownDelete.type?.qualType ?? "")
                      ? [
                          {
                            kind: "IntegerLiteral",
                            type: { qualType: "unsigned long" },
                            valueCategory: "prvalue",
                            value: String(sizeOf(t.to)),
                          },
                        ]
                      : []),
                  ] as ClangNode[]),
                )
              : `__ykFree(${p})`;
          gone = [...destroy(p, t.to), freed].join(", ");
        }
        return `(((${p} = ${expr(k0)}) !== 0) ? (${gone}, undefined) : undefined)`;
      }
      case "CXXNullPtrLiteralExpr":
      case "GNUNullExpr": // C++'s NULL, GCC's __null
        return "0";
      // dynamic_cast (C++ RTTI): the object's dynamic type's bases searched for the target's
      // (__ykDynCast); to void *, the complete object. A reference that fails: the program ends,
      // as bad_cast uncaught does.
      case "CXXDynamicCastExpr": {
        const to = typeOf(e);
        const target =
          to.k === "ptr"
            ? to.to.k === "void"
              ? undefined
              : to.to
            : to.k === "rec"
              ? to
              : undefined;
        if (unitCxx === undefined || (target !== undefined && target.k !== "rec"))
          throw new RaiseCError("a dynamic_cast to a type not a class");
        const ti =
          target === undefined
            ? "0"
            : `__ykStatic(${JSON.stringify(unitCxx.typeinfoOf((target as { name: string }).name))})`;
        if (to.k === "ptr") return `__ykDynCast(${expr(k0)}, ${ti})`;
        const o = place(k0);
        if (o.k !== "mem") throw new RaiseCError("a dynamic_cast of an object not in memory");
        const r = temp({ k: "f64" });
        externals.add("abort");
        noteExternal("abort", ABORT_SIGNATURE);
        return `(((${r} = __ykDynCast(${o.addr}, ${ti})) === 0) ? (abort(), 0) : ${r})`;
      }
      // A throw (C++; no handler is raised): the program ends, as an uncaught exception does.
      // With handlers, its statements in a function called where it is (it has no value).
      case "CXXThrowExpr":
        if (unwinding) return `(() => { ${throwLines(e).join(" ")} })()`;
        externals.add("abort");
        noteExternal("abort", ABORT_SIGNATURE);
        return "abort()";
      // A method call (C++): the object's address, then the arguments.
      case "CXXMemberCallExpr": {
        const ret = claimRet(e);
        const m = stripCasts(k0);
        // Through a pointer to a member function (`(obj.*pmf)(..)`, `(p->*pmf)(..)`): the function
        // at its address, the object its `this`.
        if (m.kind === "BinaryOperator" && (m.opcode === ".*" || m.opcode === "->*")) {
          const [lhs, rhs] = (m.inner ?? []) as [ClangNode, ClangNode];
          let self: string;
          if (m.opcode === "->*") self = expr(lhs);
          else {
            const p = place(lhs);
            if (p.k !== "mem") throw new RaiseCError("a member pointer's object not in memory");
            self = p.addr;
          }
          const o = temp({ k: "f64" });
          const pointee = fnTypeSignature(
            rhs.type?.desugaredQualType ?? rhs.type?.qualType ?? "",
            true,
          );
          return `((${o} = ${self}), ${markedFnAt(expr(rhs), pointee)}(${[...ret.slot(), o, ...kids.slice(1).map(argOf)].join(", ")}))`;
        }
        if (m.kind !== "MemberExpr") throw new RaiseCError(`a method call through ${m.kind}`);
        const base = (m.inner ?? [])[0] as ClangNode;
        let self: string;
        if ((m as { isArrow?: boolean }).isArrow === true) self = expr(base);
        else {
          const p = place(base);
          if (p.k !== "mem") throw new RaiseCError("a method called on an object not in memory");
          self = p.addr;
        }
        return methodCall(self, m, kids.slice(1), ret);
      }
      // An operator (C++): a member one is a method of its first operand; a free one, a call.
      case "CXXOperatorCallExpr": {
        const ret = claimRet(e);
        const callee = stripCasts(k0);
        const d = callee.referencedDecl;
        if (d?.kind === "CXXMethodDecl") {
          const p = place(kids[1] as ClangNode);
          if (p.k !== "mem") throw new RaiseCError("an operator of an object not in memory");
          return methodCall(p.addr, callee, kids.slice(2), ret);
        }
        const key =
          resolve({
            name: d?.name ?? "",
            kind: d?.kind ?? "",
            type: normType(d?.type?.qualType ?? ""),
            id: d?.id,
          }) ?? outside(d?.id);
        if (key === undefined) {
          throw new RaiseCError(`the operator ${d?.name ?? callee.kind} is not in the unit`);
        }
        return `${key}(${[...ret.slot(), ...kids.slice(1).map(argOf)].join(", ")})`;
      }
      case "ConditionalOperator":
        return `(${cond(k0)} ? ${expr(kids[1] as ClangNode)} : ${expr(kids[2] as ClangNode)})`;
      case "CallExpr": {
        // A pseudo-destructor's call (`p->~T()` of a scalar T, std::destroy_at<char>): nothing,
        // its object evaluated.
        if (stripParens(k0).kind === "CXXPseudoDestructorExpr") {
          const obj = (stripParens(k0).inner ?? [])[0];
          return obj === undefined ? "undefined" : `(${expr(obj)}, undefined)`;
        }
        const ret = claimRet(e);
        const callee = stripCasts(k0);
        // `__builtin_memcpy` of a constant size: the compiler's copy, loads and stores of that
        // width, as clang folds it, never a call (a unit's own `memcpy` that copies a word with
        // it calls no memcpy, itself included). Of another size it is a call of memcpy, as below.
        if (callee.referencedDecl?.name === "__builtin_memcpy" && kids.length === 4) {
          let n = stripCasts(kids[3] as ClangNode);
          while (n.kind === "ParenExpr" || n.kind === "ConstantExpr")
            n =
              n.kind === "ConstantExpr" && (n as { value?: string }).value !== undefined
                ? ({ kind: "IntegerLiteral", value: (n as { value: string }).value } as ClangNode)
                : stripCasts((n.inner ?? [])[0] as ClangNode);
          const size = n.kind === "IntegerLiteral" ? Number(n.value) : Number.NaN;
          if (Number.isInteger(size) && size >= 0 && size <= 64) {
            const d = temp({ k: "f64" });
            const s = temp({ k: "f64" });
            const steps = [
              `(${d} = ${argOf(kids[1] as ClangNode)})`,
              `(${s} = ${argOf(kids[2] as ClangNode)})`,
              ...copyBytes(d, s, size),
            ];
            return `(${[...steps, d].join(", ")})`;
          }
        }
        // (The C library's builtins are its functions: `__builtin_memcpy` is memcpy, and
        // `__builtin_fma` is libm's fma, as CORE-MATH calls them.)
        const name = (callee.referencedDecl?.name ?? "").replace(
          /^__builtin_((?:mem|str)\w+|tanhf?|(?:fma|copysign|fmax|fmin|round|roundeven|rint|nearbyint|ldexp|scalbn|frexp|nextafter)f?)$/,
          "$1",
        );
        // std::move, forward, addressof, as_const (clang's builtins, C++): the object's address.
        // (Those the unit has no definition of: clang folds them.)
        if (
          /^(move|forward|addressof|__addressof|as_const)$/.test(name) &&
          kids.length === 2 &&
          resolve({
            name,
            kind: callee.referencedDecl?.kind ?? "",
            type: normType(callee.referencedDecl?.type?.qualType ?? ""),
            id: callee.referencedDecl?.id,
          }) === undefined
        )
          return argOf(kids[1] as ClangNode);
        // std::call_once (ICU's umutex): one thread here, so its flag (a once_flag's int, 0 until
        // done) is set and the function called the first time.
        if (
          name === "call_once" &&
          unitCxx !== undefined &&
          /^std\b/.test(unitCxx.namespaceOf(callee.referencedDecl?.id ?? "")) &&
          kids.length >= 3
        ) {
          const flag = argOf(kids[1] as ClangNode);
          const f = stripCasts(kids[2] as ClangNode);
          const fd = f.kind === "DeclRefExpr" ? (f.referencedDecl as ClangNode) : undefined;
          const key =
            fd?.kind === "FunctionDecl"
              ? (resolve({
                  name: fd.name ?? "",
                  kind: fd.kind,
                  type: normType(fd.type?.qualType ?? ""),
                  id: fd.id,
                }) ?? outside(fd.id))
              : undefined;
          if (key === undefined) throw new RaiseCError("a call_once of a function not named");
          const rest = kids.slice(3).map(argOf);
          const a = temp({ k: "f64" });
          return `(((${a} = ${flag}), __ykLoad32(${a}) === 0) ? (__ykStore32(${a}, 1), ${key}(${rest.join(", ")}), undefined) : undefined)`;
        }
        // libstdc++'s throws and failed assertions: the program ends (no handler is raised).
        if (/^(__throw_\w+|__glibcxx_assert_fail)$/.test(name)) {
          externals.add("abort");
          noteExternal("abort", ABORT_SIGNATURE);
          return "abort()";
        }
        // SSE2's and SSSE3's integer intrinsics (ada's, simdutf's and Node's zlib's fast paths):
        // a vector is its 16 bytes, and a vector made is a fresh object's address, as a record
        // returned. (`_mm_shuffle_epi32` is a macro of `__builtin_ia32_pshufd`.)
        // std::addressof's builtin: its operand's address.
        if (name === "__builtin_addressof" && kids.length === 2) return argOf(kids[1] as ClangNode);
        // fpclassify's builtin (`__builtin_fpclassify(FP_NAN, FP_INFINITE, FP_NORMAL, FP_SUBNORMAL,
        // FP_ZERO, x)`): the class of x, by its value.
        if (name === "__builtin_fpclassify" && kids.length === 7) {
          const [nan, inf, normal, sub, zero, x] = kids.slice(1).map((k) => expr(k as ClangNode));
          const v = `__fpc${temps++}`;
          top.push(`let ${v} = 0;`);
          return `((${v} = (${x})), (${v} !== ${v} ? ${nan} : ${v} === Infinity || ${v} === -Infinity ? ${inf} : ${v} === 0 ? ${zero} : (${v} < 0 ? -${v} : ${v}) < 2.2250738585072014e-308 ? ${sub} : ${normal}))`;
        }
        const vec = vectorIntrinsic(name, kids.slice(1), ret);
        if (vec !== undefined) return vec;
        // (A record argument is passed by address: see argOf.)
        const args = kids
          .slice(1)
          .map((x) =>
            x.kind === "CXXDefaultArgExpr"
              ? "undefined"
              : typeOf(x).k === "rec" || typeOf(x).k === "arr"
                ? argOf(x)
                : expr(x),
          );
        // Through a function pointer, as a direct call: an lvalue argument binds a reference
        // parameter (`(*fp)(context, errCode)` with `void (*)(T, UErrorCode &)`), its address.
        const viaPointer = (): string[] =>
          kids.slice(1).map((x, i) => {
            const cat = (x as { valueCategory?: string }).valueCategory;
            const t = typeOf(x).k;
            return (cat === "lvalue" || cat === "xvalue") && t !== "rec" && t !== "arr"
              ? argOf(x)
              : (args[i] as string);
          });
        if (name === "bit_cast") {
          const to = typeOf(e);
          const from = typeOf(kids[1] as ClangNode);
          // A record's bits, as another record or a scalar of its size (V8's
          // `base::bit_cast<FreeSpace>(Tagged<Object>)`): its bytes, copied to the result's slot,
          // or read as the scalar; a scalar's, stored in the result's slot (#1563).
          if (to.k === "rec" || from.k === "rec") {
            if (sizeOf(to) !== sizeOf(from))
              throw new RaiseCError(`bit_cast between sizes ${sizeOf(from)} and ${sizeOf(to)}`);
            // (The argument as a value: a record's is its address.)
            const source = args[0] as string;
            if (to.k !== "rec") return loadAt(source, to);
            const [slot] = ret.slot();
            if (slot === undefined) throw new RaiseCError("bit_cast to a record with no slot");
            const at = temp({ k: "f64" });
            if (from.k !== "rec") return `((${at} = ${slot}), ${storeAt(at, from, source)}, ${at})`;
            const src = temp({ k: "f64" });
            return `(${[`(${at} = ${slot})`, `(${src} = ${source})`, ...copyBytes(at, src, sizeOf(to)), at].join(", ")})`;
          }
          if (to.k === "u64" && from.k === "f64") return `__ykF64Bits(${args[0]})`;
          if (to.k === "i64" && from.k === "f64") return `__ykI64(__ykF64Bits(${args[0]}))`;
          if (to.k === "f64" && from.k === "u64") return `__ykF64FromBits(${args[0]})`;
          if (to.k === "f64" && from.k === "i64") return `__ykF64FromBits(__ykU64(${args[0]}))`;
          // float (binary32) and its 32 bits, through the float64 leaves (#1517, #1366): a float is a
          // double exactly, so its bits are the double's, the exponent rebiased (127 for 1023) and the
          // fraction's top 23 bits; a float subnormal is a double normal, its fraction shifted in.
          if ((to.k === "u32" || to.k === "i32") && from.k === "f32") {
            const bits = `((b) => { const s = Number(b >> 63n) << 31; const e = Number((b >> 52n) & 0x7ffn); const m = b & 0xfffffffffffffn; if (e === 0x7ff) return (s | 0x7f800000 | Number(m >> 29n)) >>> 0; if (e === 0) return s >>> 0; const x = e - 896; if (x >= 1) return (s | (x << 23) | Number(m >> 29n)) >>> 0; return (s | Number((m | 0x10000000000000n) >> BigInt(30 - x))) >>> 0; })(__ykF64Bits(${args[0]}))`;
            return to.k === "i32" ? `(${bits} | 0)` : bits;
          }
          // Back: a float's value is (2^23 + fraction) * 2^(exponent - 150), or fraction * 2^-149 for a
          // subnormal, each power of two a double made from its bits; Infinity and NaN by their bits.
          if (to.k === "f32" && (from.k === "u32" || from.k === "i32"))
            return `((w) => { const e = (w >>> 23) & 0xff; const m = w & 0x7fffff; if (e === 0xff) return __ykF64FromBits((BigInt(w >>> 31) << 63n) | (0x7ffn << 52n) | (BigInt(m) << 29n)); const v = e === 0 ? m * __ykF64FromBits(874n << 52n) : (m + 0x800000) * __ykF64FromBits(BigInt(e + 873) << 52n); return w >>> 31 ? -v : v; })(${args[0]} >>> 0)`;
          // Between integers of one width: the same bits, read as the other signedness.
          if (
            sizeOf(to) === sizeOf(from) &&
            to.k !== "f64" &&
            from.k !== "f64" &&
            to.k !== "f32" &&
            from.k !== "f32"
          )
            return convert(args[0] as string, from, to);
          throw new RaiseCError(`bit_cast from ${from.k} to ${to.k}`);
        }
        // A static member function named through an object (C++; `this->_S_copy(..)` in a
        // template): the function, the object unused.
        if (callee.kind === "MemberExpr" && !(typeOf(callee).k === "ptr")) {
          const id = (callee as { referencedMemberDecl?: string }).referencedMemberDecl;
          const base = stripCasts((callee.inner ?? [])[0] as ClangNode);
          // (Or another unit's, by its symbol: V8's `heap->IsLargeObject(object)`.)
          const key =
            id === undefined
              ? undefined
              : (resolve({
                  name: callee.name ?? "",
                  kind: "CXXMethodDecl",
                  type: normType(callee.type?.qualType ?? ""),
                  id,
                }) ?? outside(id));
          if (key === undefined)
            throw new RaiseCError(`a call of the method "${callee.name}" on an object`);
          const call = `${key}(${withDefaults(kids.slice(1), id).map(argOf).join(", ")})`;
          // (Through another object, libstdc++'s `_M_tail(*this)._M_head(*this)`: the object
          // evaluated, then the call.)
          // (Through a pointer, `heap->IsLargeObject(o)`: the pointer evaluated.)
          if ((callee as { isArrow?: boolean }).isArrow === true)
            return base.kind === "CXXThisExpr" ? call : `(${expr(base)}, ${call})`;
          return base.kind === "CXXThisExpr" ? call : `(${argOf(base)}, ${call})`;
        }
        const d = callee.referencedDecl as ClangNode | undefined;
        // A call through a function pointer (a variable, a field, any expression): the function at
        // its address.
        // (The callee's own type, before its casts: `((cmpfun)p)(..)` calls a void * as a function.)
        const ct = typeOf(k0);
        const direct =
          callee.kind === "DeclRefExpr" &&
          (d?.kind === "FunctionDecl" || d?.kind === "CXXMethodDecl");
        // A call of a variadic function (#2225): the arguments past its parameters (promoted by
        // clang) are put as the target's stack would hold them, after a va_list in the target's
        // layout whose register areas are used up, and the list's address is the last argument,
        // `__va`.
        const packVariadic = (
          fixed: number,
        ): { callArgs: string[]; pack: string[]; area: string } => {
          const model = vaModel();
          const area = temp({ k: "f64" });
          const extras = kids.slice(1 + fixed);
          const head = model === "sysv64" ? 24 : model === "aapcs64" ? 32 : 8;
          const off = (o: number): string => (o === 0 ? area : `(${area} + ${o})`);
          const stores: string[] = [];
          let next = head;
          extras.forEach((x, i) => {
            const xt = typeOf(x);
            const v = args[fixed + i] as string;
            const size = model === "slots4" && xt.k !== "f64" && !wide(xt) ? 4 : 8;
            if (size === 8 && next % 8 !== 0) next += 8 - (next % 8);
            const slot = off(next);
            next += size;
            if (xt.k === "f64") stores.push(`__ykStoreF64(${slot}, ${v})`);
            else if (wide(xt)) stores.push(`__ykStore64(${slot}, ${v})`);
            else if (xt.k !== "ptr" && xt.k !== "i32" && xt.k !== "u32")
              throw new RaiseCError(`a variable argument of ${xt.k}`);
            else if (size === 4) stores.push(storeAt(slot, xt, v));
            else stores.push(`__ykStore64(${slot}, __ykNumToBig(${v}))`);
          });
          const list =
            model === "sysv64"
              ? [
                  storeAt(off(0), { k: "u32" }, "48"),
                  storeAt(off(4), { k: "u32" }, "176"),
                  storeAt(off(8), VA_PTR, off(head)),
                  storeAt(off(16), VA_PTR, "0"),
                ]
              : model === "aapcs64"
                ? [
                    storeAt(off(0), VA_PTR, off(head)),
                    storeAt(off(8), VA_PTR, "0"),
                    storeAt(off(16), VA_PTR, "0"),
                    storeAt(off(24), { k: "i32" }, "0"),
                    storeAt(off(28), { k: "i32" }, "0"),
                  ]
                : [storeAt(off(0), VA_PTR, off(head))];
          const pack = [
            `(${area} = __ykAlloc(${Math.max(next, head + 8)}, 8))`,
            ...list,
            ...stores,
          ];
          return { callArgs: [...args.slice(0, fixed), area], pack, area };
        };
        if (!direct && ct.k === "ptr" && ct.to.k === "fn") {
          const at = markedFnAt(
            expr(k0),
            fnTypeSignature(k0.type?.desugaredQualType ?? k0.type?.qualType ?? ""),
          );
          // (Variadic through the pointer, `(ERR_new(), .., ERR_set_error)(lib, r, fmt, ..)`: as a
          // direct call packs them.)
          const fixedThere = variadicParams(k0.type?.desugaredQualType ?? k0.type?.qualType ?? "");
          // (A record returned through it, as from a direct call: its slot first, `__ret`, what it
          // returns. Node's `tfn(env, ..)` of `MaybeLocal<Object> (*)(..)`.)
          if (fixedThere === undefined)
            return `${at}(${[...ret.slot(), ...viaPointer()].join(", ")})`;
          const v = packVariadic(fixedThere);
          const r = temp(typeOf(e).k === "void" ? { k: "i32" } : typeOf(e));
          return `(${v.pack.join(", ")}, (${r} = ${at}(${[...ret.slot(), ...v.callArgs].join(", ")})), __ykFree(${v.area}), ${r})`;
        }
        // The checked arithmetic builtins: the exact result (as a bigint), stored at the third
        // argument in its type, and whether that changed it.
        // (Its own entries: a C function named `valueOf` is no builtin, #1667.)
        const checked = ownEntry<string>(
          {
            __builtin_add_overflow: "+",
            __builtin_sub_overflow: "-",
            __builtin_mul_overflow: "*",
          },
          name.replace(/^__builtin_[su](add|sub|mul)l{0,2}_overflow$/, "__builtin_$1_overflow"),
        );
        if (name === "__builtin_trap")
          throw new RaiseCError("__builtin_trap() in an expression (only its statement is raised)");
        if (checked !== undefined && kids.length === 4) {
          const rt = typeOf(kids[3] as ClangNode);
          if (rt.k !== "ptr") throw new RaiseCError(`${name}'s result is not a pointer`);
          const R = rt.to;
          const big = (x: ClangNode): string =>
            wide(typeOf(x)) ? expr(x) : `__ykNumToBig(${expr(x)})`;
          const exact = temp({ k: "i64" });
          const out = temp(R);
          const narrowed =
            R.k === "i64"
              ? `__ykI64(${exact})`
              : R.k === "u64"
                ? `__ykU64(${exact})`
                : R.k === "u32"
                  ? `__ykBigToU32(${exact})`
                  : convert(`__ykBigToI32(${exact})`, { k: "i32" }, R);
          const back = wide(R) ? out : `__ykNumToBig(${out})`;
          return `((${exact} = ${big(kids[1] as ClangNode)} ${checked} ${big(kids[2] as ClangNode)}), (${out} = ${narrowed}), ${storeAt(expr(kids[3] as ClangNode), R, out)}, ${back} !== ${exact})`;
        }
        if (callee.kind === "UnaryOperator" && callee.opcode === "*") {
          const fp = (callee.inner as ClangNode[])[0] as ClangNode;
          const pointee = fnTypeSignature(fp.type?.desugaredQualType ?? fp.type?.qualType ?? "");
          return `${markedFnAt(expr(fp), pointee)}(${[...ret.slot(), ...viaPointer()].join(", ")})`;
        }
        if (d === undefined || d.kind === "VarDecl" || d.kind === "ParmVarDecl")
          throw new RaiseCError(`a call of ${callee.kind}`);
        // (A class's own `operator new` is its member, raised: not the global one.)
        const leaf =
          Object.hasOwn(LEAF_CALLS, name) && d.kind !== "CXXMethodDecl"
            ? LEAF_CALLS[name]
            : undefined;
        if (leaf !== undefined) return leaf(args);
        // Variable arguments (#2225): va_start copies the list at this function's `__va`, which
        // is in the target's layout; va_copy copies a list; va_end does nothing.
        if (name === "__builtin_va_start" || name === "__builtin_c23_va_start") {
          if (!variadic) throw new RaiseCError("va_start outside a variadic function");
          const l = vaList(kids[1] as ClangNode);
          return `(${l.prepare}${vaCopy(l, vaAt("__va"))})`;
        }
        if (name === "__builtin_va_end") return "undefined";
        if (name === "__builtin_va_copy") {
          const to = vaList(kids[1] as ClangNode);
          const from = vaList(kids[2] as ClangNode);
          return `(${to.prepare}${from.prepare}${vaCopy(to, from)})`;
        }
        const fixed = variadicParams(d.type?.qualType ?? "");
        let callArgs = args;
        let pack: string[] = [];
        let area = "";
        if (fixed !== undefined) ({ callArgs, pack, area } = packVariadic(fixed));
        const index = callOrder.get(e);
        const key = resolve({
          name,
          kind: d.kind,
          type: normType(d.type?.qualType ?? ""),
          at: index === undefined ? undefined : { caller: symbolOf(fn), index },
          id: d.id,
        });
        const there = key === undefined ? outside(d.id) : undefined;
        const target = key ?? there ?? ident(name);
        if (key === undefined && there === undefined) {
          externals.add(name);
          noteExternal(name, declSignature(d));
        }
        // C++: an argument bound to a reference parameter is its object's address; a default
        // argument, the callee's.
        // (A record or array argument written at the call is `args`' own: raised once, its
        // temporary made and destroyed once.)
        if (fixed === undefined)
          callArgs = withDefaults(kids.slice(1), d.id).map((x, i) =>
            x === kids[i + 1] && (typeOf(x).k === "rec" || typeOf(x).k === "arr")
              ? (args[i] as string)
              : argOf(x),
          );
        // (C++: a record returned is made in the caller's slot, a C++ function of another unit's
        // or V8's API's as one of this unit's; the C library's, returned as C does, is copied
        // there.)
        if (fixed === undefined && ret.applies) {
          if (key !== undefined || there !== undefined)
            return `${target}(${[...ret.slot(), ...callArgs].join(", ")})`;
          const into = ret.slot()[0] as string;
          const r = temp({ k: "f64" });
          return `((${r} = ${target}(${callArgs.join(", ")})), ${copyBytes(into, r, sizeOf(typeOf(e))).join(", ")}, __ykFree(${r}), ${into})`;
        }
        const call = `${target}(${callArgs.join(", ")})`;
        if (fixed === undefined) return call;
        const r = temp(typeOf(e).k === "void" ? { k: "i32" } : typeOf(e));
        return `(${pack.join(", ")}, (${r} = ${call}), __ykFree(${area}), ${r})`;
      }
      case "VAArgExpr": {
        // The next variable argument, read as the target reads its va_list (#2225; VaModel).
        const t = typeOf(e);
        const model = vaModel();
        const float = t.k === "f64";
        if (!float && !VA_INTS.has(t.k)) throw new RaiseCError(`va_arg of ${t.k}`);
        const l = vaList(k0);
        const at = temp({ k: "f64" });
        const value = loadAt(at, t);
        if (model === "sysv64") {
          const o = temp({ k: "u32" });
          const [field, limit, step] = float ? [4, 176, 16] : [0, 48, 8];
          return `(${l.prepare}((${o} = ${l.get(field, { k: "u32" })}) < ${limit} ? ((${at} = ${l.get(16, VA_PTR)} + ${o}), ${l.set(field, { k: "u32" }, `${o} + ${step}`)}) : ((${at} = ${l.get(8, VA_PTR)}), ${l.set(8, VA_PTR, `${at} + 8`)})), ${value})`;
        }
        if (model === "aapcs64") {
          const o = temp({ k: "i32" });
          const [field, top, step] = float ? [28, 16, 16] : [24, 8, 8];
          const stack = `((${at} = ${l.get(0, VA_PTR)}), ${l.set(0, VA_PTR, `${at} + 8`)})`;
          return `(${l.prepare}(${o} = ${l.get(field, { k: "i32" })}), (${o} >= 0 ? ${stack} : (${l.set(field, { k: "i32" }, `${o} + ${step}`)}, ${o} + ${step} > 0 ? ${stack} : (${at} = ${l.get(top, VA_PTR)} + ${o}))), ${value})`;
        }
        if (model === "slots8")
          return `(${l.prepare}(${at} = ${l.get(0, VA_PTR)}), ${l.set(0, VA_PTR, `${at} + 8`)}, ${value})`;
        // (slots4: an 8-byte value at the next 8-aligned address.)
        const size = float || wide(t) ? 8 : 4;
        const c = temp({ k: "f64" });
        const next =
          size === 8 ? `((${c} = ${l.get(0, VA_PTR)} + 7) - ${c} % 8)` : l.get(0, VA_PTR);
        return `(${l.prepare}(${at} = ${next}), ${l.set(0, VA_PTR, `${at} + ${size}`)}, ${value})`;
      }
      case "InitListExpr": {
        const t = typeOf(e);
        // A scalar in braces (`int64_t{x}`): its value (clang has converted it), or zero.
        if (t.k !== "arr" && t.k !== "rec") {
          const only = initItems(e)[0];
          return only === undefined ? zeroOf(t) : expr(only);
        }
        const items = initItems(e).map(expr);
        if (t.k === "arr" && t.size !== undefined)
          while (items.length < t.size) items.push(zeroOf(t.of));
        return `[${items.join(", ")}]`;
      }
      default:
        // A temporary record (C++: `std::string_view(p, n)`, a cleanup around one): made in a
        // frame slot, its address.
        if (
          [
            "CXXTemporaryObjectExpr",
            "CXXConstructExpr",
            "CXXBindTemporaryExpr",
            "MaterializeTemporaryExpr",
            "ExprWithCleanups",
          ].includes(e.kind) &&
          typeOf(e).k === "rec"
        ) {
          const t = typeOf(e);
          const slot = `__tmp${temps++}`;
          top.push(
            `const ${slot} = __ykAlloc(${Math.max(8, sizeOf(t))}, ${Math.max(8, alignOf(t))});`,
          );
          frame.push(slot);
          const copied = copyFrom(slot, t, e);
          let mark: string[] = [];
          if (e.kind === "CXXBindTemporaryExpr") mark = temporary(slot, t, e);
          else if (
            e.kind === "MaterializeTemporaryExpr" &&
            (e as { extendingDecl?: unknown }).extendingDecl === undefined
          )
            mark = temporary(slot, t, k0);
          else if (e.kind === "MaterializeTemporaryExpr") mark = extend(slot, t, k0);
          return `(${[...copied, ...mark, slot].join(", ")})`;
        }
        if (e.kind === "ExprWithCleanups" || e.kind === "CXXBindTemporaryExpr") return expr(k0);
        // GNU C's statement expression, `({ static yk fn_; yk argv_[] = {a, b}; call(&fn_, argv_); })`
        // (a macro that needs a statement where C takes an expression): its statements in order,
        // then its last expression's value, as one sequence. Its declarations are the function's
        // (each its own, by its declaration: a macro expanded twice declares two). Only statements
        // that are expressions once raised: one with control flow is refused, not reordered.
        if (e.kind === "StmtExpr" && !isCxxUnit) {
          const body = (e.inner ?? [])[0];
          const items = body?.kind === "CompoundStmt" ? (body.inner ?? []) : [];
          if (items.length === 0) throw new RaiseCError("an empty statement expression");
          const valued = typeOf(e).k !== "void";
          const start = lines.length;
          const was = hoisting;
          hoisting = true;
          let made: string[] = [];
          let value = "undefined";
          try {
            for (const s of valued ? items.slice(0, -1) : items) stmt(s);
            if (valued) value = expr(items[items.length - 1] as ClangNode);
          } finally {
            hoisting = was;
            made = lines.splice(start);
          }
          const parts = made.map((l) => l.trim()).filter((l) => l !== "" && l !== ";");
          for (const l of parts)
            if (
              !l.endsWith(";") ||
              /^(?:if|for|while|do|switch|return|break|continue|let|const|var|try|throw|case|default|else)\b/.test(
                l,
              ) ||
              /^[{}]/.test(l) ||
              /^[A-Za-z_$][\w$]*:(?:\s|$)/.test(l)
            )
              throw new RaiseCError(
                "a statement expression whose statements are not all expressions",
              );
          return `(${[...parts.map((l) => `(${l.slice(0, -1)})`), value].join(", ")})`;
        }
        throw new RaiseCError(`the expression ${e.kind} is not raised yet`);
    }
  };

  /**
   * A record assigned: from a compound literal (`(struct meta){0}`), initialized in place; from
   * another record, its bytes copied (8 at a time, then 1).
   */
  const assignRecord = (dst: Place, src: ClangNode): string => {
    if (dst.k !== "mem") throw new RaiseCError("a record assigned that is not in memory");
    const t = dst.t;
    const s0 = stripCasts(src);
    const d = temp({ k: "f64" });
    const steps = [`(${d} = ${dst.addr})`];
    if (s0.kind === "CompoundLiteralExpr") {
      const init = (s0.inner ?? [])[0];
      steps.push(
        ...initialize(d, t, init)
          .filter((x) => x.replace(/;$/, "").trim() !== "")
          .map((x) => `(${x.replace(/;$/, "")})`),
      );
    } else steps.push(...copyFrom(d, t, s0));
    return `(${steps.join(", ")}, undefined)`;
  };
  /** Bytes of `size` copied from `from` to `to` (8 at a time, then 1): expression steps. */
  const copyBytes = (to: string, from: string, size: number): string[] => {
    const steps: string[] = [];
    for (let o = 0; o + 8 <= size; o += 8)
      steps.push(`__ykStore64((${to} + ${o}), __ykLoad64((${from} + ${o})))`);
    for (let o = size - (size % 8); o < size; o++)
      steps.push(`__ykStore8((${to} + ${o}), __ykLoad8((${from} + ${o})))`);
    return steps;
  };
  /**
   * A record value (an lvalue, or a call that returns one: the address of a fresh copy, freed once
   * copied) copied to `to`: expression steps.
   */
  /**
   * C++: the step that sets an object's vtable pointer to its class's own vtable (an implicit
   * constructor's, after its bases'), when the class has one; none for a class with no vtable or
   * an abstract one no unit lays out.
   */
  const ownVtable = (addr: string, record: string): string[] => {
    if (unitCxx === undefined) return [];
    const vp = vptrOf(record);
    if (vp === undefined) return [];
    let key: string | undefined;
    try {
      key = unitCxx.vtableOf(record, destroy, freeObject);
    } catch {
      return [];
    }
    return [
      `__ykStore64(${vp === 0 ? addr : `(${addr} + ${vp})`}, __ykNumToBig(__ykStatic(${JSON.stringify(key)}) + 16))`,
      ...unitCxx
        .secondaryVtables(record)
        .map(
          (v) =>
            `__ykStore64((${addr} + ${v.offset}), __ykNumToBig(__ykStatic(${JSON.stringify(key)}) + ${v.at}))`,
        ),
    ];
  };
  const relocate = (to: string, from: string, t: CType, move: boolean): string[] => {
    // An object of a class that is not trivially copyable (C++), moved or copied to `to` from
    // `from`: its move (or copy) constructor; any other, its bytes.
    if (t.k === "rec" && unitCxx !== undefined && !unitCxx.trivialCopy(t.name)) {
      const ctor = unitCxx.copyCtorOf(t.name, move) ?? unitCxx.copyCtorOf(t.name, !move);
      if (ctor?.body === true) {
        const key = resolve({
          name: className(t.name),
          kind: "CXXConstructorDecl",
          type: "",
          id: ctor.id,
        });
        if (key !== undefined) return [`${key}(${to}, ${from})`];
      }
      // (One defined by default, with no body in the unit: its bytes, then each base and member
      // that is not trivially copyable moved or copied in turn; a union's bytes alone.)
      if (!isUnion(t.name)) {
        const l = layoutOf(t);
        const out = copyBytes(to, from, copiedSize(t));
        const at = (b: string, o: number): string => (o === 0 ? b : `(${b} + ${o})`);
        for (const [b, o] of l.bases ?? [])
          out.push(...relocate(at(to, o), at(from, o), { k: "rec", name: b }, move));
        // (Its own vtable after its bases', which their copies set to theirs.)
        out.push(...ownVtable(to, t.name));
        for (const [, f] of l.fields) {
          const ft = isReferenceType(f.type) || f.bit !== undefined ? undefined : parseType(f.type);
          if (ft?.k === "rec")
            out.push(...relocate(at(to, f.offset), at(from, f.offset), ft, move));
        }
        return out.length > 0 ? out : ["undefined"];
      }
    }
    // (Nothing to copy, an empty class: one step that does nothing.)
    const bytes = copyBytes(to, from, copiedSize(t));
    return bytes.length > 0 ? bytes : ["undefined"];
  };
  const copyFrom = (to: string, t: CType, src: ClangNode): string[] => {
    // A full expression (`Derived d(k, Res(k + 1))`'s initializer): made there, then its
    // temporaries destroyed, last made first (#1564).
    if (src.kind === "ExprWithCleanups" && (src.inner ?? [])[0] !== undefined) {
      cleanups.push([]);
      let made: string[];
      let steps: string[];
      const depth = armDepth;
      armDepth = 0;
      try {
        made = copyFrom(to, t, (src.inner ?? [])[0] as ClangNode);
      } finally {
        steps = cleanups.pop() as string[];
        armDepth = depth;
      }
      return [...made, ...steps];
    }
    const made = constructed(src);
    if (made !== undefined) return [construct(to, made)];
    const s0 = unwrapTemporary(src);
    // A braced list (`return { src[0] };`): the object made from it, there.
    if (stripParens(s0).kind === "InitListExpr")
      return initialize(to, t, stripParens(s0))
        .filter((x) => x.replace(/;$/, "").trim() !== "")
        .map((x) => `(${x.replace(/;$/, "")})`);
    // A comma (V8's `return (detector.AcceptSideEffects(), Nothing<bool>());`): its left side
    // for what it does, then the record its right side is, copied there.
    const bare = stripParens(s0);
    if (bare.kind === "BinaryOperator" && bare.opcode === ",") {
      const [first, second] = (bare.inner ?? []) as [ClangNode, ClangNode];
      return [`(${expr(first)})`, ...copyFrom(to, t, second)];
    }
    // A lambda (C++): its closure, each capture stored in its field.
    if (s0.kind === "LambdaExpr") {
      const inits = (s0.inner ?? []).slice(1, -1);
      const caps = inits.map((init) => ({
        byRef: (init as { valueCategory?: string }).valueCategory === "lvalue",
        type: init.type?.qualType ?? "",
      }));
      const base = temp({ k: "f64" });
      const steps = [`(${base} = ${to})`];
      closureFields(caps).forEach((f, i) => {
        const init = inits[i] as ClangNode;
        const at = f.offset === 0 ? base : `(${base} + ${f.offset})`;
        if (f.byRef) steps.push(`__ykStore64(${at}, __ykNumToBig(${argOf(init)}))`);
        else
          steps.push(
            ...initialize(at, parseType(caps[i]?.type ?? ""), init)
              .filter((x) => x.replace(/;$/, "").trim() !== "")
              .map((x) => `(${x.replace(/;$/, "")})`),
          );
      });
      return steps;
    }
    // C++: a conditional's record (`c ? f() : g()`, a prvalue) is made where it goes by the arm
    // chosen; there is no temporary to copy from (C++17's guaranteed elision), so a self-pointer
    // (V8's `SmallVector::begin_`) and a copy constructor's effects are the native program's.
    if (
      unitCxx !== undefined &&
      bare.kind === "ConditionalOperator" &&
      (bare.valueCategory ?? "prvalue") === "prvalue"
    ) {
      const [c, x, y] = (bare.inner ?? []) as [ClangNode, ClangNode, ClangNode];
      const arm = (a: ClangNode): string => {
        const steps = copyFrom(to, t, a);
        return steps.length === 0 ? "0" : `(${steps.join(", ")})`;
      };
      return [`(${cond(c)} ? ${arm(x)} : ${arm(y)})`];
    }
    const from = temp({ k: "f64" });
    if (
      s0.kind === "CallExpr" ||
      s0.kind === "CXXMemberCallExpr" ||
      s0.kind === "CXXOperatorCallExpr"
    ) {
      // A call returning a reference (`std::move(x)`): the object it names, moved or copied.
      const cat = s0.valueCategory ?? "prvalue";
      if (cat !== "prvalue")
        return [`(${from} = ${expr(s0)})`, ...relocate(to, from, t, cat === "xvalue")];
      // C++: made where it goes (the call's return slot).
      if (unitCxx !== undefined) {
        pendingRet = to;
        const call = expr(s0);
        pendingRet = undefined;
        return [call];
      }
      return [`(${from} = ${expr(s0)})`, ...copyBytes(to, from, sizeOf(t)), `__ykFree(${from})`];
    }
    const sp = place(s0);
    if (sp.k !== "mem")
      throw new RaiseCError(
        `a record copied from one not in memory (${`${stripCasts(s0).kind} ${stripCasts(s0).referencedDecl?.name ?? stripCasts(s0).name ?? ""}`})`,
      );
    return [`(${from} = ${sp.addr})`, ...relocate(to, from, t, false)];
  };
  /** A C++ temporary's wrappers (cleanups, materialization, binding, casts) stripped. */
  const unwrapTemporary = (e: ClangNode): ClangNode => {
    let n = e;
    while (
      [
        "ExprWithCleanups",
        "MaterializeTemporaryExpr",
        "CXXBindTemporaryExpr",
        "ParenExpr",
        "CXXFunctionalCastExpr",
      ].includes(n.kind) ||
      ((n.kind === "ImplicitCastExpr" ||
        n.kind === "CStyleCastExpr" ||
        n.kind === "CXXStaticCastExpr") &&
        (n.castKind === "NoOp" ||
          n.castKind === "ConstructorConversion" ||
          n.castKind === "UserDefinedConversion"))
    ) {
      const k = (n.inner ?? [])[0];
      if (k === undefined) break;
      n = k;
    }
    return n;
  };
  /** The constructor call an object expression is (C++), if it is one. */
  const constructed = (e: ClangNode): ClangNode | undefined => {
    const n = unwrapTemporary(e);
    return n.kind === "CXXConstructExpr" || n.kind === "CXXTemporaryObjectExpr" ? n : undefined;
  };
  /** A constructor run on the object at `addr` (C++): an expression. */
  // A call of a class's own allocation function (its `operator new` or `operator delete`, a static
  // member) with the arguments given.
  const ownAllocation = (decl: ClangNode, args: readonly ClangNode[]): ClangNode =>
    ({
      kind: "CallExpr",
      type: { qualType: /^void \*/.test(decl.type?.qualType ?? "") ? "void *" : "void" },
      valueCategory: "prvalue",
      inner: [
        {
          kind: "ImplicitCastExpr",
          castKind: "FunctionToPointerDecay",
          type: { qualType: (decl.type?.qualType ?? "").replace("(", "(*)(") },
          valueCategory: "prvalue",
          inner: [
            { kind: "DeclRefExpr", type: decl.type, valueCategory: "lvalue", referencedDecl: decl },
          ],
        },
        ...args,
      ],
    }) as unknown as ClangNode;
  const construct = (addr: string, ce: ClangNode): string => {
    // A construction whose arguments' temporaries are destroyed after it (a base given a class by
    // value, V8's `MemoryChunkMetadata(.., std::move(reservation))`): made at the address, then
    // they are destroyed. Not made elsewhere and copied: a constructor may keep its object's
    // address (#1563).
    if (ce.kind === "ExprWithCleanups" && (ce.inner ?? [])[0] !== undefined) {
      cleanups.push([]);
      let code: string;
      let steps: string[];
      const depth = armDepth;
      armDepth = 0;
      try {
        code = construct(addr, (ce.inner ?? [])[0] as ClangNode);
      } finally {
        steps = cleanups.pop() as string[];
        armDepth = depth;
      }
      return steps.length === 0 ? code : `(${code}, ${steps.join(", ")}, undefined)`;
    }
    // An inheriting constructor's base (C++, `using Base::Base;`): the base's constructor of the
    // same type, given this constructor's parameters.
    if (ce.kind === "CXXInheritedCtorInitExpr") {
      const refs = params.map((p): ClangNode => {
        const pt = p.type?.desugaredQualType ?? p.type?.qualType ?? "";
        const isRef = isReferenceType(pt);
        const referred = pt.replace(/\s*&&?$/, "");
        const ref = {
          kind: "DeclRefExpr",
          type: { qualType: referred },
          valueCategory: "lvalue",
          referencedDecl: { id: p.id, kind: "ParmVarDecl", name: p.name, type: p.type },
        } as ClangNode;
        if (isRef || parseType(referred).k === "rec") return ref;
        return {
          kind: "ImplicitCastExpr",
          castKind: "LValueToRValue",
          type: { qualType: referred },
          valueCategory: "prvalue",
          inner: [ref],
        } as ClangNode;
      });
      return construct(addr, {
        kind: "CXXConstructExpr",
        type: ce.type,
        ctorType: { qualType: fn.type?.qualType ?? "" },
        inner: refs,
      } as ClangNode);
    }
    const t = typeOf(ce);
    if (t.k !== "rec") throw new RaiseCError(`a constructor of a ${t.k}`);
    // A value-initialization clang marks as zeroing (`std::atomic<T *> p = {};`, `T x{}` of a class
    // whose default constructor is not the user's): the object's bytes zeroed, then constructed.
    // (Its memory need not be zero: ICU's UMemory objects come from malloc, #1897.)
    if ((ce as { zeroing?: boolean }).zeroing === true) {
      const z = temp({ k: "f64" });
      const size = sizeOf(t);
      const zero: string[] = [];
      for (let o = 0; o + 8 <= size; o += 8) zero.push(`__ykStore64((${z} + ${o}), 0n)`);
      for (let o = size - (size % 8); o < size; o++) zero.push(`__ykStore8((${z} + ${o}), 0)`);
      const rest = construct(z, { ...ce, zeroing: false } as ClangNode);
      return `(${[`(${z} = ${addr})`, ...zero, rest].join(", ")})`;
    }
    const args = ce.inner ?? [];
    const ctorType = normType(
      (ce as { ctorType?: { qualType?: string } }).ctorType?.qualType ?? "",
    );
    const ctor = unitCxx?.constructorOf(t.name, ctorType);
    const sameClass = (): boolean => {
      const at = typeOf(args[0] as ClangNode);
      return at.k === "rec" && recordKey(at.name) === recordKey(t.name);
    };
    // A copy or move the unit does not show (defaulted, `unique_ptr(unique_ptr &&) = default`) of
    // a class that is not trivially copied: each base and member in turn, as the implicit one
    // (see relocate).
    if (
      ctor === undefined &&
      args.length === 1 &&
      unitCxx !== undefined &&
      !/\(lambda at /.test(t.name) &&
      !unitCxx.trivialCopy(t.name) &&
      sameClass()
    ) {
      const to = temp({ k: "f64" });
      const from = temp({ k: "f64" });
      const a0 = args[0] as ClangNode;
      const move = /&&\s*\)/.test(ctorType) || (a0.valueCategory ?? "prvalue") !== "lvalue";
      return `(${[`(${to} = ${addr})`, `(${from} = ${argOf(a0)})`, ...relocate(to, from, t, move), "undefined"].join(", ")})`;
    }
    // (A copy or move the class does not declare, a lambda's closure's, or a trivial one: its
    // bytes.)
    if (
      (ctor === undefined || unitCxx?.trivialCopy(t.name) === true) &&
      args.length === 1 &&
      (() => {
        const at = typeOf(args[0] as ClangNode);
        return at.k === "rec" && recordKey(at.name) === recordKey(t.name);
      })()
    ) {
      const to = temp({ k: "f64" });
      const from = temp({ k: "f64" });
      return `(${[`(${to} = ${addr})`, `(${from} = ${argOf(args[0] as ClangNode)})`, ...copyBytes(to, from, copiedSize(t)), "undefined"].join(", ")})`;
    }
    // libstdc++'s std::tuple default constructor (a constrained template the unit does not show
    // as one, unique_ptr's storage): it value-initializes each element. Of scalars, pointers and
    // empty classes (a deleter): zero bytes.
    if (ctor === undefined && args.length === 0) {
      const tuple = /^(?:class |struct )?std::tuple<(.*)>$/.exec(t.name);
      const elems = tuple === null ? [] : splitTemplateArgs(tuple[1] as string);
      const zeroable = (a: string): boolean => {
        try {
          const et = parseType(a);
          if (et.k === "rec") {
            const l = layoutOf(et);
            return l.fields.size === 0;
          }
          return et.k !== "arr" && et.k !== "fn" && et.k !== "void";
        } catch {
          return false;
        }
      };
      if (tuple !== null && elems.every(zeroable)) {
        const to = temp({ k: "f64" });
        const n = sizeOf(t);
        const stores = Array.from(
          { length: n },
          (_, i) => `__ykStore8(${i === 0 ? to : `(${to} + ${i})`}, 0)`,
        );
        return `((${to} = ${addr}), ${stores.join(", ")}, undefined)`;
      }
    }
    // (A default construction of a class the unit shows no constructor of, a C struct's, an
    // anonymous union's, `aligned_storage`'s: the implicit one, below.)
    if (ctor === undefined && args.length > 0)
      throw new RaiseCError(`the constructor ${t.name}(${ctorType})`);
    const to = temp({ k: "f64" });
    // (One the class declares that another unit defines: its symbol's, as a call.)
    const elsewhere =
      ctor !== undefined && !ctor.body && ctor.provided === true ? outside(ctor.id) : undefined;
    if (elsewhere !== undefined)
      return `${elsewhere}(${[addr, ...withDefaults(args, ctor?.id).map(argOf)].join(", ")})`;
    if (ctor === undefined || !ctor.body) {
      // The implicit (or defaulted) constructors: the default one constructs each base and
      // member (its default initializer, or its class's default constructor); a copy or move,
      // each in turn (see relocate).
      if (args.length === 0) {
        if (unitCxx === undefined || isUnion(t.name)) return "undefined";
        const l = layoutOf(t);
        const at = (o: number): string => (o === 0 ? to : `(${to} + ${o})`);
        const steps: string[] = [];
        const dflt = (name: string): ClangNode =>
          ({
            kind: "CXXConstructExpr",
            type: { qualType: name },
            ctorType: { qualType: "void ()" },
            inner: [],
          }) as ClangNode;
        for (const [b, o] of l.bases ?? []) steps.push(construct(at(o), dflt(b)));
        // (Its own vtable after its bases', as a compiler's implicit constructor sets it: a
        // class with virtual methods, `EmptyModifier`, is not left with its base's.)
        steps.push(...ownVtable(to, t.name));
        for (const [name, f] of l.fields) {
          if (f.bit !== undefined || isReferenceType(f.type)) continue;
          const given = unitCxx.memberInitOf(t.name, name);
          // (A scalar member left to its indeterminate value, max_align_t's long double: none.)
          let ft: CType;
          try {
            ft = parseType(f.type);
          } catch (err) {
            if (given === undefined) continue;
            throw err;
          }
          if (given !== undefined)
            steps.push(
              ...initialize(at(f.offset), ft, given)
                .filter((x) => x.replace(/;$/, "").trim() !== "")
                .map((x) => `(${x.replace(/;$/, "")})`),
            );
          else if (ft.k === "rec" && !isUnion(ft.name))
            steps.push(construct(at(f.offset), dflt(ft.name)));
        }
        return steps.length === 0
          ? "undefined"
          : `((${to} = ${addr}), ${steps.join(", ")}, undefined)`;
      }
      if (args.length === 1) {
        const from = temp({ k: "f64" });
        const a0 = args[0] as ClangNode;
        const move = /&&\s*\)/.test(ctorType) || (a0.valueCategory ?? "prvalue") !== "lvalue";
        return `(${[`(${to} = ${addr})`, `(${from} = ${argOf(a0)})`, ...relocate(to, from, t, move), "undefined"].join(", ")})`;
      }
      throw new RaiseCError(`the implicit constructor ${t.name}(${ctorType})`);
    }
    const key =
      resolve({
        name:
          t.name
            .replace(/^(struct|class|union) /, "")
            .split("::")
            .pop() ?? "",
        kind: "CXXConstructorDecl",
        type: ctorType,
        id: ctor.id,
      }) ?? outside(ctor.id);
    if (key === undefined)
      throw new RaiseCError(`the constructor ${t.name}(${ctorType}) is not in the unit`);
    return `${key}(${[addr, ...withDefaults(args, ctor.id).map(argOf)].join(", ")})`;
  };
  /**
   * The destruction of the object at `addr` (C++): its destructor's body, then its members' and
   * bases' destructions, in reverse; nothing for a trivially destructible one. Expressions.
   */
  /**
   * The freeing of a class's object at `addr` once destroyed (C++, a deleting destructor's): by
   * the class's own operator delete, or the nearest base's (ICU's `UMemory::operator delete`, as
   * its `operator new` made it), called with its size when it takes one; else freed.
   */
  const freeObject = (addr: string, t: CType): string => {
    const seen = new Set<string>();
    const find = (record: string, depth: number): ClangNode | undefined => {
      if (depth > 32 || seen.has(record)) return undefined;
      seen.add(record);
      const own = unitCxx?.operatorDeleteOf?.(record);
      if (own !== undefined) return own;
      for (const [b] of unitLayout(record)?.bases ?? []) {
        const hit = find(b, depth + 1);
        if (hit !== undefined) return hit;
      }
      return undefined;
    };
    const decl = t.k === "rec" ? find(t.name, 0) : undefined;
    if (decl === undefined) return `__ykFree(${addr})`;
    return expr(
      ownAllocation(decl, [
        { kind: "YkText", text: addr, type: { qualType: "void *" }, valueCategory: "prvalue" },
        ...(/^void \(void \*, (?:std::)?size_t/.test(decl.type?.qualType ?? "")
          ? [
              {
                kind: "IntegerLiteral",
                type: { qualType: "unsigned long" },
                valueCategory: "prvalue",
                value: String(sizeOf(t)),
              },
            ]
          : []),
      ] as ClangNode[]),
    );
  };
  const destroy = (addr: string, t: CType): string[] => {
    if (t.k !== "rec" || unitCxx === undefined) return [];
    const l = unitLayout(t.name);
    if (l === undefined) return [];
    const out: string[] = [];
    const dtor = unitCxx.destructorOf(t.name);
    if (dtor?.body) {
      const key =
        resolve({
          name: `~${className(t.name)}`,
          kind: "CXXDestructorDecl",
          type: "",
          id: dtor.id,
          // (V8's API, `v8::String::ExternalStringResource`'s, as node/src's classes derive it:
          // the runtime's leaf.)
        }) ?? outside(dtor.id);
      if (key === undefined) throw new RaiseCError(`the destructor of ${t.name}`);
      out.push(`${key}(${addr})`);
    } else if (dtor?.provided === true) {
      // (Defined in another unit: its symbol's; a defaulted one has none, and nothing to run.)
      const key = outside(dtor.id);
      if (key !== undefined) out.push(`${key}(${addr})`);
    }
    const at = (o: number): string => (o === 0 ? addr : `(${addr} + ${o})`);
    // (A union's members are not destroyed with it: its owner knows which one lives. A union
    // by its layout, whatever tag its name was spelled with: `struct icu_78::Locale::Payload`.)
    if (isUnion(t.name)) return out;
    for (const [name, f] of [...l.fields].reverse()) {
      // (Its type as the class declares it, desugared, before the dump's spelling: a class
      // template's member is spelled with the template's names, `pointer` in `_Vector_impl_data`,
      // which are not the unit's.)
      // (The same declaration: spelled as the dump spells it.)
      const declared = unitCxx.memberTypeOf?.(t.name, name);
      const same = declared !== undefined && normType(declared.qualType ?? "") === normType(f.type);
      const ft = isReferenceType(f.type) ? undefined : same ? ctype(declared) : parseType(f.type);
      if (ft?.k === "rec") out.push(...destroy(at(f.offset), ft));
    }
    for (const [b, o] of [...(l.bases ?? [])].reverse())
      out.push(...destroy(at(o), { k: "rec", name: b }));
    return out;
  };
  /**
   * An argument (C++): a value; bound to a reference, the address of the object it names, or of a
   * slot holding a temporary.
   */
  /**
   * An SSE2 or SSSE3 integer intrinsic over 16-byte vectors (see the call in expr): the vector's
   * lanes loaded and stored through memory, or undefined for another name.
   */
  /** A vector seen through its casts to other vector types (`(__v4si)(__m128i)v`): the same bytes. */
  const unvector = (x: ClangNode): ClangNode => {
    let n = x;
    while (
      (n.kind === "ParenExpr" ||
        ((n.kind === "CStyleCastExpr" || n.kind === "ImplicitCastExpr") &&
          (n.castKind === "BitCast" ||
            n.castKind === "NoOp" ||
            n.castKind === "LValueToRValue"))) &&
      typeOf(n).k === "rec" &&
      (n.inner ?? [])[0] !== undefined &&
      typeOf((n.inner ?? [])[0] as ClangNode).k === "rec"
    )
      n = (n.inner ?? [])[0] as ClangNode;
    return n;
  };
  const vectorIntrinsic = (
    name: string,
    xs: readonly ClangNode[],
    ret: Ret,
  ): string | undefined => {
    if (!/^(_mm_\w+|__builtin_ia32_pshufd)$/.test(name) || !(name in VECTOR_OPS)) return undefined;
    const op = VECTOR_OPS[name] as VectorOp;
    if (xs.length !== op.args.length) throw new RaiseCError(`${name} with ${xs.length} arguments`);
    const parts: string[] = [];
    // The operands, in order: a vector's address, or a scalar's value (a lane's, an immediate's).
    const vals = xs.map((x, i) => {
      const v = temp(op.args[i] === "v" || op.args[i] === "p" ? { k: "f64" } : typeOf(x));
      parts.push(`(${v} = ${op.args[i] === "v" ? argOf(unvector(x)) : expr(x)})`);
      return v;
    });
    if (op.result === "v") {
      const r = temp({ k: "f64" });
      const into = ret.applies ? ret.slot()[0] : undefined;
      // (The result after every operand is read: one of them may be where it goes.)
      const lanes = op.lanes(vals, r);
      const t = temp({ k: "f64" });
      return `(${parts.join(", ")}${parts.length > 0 ? ", " : ""}(${t} = __ykAlloc(16, 16)), ${lanes.map((l) => l.replaceAll("@R", t)).join(", ")}, (${r} = ${into ?? "__ykAlloc(16, 16)"}), __ykStore64(${r}, __ykLoad64(${t})), __ykStore64((${r} + 8), __ykLoad64((${t} + 8))), __ykFree(${t}), ${r})`;
    }
    return `(${parts.join(", ")}${parts.length > 0 ? ", " : ""}${op.lanes(vals, "")[0]})`;
  };
  /** The unit's variable-argument model (#2225), or a refusal where its target's is not raised. */
  const vaModel = (): VaModel => {
    if (unitVaModel === undefined)
      throw new RaiseCError("variable arguments on a target whose va_list is not raised");
    return unitVaModel;
  };
  const VA_PTR: CType = { k: "ptr", to: { k: "void" } };
  /** A `va_list` at an address: its fields read and written by offset. */
  const vaAt = (a: string): VaList => {
    const at = (o: number): string => (o === 0 ? a : `(${a} + ${o})`);
    return {
      prepare: "",
      addr: a,
      get: (o, ty) => loadAt(at(o), ty),
      set: (o, ty, v) => storeAt(at(o), ty, v),
    };
  };
  /**
   * A `va_list` as va_start, va_copy and va_arg are given it (#2225): on x86-64 the address of the
   * list's element (the array decayed, or a parameter's pointer); on riscv64 and Apple's arm64 the
   * list is a pointer, the cursor itself (an lvalue); on aarch64 and 32-bit arm a record (an
   * lvalue in memory). `prepare` evaluates the list once, before its fields are read or written.
   */
  const vaList = (x: ClangNode): VaList => {
    const model = vaModel();
    let n = x;
    while (n.kind === "ParenExpr" && n.inner?.[0] !== undefined) n = n.inner[0] as ClangNode;
    if (model === "sysv64") {
      const a = temp({ k: "f64" });
      return { ...vaAt(a), prepare: `(${a} = ${expr(x)}), ` };
    }
    const cat = (n as { valueCategory?: string }).valueCategory;
    const t = typeOf(n);
    const want = model === "slots8" ? "ptr" : "rec";
    if (cat !== "lvalue" || t.k !== want)
      throw new RaiseCError(`a va_list given as a ${cat ?? "value"} of ${t.k}`);
    if (t.k === "rec" && sizeOf(t) < sizeOf(VA_PTR))
      throw new RaiseCError("a va_list narrower than an address");
    const p = place(n);
    if (p.k === "mem") {
      const a = temp({ k: "f64" });
      return { ...vaAt(a), prepare: `(${a} = ${p.addr}), ` };
    }
    if (t.k === "rec") throw new RaiseCError("a va_list record not in memory");
    // (riscv: a cursor held in a variable, not in memory: its one field.)
    return {
      prepare: "",
      get: () => read(p),
      set: (_o, _ty, v) => write(p, v),
    };
  };
  /** The bytes of a `va_list` copied from `from` to `to` (va_start from `__va`, va_copy). */
  const vaCopy = (to: VaList, from: VaList): string => {
    const size = VA_LIST_BYTES[vaModel()];
    if (size <= 8 || to.addr === undefined || from.addr === undefined)
      return to.set(0, VA_PTR, from.get(0, VA_PTR));
    const words: string[] = [];
    for (let o = 0; o < size; o += 8)
      words.push(
        `__ykStore64(${o === 0 ? to.addr : `(${to.addr} + ${o})`}, __ykLoad64(${o === 0 ? from.addr : `(${from.addr} + ${o})`}))`,
      );
    return `(${words.join(", ")})`;
  };
  const argOf = (x: ClangNode): string => {
    const cat = (x as { valueCategory?: string }).valueCategory;
    // A record by value: a copy in a slot of this frame, its address. The caller's temporary (the
    // Itanium ABI's): destroyed by the caller at the end of the full expression, when clang marks
    // it as one with a destructor to run (#1564).
    if (cat !== "lvalue" && cat !== "xvalue" && typeOf(x).k === "rec") {
      const t = typeOf(x);
      const slot = `__arg${temps++}`;
      top.push(`const ${slot} = __ykAlloc(${Math.max(8, sizeOf(t))}, ${Math.max(8, alignOf(t))});`);
      frame.push(slot);
      const copied = copyFrom(slot, t, x);
      return `(${[...copied, ...temporary(slot, t, x), slot].join(", ")})`;
    }
    if (cat !== "lvalue" && cat !== "xvalue") return expr(x);
    let n = x;
    while (
      ((n.kind === "ImplicitCastExpr" && n.castKind === "NoOp") || n.kind === "ParenExpr") &&
      n.inner?.[0] !== undefined
    )
      n = n.inner[0] as ClangNode;
    if (n.kind === "MaterializeTemporaryExpr") {
      const t = typeOf(n);
      const slot = `__tmp${temps++}`;
      top.push(`const ${slot} = __ykAlloc(${Math.max(8, sizeOf(t))}, ${Math.max(8, alignOf(t))});`);
      frame.push(slot);
      const inner = (n.inner ?? [])[0] as ClangNode;
      if (t.k === "rec") {
        const copied = copyFrom(slot, t, inner);
        const mark =
          (n as { extendingDecl?: unknown }).extendingDecl === undefined
            ? temporary(slot, t, inner)
            : extend(slot, t, inner);
        return `(${[...copied, ...mark, slot].join(", ")})`;
      }
      return `(${storeAt(slot, t, expr(inner))}, ${slot})`;
    }
    // A reference to a function (`std::hex` bound to a stream's `<<` through a reference): its
    // address, as the function's decay to a pointer gives it.
    const fnDecl = n.kind === "DeclRefExpr" ? n.referencedDecl?.kind : undefined;
    if (fnDecl === "FunctionDecl" || fnDecl === "CXXMethodDecl") return expr(n);
    // A reference to an assignment (C++: its left side, `return __a = __a & __b;` in libstdc++'s
    // `operator&=`): the assignment, then the left side's address. (Its left side read twice: only
    // one whose reading has no effect.)
    if (
      (n.kind === "BinaryOperator" || n.kind === "CompoundAssignOperator") &&
      /^(?:=|\*=|\/=|%=|\+=|-=|<<=|>>=|&=|\^=|\|=)$/.test(
        (n as { opcode?: string }).opcode ?? "",
      ) &&
      threeWayPure(n.inner?.[0] as ClangNode)
    ) {
      const lhs = place(n.inner?.[0] as ClangNode);
      if (lhs.k === "mem") return `(${expr(n)}, ${lhs.addr})`;
    }
    const p = place(n);
    if (p.k !== "mem")
      throw new RaiseCError(
        `a reference to an object not in memory (${n.kind} ${stripCasts(n).referencedDecl?.name ?? ""} ${stripCasts(n).referencedDecl?.kind ?? ""})`,
      );
    return p.addr;
  };
  /** Arguments with a callee's default ones in place of clang's CXXDefaultArgExpr (C++). */
  const withDefaults = (args: readonly ClangNode[], fnId: string | undefined): ClangNode[] =>
    args.map((a, i) => {
      if (a.kind !== "CXXDefaultArgExpr") return a;
      const d = fnId === undefined ? undefined : unitCxx?.defaultArgOf(fnId, i);
      if (d === undefined) throw new RaiseCError("a default argument not found");
      // (Its `__builtin_LINE()` is the caller's line, not the one it is written on.)
      if (JSON.stringify(d).includes('"SourceLocExpr"'))
        throw new RaiseCError("a default argument's SourceLocExpr (the caller's location)");
      return d;
    });
  /** A member function called on the object at `self` (C++). */
  /**
   * C++: a function this unit declares and another defines, by its symbol (an external, as a
   * linker resolves it). Undefined when it has none (C).
   */
  const outside = (id: string | undefined): string | undefined => {
    if (unitCxx === undefined || id === undefined) return undefined;
    const m = unitCxx.mangledOf(id);
    // (A C function's, extern "C" or a builtin's, is by its name: the C library's, below.)
    if (m === undefined || !m.startsWith("_Z")) return undefined;
    externals.add(m);
    return m;
  };
  const methodCall = (
    self: string,
    member: ClangNode,
    args: readonly ClangNode[],
    ret: Ret = noRet,
  ): string => {
    const id =
      (member as { referencedMemberDecl?: string }).referencedMemberDecl ??
      member.referencedDecl?.id;
    const name = member.name ?? member.referencedDecl?.name ?? "";
    // An explicit destructor call (`m_val.~T()`): the object's destruction (nothing, trivially).
    if (name.startsWith("~") && member.kind === "MemberExpr") {
      const base = (member.inner ?? [])[0] as ClangNode;
      const bt = typeOf(base);
      const t = (member as { isArrow?: boolean }).isArrow === true && bt.k === "ptr" ? bt.to : bt;
      const o = temp({ k: "f64" });
      const steps = destroy(o, t);
      return steps.length === 0
        ? `(${self}, undefined)`
        : `((${o} = ${self}), ${steps.join(", ")}, undefined)`;
    }
    // A trivial assignment (C++: a union's, std::optional<int>'s): the object's bytes, as code
    // generation copies them (the body clang writes for it copies nothing).
    if (name === "operator=" && args.length === 1 && id !== undefined) {
      const cls = unitCxx?.classOf(id);
      const at = typeOf(args[0] as ClangNode);
      // (A copy or move: the argument of the class; `optional = 2` converts, it is not one.)
      if (
        cls !== undefined &&
        at.k === "rec" &&
        recordKey(at.name) === recordKey(cls) &&
        unitCxx?.trivialAssign(cls) === true
      ) {
        const t: CType = { k: "rec", name: cls };
        const o = temp({ k: "f64" });
        const f = temp({ k: "f64" });
        const steps = copyBytes(o, f, assignedSize(t));
        return `((${o} = ${self}), (${f} = ${argOf(args[0] as ClangNode)}), ${steps.length > 0 ? `${steps.join(", ")}, ` : ""}${o})`;
      }
    }
    // A virtual call (not one a qualifier names): the function in the object's vtable.
    const qualified = (member.inner ?? []).some((k) => k.kind === "NestedNameSpecifier");
    // (Of a final method or class, as clang emits it: a direct call, its vtable unneeded.)
    if (
      id !== undefined &&
      !qualified &&
      unitCxx?.isVirtual(id) === true &&
      unitCxx.isFinal(id) !== true &&
      !unitCxx.calledDirectly(symbolOf(fn), id)
    ) {
      // (The object's class, whose vtable has the slot of a method an abstract base declares.)
      const baseOf = (member.inner ?? [])[0] as ClangNode | undefined;
      // (Before its conversion to the base that declares the method.)
      const bt = baseOf === undefined ? undefined : typeOf(stripCasts(baseOf));
      const objCls =
        bt?.k === "ptr" && bt.to.k === "rec" ? bt.to.name : bt?.k === "rec" ? bt.name : undefined;
      const slot = unitCxx.slotOf(id, objCls);
      if (slot === undefined) throw new RaiseCError(`the vtable slot of ${name}`);
      const o = temp({ k: "f64" });
      const vt = `__ykBigToF64(/*ykPtr*/__ykI64(__ykLoad64(${o})))`;
      const fnAt = `__ykBigToF64(/*ykPtr*/__ykI64(__ykLoad64(${vt} + ${8 * slot})))`;
      return `((${o} = ${self}), __ykFnAt(${fnAt})(${[...ret.slot(), o, ...args.map(argOf)].join(", ")}))`;
    }
    const key = resolve({ name, kind: "CXXMethodDecl", type: "", id }) ?? outside(id);
    if (key === undefined) throw new RaiseCError(`the method ${name} is not in the unit`);
    return `${key}(${[...ret.slot(), self, ...withDefaults(args, id).map(argOf)].join(", ")})`;
  };
  /** Stores that initialize an object in memory at `addr` from an initializer (zero-filled). */
  // (An initialization's steps without the empty ones, an empty aggregate's `{}`'s `();`: each a
  // statement, wrapped as an expression where one is wanted, `()` not one.)
  const initialize = (addr: string, t: CType, init: ClangNode | undefined): string[] =>
    initializeOf(addr, t, init).filter((x) => !/^\(\s*\)\s*;?$/.test(x.trim()));
  const initializeOf = (addr: string, t: CType, given: ClangNode | undefined): string[] => {
    // A member an initializer leaves out (clang's ImplicitValueInitExpr) is zero.
    const init = given?.kind === "ImplicitValueInitExpr" ? undefined : given;
    if (t.k === "arr") {
      const n = t.size ?? 0;
      const size = sizeOf(t.of);
      const at = (i: number): string => (i === 0 ? addr : `(${addr} + ${i * size})`);
      let s = init === undefined ? undefined : stripParens(init);
      // (Its temporaries destroyed after it, `ExprWithCleanups`: V8's USE(), an array
      // `::v8::base::Use unused_tmp_array_for_use_macro[]{..}`.)
      while (s?.kind === "ExprWithCleanups") s = stripParens((s.inner ?? [])[0] as ClangNode);
      if (s?.kind === "StringLiteral") {
        const bytes = cStringUnits(s.value ?? '""').values;
        return Array.from(
          { length: n },
          (_, i) => `${storeAt(at(i), t.of, String(bytes[i] ?? 0))};`,
        );
      }
      // An array of class objects, each made by the constructor (C++: `UnicodeString parts[5];`):
      // each in turn.
      if (s?.kind === "CXXConstructExpr" && t.of.k === "rec") {
        const elem = { ...s, type: { qualType: (t.of as { name: string }).name } } as ClangNode;
        return Array.from({ length: n }, (_, i) => `${construct(at(i), elem)};`);
      }
      // (Of arrays of them, `UnicodeString table[LEN][2]`: each row so.)
      if (s?.kind === "CXXConstructExpr" && t.of.k === "arr") {
        const row = t.of;
        return Array.from({ length: n }, (_, i) => initialize(at(i), row, s)).flat();
      }
      // An array member copied (an implicit copy constructor's, `ArrayInitLoopExpr`): each element
      // from the source's, its bytes, or as its class copies.
      if (s?.kind === "ArrayInitLoopExpr") {
        const opaque = (s.inner ?? [])[0] as ClangNode;
        const src = place(((opaque.inner ?? [])[0] ?? opaque) as ClangNode);
        if (src.k !== "mem") throw new RaiseCError("an array copied from one not in memory");
        const from = temp({ k: "f64" });
        const head = `${from} = ${src.addr}`;
        if (t.of.k !== "rec" || unitCxx?.trivialCopy(t.of.name) !== false)
          return [`${head};`, ...copyBytes(addr, from, n * size).map((x) => `${x};`)];
        const of = t.of;
        return [
          `${head};`,
          ...Array.from({ length: n }, (_, i) =>
            relocate(at(i), i === 0 ? from : `(${from} + ${i * size})`, of, false).map(
              (x) => `${x};`,
            ),
          ).flat(),
        ];
      }
      if (s !== undefined && s.kind !== "InitListExpr")
        throw new RaiseCError(`an array initialized by ${s.kind}`);
      // Elements past the list (clang's array filler) are zero.
      const items = s === undefined ? [] : initItems(s);
      const out: string[] = [];
      for (let i = 0; i < n; i++) out.push(...initialize(at(i), t.of, items[i]));
      return out;
    }
    if (t.k === "rec") {
      const l = layoutOf(t);
      const s = init === undefined ? undefined : stripParens(init);
      // A record initialized from another (a copy, or a call returning one): its bytes.
      if (s !== undefined && s.kind !== "InitListExpr")
        return [`(${copyFrom(addr, t, s).join(", ")});`];
      const items: (ClangNode | undefined)[] = s === undefined ? [] : [...initItems(s)];
      const out: string[] = [];
      // A union's initializer is the member clang names (else its first).
      const member = unionMember(s);
      if (isUnion(t.name) && member !== undefined && l.fields.has(member)) {
        const f = l.fields.get(member) as { offset: number; type: string };
        return initialize(
          f.offset === 0 ? addr : `(${addr} + ${f.offset})`,
          parseType(f.type),
          items[0],
        );
      }
      let i = 0;
      for (const [name, f] of l.fields) {
        const ft = parseType(f.type);
        // (A reference member, C++: the address of the object it binds to.)
        const item0 = items[i];
        if (isReferenceType(f.type) && item0 !== undefined && item0.kind !== "CXXDefaultInitExpr") {
          out.push(
            `${storeAt(f.offset === 0 ? addr : `(${addr} + ${f.offset})`, { k: "ptr", to: { k: "void" } }, argOf(item0))};`,
          );
          i++;
          continue;
        }
        // (A member the list leaves to its default initializer, C++: that initializer.)
        if (items[i]?.kind === "CXXDefaultInitExpr") {
          const d = unitCxx?.memberInitOf(t.name, name);
          if (d === undefined) throw new RaiseCError(`the default initializer of ${name}`);
          if (JSON.stringify(d).includes('"SourceLocExpr"'))
            throw new RaiseCError(
              "a default member initializer's SourceLocExpr (where it is used)",
            );
          items[i] = d;
        }
        if (f.bit !== undefined) {
          const item = items[i];
          const v =
            item === undefined || item.kind === "ImplicitValueInitExpr" ? zeroOf(ft) : expr(item);
          out.push(`${write(bitsPlace(addr, f.bit, ft), v)};`);
        } else
          out.push(...initialize(f.offset === 0 ? addr : `(${addr} + ${f.offset})`, ft, items[i]));
        i++;
        if (isUnion(t.name)) break; // a union's initializer is its first member's
      }
      return out;
    }
    return [`${storeAt(addr, t, init === undefined ? zeroOf(t) : expr(init))};`];
  };

  const lines: string[] = [];
  const continueLabels = new Set<string>();
  // Each label's name, by its declaration id (for messages).
  const labelNames = new Map<string, string>();
  {
    const walk = (n: ClangNode): void => {
      if (n.kind === "LabelStmt")
        labelNames.set((n as { declId?: string }).declId ?? "", n.name ?? "");
      for (const k of n.inner ?? []) walk(k);
    };
    walk(fn);
  }
  const forwardLabels = new Map<string, string>(); // label decl id -> its block's JavaScript label
  const enterLabels = new Map<string, string>(); // label decl id -> the flag a goto into it sets
  // A label that starts a later if's then branch (`if (c) { L: .. }`), reached by forward gotos:
  // label decl id -> the flag the goto sets; the if is then taken as if its condition held.
  const enterIf = new Map<string, string>();
  // A label inside a loop or switch of a later statement, reached by forward gotos from before
  // it (ICU's ISO-2022 decoders' `goto escape` into a case of the loop's switch): label decl id
  // -> the flag the goto sets. On the way to the label, statements before it are skipped, the
  // conditions of the ifs and loops around it hold, a switch around it dispatches to it; the
  // label clears the flag.
  const deepFlags = new Map<string, string>();
  /** The entry flags of the labels inside `n`. */
  const entryFlagsOf = (n: ClangNode): string[] => {
    if (deepFlags.size === 0) return [];
    const out: string[] = [];
    const walk = (x: ClangNode): void => {
      if (x.kind === "LabelStmt") {
        const f = deepFlags.get((x as { declId?: string }).declId ?? "");
        if (f !== undefined) out.push(f);
      }
      for (const k of x.inner ?? []) walk(k);
    };
    walk(n);
    return out;
  };
  /** A condition that also holds while one of `flags` is set: on the way into its statement. */
  const entering = (flags: readonly string[], c: string): string =>
    flags.length === 0 ? c : `(${flags.join(" || ")} || (${c}))`;
  /** The label's entry flag cleared, as it is reached. */
  const reached = (label: ClangNode): void => {
    const f = deepFlags.get((label as { declId?: string }).declId ?? "");
    if (f !== undefined) push(`${f} = false;`);
  };
  /** The label that starts an if's then branch. */
  const ifEntry = (c: ClangNode): ClangNode | undefined => {
    if (c.kind !== "IfStmt") return undefined;
    const then = (c.inner ?? [])[1];
    const first = then?.kind === "CompoundStmt" ? (then.inner ?? [])[0] : then;
    return first?.kind === "LabelStmt" ? first : undefined;
  };
  // A union of 64-bit members (`union { double f; uint64_t i; }`) not in memory: one 64-bit word,
  // its members views of it through the float64-bits leaf. By the variable's id: its members.
  const puns = new Map<string, Map<string, CType>>();
  /** Whether a variable is used as a whole record (`ut = ux`): it is then memory, not a word. */
  const wholeRecord = (id: string): boolean => {
    const walk = (n: ClangNode): boolean => {
      const ref = stripCasts(n);
      if (ref.kind === "DeclRefExpr" && ref.referencedDecl?.id === id && n.kind !== "MemberExpr")
        return true;
      if (n.kind === "MemberExpr") return false;
      return (n.inner ?? []).some(walk);
    };
    return walk(b0);
  };
  let lastUnion: Map<string, CType> | undefined;
  const punOf = (e: ClangNode): { word: string; field: CType } | undefined => {
    if (e.kind !== "MemberExpr") return undefined;
    const base = stripCasts((e.inner as ClangNode[])[0] as ClangNode);
    const d = base.referencedDecl;
    const fields = d === undefined ? undefined : puns.get(d.id ?? "");
    if (fields === undefined || d === undefined) return undefined;
    const field = fields.get(memberName(e));
    if (field === undefined) throw new RaiseCError(`the union member ${e.name}`);
    return { word: declName(d), field };
  };
  const push = (s: string): void => {
    lines.push(s);
  };
  // C++: the objects each open block must destroy when left (in construction order), and the
  // loops and switches between them ("loop": a break or continue leaves the blocks inside one).
  const scopes: (string[] | "loop")[] = [];
  /** The destructions leaving the blocks back to (not past) the innermost loop, or all of them. */
  const leaving = (toLoop: boolean): string[] => {
    const out: string[] = [];
    for (let i = scopes.length - 1; i >= 0; i--) {
      const sc = scopes[i] as string[] | "loop";
      if (sc === "loop") {
        if (toLoop) break;
        continue;
      }
      out.push(...[...sc].reverse());
    }
    return out;
  };
  // C++ exceptions (`unwinding`): the handlers open around the code raised, innermost last, each
  // its caught value's name (what `throw;` throws again); the objects a block made that an
  // exception leaving it destroys, by the block's scope (their indexes in it, and the variable
  // counting those made); and the destructions a handler's block starts with.
  const handling: string[] = [];
  const unwound = new Map<string[], { made: string; at: number[] }>();
  let opening: string[] = [];
  /**
   * What a handler's block does first, inside its scope (C++: a class caught by value, its copy
   * made there and registered for destruction however the block is left).
   */
  let handlerEntry: (() => void) | undefined;
  let caughtNames = 0;
  /** A destruction the innermost block runs when left (C++: an object it made, or a temporary). */
  const atScopeEnd = (dtor: string): void => {
    const scope = scopes[scopes.length - 1];
    if (scope === undefined || scope === "loop") return;
    scope.push(dtor);
    // (A C++ exception leaving the block destroys it from here: see compound.)
    if (unwinding) {
      let made = unwound.get(scope);
      if (made === undefined) {
        made = { made: `__ykMade${caughtNames++}`, at: [] };
        unwound.set(scope, made);
      }
      made.at.push(scope.length - 1);
      push(`${made.made} = ${scope.length};`);
    }
  };
  /** A pointer type's pointee's qualifiers, by its spelling: 1 const, 2 volatile. */
  const pointeeQualifiers = (spelling: string): number => {
    const of = spelling.replace(/\s*&&?\s*$/, "").replace(/\*[\s\w]*$/, "");
    return (/\bconst\b/.test(of) ? 1 : 0) + (/\bvolatile\b/.test(of) ? 2 : 0);
  };
  /**
   * A throw (C++, `unwinding`), as statements: its object made where it is allocated, then 40
   * bytes describing it, which a handler finds the object's class in with __ykDynCast as in an
   * object's vtable: at 0 the offset to the top (0), at 8 the thrown type's type_info, at 16 the
   * address 16 itself (what is thrown: its "vtable pointer"), at 24 the object, at 32 its class's
   * deleting destructor's slot plus one (0: none). Then, for a pointer to a
   * class, its class as an object's vtable again, for a handler of a pointer to a base to find
   * the base in: at 40 the pointee's qualifiers (1 const, 2 volatile), at 48 the offset to the
   * top (0), at 56 the pointee class's type_info (0: not a pointer to a class), at 64 the address
   * 64 itself. At 72, a class's with a destructor to run that is not virtual: a function (its
   * address) that destroys and frees the object (0: none).
   */
  const throwLines = (e: ClangNode): string[] => {
    const operand = (e.inner ?? [])[0];
    if (operand === undefined) {
      const caught = handling[handling.length - 1];
      if (caught === undefined)
        throw new RaiseCError("a rethrow outside the handler that caught the exception");
      return [`throw ${caught};`];
    }
    if (unitCxx === undefined) throw new RaiseCError("a throw outside C++");
    const t = typeOf(operand);
    let ti: string | undefined;
    let slot = 0;
    let drop = "0";
    if (t.k === "rec") {
      ti = unitCxx.typeinfoOf(t.name);
      const deleting = unitCxx.deletingSlotOf(t.name);
      if (deleting !== undefined) slot = deleting + 1;
      else if (destroy("__ykThrown", t).length > 0) {
        if (unitCxx.dropOf === undefined)
          throw new RaiseCError(
            `a thrown ${t.name}, whose destructor is neither trivial nor virtual`,
          );
        drop = `__ykFnAddr(${unitCxx.dropOf(t.name, destroy)})`;
      }
    } else ti = unitCxx.typeinfoOfType(operand.type?.qualType ?? "");
    if (ti === undefined) throw new RaiseCError(`a thrown ${operand.type?.qualType ?? t.k}`);
    const pointee =
      t.k === "ptr" && t.to.k === "rec"
        ? `__ykStatic(${JSON.stringify(unitCxx.typeinfoOf(t.to.name))})`
        : "0";
    const h = temp({ k: "f64" });
    const p = temp({ k: "f64" });
    const word = (o: number, v: string): string => `__ykStore64(${h} + ${o}, __ykNumToBig(${v}));`;
    return [
      `${p} = __ykAlloc(${Math.max(1, sizeOf(t))}, ${Math.max(8, alignOf(t))});`,
      ...initialize(p, t, operand),
      `${h} = __ykAlloc(80, 8);`,
      word(0, "0"),
      word(8, `__ykStatic(${JSON.stringify(ti)})`),
      word(16, `${h} + 16`),
      word(24, p),
      word(32, String(slot)),
      word(40, String(pointeeQualifiers(operand.type?.qualType ?? ""))),
      word(48, "0"),
      word(56, pointee),
      word(64, `${h} + 64`),
      word(72, drop),
      `throw ${h} + 16;`,
    ];
  };
  /**
   * A try (C++, `unwinding`): its block, and its handlers tried in order on a C++ exception (a
   * number: anything else, a trap, passes). A class is caught by reference, found among the thrown
   * type's bases; another type by its type_info, the same one. The exception's object is destroyed
   * when its handler's block is left, but not by `throw;`, which throws it on.
   */
  const tryLines = (block: ClangNode, handlers: readonly ClangNode[]): void => {
    const cxx = unitCxx;
    if (cxx === undefined) throw new RaiseCError("a try outside C++");
    const caught = `__ykCaught${caughtNames++}`;
    const obj = temp({ k: "f64" });
    const k = temp({ k: "f64" });
    const word = (a: string): string => `__ykBigToF64(__ykI64(__ykLoad64(${a})))`;
    const gone = `((${k} = ${word(`${caught} + 16`)}) > 0 ? ${markedFnAt(word(`${word(obj)} + 8 * (${k} - 1)`), DESTRUCTOR_SIGNATURE)}(${obj}) : (${k} = ${word(`${caught} + 56`)}) !== 0 ? ${markedFnAt(k, DROP_SIGNATURE)}(${obj}) : __ykFree(${obj})), __ykFree(${caught} - 16)`;
    push("try");
    stmt(block);
    push(`catch (${caught}) {`);
    push(`if (typeof ${caught} !== "number") throw ${caught};`);
    push(`${obj} = ${word(`${caught} + 8`)};`);
    handlers.forEach((h, i) => {
      const v = (h.inner ?? []).find((c) => c.kind === "VarDecl");
      // (`catch (...)` has no declaration: an empty node in its place.)
      const body = (h.inner ?? []).find((c) => c.kind === "CompoundStmt");
      if (body === undefined) throw new RaiseCError("a handler with no block");
      let test = "true";
      let bind: string | undefined;
      if (v !== undefined) {
        const spelled = v.type?.desugaredQualType ?? v.type?.qualType ?? "";
        const ref = isReferenceType(spelled);
        const ct = parseType(spelled.replace(/\s*&&?\s*$/, ""));
        const name = v.name !== undefined && v.name !== "" ? declName(v) : undefined;
        // (A local of the handler's block, as a declaration's.)
        vars.set(v.id ?? "", ctype(v.type));
        if (ct.k === "rec") {
          const m = temp({ k: "f64" });
          test = `(${m} = __ykDynCast(${caught}, __ykStatic(${JSON.stringify(cxx.typeinfoOf(ct.name))}))) !== 0`;
          const found = `${obj} + (${m} - ${caught})`;
          if (name !== undefined && ref) bind = `let ${name} = ${found};`;
          else if (name !== undefined) {
            // By value: the handler's own object, copied from the caught one's subobject of its
            // class (its copy constructor, or its bytes) and destroyed when the handler's block
            // is left, by an exception too, before the exception's object is.
            // (An object in memory, as a declared local of its class is.)
            mems.set(v.id ?? "", { k: "mem", addr: name, t: ct });
            // (Declared outside the block: what an exception leaving it runs is outside its body.)
            bind = `let ${name} = 0;`;
            handlerEntry = () => {
              push(`${name} = __ykAlloc(${Math.max(1, sizeOf(ct))}, ${Math.max(8, alignOf(ct))});`);
              push(`${relocate(name, `(${found})`, ct, false).join(", ")};`);
              atScopeEnd(`(${[...destroy(name, ct), `__ykFree(${name})`].join(", ")})`);
            };
          }
        } else {
          if (ct.k === "ptr" && ct.to.k === "rec" && !ref) {
            // A pointer to a class: the thrown pointer's class, or one derived from it, found
            // among its bases as a reference's is, and the pointer adjusted to it (null stays
            // null); its qualifiers the handler's or fewer. (A reference to a pointer catches only
            // its own type, below.)
            const m = temp({ k: "f64" });
            const allowed = pointeeQualifiers(spelled);
            test = `${word(`${caught} + 40`)} !== 0 && (${word(`${caught} + 24`)} & ${3 - allowed}) === 0 && (${m} = __ykDynCast(${caught} + 48, __ykStatic(${JSON.stringify(cxx.typeinfoOf(ct.to.name))}))) !== 0`;
            if (name !== undefined) {
              if (inMemory.has(v.id ?? ""))
                throw new RaiseCError("a handler's variable whose address is taken");
              const q = loadAt(obj, ct);
              bind = `let ${name} = ${q} === 0 ? 0 : ${q} + (${m} - (${caught} + 48));`;
            }
          } else {
            const ti = cxx.typeinfoOfType(spelled);
            if (ti === undefined) throw new RaiseCError(`a handler catching ${spelled}`);
            test = `${word(`${caught} - 8`)} === __ykStatic(${JSON.stringify(ti)})`;
            if (name !== undefined) {
              if (!ref && inMemory.has(v.id ?? ""))
                throw new RaiseCError("a handler's variable whose address is taken");
              bind = `let ${name} = ${ref ? obj : loadAt(obj, ct)};`;
            }
          }
        }
      }
      push(`${i > 0 ? "else " : ""}if (${test}) {`);
      if (bind !== undefined) push(bind);
      handling.push(caught);
      opening = [gone];
      try {
        stmt(body);
      } finally {
        opening = [];
        handlerEntry = undefined;
        handling.pop();
      }
      push("}");
    });
    push(`else throw ${caught};`);
    push("}");
  };
  // Return: the value first, then the objects destroyed, then the frame freed.
  const returnLine = (value: string | undefined): void => {
    const dtors = leaving(false).map((d) => `${d};`);
    if (dtors.length > 0) {
      if (value === undefined)
        push(
          `{ ${dtors.join(" ")} ${[...frame]
            .reverse()
            .map((a) => `__ykFree(${a});`)
            .join(" ")} return; }`,
        );
      else {
        const r = temp(result);
        push(
          `{ ${r} = ${value}; ${dtors.join(" ")} ${[...frame]
            .reverse()
            .map((a) => `__ykFree(${a});`)
            .join(" ")} return ${r}; }`,
        );
      }
      return;
    }
    if (frame.length === 0) {
      push(value !== undefined ? `return ${value};` : "return;");
      return;
    }
    const frees = [...frame].reverse().map((a) => `__ykFree(${a});`);
    if (value === undefined) {
      push(`{ ${frees.join(" ")} return; }`);
      return;
    }
    const r = temp(result);
    push(`{ ${r} = ${value}; ${frees.join(" ")} return ${r}; }`);
  };

  function cond(e: ClangNode): string {
    const t = typeOf(e);
    if (t.k === "ptr" && t.to.k === "fn") return `(${expr(e)} !== 0)`;
    return t.k === "bool" ? expr(e) : wide(t) ? `(${expr(e)} !== 0n)` : `(${expr(e)} !== 0)`;
  }

  let switchType: CType | undefined;
  // A dispatched switch body's declaration (see guarded): its variables declared at the top.
  let hoisting = false;
  const hoisted = new Set<string>();
  /**
   * The switch being dispatched (see SwitchStmt): its target variable, its jump variable, its
   * targets' numbers, and how many loops or switches of its body the statement is inside.
   */
  interface Dispatch {
    sw: string;
    j: string;
    targets: Map<ClangNode, number>;
    depth: number;
    continues: boolean;
    /** The jumps out of the body (gotos), each made after it when the jump code is 3 + its index. */
    exits: { key: string; emit: () => void }[];
    /** The dispatched switch whose body this one is in. */
    parent: Dispatch | undefined;
    /** A block's region (a break leaves the loop around it), not a switch's (a break ends it). */
    block: boolean;
    /**
     * The block around the loop or switch of the body the statement is in, when a goto in it
     * names one of the body's labels: the goto breaks out of it.
     */
    exitLabel?: string | undefined;
  }
  let dispatch: Dispatch | undefined;
  /**
   * `__builtin_trap()` on Linux x86-64 (V8's CheckOnFailure): the `ud2` it compiles to, as the
   * kernel delivers it, a forced SIGILL: when SIGILL is ignored or blocked, its action reset to the
   * default and it unblocked; then sent to the thread. Its statement repeats it (a handler that
   * returns runs the `ud2` again). By `__yk_syscall`: rt_sigaction 13, rt_sigprocmask 14, gettid
   * 186, tkill 200.
   */
  const forcedSigill = (): string => {
    const act = temp({ k: "f64" });
    const mask = temp({ k: "f64" });
    const old = temp({ k: "f64" });
    const sys = (n: number, ...a: string[]): string =>
      `__yk_syscall(${[`${n}n`, ...a, ...Array(6 - a.length).fill("0n")].join(", ")})`;
    const big = (x: string): string => `__ykNumToBig(${x})`;
    return [
      `(${act} = __ykAlloc(32, 8))`,
      `(${mask} = __ykAlloc(8, 8))`,
      `(${old} = __ykAlloc(8, 8))`,
      sys(13, "4n", "0n", big(act), "8n"),
      `__ykStore64(${mask}, 8n)`,
      sys(14, "1n", big(mask), big(old), "8n"),
      `((__ykLoad64(${act}) === 1n || (__ykLoad64(${old}) & 8n) !== 0n) ? (__ykStore64(${act}, 0n), __ykStore64((${act} + 8), 0n), __ykStore64((${act} + 16), 0n), __ykStore64((${act} + 24), 0n), ${sys(13, "4n", big(act), "0n", "8n")}) : 0n)`,
      `__ykFree(${act})`,
      `__ykFree(${mask})`,
      `__ykFree(${old})`,
      sys(200, sys(186), "4n"),
    ].join(", ");
  };
  const stmt = (s: ClangNode): void => {
    if (["ForStmt", "WhileStmt", "DoStmt", "SwitchStmt"].includes(s.kind)) {
      scopes.push("loop");
      try {
        stmtInLoop(s);
      } finally {
        scopes.pop();
      }
      return;
    }
    stmtInLoop(s);
  };
  const stmtInLoop = (s: ClangNode): void => {
    if (
      dispatch !== undefined &&
      ["ForStmt", "WhileStmt", "DoStmt", "SwitchStmt"].includes(s.kind)
    ) {
      const d = dispatch;
      // A goto from inside it to a label of the body: the loop in a block the goto leaves.
      const label = d.depth === 0 && gotoToTarget(d, s) ? `__dl${temps++}` : undefined;
      const open = lines.length;
      if (label !== undefined) {
        push(`${label}: do {`);
        d.exitLabel = label;
      }
      d.depth++;
      try {
        stmtOf(s);
      } finally {
        d.depth--;
        if (label !== undefined) {
          d.exitLabel = undefined;
          // (No goto in it breaks out, when the loop or switch dispatches them itself: a block.)
          const used = lines.slice(open + 1).some((l) => l.includes(`break ${label};`));
          if (used) push("} while (false);");
          else {
            lines[open] = "{";
            push("}");
          }
        }
      }
      return;
    }
    if (dispatch !== undefined && dispatch.depth === 0 && s.kind === "ReturnStmt") {
      // A return out of a dispatched switch's body: made after the body, as a goto out is (the
      // value is the same there: nothing runs between).
      const d = dispatch;
      const at = lines.length;
      stmtOf(s);
      const jump = lines.splice(at).join("\n");
      const code = d.exits.push({ key: `return${d.exits.length}`, emit: () => push(jump) }) - 1;
      push(`${d.sw} = -1; ${d.j} = ${code + 3};`);
      return;
    }
    stmtOf(s);
  };
  /** Whether `s` has a jump of a dispatched switch's body (not of a loop or switch inside it). */
  const bodyJump = (s: ClangNode): boolean => {
    if (["BreakStmt", "ContinueStmt", "GotoStmt", "ReturnStmt"].includes(s.kind)) return true;
    if (["ForStmt", "WhileStmt", "DoStmt", "SwitchStmt"].includes(s.kind))
      return dispatch !== undefined && gotoToTarget(dispatch, s);
    return (s.inner ?? []).some(bodyJump);
  };
  /** Whether a goto inside `s` names a label of a dispatched switch's body. */
  const gotoToTarget = (d: Dispatch, s: ClangNode): boolean => {
    // (This region's labels, and those of the regions it is inside.)
    const labels = new Set<string>();
    for (let x: Dispatch | undefined = d; x !== undefined; x = x.parent)
      for (const n of x.targets.keys()) {
        const id = (n as { declId?: string }).declId;
        if (id !== undefined) labels.add(id);
      }
    const walk = (n: ClangNode): boolean =>
      (n.kind === "GotoStmt" &&
        labels.has((n as { targetLabelDeclId?: string }).targetLabelDeclId as string)) ||
      (n.inner ?? []).some(walk);
    return walk(s);
  };
  /**
   * A dispatched region (a switch's body, or a block a goto enters inside one of its statements):
   * its statements guarded by the target number (see guarded); a goto to one of its targets sets
   * the number and runs the region again; the jumps out are made after it. `start` sets the
   * number first (a switch maps its value to a case; a block starts at its top, 0).
   */
  const runDispatch = (
    b: ClangNode,
    targets: readonly ClangNode[],
    block: boolean,
    start: (sw: string) => void,
  ): void => {
    const outer = dispatch;
    const sw = `__sw${temps++}`;
    const j = `__j${temps++}`;
    top.push(`let ${sw} = -1;`, `let ${j} = 0;`);
    start(sw);
    const again = targets.some((n) => n.kind === "LabelStmt");
    if (again) push("while (true) {");
    push(`${j} = 0;`);
    const d: Dispatch = {
      sw,
      j,
      targets: new Map(targets.map((n, i) => [n, i + 1] as const)),
      depth: 0,
      continues: false,
      exits: [],
      parent: outer,
      block,
    };
    dispatch = d;
    try {
      guarded(b);
    } finally {
      dispatch = outer;
    }
    if (again) {
      push(`if (${j} !== 2) break;`);
      push("}");
    }
    // The jumps out, made here: in the region this one is inside (as one of its own statements,
    // not inside a loop of its body), or plainly. (A switch was counted as a loop of its region.)
    if (outer !== undefined && !block) outer.depth--;
    try {
      if (d.continues) {
        push(`if (${j} === 1) {`);
        stmtOf({ kind: "ContinueStmt" } as ClangNode);
        push("}");
      }
      d.exits.forEach((x, i) => {
        push(`if (${j} === ${i + 3}) {`);
        x.emit();
        push("}");
      });
    } finally {
      if (outer !== undefined && !block) outer.depth++;
    }
  };
  /** A dispatched statement: run while the target is 0 (reached), entered toward a target in it. */
  const guarded = (s: ClangNode): void => {
    const d = dispatch as NonNullable<typeof dispatch>;
    const inside = (n: ClangNode): number[] => [
      ...(d.targets.has(n) ? [d.targets.get(n) as number] : []),
      ...(n.inner ?? []).flatMap(inside),
    ];
    const here = inside(s);
    const jumps = ["BreakStmt", "ContinueStmt", "GotoStmt", "ReturnStmt"].includes(s.kind);
    const loop = ["ForStmt", "WhileStmt", "DoStmt", "SwitchStmt"].includes(s.kind);
    if (here.length === 0 && (jumps || loop || !bodyJump(s))) {
      if (s.kind === "NullStmt") return;
      if (s.kind === "DeclStmt") {
        // A declaration at the body's level: its variables live at the function's top (later
        // statements in other guards read them); its initialization is guarded.
        push(`if (${d.sw} === 0) {`);
        hoisting = true;
        try {
          stmt(s);
        } finally {
          hoisting = false;
        }
        push("}");
        return;
      }
      push(`if (${d.sw} === 0) {`);
      stmt(s);
      push("}");
      return;
    }
    const k = d.targets.get(s);
    if (k !== undefined || s.kind === "LabelStmt") {
      // Reached (a goto's target in this pass, too): the goto's jump code is spent.
      if (k !== undefined) push(`if (${d.sw} === ${k}) { ${d.sw} = 0; ${d.j} = 0; }`);
      const kids = s.inner ?? [];
      guarded(
        (s.kind === "DefaultStmt" || s.kind === "LabelStmt"
          ? kids[0]
          : kids[kids.length - 1]) as ClangNode,
      );
      return;
    }
    if (s.kind === "CompoundStmt") {
      push("{");
      for (const c of s.inner ?? []) guarded(c);
      push("}");
      return;
    }
    if (s.kind === "IfStmt") {
      const [c, then, otherwise] = (s.inner ?? []) as [ClangNode, ClangNode, ClangNode?];
      const into = inside(then).map((t) => `${d.sw} === ${t}`);
      push(
        `if (${d.sw} === 0 ? ${cond(c)} : ${into.length > 0 ? `(${into.join(" || ")})` : "false"}) {`,
      );
      guarded(then);
      if (otherwise !== undefined) {
        push("} else {");
        guarded(otherwise);
      }
      push("}");
      return;
    }
    // A loop with a target in its body (a goto from before it into it, QuickJS's `goto
    // prototype_lookup`): entered there, the first pass's condition is whether the target is
    // inside; the body dispatched, its label sets the number to 0, and the loop goes on as
    // written. A goto in it to a target breaks out of the region's statement around it.
    if (["ForStmt", "WhileStmt", "DoStmt"].includes(s.kind) && dispatch !== undefined) {
      const into = here.map((t) => `${d.sw} === ${t}`).join(" || ");
      const kids = s.inner ?? [];
      const label = d.depth === 0 ? `__dl${temps++}` : undefined;
      const open = lines.length;
      if (label !== undefined) {
        push(`${label}: do {`);
        d.exitLabel = label;
      }
      d.depth++;
      scopes.push("loop");
      try {
        if (s.kind === "ForStmt") {
          const [init, , c, inc, b] = kids as ClangNode[];
          push("{");
          if (init?.kind !== undefined) {
            push(`if (${d.sw} === 0) {`);
            if (init.kind === "DeclStmt") {
              hoisting = true;
              try {
                stmt(init);
              } finally {
                hoisting = false;
              }
            } else push(`${expr(init)};`);
            push("}");
          }
          const test = c?.kind !== undefined ? cond(c) : "true";
          push(
            `for (; ${d.sw} === 0 ? ${test} : (${into}); ${inc?.kind !== undefined ? expr(inc) : ""}) {`,
          );
          guarded(b as ClangNode);
          push("}");
          push("}");
        } else if (s.kind === "WhileStmt") {
          const [c, b] = kids as [ClangNode, ClangNode];
          push(`while (${d.sw} === 0 ? ${cond(c)} : (${into})) {`);
          guarded(b);
          push("}");
        } else {
          const [b, c] = kids as [ClangNode, ClangNode];
          push(`if (${d.sw} === 0 || ${into}) {`);
          push("do {");
          guarded(b);
          push(`} while (${cond(c)});`);
          push("}");
        }
      } finally {
        scopes.pop();
        d.depth--;
        if (label !== undefined) {
          d.exitLabel = undefined;
          const used = lines.slice(open + 1).some((l) => l.includes(`break ${label};`));
          if (used) push("} while (false);");
          else {
            lines[open] = "{";
            push("}");
          }
        }
      }
      return;
    }
    throw new RaiseCError(`a case label, goto target or jump inside a ${s.kind} of a switch body`);
  };
  /** Each open block's scope's block (a goto destroys the objects of those it leaves). */
  const scopeBlocks = new WeakMap<string[], ClangNode>();
  /** A block, with its forward and backward gotos as blocks and loops. */
  const compound = (s: ClangNode): void => {
    const kids = s.inner ?? [];
    push("{");
    // (A handler's block begins by owning its exception's destruction: see tryLines.)
    const scope: string[] = opening;
    opening = [];
    // (Its exception, caught by the innermost handler: destroyed by another exception leaving the
    // block too, but not by `throw;`, which throws it on.)
    const owned = scope.length > 0 ? handling[handling.length - 1] : undefined;
    const open = lines.length;
    scopes.push(scope);
    scopeBlocks.set(scope, s);
    const enter = handlerEntry;
    handlerEntry = undefined;
    enter?.();
    // A forward goto to a label of this block, from inside a statement before it: the
    // statements from that one up to the label are a labelled block the goto breaks out of,
    // written `L: do { .. } while (false)` (the lifter's form of a block left by a jump).
    // Blocks that would overlap are widened to nest (starting earlier changes nothing).
    const forward = new Map<
      number,
      { label: string; start: number; js: string; deep?: readonly string[] }
    >();
    const viaIf = new Set<number>();
    kids.forEach((c0, j) => {
      const c = c0.kind === "LabelStmt" ? c0 : ifEntry(c0);
      if (c === undefined) {
        // Labels inside a loop or switch of this statement, gotos to them before it.
        const deep = loopLabels(c0).filter((l) => kids.slice(0, j).some((k) => gotosTo(k, l)));
        if (deep.length === 0) return;
        const start = Math.min(
          ...deep.map((l) => kids.slice(0, j).findIndex((k) => gotosTo(k, l))),
        );
        forward.set(j, {
          label: deep[0] as string,
          start,
          js: `enter_${forwardLabels.size + forward.size}`,
          deep,
        });
        return;
      }
      const label = (c as { declId?: string }).declId ?? "";
      const start = kids.slice(0, j).findIndex((k) => gotosTo(k, label));
      if (start < 0) return;
      if (c !== c0) viaIf.add(j);
      const name = ident((c as { name?: string }).name ?? "L");
      forward.set(j, { label, start, js: `${name}_${forwardLabels.size + forward.size}` });
    });
    for (let changed = true; changed; ) {
      changed = false;
      for (const [j, a] of forward)
        for (const [k, b] of forward)
          if (k < j && b.start < a.start && a.start < k) {
            a.start = b.start;
            changed = true;
          }
    }
    const opensAt = (
      i: number,
    ): [number, { label: string; start: number; js: string; deep?: readonly string[] }][] =>
      [...forward].filter(([, f]) => f.start === i).sort(([a], [b]) => b - a);
    for (let i = 0; i < kids.length; i++) {
      // The block a label ends closes before any block that starts at the label opens.
      if (forward.has(i)) push("} while (false);");
      for (const [j, f] of opensAt(i)) {
        // An unlabelled break or continue of an enclosing loop would end the block instead.
        if (kids.slice(i, j).some((k) => escapingJump(k)))
          throw new RaiseCError("a break or continue of an outer loop inside a goto's block");
        forwardLabels.set(f.label, f.js);
        for (const l of f.deep ?? []) {
          const flag = `__enter${temps++}`;
          top.push(`let ${flag} = false;`);
          push(`${flag} = false;`);
          forwardLabels.set(l, f.js);
          enterIf.set(l, flag);
          deepFlags.set(l, flag);
        }
        if (viaIf.has(j)) {
          const flag = `__enter${temps++}`;
          top.push(`let ${flag} = false;`);
          push(`${flag} = false;`);
          enterIf.set(f.label, flag);
        }
        push(`${f.js}: do {`);
      }
      const c = kids[i] as ClangNode;
      // On the way into a label of a later statement (see deepFlags): this one skipped. (A
      // declaration's variables at the function's top, its initialization skipped with it.)
      const later = deepFlags.size === 0 ? [] : kids.slice(i + 1).flatMap(entryFlagsOf);
      const mine = later.length === 0 ? [] : entryFlagsOf(c);
      const skip = later.filter((f) => !mine.includes(f));
      if (skip.length > 0 && c.kind !== "LabelStmt") {
        push(`if (!(${skip.join(" || ")})) {`);
        const was = hoisting;
        hoisting = c.kind === "DeclStmt" || hoisting;
        try {
          stmt(c);
        } finally {
          hoisting = was;
        }
        push("}");
        continue;
      }
      if (c.kind === "DeclStmt" && [...forward].some(([j, f]) => f.start <= i && i < j)) {
        // A declaration inside a goto's block: its variables are the enclosing block's (C's
        // scope runs past the label, where the block has closed), declared at the function's
        // top; its initialization stays here.
        const was = hoisting;
        hoisting = true;
        try {
          stmt(c);
        } finally {
          hoisting = was;
        }
        continue;
      }
      if (c.kind !== "LabelStmt") {
        stmt(c);
        continue;
      }
      // A backward goto to a label of this block, from a statement after it and in no loop or
      // switch of its own: the statements from the label through that one are a loop the
      // goto continues, left at its end.
      reached(c);
      const label = (c as { declId?: string }).declId ?? "";
      let last = i;
      for (let j = i; j < kids.length; j++) if (gotosTo(kids[j] as ClangNode, label)) last = j;
      if (last === i && !gotosTo(c, label)) {
        stmt((c.inner as ClangNode[])[0] as ClangNode);
        continue;
      }
      if (forward.has(i)) throw new RaiseCError("a label reached by gotos both forward and back");
      for (const [j, f] of forward)
        if ((f.start > i && f.start <= last) || (j > i && j <= last && f.start < i))
          throw new RaiseCError("a backward goto's loop across a forward goto's block");
      for (let j = i; j <= last; j++)
        if (gotoInLoop(kids[j] as ClangNode, label, false))
          throw new RaiseCError("a goto inside a loop or switch of its own");
      continueLabels.add(label);
      push("while (true) {");
      stmt((c.inner as ClangNode[])[0] as ClangNode);
      for (let j = i + 1; j <= last; j++) stmt(kids[j] as ClangNode);
      push("break;");
      push("}");
      i = last;
    }
    // (Left by a C++ exception: the objects made, last first, then it goes on.)
    const made =
      unwound.get(scope) ??
      (owned !== undefined ? { made: `__ykMade${caughtNames++}`, at: [] } : undefined);
    if (made !== undefined) {
      const u = `__ykUnwound${caughtNames++}`;
      lines.splice(open, 0, `let ${made.made} = 0;`, "try {");
      push(`} catch (${u}) {`);
      push(`if (typeof ${u} === "number") {`);
      for (const i of [...made.at].reverse()) push(`if (${made.made} > ${i}) ${scope[i]};`);
      if (owned !== undefined) push(`if (${u} !== ${owned}) ${scope[0]};`);
      push("}");
      push(`throw ${u};`);
      push("}");
      unwound.delete(scope);
    }
    for (const d of [...scope].reverse()) push(`${d};`);
    scopes.pop();
    push("}");
    return;
  };
  const stmtOf = (s: ClangNode): void => {
    const kids = s.inner ?? [];
    // A throw, a statement of its own (C++, `unwinding`).
    if (unwinding) {
      const t = s.kind === "ExprWithCleanups" ? (kids[0] ?? s) : s;
      if (t.kind === "CXXThrowExpr") {
        for (const l of throwLines(t)) push(l);
        return;
      }
    }
    if (calleeName(s) === "__builtin_trap") {
      push(`for (;;) { ${forcedSigill()}; }`);
      return;
    }
    switch (s.kind) {
      // A try whose every handler ends by rethrowing (libstdc++'s `__catch(...) { ..;
      // __throw_exception_again; }`): its block. A throw ends the program (no handler is raised),
      // as the exception escaping that handler does. One that handles an exception is refused.
      case "CXXTryStmt": {
        const [block, ...handlers] = kids as ClangNode[];
        if (unwinding && block !== undefined) {
          tryLines(block, handlers);
          return;
        }
        const rethrows = (h: ClangNode): boolean => {
          const body = (h.inner ?? []).find((c) => c.kind === "CompoundStmt");
          const last = stripParens((body?.inner ?? []).at(-1) ?? ({} as ClangNode));
          return last.kind === "CXXThrowExpr" && (last.inner ?? []).length === 0;
        };
        if (block === undefined || handlers.length === 0 || !handlers.every(rethrows))
          throw new RaiseCError("a try whose handler handles the exception (it does not rethrow)");
        stmt(block);
        return;
      }
      case "CompoundStmt": {
        // Gotos to labels inside this block's statements (into a branch, back into one): the
        // block dispatched, from its top.
        const into = blockTargets(s, false);
        // The block's own forms (forward blocks, backward loops) first, or its dispatch over the
        // labels inside its branches; where they cannot reach a label (one inside a loop, from
        // before it), the block dispatched over all its gotos' labels.
        const at = lines.length;
        const depth = scopes.length;
        const saved = [new Map(forwardLabels), new Set(continueLabels), new Map(enterIf)] as const;
        try {
          if (into.length > 0) {
            push("{");
            runDispatch(s, into, true, (sw) => push(`${sw} = 0;`));
            push("}");
          } else compound(s);
        } catch (err) {
          const all = blockTargets(s, true);
          if (!(err instanceof RaiseCError) || !/goto/.test(err.message) || all.length === 0)
            throw err;
          // The first try undone: its lines, its blocks, and its gotos' labels.
          if (into.length > 0 && all.length <= into.length) throw err;
          lines.length = at;
          scopes.length = depth;
          forwardLabels.clear();
          for (const [k, v] of saved[0]) forwardLabels.set(k, v);
          continueLabels.clear();
          for (const k of saved[1]) continueLabels.add(k);
          enterIf.clear();
          for (const [k, v] of saved[2]) enterIf.set(k, v);
          push("{");
          runDispatch(s, all, true, (sw) => push(`${sw} = 0;`));
          push("}");
        }
        return;
      }
      case "GotoStmt": {
        const target = (s as { targetLabelDeclId?: string }).targetLabelDeclId ?? "";
        // Out of blocks with objects (ICU's `goto error`, `goto continue_outer`): the objects of
        // each block it leaves, those not around its label, destroyed first, the innermost's
        // last made first, as leaving them does.
        const holds = (n: ClangNode): boolean =>
          (n.kind === "LabelStmt" && (n as { declId?: string }).declId === target) ||
          (n.inner ?? []).some(holds);
        for (let i = scopes.length - 1; i >= 0; i--) {
          const sc = scopes[i] as string[] | "loop";
          if (sc === "loop") continue;
          const block = scopeBlocks.get(sc);
          if (block === undefined) {
            if (sc.length > 0) throw new RaiseCError("a goto where objects would be destroyed");
            continue;
          }
          if (holds(block)) break;
          for (const x of [...sc].reverse()) push(`${x};`);
        }
        if (dispatch !== undefined) {
          const d = dispatch;
          const targetOf = (x: Dispatch): number | undefined =>
            [...x.targets].find(([n]) => (n as { declId?: string }).declId === target)?.[1];
          const k = targetOf(d);
          if (k !== undefined) {
            if (d.depth > 0) {
              if (d.exitLabel === undefined)
                throw new RaiseCError("a goto into a switch body from a loop inside it");
              push(`${d.sw} = ${k}; ${d.j} = 2; break ${d.exitLabel};`);
              return;
            }
            push(`${d.sw} = ${k}; ${d.j} = 2;`);
            return;
          }
          // A label of a dispatched switch this one is inside: out of this body, then the goto
          // again, there.
          let up = d.parent;
          while (up !== undefined && targetOf(up) === undefined) up = up.parent;
          if (up !== undefined && (d.depth === 0 || d.exitLabel !== undefined)) {
            const key = `goto:${target}`;
            let code = d.exits.findIndex((x) => x.key === key);
            if (code < 0) code = d.exits.push({ key, emit: () => stmt(s) }) - 1;
            push(
              `${d.sw} = -1; ${d.j} = ${code + 3};${d.depth > 0 ? ` break ${d.exitLabel};` : ""}`,
            );
            return;
          }
        }
        const enter = enterLabels.get(target);
        if (enter !== undefined) {
          push(`${enter} = true;`);
          return;
        }
        const fwd = forwardLabels.get(target);
        if (fwd === undefined && !continueLabels.has(target))
          throw new RaiseCError(
            `a goto into a block, or out of it (${(s as { targetLabelDeclId?: string }).targetLabelDeclId}: ${labelNames.get((s as { targetLabelDeclId?: string }).targetLabelDeclId ?? "") ?? ""})`,
          );
        const into = enterIf.get(target);
        const jump =
          fwd !== undefined
            ? into !== undefined
              ? `{ ${into} = true; break ${fwd}; }`
              : `break ${fwd};`
            : "continue;";
        // Out of a dispatched switch's body: a jump code, the jump made after the body.
        if (dispatch !== undefined && dispatch.depth === 0) {
          const d = dispatch;
          let code = d.exits.findIndex((x) => x.key === jump);
          if (code < 0) code = d.exits.push({ key: jump, emit: () => push(jump) }) - 1;
          push(`${d.sw} = -1; ${d.j} = ${code + 3};`);
          return;
        }
        push(jump);
        return;
      }
      case "LabelStmt":
        reached(s);
        stmt((s.inner as ClangNode[])[0] as ClangNode);
        return;
      case "NullStmt":
        return;
      // `cpuid` (clang's cpuid.h, `__cpuid` and `__cpuid_count`): each register from the leaf.
      case "GCCAsmStmt": {
        if (isEmptyAsm(s) || baseObjectVariants(raisingSymbol).some((v) => unitEmptyAsm().has(v)))
          return;
        // `cld; rep ; stos` (V8's MemsetPointer: `"+&c"(counter), "+&D"(dest) : "a"(value)`): the
        // value stored counter times from dest, a word of its width each; then counter is 0 and
        // dest past the last.
        const stos = repStosWidth(s);
        if (stos !== undefined) {
          const [count, dest, value] = kids as [ClangNode, ClangNode, ClangNode];
          const n = temp({ k: "f64" });
          const p = temp({ k: "f64" });
          const v = temp({ k: "u64" });
          const ct = typeOf(count);
          push(`${n} = ${convert(expr(count), ct, { k: "f64" })};`);
          push(`${p} = ${expr(dest)};`);
          push(`${v} = ${convert(expr(value), typeOf(value), { k: "u64" })};`);
          const store = { 1: "__ykStore8", 2: "__ykStore16", 4: "__ykStore32", 8: "__ykStore64" }[
            stos
          ];
          const word = stos === 8 ? v : `Number(BigInt.asUintN(${stos * 8}, ${v}))`;
          push(`for (; ${n} > 0; ${n}--, ${p} += ${stos}) ${store}(${p}, ${word});`);
          push(`${write(place(count), convert("0", { k: "f64" }, ct))};`);
          push(`${write(place(dest), p)};`);
          return;
        }
        if (!isCpuid(s)) throw new RaiseCError("an asm statement other than cpuid");
        const [leafOf, subOf] = kids.slice(4) as [ClangNode, ClangNode?];
        const leaf = temp({ k: "u32" });
        const sub = temp({ k: "u32" });
        push(`${leaf} = ${expr(leafOf)} >>> 0;`);
        push(`${sub} = ${subOf === undefined ? "0" : `${expr(subOf)} >>> 0`};`);
        externals.add("__yk_cpuid");
        noteExternal("__yk_cpuid", {
          params: ["u32", "u32", "i32"],
          ret: "u32",
          method: false,
          spelled: "unsigned int (unsigned int, unsigned int, int)",
        });
        kids.slice(0, 4).forEach((out, reg) => {
          const t = typeOf(out);
          push(
            `${write(place(out), convert(`__yk_cpuid(${leaf}, ${sub}, ${reg})`, { k: "u32" }, t))};`,
          );
        });
        return;
      }
      // A statement with attributes ([[fallthrough]], __attribute__((fallthrough))): the statement.
      case "AttributedStmt":
        stmt(kids[kids.length - 1] as ClangNode);
        return;
      case "DeclStmt":
        for (const d of kids) {
          // A compile-time declaration computes nothing; a typedef names a type for what follows.
          if (d.kind === "TypedefDecl" || d.kind === "TypeAliasDecl") {
            localTypedefs.set(d.name ?? "", d.type?.desugaredQualType ?? d.type?.qualType ?? "");
            continue;
          }
          if (
            [
              "StaticAssertDecl",
              "UsingDecl",
              "UsingDirectiveDecl",
              "UsingShadowDecl",
              "EnumDecl",
              // (A local class, C++: its member functions are the unit's, by id.)
              "CXXRecordDecl",
            ].includes(d.kind)
          )
            continue;
          if (d.kind === "RecordDecl") {
            if ((d as { tagUsed?: string }).tagUsed !== "union") continue;
            const fields = new Map<string, CType>();
            let all64 = true;
            for (const fd of d.inner ?? []) {
              if (fd.kind !== "FieldDecl") continue;
              const t = ctype(fd.type);
              if (!(t.k === "f64" || wide(t))) all64 = false;
              fields.set(fd.name ?? "", t);
            }
            lastUnion = all64 ? fields : undefined;
            continue;
          }
          // (A function declared in a block, `extern int getentropy(void *, size_t);`: no code.)
          if (d.kind === "FunctionDecl") continue;
          if (d.kind !== "VarDecl") throw new RaiseCError(`the declaration ${d.kind}`);
          // (A constant of a type trait, `__is_trivial(T)`, whose value the dump does not give,
          // that no expression of the body reads: libstdc++'s `const bool __can_memmove`, read
          // only in a template's argument, which code generation has chosen. Nothing to run.)
          {
            const hasTrait = (n: ClangNode): boolean =>
              n.kind === "TypeTraitExpr" || (n.inner ?? []).some(hasTrait);
            const reads = (n: ClangNode): boolean =>
              (n.kind === "DeclRefExpr" && n.referencedDecl?.id === d.id) ||
              (n.inner ?? []).some(reads);
            const init = initOf(d);
            if (init !== undefined && hasTrait(init) && !reads(b0)) continue;
          }
          const t = ctype(varType(d));
          // A static whose initializer runs code (C++: `static std::u32string s = U"";`):
          // initialized the first time its declaration is reached, then a guard says so.
          if (d.storageClass === "static" && initializerRuns(d) !== undefined) {
            // (Or a global's, constructed by its unit's initializer atom: its own key.)
            const key =
              (d as { ykGlobalKey?: string }).ykGlobalKey ?? unitStatic?.(d, symbolOf(fn), true);
            if (key === undefined) throw new RaiseCError(`the static variable "${d.name}"`);
            const addr = `__ykStatic(${JSON.stringify(key)})`;
            const guard = `__ykStatic(${JSON.stringify(`${key}#guard`)})`;
            vars.set(d.id ?? "", t);
            mems.set(d.id ?? "", { k: "mem", addr, t });
            push(`if (__ykLoad8(${guard}) === 0) {`);
            for (const line of initialize(addr, t, initOf(d))) push(line);
            push(`__ykStore8(${guard}, 1);`);
            push("}");
            continue;
          }
          // (A constant one of records whose address is taken, zlib's `static const code
          // lenfix[512]` kept in a state, is static memory too: it outlives the call, and constant
          // memory holds scalars only.)
          const records = t.k === "rec" || (t.k === "arr" && t.of.k === "rec");
          if (
            d.storageClass === "static" &&
            (written.has(d.id ?? "") || inMemory.has(d.id ?? "")) &&
            (!/\bconst\b/.test(d.type?.qualType ?? "") || records)
          ) {
            // A static local that is written: module state, in static memory (its initializer is
            // its definition's, applied once).
            const key = unitStatic?.(d, symbolOf(fn));
            if (key === undefined)
              throw new RaiseCError(`the static variable "${d.name}" is state`);
            vars.set(d.id ?? "", t);
            mems.set(d.id ?? "", { k: "mem", addr: `__ykStatic(${JSON.stringify(key)})`, t });
            continue;
          }
          vars.set(d.id ?? "", t);
          const init = initOf(d);
          if (
            t.k === "rec" &&
            lastUnion !== undefined &&
            /^union\b/.test(t.name) &&
            !inMemory.has(d.id ?? "") &&
            init === undefined &&
            !wholeRecord(d.id ?? "")
          ) {
            puns.set(d.id ?? "", lastUnion);
            push(`let ${declName(d)} = 0n;`);
            continue;
          }
          if (
            isMem(d, t) &&
            d.storageClass === "static" &&
            /\bconst\b/.test(d.type?.qualType ?? "") &&
            t.k === "arr" &&
            elementOf(t).k !== "rec" &&
            init !== undefined &&
            stripParens(init).kind === "InitListExpr" &&
            !mems.has(d.id ?? "")
          ) {
            // A static constant array in memory: its elements laid out in constant memory, once
            // (static storage: the same address every call), not a frame filled on each call.
            // (An array of arrays, CORE-MATH's `static const double cc[][8]`: its rows in order,
            // each padded to its length, as C lays them out.)
            const name = declName(d);
            const literal = expr(init);
            push(`let ${name} = ${literal};`);
            const addr = `${name}_d`;
            push(
              t.of.k === "arr"
                ? `const ${addr} = __ykData("${dataKind(elementOf(t))}", ${flatLiteral(literal)});`
                : `const ${addr} = __ykData("${dataKind(t.of)}", ${name});`,
            );
            mems.set(d.id ?? "", { k: "mem", addr, t });
            continue;
          }
          // A variable-length array: memory of its bound's elements, allocated here (the last
          // one freed first, in a loop; freed when the function returns).
          if (t.k === "arr" && t.size === undefined && d.storageClass !== "extern") {
            const n = vlaBound(d);
            if (n !== undefined) {
              const name = `${declName(d)}_vla`;
              top.push(`let ${name} = 0;`, `let ${name}_n = 0;`);
              frame.push(name);
              push(`__ykFree(${name});`);
              push(`${name}_n = ${n} * ${sizeOf(t.of)};`);
              push(`${name} = __ykAlloc(Math.max(1, ${name}_n), ${alignOf(t.of)});`);
              vlaBytes.set(d.id ?? "", `${name}_n`);
              mems.set(d.id ?? "", { k: "mem", addr: name, t });
              continue;
            }
          }
          // A constant only static_asserts read (C++, `constexpr size_t capacity =
          // std::extent_v<..>;`): no code.
          if ((d as { constexpr?: boolean }).constexpr === true && !readAtRunTime(d.id ?? ""))
            continue;
          // A reference (C++): the address of what it binds to (itself never in memory).
          if (init !== undefined && isReferenceType(d.type?.qualType ?? "")) {
            // (The temporaries it extends destroyed when its block is left, last made first.)
            const outer = extended;
            extended = [];
            let bound: string;
            let made: string[];
            try {
              bound = argOf(init);
            } finally {
              made = extended;
              extended = outer;
            }
            push(`let ${declName(d)} = ${bound};`);
            for (const dtor of made) atScopeEnd(dtor);
            continue;
          }
          if (isMem(d, t)) {
            const p = memOf(d, t);
            // An object with no initializer has an indeterminate value (C11 6.7.9p10): its frame
            // block, zeroed when allocated, is not filled again.
            // (The temporaries its initializer extends, an initializer_list's array: destroyed
            // when its block is left, after it.)
            const outer = extended;
            extended = [];
            let lines: string[] = [];
            let made: string[];
            try {
              if (init !== undefined) lines = initialize(p.addr, t, init);
            } finally {
              made = extended;
              extended = outer;
            }
            for (const line of lines) push(line);
            for (const dtor of made) atScopeEnd(dtor);
            // C++: an object with a destructor is destroyed when its block is left.
            // (Not the named return value: it is the caller's.)
            const dtor = t.k === "rec" && p.addr !== "__ret" ? destroy(p.addr, t) : [];
            if (dtor.length > 0) atScopeEnd(dtor.join(", "));
            continue;
          }
          if (hoisting) {
            // (Once: a block raised twice, its first try rolled back, declares it again.)
            if (!hoisted.has(declName(d))) {
              hoisted.add(declName(d));
              top.push(`let ${declName(d)} = ${zeroOf(t)};`);
            }
            if (init !== undefined) push(`${declName(d)} = ${expr(init)};`);
            continue;
          }
          push(`let ${declName(d)} = ${init !== undefined ? expr(init) : zeroOf(t)};`);
        }
        return;
      case "ReturnStmt": {
        const v = kids[0];
        if (v !== undefined && result.k === "rec") {
          if (sret) {
            const s1 = stripCasts(v);
            // (The named return value, through the move clang writes around it.)
            let named = unwrapTemporary(s1);
            if (
              (named.kind === "CXXConstructExpr" || named.kind === "CXXFunctionalCastExpr") &&
              (named.inner ?? []).length === 1
            )
              named = stripCasts(unwrapTemporary((named.inner ?? [])[0] as ClangNode));
            const nrvo =
              named.kind === "DeclRefExpr" &&
              mems.get(named.referencedDecl?.id ?? "")?.addr === "__ret";
            const made = nrvo
              ? []
              : s1.kind === "InitListExpr"
                ? initialize("__ret", result, s1)
                    .filter((x) => x.replace(/;$/, "").trim() !== "")
                    .map((x) => `(${x.replace(/;$/, "")})`)
                : copyFrom("__ret", result, v);
            returnLine(`(${[...made, "__ret"].join(", ")})`);
            return;
          }
          // A record returned: a fresh copy's address (the caller copies it and frees it).
          const out = temp({ k: "f64" });
          const s0 = stripCasts(v);
          const lit = s0.kind === "CompoundLiteralExpr" ? (s0.inner ?? [])[0] : s0;
          // (A local returned, named return value: moved out, as it dies with the function.)
          const local =
            s0.kind === "DeclRefExpr" &&
            s0.referencedDecl?.kind === "VarDecl" &&
            !isGlobal(s0.referencedDecl as ClangNode)
              ? place(s0)
              : undefined;
          const fill =
            s0.kind === "InitListExpr" || s0.kind === "CompoundLiteralExpr"
              ? initialize(out, result, lit)
                  .filter((x) => x.replace(/;$/, "").trim() !== "")
                  .map((x) => `(${x.replace(/;$/, "")})`)
              : local?.k === "mem"
                ? relocate(out, local.addr, result, true)
                : copyFrom(out, result, s0);
          returnLine(
            `(${[`(${out} = __ykAlloc(${sizeOf(result)}, ${alignOf(result)}))`, ...fill, out].join(", ")})`,
          );
          return;
        }
        // A function returning a reference (C++) returns the address of what it names.
        // (Or one spelled through an alias, `_If_sv<T, basic_string &>`: an object for an
        // address.)
        const vt = v === undefined ? undefined : typeOf(v);
        if (
          v !== undefined &&
          (/&\s*\(/.test(fn.type?.qualType ?? "") ||
            isReferenceType(returnTypeOf(fn.type?.qualType ?? "")) ||
            // (An lvalue returned as a pointer: a reference, its type a typedef's,
            // `const_reference`, or a template's alias, an iterator's `reference` to a pointer
            // element, `T *&`. A value returned is an rvalue: clang loads an lvalue first.)
            (result.k === "ptr" &&
              vt !== undefined &&
              vt.k !== "fn" &&
              v.valueCategory === "lvalue"))
        ) {
          returnLine(argOf(v));
          return;
        }
        returnLine(v !== undefined ? expr(v) : undefined);
        return;
      }
      case "IfStmt": {
        const [c, then, otherwise] = kids as [ClangNode, ClangNode, ClangNode?];
        // A condition that is a constant (C++: `if (LOG_ENABLED)`, a constexpr false; with no
        // label in it): only the branch it takes.
        // (A constant variable's value: its definition's initializer.)
        const known = constantBool(c, 0, (d) => {
          if (d.kind !== "VarDecl" || !/^const bool$|^const _Bool$/.test(d.type?.qualType ?? ""))
            return undefined;
          try {
            const def = globalDecl(d);
            return (def.inner ?? []).find((x) => !/Attr$/.test(x.kind ?? ""));
          } catch {
            return undefined;
          }
        });
        if (
          known !== undefined &&
          kids.length <= 3 &&
          !hasLabel(then) &&
          (otherwise === undefined || !hasLabel(otherwise))
        ) {
          if (known) stmt(then);
          else if (otherwise !== undefined) stmt(otherwise);
          return;
        }
        // A goto from the else branch into the start of the then branch (`if (a) { L: .. } else
        // { .. goto L; }`), each the last thing its branch does: the condition, or the goto, sets
        // a flag, and the then branch runs when it is set.
        const first = then.kind === "CompoundStmt" ? (then.inner ?? [])[0] : undefined;
        const entry =
          first?.kind === "LabelStmt" ? ((first as { declId?: string }).declId ?? "") : "";
        if (
          entry !== "" &&
          otherwise !== undefined &&
          gotosTo(otherwise, entry) &&
          !gotosTo(then, entry) &&
          gotosInTail(otherwise, entry)
        ) {
          const flag = `__enter${temps++}`;
          top.push(`let ${flag} = false;`);
          push(`${flag} = false;`);
          push(`if (${cond(c)}) {`);
          push(`${flag} = true;`);
          push("} else {");
          enterLabels.set(entry, flag);
          stmt(otherwise);
          enterLabels.delete(entry);
          push("}");
          push(`if (${flag}) {`);
          stmt(then);
          push("}");
          return;
        }
        const entered = enterIf.get((ifEntry(s) as { declId?: string } | undefined)?.declId ?? "");
        // (On the way into a label of a branch, see deepFlags: that branch.)
        const intoElse = otherwise === undefined ? [] : entryFlagsOf(otherwise);
        const test = entering(
          entryFlagsOf(then),
          intoElse.length === 0 ? cond(c) : `!(${intoElse.join(" || ")}) && (${cond(c)})`,
        );
        push(`if (${entered !== undefined ? `${entered} || ` : ""}${test}) {`);
        stmt(then);
        if (otherwise !== undefined) {
          push("} else {");
          stmt(otherwise);
        }
        push("}");
        return;
      }
      case "WhileStmt": {
        const [c, b] = kids as [ClangNode, ClangNode];
        push(`while (${entering(entryFlagsOf(b), cond(c))}) {`);
        stmt(b);
        push("}");
        return;
      }
      case "DoStmt": {
        const [b, c] = kids as [ClangNode, ClangNode];
        // `do { .. } while (false)`, as a macro writes a statement, is its body once.
        const lit = stripCasts(c);
        const once =
          // (C++'s `false`, not its `true`: `do { .. } while (true)` loops.)
          ((lit.kind === "CXXBoolLiteralExpr" &&
            lit.value !== "true" &&
            (lit as { value?: unknown }).value !== true) ||
            (lit.kind === "IntegerLiteral" && Number(lit.value) === 0)) &&
          !hasJump(b);
        if (once) {
          stmt(b);
          return;
        }
        push("do {");
        stmt(b);
        push(`} while (${cond(c)});`);
        return;
      }
      case "ForStmt": {
        // init, (condition variable), cond, inc, body; absent parts are empty objects.
        const [init, , c, inc, b] = kids as ClangNode[];
        push("{");
        if (init?.kind !== undefined) {
          if (init.kind === "DeclStmt") stmt(init);
          else push(`${expr(init)};`);
        }
        const test = entering(
          entryFlagsOf(b as ClangNode),
          c?.kind !== undefined ? cond(c) : "true",
        );
        push(`for (; ${test}; ${inc?.kind !== undefined ? expr(inc) : ""}) {`);
        stmt(b as ClangNode);
        push("}");
        push("}");
        return;
      }
      case "BreakStmt":
        // Out of a dispatched switch's body: what follows is skipped.
        for (const d of leaving(true)) push(`${d};`);
        if (dispatch !== undefined && dispatch.depth === 0) {
          const d = dispatch;
          if (d.block) {
            // A break of the loop around a block's region: made after the region.
            let code = d.exits.findIndex((x) => x.key === "break");
            if (code < 0)
              code =
                d.exits.push({
                  key: "break",
                  emit: () => stmtOf({ kind: "BreakStmt" } as ClangNode),
                }) - 1;
            push(`${d.sw} = -1; ${d.j} = ${code + 3};`);
          } else push(`${d.sw} = -1;`);
        } else push("break;");
        return;
      case "ContinueStmt":
        for (const d of leaving(true)) push(`${d};`);
        if (dispatch !== undefined && dispatch.depth === 0) {
          dispatch.continues = true;
          push(`${dispatch.sw} = -1; ${dispatch.j} = 1;`);
          return;
        }
        push("continue;");
        return;
      case "SwitchStmt": {
        const [c, b] = kids as [ClangNode, ClangNode];
        // Case labels inside the body's statements (`if (0) { case 'o': .. }`), or gotos to
        // labels of the body: the case is a number, and the body runs once, each statement
        // when the number is 0 and entered toward its target otherwise. A jump of the body sets
        // the number to -1, which skips the rest (no JavaScript jump, which the lifter would
        // have to carry through every statement after it): a break, a continue of the loop
        // outside, a goto out and a return also set a jump code, made after the body; a goto to
        // a label of the body sets the number to the label's, and the body runs again.
        // (A label of the body entered from before the loop around it, see deepFlags: a target,
        // the switch dispatched to it while its flag is set.)
        const targets = dispatchTargets(
          b,
          new Set([...deepFlags.keys()].filter((l) => entryFlagsOf(b).length > 0 && l !== "")),
        );
        if (targets.length > 0) {
          const t = typeOf(c);
          runDispatch(b, targets, false, (sw) => {
            push(`${sw} = -1;`);
            let opened = 0;
            targets.forEach((n, i) => {
              const f =
                n.kind === "LabelStmt"
                  ? deepFlags.get((n as { declId?: string }).declId ?? "")
                  : undefined;
              if (f === undefined) return;
              push(`if (${f}) { ${f} = false; ${sw} = ${i + 1}; } else {`);
              opened++;
            });
            push(`switch (${expr(c)}) {`);
            targets.forEach((n, i) => {
              if (n.kind === "CaseStmt") {
                const v = (n.inner ?? [])[0] as ClangNode;
                if ((n.inner ?? []).length !== 2) throw new RaiseCError("a case range");
                push(`case ${convert(expr(v), typeOf(v), t)}: ${sw} = ${i + 1}; break;`);
              } else if (n.kind === "DefaultStmt") push(`default: ${sw} = ${i + 1}; break;`);
            });
            push("}");
            for (let k = 0; k < opened; k++) push("}");
          });
          return;
        }
        const outer = switchType;
        switchType = typeOf(c);
        // Declarations before the first case (in scope for the whole body, never run): before it.
        const items = b.inner ?? [];
        const first = items.findIndex((k) => k.kind === "CaseStmt" || k.kind === "DefaultStmt");
        for (const item of items.slice(0, Math.max(0, first)))
          if (item.kind === "DeclStmt") stmt(item);
          else if (item.kind !== "NullStmt")
            throw new RaiseCError("a statement before a switch's first case");
        push(`switch (${expr(c)}) {`);
        for (const item of items.slice(Math.max(0, first))) caseItem(item);
        push("}");
        switchType = outer;
        return;
      }
      default:
        if (
          s.kind.endsWith("Operator") ||
          s.kind.endsWith("Expr") ||
          s.kind === "ExprWithCleanups"
        ) {
          // A GNU statement expression whose value is not used (glibc's assert under -std=gnu11:
          // `(__extension__ ({ if (e) ; else __assert_fail(..); }))`): its block.
          let bare: ClangNode = s;
          while (
            bare.kind === "ParenExpr" ||
            (bare.kind === "UnaryOperator" && bare.opcode === "__extension__") ||
            ((bare.kind === "CStyleCastExpr" || bare.kind === "ImplicitCastExpr") &&
              (bare.castKind === "ToVoid" || bare.castKind === "NoOp"))
          )
            bare = (bare.inner ?? [])[0] as ClangNode;
          if (bare.kind === "StmtExpr") {
            stmt((bare.inner ?? [])[0] as ClangNode);
            return;
          }
          // (A comma's value not used: each side a statement, in order; glibc's assert is
          // `((void) sizeof (e ? 1 : 0), __extension__ ({ .. }))`.)
          if (bare.kind === "BinaryOperator" && bare.opcode === "," && bare !== s) {
            for (const side of bare.inner ?? []) stmt(side);
            return;
          }
          // (An object named and not used, C++'s `*this;` after an assignment: its address,
          // evaluated for what computing it does.)
          const st = typeOf(s);
          if ((st.k === "rec" || st.k === "arr") && s.valueCategory === "lvalue") {
            // (Its temporaries destroyed after it, `_M_refcount = __shared_count(..)`'s.)
            const full = s.kind === "ExprWithCleanups";
            if (full) cleanups.push([]);
            let p: Place;
            let steps: string[] = [];
            try {
              p = place(s);
            } finally {
              if (full) steps = cleanups.pop() as string[];
            }
            push(`${p.k === "mem" ? p.addr : p.k === "reg" ? p.e : "undefined"};`);
            for (const step of steps) push(`${step};`);
            return;
          }
          push(`${expr(s)};`);
          return;
        }
        throw new RaiseCError(`the statement ${s.kind} is not raised yet`);
    }
  };
  // A switch's body: its cases, each with the statement it labels. A case's value is converted to
  // the switch's (promoted) type, as C does.
  const caseItem = (s: ClangNode): void => {
    if (s.kind === "CaseStmt") {
      const [v, inner] = s.inner as [ClangNode, ClangNode];
      const value = switchType === undefined ? expr(v) : convert(expr(v), typeOf(v), switchType);
      push(`case ${value}:`);
      caseItem(inner);
      return;
    }
    if (s.kind === "DefaultStmt") {
      push("default:");
      caseItem((s.inner as ClangNode[])[0] as ClangNode);
      return;
    }
    stmt(s);
  };

  const sig = [
    ...(sret ? ["__ret: number"] : []),
    ...(method ? ["__this: number"] : []),
    ...params.map((p) => `${declName(p)}: ${tsType(ctype(p.type))}`),
    ...(variadic ? ["__va: number"] : []),
  ].join(", ");
  // C passes arguments by value: a parameter assigned in the body is a local. A parameter whose
  // address is taken is copied into its slot.
  const entry: string[] = [];
  for (const p of params) {
    const t = ctype(p.type);
    // A record by value: the address of the caller's copy (see argOf), the record itself.
    if (t.k === "rec") {
      mems.set(p.id ?? "", { k: "mem", addr: declName(p), t });
      continue;
    }
    if (!inMemory.has(p.id ?? "")) continue;
    const name = declName(p);
    const slot = memOf(p, t);
    entry.push(`${storeAt(slot.addr, t, name)};`);
  }
  // A constructor's base initializers, then its vtable pointer, then its member initializers,
  // before its body; a destructor's vtable pointer is its own class's again, first.
  const inits = (fn.inner ?? []).filter((c) => c.kind === "CXXCtorInitializer");
  const baseFirst = [
    ...inits.filter((i) => (i as { baseInit?: unknown }).baseInit !== undefined),
    undefined,
    ...inits.filter((i) => (i as { baseInit?: unknown }).baseInit === undefined),
  ];
  const vptrAt = thisRecord === undefined ? undefined : vptrOf(thisRecord);
  const setVptr = (): string => {
    // (An abstract class's, whose vtable no unit lays out, `SeriesMatcher`: none set, as only a
    // derived class's object exists and its constructor sets its own.)
    let key: string | undefined;
    try {
      key = unitCxx?.vtableOf(
        thisRecord as string,
        destroy,
        freeObject,
        unitCxx.classIdOf(fn.id ?? ""),
      );
    } catch (e) {
      if (
        e instanceof RaiseCError &&
        /^the vtable of /.test(e.message) &&
        unitCxx?.isAbstract(thisRecord as string)
      )
        return "";
      throw e;
    }
    // (And each secondary base's, at its address point in the same group.)
    return [
      `__ykStore64(${vptrAt === 0 ? "__this" : `(__this + ${vptrAt})`}, __ykNumToBig(__ykStatic(${JSON.stringify(key)}) + 16));`,
      ...(unitCxx?.secondaryVtables(thisRecord as string) ?? []).map(
        (v) =>
          `__ykStore64((__this + ${v.offset}), __ykNumToBig(__ykStatic(${JSON.stringify(key)}) + ${v.at}));`,
      ),
    ].join("\n");
  };
  // (Not when clang leaves it: a destructor of an empty body whose fields' destructors have
  // empty bodies too, where nothing can call through it.)
  const emptyBody = (fn.inner ?? []).find((c) => c.kind === "CompoundStmt");
  if (
    fn.kind === "CXXDestructorDecl" &&
    vptrAt !== undefined &&
    !(
      emptyBody !== undefined &&
      (emptyBody.inner ?? []).length === 0 &&
      unitCxx?.fieldsDestroyTrivially(thisRecord as string) === true
    )
  )
    entry.push(setVptr());
  // A trivial copy or move assignment (implicit, or defaulted, `_Optional_payload& operator=(
  // _Optional_payload&&) = default`: clang gives it no body but its `return *this`; a union's,
  // `Precision::PrecisionUnion`): the object's bytes, to its data size.
  if (
    fn.kind === "CXXMethodDecl" &&
    fn.name === "operator=" &&
    ((fn as { isImplicit?: boolean }).isImplicit === true ||
      (fn as { explicitlyDefaulted?: string }).explicitlyDefaulted === "default") &&
    thisRecord !== undefined &&
    unitCxx?.trivialAssign(thisRecord) === true &&
    params.length === 1
  ) {
    // (An unnamed one's class has no name to look up, `union IntegerWidth::(unnamed)`: its
    // parameter's type, which clang spells with its location, names its layout.)
    const spelled = (params[0] as ClangNode).type?.qualType ?? "";
    const unnamed = /\((?:anonymous|unnamed) (struct|union|class) at [^()]*\)/.exec(spelled);
    // (Or a typedef's, `typedef struct { .. } decContext;`: the type it names.)
    const named = parseType(
      spelled.replace(/^(?:const\s+|volatile\s+)+/, "").replace(/\s*&+$/, ""),
    );
    const rec: CType =
      unitLayout(thisRecord) !== undefined
        ? { k: "rec", name: thisRecord }
        : unnamed !== null
          ? { k: "rec", name: `${unnamed[1]} ${unnamed[0]}` }
          : named.k === "rec" && unitLayout(named.name) !== undefined
            ? named
            : { k: "rec", name: thisRecord };
    const implicit = (fn as { isImplicit?: boolean }).isImplicit === true;
    const size = implicit ? assignedSize(rec) : assignedByMembers(rec);
    for (const step of copyBytes("__this", declName(params[0] as ClangNode), size))
      entry.push(`${step};`);
  }
  for (const init of fn.kind === "CXXConstructorDecl" ? baseFirst : []) {
    if (init === undefined) {
      if (vptrAt !== undefined) entry.push(setVptr());
      continue;
    }
    const rec: CType = { k: "rec", name: thisRecord as string };
    const l = layoutOf(rec);
    const any = (init as { anyInit?: { name?: string; id?: string } }).anyInit;
    let value = (init.inner ?? [])[0];
    if (value?.kind === "CXXDefaultInitExpr" && any?.id !== undefined) {
      value = unitCxx?.fieldInitOf(any.id);
      if (value === undefined) throw new RaiseCError(`the default initializer of ${any.name}`);
      if (JSON.stringify(value).includes('"SourceLocExpr"'))
        throw new RaiseCError("a default member initializer's SourceLocExpr (where it is used)");
    }
    const base = (init as { baseInit?: { qualType?: string } }).baseInit;
    if (any !== undefined) {
      const f = l.fields.get(any.name ?? "") ?? throughAnonymous(l, any.name ?? "");
      if (f === undefined) throw new RaiseCError(`the member ${any.name} initialized`);
      const at = f.offset === 0 ? "__this" : `(__this + ${f.offset})`;
      if (isReferenceType(f.type))
        entry.push(`${storeAt(at, { k: "ptr", to: { k: "void" } }, argOf(value as ClangNode))};`);
      else {
        // (A member whose type the layout spells by a qualified typedef, libstdc++'s
        // `__cmp_cat::type _M_value`, is found by its last name, and the unit may lay out a record
        // of that name: as the member's declaration has it, when that is not a record.)
        let ft = parseType(f.type);
        if (ft.k === "rec" && any.id !== undefined) {
          const declared = unitCxx?.fieldTypeOf?.(any.id);
          const dt = declared === undefined ? undefined : ctype(declared);
          if (dt !== undefined && dt.k !== "rec") ft = dt;
        }
        // (An implicit or defaulted copy or move constructor copies a bool member as its byte, as clang does
        // with memcpy, never reading it as a bool, as an implicit operator= does (#1652).)
        const from =
          ((fn as { isImplicit?: boolean }).isImplicit === true ||
            (fn as { explicitlyDefaulted?: string }).explicitlyDefaulted === "default") &&
          ft.k === "bool" &&
          value
            ? stripCasts(value)
            : undefined;
        const src = from?.kind === "MemberExpr" ? place(from) : undefined;
        if (src?.k === "mem") entry.push(`__ykStore8(${at}, __ykLoad8(${src.addr}));`);
        else entry.push(...initialize(at, ft, value));
      }
    } else if (base !== undefined) {
      // (A base named by a typedef or an alias, `allocator_type`: the class it names; an empty
      // one the dump leaves out is at the start.)
      let named: CType | undefined;
      try {
        named = parseType(base.qualType ?? "");
      } catch {
        named = undefined;
      }
      // (Or by its constructor's type, and with arguments the dump leaves out.)
      const made = value === undefined ? undefined : typeOf(value);
      const baseAt = (name: string): number | undefined => {
        const key = recordKey(name);
        const exact = l.bases?.get(key);
        if (exact !== undefined) return exact;
        // (Whatever its tag: the dump's `class basic_string_view<char>`, a type's `struct`.)
        const untag = (k: string): string => k.replace(/^(?:struct|class|union) /, "");
        for (const [k, o] of l.bases ?? [])
          if (argsPrefix(untag(recordKey(k)), untag(key))) return o;
        return undefined;
      };
      let emptyBase = false;
      try {
        emptyBase =
          named?.k === "rec" && layoutOf(named).fields.size === 0 && layoutOf(named).size <= 1;
      } catch {
        emptyBase = made?.k === "rec" && unitLayout(made.name) === undefined;
      }
      // (Or by layout: one record under two spellings, `_Sp_counted_base<(_Lock_policy)2U>` and
      // the dump's `_Sp_counted_base<>`.)
      const byLayout = (): number | undefined => {
        const want = named?.k === "rec" ? unitLayout(named.name) : undefined;
        if (want === undefined) return undefined;
        for (const [k, o] of l.bases ?? []) if (unitLayout(k) === want) return o;
        return undefined;
      };
      const off =
        baseAt(`struct ${base.qualType ?? ""}`) ??
        baseAt(`class ${base.qualType ?? ""}`) ??
        (named?.k === "rec" ? baseAt(named.name) : undefined) ??
        (made?.k === "rec" ? baseAt(made.name) : undefined) ??
        byLayout() ??
        (emptyBase ? 0 : undefined);
      if (off === undefined)
        throw new RaiseCError(
          `the base ${base.qualType} (of ${thisRecord}: ${[...(l.bases?.keys() ?? [])].join("; ")})`,
        );
      entry.push(`${construct(off === 0 ? "__this" : `(__this + ${off})`, value as ClangNode)};`);
    } else if ((init as { delegatingInit?: unknown }).delegatingInit !== undefined) {
      // A delegating constructor (C++): the other constructor, on this object.
      entry.push(`${construct("__this", value as ClangNode)};`);
    } else throw new RaiseCError("a constructor's initializer of another kind");
  }
  // A lambda's static invoker: its call operator, on no object (the lambda captures nothing).
  const invoked = fn.name === "__invoke" && !method ? unitCxx?.invokedBy(fn.id ?? "") : undefined;
  if (invoked !== undefined) {
    const call = resolve({ name: "operator()", kind: "CXXMethodDecl", type: "", id: invoked });
    if (call === undefined) throw new RaiseCError("a lambda's call operator is not in the unit");
    lines.push(
      `return ${call}(${[...(sret ? ["__ret"] : []), "0", ...params.map(declName)].join(", ")});`,
    );
  } else stmt(b0);
  if (frame.length > 0 && result.k === "void") returnLine(undefined);
  // A body whose end C cannot reach (each path returns, jumps or stops; llvmToC's blocks each end
  // so): its end in the raised text is not reached either. Said, so that the function's result
  // is its type and not that or undefined, which the text's own control flow would give (the
  // dispatch of gotos, which falls off its loop by its shape).
  else if (result.k !== "void" && invoked === undefined && !completes(b0))
    lines.push('throw new Error("unreachable");');
  const consts = [...globals.values()];
  // (A constant's initializer can use the function's temporaries, `std::min(16, a * 2)`'s two:
  // then those that are only memory or zero are declared before the constants, the rest after.)
  const plain = (l: string): boolean =>
    /^const \w+ = __ykAlloc\(\d+, \d+\);$/.test(l) || /^let \w+ = (?:0|0n|undefined);$/.test(l);
  const declared = (l: string): string => /^(?:const|let) (\w+)/.exec(l)?.[1] ?? "";
  const used = top
    .filter(plain)
    .some((l) => consts.some((c) => new RegExp(`\\b${declared(l)}\\b`).test(c)));
  const [first, second] = used
    ? [top.filter(plain), [...consts, ...top.filter((l) => !plain(l))]]
    : [consts, top];
  // A function that throws nothing (C++, `noexcept`, `throw()`, a destructor's own) that a C++
  // exception leaves: the program ends (std::terminate), its body and initializers a try's.
  // Another that one leaves: its frame freed as the exception goes on, as a return frees it.
  // (The entry's lines are one line of the text, an empty one where there are none: the form the
  // shaved libraries under atoms/ are written in, which their tests compare by text.)
  let raised = [entry.join("\n"), ...lines];
  if (unwinding && nonThrowing(fn.type?.qualType ?? "")) {
    externals.add("abort");
    noteExternal("abort", ABORT_SIGNATURE);
    raised = [
      "try {",
      ...raised,
      '} catch (__ykLeaving) { if (typeof __ykLeaving === "number") abort(); throw __ykLeaving; }',
    ];
  } else if (unwinding && frame.length > 0)
    raised = [
      "try {",
      ...raised,
      `} catch (__ykLeaving) { if (typeof __ykLeaving === "number") { ${[...frame]
        .reverse()
        .map((a) => `__ykFree(${a});`)
        .join(" ")} } throw __ykLeaving; }`,
    ];
  return unhideCalls(
    `export function f(${sig}): ${tsType(result)} {\n${first.join("\n")}\n${second.join("\n")}\n${raised.join("\n")}\n}`,
    new Set(names.values()),
  );
}

/**
 * A local that hides a function the text calls, renamed (#2895). A member function called
 * (`X.msd()`) is written as the function `msd(X)`, and its key is chosen as the call is written,
 * after the local is named: V8's `BasePowerOfTwo` was written `let msd = msd(__this);`, which
 * throws where it runs. Such a local is `msd_v`, as one named like a function the body names is
 * from the start; no other text changes.
 */
function unhideCalls(text: string, locals: ReadonlySet<string>): string {
  let out = text;
  for (const name of locals) {
    if (!/^[A-Za-z_]\w*$/.test(name)) continue;
    if (!new RegExp(`(?:^|\\n)(?:let|const) ${name} =`).test(out)) continue;
    if (!new RegExp(`(?<![\\w$.])${name}\\(`).test(out)) continue;
    let renamed = `${name}_v`;
    for (let n = 2; new RegExp(`(?<![\\w$])${renamed}(?![\\w$])`).test(out); n++)
      renamed = `${name}_v${n}`;
    out = out.replace(new RegExp(`(?<![\\w$.])${name}(?![\\w$])(?!\\()`, "g"), renamed);
  }
  return out;
}

const tsType = (t: CType): string =>
  t.k === "f64" ||
  t.k === "f32" ||
  t.k === "i32" ||
  t.k === "u32" ||
  narrow(t) ||
  t.k === "ptr" ||
  t.k === "rec"
    ? "number"
    : wide(t)
      ? "bigint"
      : t.k === "bool"
        ? "boolean"
        : t.k === "arr"
          ? `${tsType(t.of)}[]`
          : "void";

/**
 * A variadic function type's number of named parameters (`int (const char *, ...)` has 1), or
 * undefined when the type is not variadic.
 */
function variadicParams(type: string): number | undefined {
  const m = /\(([^()]*(?:\([^()]*\)[^()]*)*)\)\s*$/.exec(type.replace(/\s*noexcept\b.*$/, ""));
  if (m === null || !/\.\.\.\s*$/.test(m[1] as string)) return undefined;
  let depth = 0;
  let count = 0;
  for (const c of (m[1] as string).replace(/,?\s*\.\.\.\s*$/, "")) {
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "," && depth === 0) count++;
  }
  return (m[1] as string).replace(/,?\s*\.\.\.\s*$/, "").trim() === "" ? 0 : count + 1;
}

function stripParens(e: ClangNode): ClangNode {
  let n = e;
  while (n.kind === "ParenExpr" && n.inner?.[0] !== undefined) n = n.inner[0];
  return n;
}

function stripCasts(e: ClangNode): ClangNode {
  let n = e;
  while (
    (n.kind === "ImplicitCastExpr" ||
      n.kind === "ParenExpr" ||
      n.kind === "ConstantExpr" ||
      ((n.kind === "CStyleCastExpr" ||
        n.kind === "CXXConstCastExpr" ||
        n.kind === "CXXStaticCastExpr") &&
        (n.castKind === "NoOp" || n.castKind === "BitCast"))) &&
    n.inner?.[0] !== undefined
  )
    n = n.inner[0];
  return n;
}

/** The labels inside a loop or switch of `s` (at any depth). */
function loopLabels(s: ClangNode, inLoop = false, out: string[] = []): string[] {
  if (s.kind === "LabelStmt" && inLoop) out.push((s as { declId?: string }).declId ?? "");
  const loop = ["ForStmt", "WhileStmt", "DoStmt", "SwitchStmt"].includes(s.kind);
  for (const k of s.inner ?? []) loopLabels(k, inLoop || loop, out);
  return out;
}

function gotosTo(s: ClangNode, label: string): boolean {
  if (s.kind === "GotoStmt" && (s as { targetLabelDeclId?: string }).targetLabelDeclId === label)
    return true;
  return (s.inner ?? []).some((c) => gotosTo(c, label));
}
/** Whether a goto to the label is inside a loop or switch below `s`. */
function gotoInLoop(s: ClangNode, label: string, inLoop: boolean): boolean {
  if (s.kind === "GotoStmt" && (s as { targetLabelDeclId?: string }).targetLabelDeclId === label)
    return inLoop;
  const loop = ["ForStmt", "WhileStmt", "DoStmt", "SwitchStmt"].includes(s.kind);
  return (s.inner ?? []).some((c) => gotoInLoop(c, label, inLoop || loop));
}

const normType = (t: string): string => t.replace(/\s+/g, " ").trim();

/**
 * Whether every goto to `label` inside `s` is the last thing `s` does when it runs: the last
 * statement of each block it is in, through ifs, never inside a loop or switch.
 */
function gotosInTail(s: ClangNode, label: string): boolean {
  if (s.kind === "GotoStmt") return true;
  if (!gotosTo(s, label)) return true;
  const kids = s.inner ?? [];
  switch (s.kind) {
    case "CompoundStmt":
      return (
        kids.slice(0, -1).every((k) => !gotosTo(k, label)) &&
        gotosInTail(kids[kids.length - 1] as ClangNode, label)
      );
    case "IfStmt":
      return (
        !gotosTo(kids[0] as ClangNode, label) && kids.slice(1).every((k) => gotosInTail(k, label))
      );
    case "LabelStmt":
      return gotosInTail(kids[0] as ClangNode, label);
    default:
      return false;
  }
}

/**
 * The places a switch's dispatch enters its body (SwitchStmt), in order, when a case label is
 * inside a statement of the body, a goto in the body names a label of it, or one leaves it: the case labels
 * (not those of a switch inside), and the labels gotos in the body name (not inside a loop or
 * switch of it). None when every case label is one of the body's own statements.
 */
function dispatchTargets(
  body: ClangNode,
  /** Labels entered from outside the body (see deepFlags), targets as a goto's are. */
  entered: ReadonlySet<string> = new Set(),
): ClangNode[] {
  const gotos = new Set<string>();
  const collect = (s: ClangNode): void => {
    if (s.kind === "GotoStmt")
      gotos.add((s as { targetLabelDeclId?: string }).targetLabelDeclId ?? "");
    for (const k of s.inner ?? []) collect(k);
  };
  collect(body);
  // A loop of the body a goto from outside it enters (QuickJS's js_parse_export, `goto fail1`
  // from one case into the loop of another): dispatched into, with every label a goto in the
  // body names inside it (its body is dispatched, see guarded).
  const isLoop = (s: ClangNode): boolean => ["ForStmt", "WhileStmt", "DoStmt"].includes(s.kind);
  const enteredLoops = new Set<ClangNode>();
  {
    const findLoops = (s: ClangNode): void => {
      if (s.kind === "SwitchStmt") return;
      if (isLoop(s)) {
        const inside = new Set<string>();
        const own = (n: ClangNode): void => {
          if (n.kind === "LabelStmt") inside.add((n as { declId?: string }).declId ?? "");
          for (const k of n.inner ?? []) own(k);
        };
        own(s);
        const from = new Set<string>();
        const outside = (n: ClangNode): void => {
          if (n === s) return;
          if (n.kind === "GotoStmt")
            from.add((n as { targetLabelDeclId?: string }).targetLabelDeclId ?? "");
          for (const k of n.inner ?? []) outside(k);
        };
        outside(body);
        if ([...from].some((l) => inside.has(l))) enteredLoops.add(s);
        return;
      }
      for (const k of s.inner ?? []) findLoops(k);
    };
    findLoops(body);
  }
  const out: ClangNode[] = [];
  let nested = false;
  const walk = (s: ClangNode, inLoop: boolean, top: boolean): void => {
    if (s.kind === "SwitchStmt") return;
    const isCase = s.kind === "CaseStmt" || s.kind === "DefaultStmt";
    if (isCase) {
      out.push(s);
      if (!top) nested = true;
    }
    const id = (s as { declId?: string }).declId ?? "";
    if (s.kind === "LabelStmt" && !inLoop && (gotos.has(id) || entered.has(id))) {
      out.push(s);
      nested = true;
    }
    const loop = isLoop(s) && !enteredLoops.has(s);
    const kids = s.inner ?? [];
    kids.forEach((k, i) =>
      walk(k, inLoop || loop, top && (isCase || s.kind === "LabelStmt") && i === kids.length - 1),
    );
  };
  if (body.kind === "CompoundStmt") for (const k of body.inner ?? []) walk(k, false, true);
  else walk(body, false, false);
  // A goto out of the body (not from a loop or switch inside it) is a jump the lifter cannot carry
  // out of a switch: dispatched too, the goto is a jump code made after it.
  const labels = new Set<string>();
  const ownLabels = (s: ClangNode): void => {
    if (s.kind === "LabelStmt") labels.add((s as { declId?: string }).declId ?? "");
    for (const k of s.inner ?? []) ownLabels(k);
  };
  ownLabels(body);
  const out_ = (s: ClangNode): boolean => {
    if (["ForStmt", "WhileStmt", "DoStmt", "SwitchStmt"].includes(s.kind)) return false;
    if (s.kind === "GotoStmt")
      return !labels.has((s as { targetLabelDeclId?: string }).targetLabelDeclId ?? "");
    return (s.inner ?? []).some(out_);
  };
  if (body.kind === "CompoundStmt" && (body.inner ?? []).some(out_)) nested = true;
  return nested ? out : [];
}

/**
 * The labels a block's dispatch enters (see CompoundStmt), when a goto in the block names a
 * label inside one of its statements (not a loop or switch of it) that the block's own forms do
 * not reach: a branch's first label reached only from earlier statements (a forward goto into a
 * then branch) is the if's. None when no such goto.
 */
function blockTargets(block: ClangNode, all: boolean): ClangNode[] {
  const kids = block.inner ?? [];
  const gotos = new Map<string, number[]>(); // label id -> the indices of the children with gotos to it
  kids.forEach((k, i) => {
    const walk = (n: ClangNode): void => {
      if (n.kind === "GotoStmt") {
        const t = (n as { targetLabelDeclId?: string }).targetLabelDeclId ?? "";
        gotos.set(t, [...(gotos.get(t) ?? []), i]);
      }
      for (const c of n.inner ?? []) walk(c);
    };
    walk(k);
  });
  const labels: ClangNode[] = [];
  let nested = false;
  kids.forEach((k, i) => {
    const walk = (n: ClangNode, depth: number, firstOfThen: boolean): void => {
      // (Dispatched over all its labels: a loop's too, entered at the label, see guarded.)
      if (n.kind === "SwitchStmt") return;
      if (["ForStmt", "WhileStmt", "DoStmt"].includes(n.kind) && !all) return;
      if (n.kind === "LabelStmt") {
        const id = (n as { declId?: string }).declId ?? "";
        const from = gotos.get(id);
        if (from !== undefined) {
          labels.push(n);
          if (depth > 0 && !(firstOfThen && from.every((j) => j < i))) nested = true;
        }
      }
      const inner = n.inner ?? [];
      inner.forEach((c, ci) => {
        const then = n.kind === "IfStmt" && ci === 1;
        const first =
          then &&
          (c.kind === "LabelStmt" ||
            (c.kind === "CompoundStmt" && c.inner?.[0]?.kind === "LabelStmt"));
        walk(
          c,
          depth + (n.kind === "LabelStmt" ? 0 : 1),
          first || (firstOfThen && n.kind === "CompoundStmt" && ci === 0),
        );
      });
    };
    walk(k, 0, false);
  });
  return nested || all ? labels : [];
}

/** Whether `s` has a break or continue that leaves it (not one of a loop or switch inside it). */
function escapingJump(s: ClangNode, inSwitch = false): boolean {
  if (s.kind === "ContinueStmt") return true;
  if (s.kind === "BreakStmt") return !inSwitch;
  if (["ForStmt", "WhileStmt", "DoStmt"].includes(s.kind)) return false;
  const sw = inSwitch || s.kind === "SwitchStmt";
  return (s.inner ?? []).some((c) => escapingJump(c, sw));
}

function hasJump(s: ClangNode): boolean {
  if (s.kind === "BreakStmt" || s.kind === "ContinueStmt") return true;
  return (s.inner ?? []).some(hasJump);
}

/** A unit shaved: each function an atom's source, and what was refused, with the reason. */
/**
 * An error of the machine, not of the code raised: out of disk, memory or file descriptors. A
 * function whose raising failed with one is not refused (a refusal is kept, by YAKCC_UNIT_CACHE
 * among others); the unit fails.
 */
export function outOfResource(e: unknown): boolean {
  const code = (e as { code?: unknown } | null | undefined)?.code;
  return (
    typeof code === "string" && ["ENOSPC", "EDQUOT", "ENOMEM", "EMFILE", "ENFILE"].includes(code)
  );
}

export interface ShavedUnit {
  readonly atoms: ReadonlyMap<
    string,
    {
      readonly source: string;
      readonly externals: readonly string[];
      /** Its C signature (a function raised, not one written). */
      readonly signature?: CSignature;
      /** The signatures of what it calls that is not raised with it (see CCalls). */
      readonly calls?: CCalls;
    }
  >;
  readonly refused: ReadonlyMap<string, string>;
  /**
   * The variables with static storage the atoms use as module state, by key: a global by its name
   * (external linkage, shared by every unit), a file-scope `static` as `unit:name`, a static local
   * as `unit:function.name`. Only the unit that defines one has its definition.
   */
  readonly statics: ReadonlyMap<string, StaticDef>;
  /** Every static key the atoms reference (defined here or in another unit). */
  readonly staticRefs: ReadonlySet<string>;
  /** The unit's source file. */
  readonly file: string;
  /**
   * C++: the atoms that construct the unit's globals whose initializers run code
   * (`std::shared_ptr<PerProcessOptions> cli_options{new PerProcessOptions()}`), in their order
   * in the unit: what a program's startup runs (its `__cxx_global_var_init`s), after the C
   * library's (see c-link's runInitializers).
   */
  readonly initializers?: readonly string[];
  /**
   * The unit's file-scope asm (`__asm__(...)` outside any function: a `setjmp` written in
   * assembly), which no atom holds, as code generation emits it: each line, in order. Absent when
   * it has none.
   */
  readonly moduleAsm?: readonly string[];
  /**
   * The statics of `staticRefs` the unit declares weak and does not define
   * (`extern const int64_t yk_frame_count __attribute__((weak))`): a link that defines none leaves
   * each at address 0. Absent when there are none.
   */
  readonly weak?: readonly string[];
}

/**
 * Shave a C or C++ unit: the functions the filters select, and every function they call whose body
 * clang has (a header's inline function, a template's instance), each an atom. A callee with no body
 * is an external reference.
 */
export function shaveCUnit(
  file: string,
  filters: readonly string[],
  args: readonly string[] = [],
  clang = "clang++",
  /** The unit's name in the keys of its internal statics (by default, its file's base name). */
  unit: string = file.split("/").pop() ?? file,
  /** Globals to define as statics even if no function here uses them (another unit's state). */
  defineStatics: readonly string[] = [],
  /**
   * C++ of several units: each function keyed by its symbol (its mangled name), and one another
   * unit defines called by it, as a linker resolves them (see c-files).
   */
  bySymbol = false,
  /**
   * V8's public API as the runtime's leaves, never raised (isV8Api): node/src's. A shave of V8
   * itself raises the API's inline functions its own code calls (`v8::Maybe<T>::IsNothing`).
   */
  v8ApiLeaves = true,
  /**
   * The program is single-threaded: a `thread_local` variable is then a static, which it is in a
   * program of one thread. Otherwise an atom that uses one is refused (see `oneThread`).
   */
  singleThreaded = false,
  /**
   * Another unit of the program has a handler (C++): this one's blocks destroy their objects as
   * an exception leaves them, and its throws throw, though it catches nothing itself.
   */
  programCatches = false,
): ShavedUnit {
  // (The dumps it opens closed when it is done: a removed one holds its disk while open.)
  const opened = openIndexes.length;
  const temps = unitTemps.length;
  // (C++ exceptions are raised when the unit has a handler that can catch one: see `unwinding`.)
  const unwoundBefore = unwinding;
  const threadsBefore = oneThread;
  // (Not with -fno-exceptions: no exception is thrown.)
  // (C++ only: C has no exceptions. Not with -fno-exceptions: no exception is thrown.)
  unwinding =
    /\+\+$/.test(clang) &&
    !args.includes("-fno-exceptions") &&
    (programCatches || hasHandler(file));
  oneThread = singleThreaded;
  try {
    return shaveUnit(file, filters, args, clang, unit, defineStatics, bySymbol, v8ApiLeaves);
  } finally {
    unwinding = unwoundBefore;
    oneThread = threadsBefore;
    for (const dir of unitTemps.splice(temps)) rmSync(dir, { recursive: true, force: true });
    for (const ix of openIndexes.splice(opened)) {
      dumpsOpen.unregister(ix);
      keepSlices(ix);
      try {
        if (ix.fd >= 0) closeSync(ix.fd);
      } catch {
        // closed already
      }
    }
  }
}
/**
 * C++ exceptions, raised (#1364): a throw makes its object and throws it; a try's handlers catch
 * what they match; a block left by an exception destroys the objects it made. Set while a unit is
 * shaved whose source has a handler (`catch (`), or that of a program another unit of which has one
 * (shaveCFiles), which a program without one does not need: there a throw ends the program (abort,
 * as an uncaught exception does) and its code is as it was. Not with -fno-exceptions.
 */
let unwinding = false;
/**
 * The shave was told the program is single-threaded (#1564): a `thread_local` variable is one
 * static, as it is in a program of one thread. Unset, an atom that uses one is refused: the raised
 * code has one copy of the variable where a program of several threads has one per thread.
 */
let oneThread = false;
/** A variable declared `thread_local`, `_Thread_local` or `__thread` (clang's `tls`). */
const threadLocal = (n: ClangNode | undefined): boolean =>
  n !== undefined && (n as { tls?: string }).tls !== undefined;
const refuseThreadLocal = (n: ClangNode | undefined): void => {
  if (!oneThread && threadLocal(n))
    throw new RaiseCError(
      `the thread-local "${n?.name}": one per thread, and the shave was not told the program is single-threaded`,
    );
};
/** Whether a C or C++ file's source has a handler (`catch (`). */
export const hasHandler = (file: string): boolean => {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return false;
  }
  // (Not in a comment or a string or character literal: yk.c's comment `} catch (t) {` and its
  // message `.. handled with .catch(). ..` are no handler.)
  const code = text.replace(
    /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g,
    (m) => (m.startsWith("/") ? " " : '""'),
  );
  return /\bcatch\s*\(/.test(code);
};
/** clang's predefined macros for a compiler and its arguments, asked once (`-dM -E`). */
const macrosByCompile = new Map<string, string>();
/** A compile's options without its macro definitions and undefinitions (`-DX`, `-D X`, `-UX`). */
export function withoutMacroOptions(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "-D" || a === "-U") i++;
    else if (!/^-[DU]./.test(a)) out.push(a);
  }
  return out;
}
function predefinedMacros(clang: string, args: readonly string[]): string {
  const key = [clang, ...args].join("\0");
  let macros = macrosByCompile.get(key);
  if (macros === undefined) {
    macros = execFileSync(
      clang,
      [...args, "-dM", "-E", "-x", /\+\+$/.test(clang) ? "c++" : "c", "/dev/null"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    macrosByCompile.set(key, macros);
  }
  return macros;
}
/** The indexes open, in the order opened (see shaveCUnit). */
const openIndexes: UnitIndex[] = [];
/** Directories a unit's shave made (its precompiled header), removed when it is done. */
const unitTemps: string[] = [];

function shaveUnit(
  file: string,
  filters: readonly string[],
  args: readonly string[],
  clang: string,
  unit: string,
  defineStatics: readonly string[],
  bySymbol: boolean,
  v8ApiLeaves: boolean,
): ShavedUnit {
  // A large unit (an amalgamation), and any C++ one, is dumped once and indexed by declaration id;
  // a small C one, filtered per name.
  const preprocessed =
    /\+\+$/.test(clang) || statSync(file).size > 2_000_000
      ? undefined
      : execFileSync(clang, [...args, "-E", file], {
          encoding: "utf8",
          maxBuffer: 1 << 30,
          stdio: ["ignore", "pipe", "ignore"],
        });
  const large = preprocessed === undefined || preprocessed.length > 200_000;
  // (A target other than the host's may be ILP32: 32-bit arm, i386. Asked of clang.)
  // (Its predefined macros: its pointer width and how it passes variable arguments.)
  const macros = predefinedMacros(clang, args);
  const pointer32 =
    args.some((a) => /^(?:--target=|-target$|--target$|-m32$|-arch$)/.test(a)) &&
    /#define __SIZEOF_POINTER__ 4\b/.test(macros);
  // (How variable arguments are passed is the target's: a -D or -U changes a macro, not the
  // calling convention. CORE-MATH's fixture undefines __x86_64__ for its portable paths, #2398.)
  const vaModel = vaModelOf(predefinedMacros(clang, withoutMacroOptions(args)));
  const indexed = large ? indexUnit(clang, args, file) : undefined;
  // The unit's LLVM IR, once, when a constexpr constant's value is needed (constexprValue).
  let globalsIR: Map<string, string> | undefined;
  const constantValues = new Map<string, bigint | undefined>();
  unitConstantValue = (mangled) => {
    if (constantValues.has(mangled)) return constantValues.get(mangled);
    let v: bigint | undefined;
    const dir = mkdtempSync(join(tmpdir(), "yakcc-constant-"));
    try {
      const name = execFileSync("c++filt", [mangled], { encoding: "utf8" }).trim();
      const probe = join(dir, `probe${extname(file) || ".cpp"}`);
      writeFileSync(
        probe,
        `#include ${JSON.stringify(resolvePath(file))}\nextern "C" const long long __yk_value = (long long)(${name});\n`,
      );
      const ir = execFileSync(clang, [...args, "-S", "-emit-llvm", "-O0", "-o", "-", probe], {
        encoding: "utf8",
        maxBuffer: 1 << 30,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const m = /^@__yk_value = (?:[a-z_]+ )*constant i64 (-?\d+)/m.exec(ir);
      v = m === null ? undefined : BigInt(m[1] as string);
    } catch {
      v = undefined;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    constantValues.set(mangled, v);
    return v;
  };
  unitConstantIR = (mangled) => {
    if (globalsIR === undefined) {
      globalsIR = new Map();
      try {
        const ir = clangCached(clang, args, file, [
          ...args,
          "-S",
          "-emit-llvm",
          "-O0",
          "-o",
          "-",
          file,
        ]);
        const global = /^@([\w.$]+) = (?:[a-z_]+ )*constant (.*?)(?:, align \d+)?$/gm;
        for (let m = global.exec(ir); m !== null; m = global.exec(ir))
          globalsIR.set(m[1] as string, m[2] as string);
      } catch {
        // (No IR: each constant's initializer is raised.)
      }
    }
    return globalsIR.get(mangled);
  };
  unitTemplateParams = (name, count) => {
    if (indexed === undefined) return undefined;
    let found: string[] | undefined;
    for (const d of indexed.byName.get(name) ?? []) {
      if (d.kind !== "VarTemplateDecl") continue;
      const params = (readDecl(indexed, d).inner ?? [])
        .filter((k) =>
          /^(?:TemplateTypeParm|NonTypeTemplateParm|TemplateTemplateParm)Decl$/.test(k.kind),
        )
        .map((k) => k.name ?? "");
      if (params.length !== count) continue;
      if (found !== undefined && found.join(",") !== params.join(",")) return undefined;
      found = params;
    }
    return found;
  };
  let includes: string[] | undefined;
  unitIncludes = () => {
    if (includes === undefined) {
      try {
        // (`clang -M`: a make rule, the object's prerequisites, the unit then its headers.)
        const rule = execFileSync(clang, [...args, "-M", file], {
          encoding: "utf8",
          maxBuffer: 1 << 28,
          stdio: ["ignore", "pipe", "ignore"],
        });
        includes = rule
          .replace(/\\\n/g, " ")
          .replace(/^[^:]*:/, "")
          .split(/\s+/)
          .filter((f) => f !== "");
      } catch {
        includes = [];
      }
    }
    return includes;
  };
  const traits = new Map<string, boolean | undefined>();
  unitTraitValue = (trait) => {
    if (traits.has(trait)) return traits.get(trait);
    // The unit, then an array whose size is the trait's value: its type in clang's dump. In an
    // explicit instance of a template of the trait's types, where C++ does not check access: a
    // class's private type (`std::deque<TranslatedState::ObjectPosition>`'s `value_type`).
    const m = TRAIT_TEXT.exec(trait);
    const types = m === null ? [] : topLevelArguments(m[2] as string);
    const dir = mkdtempSync(join(tmpdir(), "yakcc-trait-"));
    let v: boolean | undefined;
    try {
      const probe = join(dir, `probe${extname(file) || ".cpp"}`);
      const params = types.map((_, i) => `class __YkT${i}`).join(", ");
      const used = types.map((_, i) => `__YkT${i}`).join(", ");
      writeFileSync(
        probe,
        m === null
          ? `#include ${JSON.stringify(resolvePath(file))}\nint __yk_trait[(${trait}) ? 1 : 2];\n`
          : `#include ${JSON.stringify(resolvePath(file))}\n` +
              `template <${params}> struct __yk_trait { int __yk_trait_v[(${m[1]}(${used})) ? 1 : 2]; };\n` +
              `template struct __yk_trait<${types.join(", ")}>;\n`,
      );
      const dump = execFileSync(
        clang,
        [
          ...args,
          "-fsyntax-only",
          "-Xclang",
          "-ast-dump=json",
          "-Xclang",
          "-ast-dump-filter=__yk_trait",
          probe,
        ],
        { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"] },
      );
      const size = /"qualType":\s*"int\[([12])\]"/.exec(dump)?.[1];
      v = size === "1" ? true : size === "2" ? false : undefined;
    } catch {
      v = undefined;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    traits.set(trait, v);
    return v;
  };
  unitStaticMember = (record, member) => {
    if (indexed === undefined) return undefined;
    const bare =
      record
        .replace(/^(?:struct|class|union) /, "")
        .split("::")
        .pop() ?? record;
    for (const d of indexed.byName.get(member) ?? []) {
      if (d.kind !== "VarDecl" || d.parent === undefined) continue;
      const owner = indexed.byId.get(d.parent);
      if (owner === undefined || !RECORD_KINDS.has(owner.kind) || owner.name !== bare) continue;
      return {
        kind: "DeclRefExpr",
        type: { qualType: `const ${record.replace(/^(?:struct|class|union) /, "")}` },
        valueCategory: "lvalue",
        referencedDecl: {
          id: d.id,
          kind: "VarDecl",
          name: member,
          type: { qualType: `const ${record.replace(/^(?:struct|class|union) /, "")}` },
        },
      } as unknown as ClangNode;
    }
    return undefined;
  };
  unitFile = file;
  isCxxUnit = /\+\+$/.test(clang) || /\.(cc|cpp|cxx)$/.test(file);
  let emptyAsm: Set<string> | undefined;
  unitEmptyAsm = () => {
    if (emptyAsm === undefined) {
      emptyAsm = new Set();
      const bad = new Set<string>();
      let current: string | undefined;
      for (const line of unitIR().split("\n")) {
        const def = /^define .*?@("?)([^\s("]+)\1\(/.exec(line);
        if (def !== null) current = def[2] as string;
        else if (line === "}") current = undefined;
        else if (current !== undefined && /\basm\b/.test(line)) {
          if (/\basm (?:sideeffect )?(?:alignstack )?(?:inteldialect )?""/.test(line))
            emptyAsm.add(current);
          else bad.add(current);
        }
      }
      for (const b of bad) emptyAsm.delete(b);
    }
    return emptyAsm;
  };
  const isCxx = /\+\+$/.test(clang) || /\.(cc|cpp|cxx)$/.test(file);
  // The roots, as the filters name them; in an indexed unit, the index's own nodes (its ids).
  // (C++: a filter can be a symbol, the mangled name another unit calls a function by.)
  const symbolRoots = indexed === undefined ? [] : filters.filter((f) => indexed.byMangled.has(f));
  const roots = clangFunctions(
    file,
    filters.filter((f) => !symbolRoots.includes(f)),
    args,
    clang,
  );
  // A root whose tree is longer than a string (a lowered function of megabytes: clang's JSON is
  // hundreds of times its text) is refused on its own, as a function the unit cannot raise; the
  // unit's other functions are still raised (#2150: one of V8's atoms' module of 15,327 refused it
  // whole).
  const oversizedRoots = new Map<string, string>();
  const readRoot = (name: string, d: IndexedDecl): ClangNode | undefined => {
    try {
      return readDecl(indexed as UnitIndex, d);
    } catch (e) {
      if (!(e instanceof RaiseCError) || !/longer than a string/.test(e.message)) throw e;
      oversizedRoots.set(name, e.message);
      return undefined;
    }
  };
  for (const f of symbolRoots) {
    const n = readRoot(f, indexed?.byMangled.get(f) as IndexedDecl);
    if (n !== undefined) roots.set(f, n);
  }
  if (indexed !== undefined)
    for (const [name, fn] of roots) {
      const m = (fn as { mangledName?: string }).mangledName;
      const def =
        (m !== undefined ? indexed.byMangled.get(m) : undefined) ??
        (indexed.byName.get(name) ?? []).find((d) => d.body && FUNCTION_KINDS.has(d.kind));
      if (def === undefined) continue;
      const n = readRoot(name, def);
      if (n !== undefined) roots.set(name, n);
      else roots.delete(name);
    }
  const dumps = new Map<string, ClangNode[]>();
  const found = new Map<string, ClangNode>(); // key -> declaration
  const keyOf = new Map<string, string>(); // name + type -> key
  const sig = (name: string, type: string): string => `${name} :: ${normType(type)}`;
  const keyBySymbol = new Map<string, string>(); // mangled name -> key (template instances)
  const keyById = new Map<string, string>(); // declaration id (an indexed unit's) -> key
  // (A root clang's filter matched by part of its name, not asked for by it: a C static one's key
  // is its unit's, as it is when a call reaches it. `mixed` dumps `static mixed64` too, #2259.)
  const rootSuffix = (unit.split("/").pop() ?? unit).replace(/\.\w+$/, "").replace(/\W/g, "_");
  for (const [name, fn] of roots) {
    const key =
      !isCxx && fn.storageClass === "static" && !filters.includes(name)
        ? `${ident(name)}__${rootSuffix}`
        : name;
    found.set(key, fn);
    keyOf.set(sig(name, fn.type?.qualType ?? ""), key);
    keyBySymbol.set(symbolOf(fn), key);
    if (fn.id !== undefined) keyById.set(fn.id, key);
  }
  // The unit's calls by caller, as code generation emits them (no inlining): each callee's symbol.
  let calls: Map<string, string[]> | undefined;
  let irText: string | undefined;
  const unitIR = (): string => {
    irText ??= clangCached(clang, args, file, [
      ...args,
      "-S",
      "-emit-llvm",
      "-O0",
      "-Xclang",
      "-disable-llvm-passes",
      "-o",
      "-",
      file,
    ]);
    return irText;
  };
  const irCalls = (caller: string): string[] => {
    if (calls === undefined) {
      calls = new Map();
      const ir = unitIR();
      let current: string[] | undefined;
      for (const line of ir.split("\n")) {
        const def = /^define .*?@("?)([^\s("]+)\1\(/.exec(line);
        if (def !== null) {
          current = [];
          calls.set(def[2] as string, current);
        } else if (line === "}") current = undefined;
        else if (current !== undefined) {
          const call = /\b(?:call|invoke) [^@]*@("?)([^\s("]+)\1\(/.exec(line);
          if (call !== null) current.push(call[2] as string);
        }
      }
    }
    return calls.get(caller) ?? [];
  };
  /** The unit's top-level declarations in order, each parsed in turn (an indexed unit's). */
  const eachDecl = function* (kinds?: ReadonlySet<string>): Generator<ClangNode> {
    if (indexed === undefined) {
      yield wholeUnit();
      return;
    }
    for (let i = 0; i < indexed.decls.length; i++)
      if (kinds === undefined || kinds.has((indexed.decls[i] as IndexedDecl).kind))
        yield readDecl(indexed, indexed.decls[i] as IndexedDecl);
  };
  const dumpOf = (name: string): ClangNode[] => {
    let nodes = dumps.get(name);
    if (nodes === undefined && indexed !== undefined) {
      nodes = (indexed.byName.get(name) ?? []).map((d) => readDecl(indexed, d));
      dumps.set(name, nodes);
    }
    if (nodes === undefined) {
      nodes = [];
      const json = clangDump(
        clang,
        [
          ...args,
          "-fsyntax-only",
          "-Xclang",
          "-ast-dump=json",
          "-Xclang",
          `-ast-dump-filter=${name}`,
          file,
        ],
        { args, file },
      );
      let i = 0;
      while (i < json.length) {
        while (i < json.length && /\s/.test(json[i] as string)) i++;
        if (i >= json.length) break;
        const [node, next] = readJsonValue(json, i);
        i = next;
        nodes.push(node as ClangNode);
      }
      dumps.set(name, nodes);
    }
    return nodes;
  };
  /**
   * The declarations of a name that may hold a declaration of that name other than a class: no
   * member of a class has the class's name, so its classes are not read (a class's dump can be
   * past a string's length to read, V8's `Builtins` at 1 GB).
   */
  /**
   * An alias template a class template declares, with the class's parameters in its type: those
   * parameters replaced by the arguments of the class's instance in the function's scope
   * (`localScopes`). Undefined when it is not a member of a class template, or no instance of that
   * class is in scope (its type then names the parameters, and is refused where it is used).
   */
  const memberAliasOfInstance = (alias: ClangNode, t: string): string | undefined => {
    if (indexed === undefined || alias.id === undefined) return undefined;
    const record = indexed.byId.get(alias.id)?.parent;
    const recordDecl = record === undefined ? undefined : indexed.byId.get(record);
    if (recordDecl === undefined) return undefined;
    const template = dumpOf(recordDecl.name).find(
      (d) =>
        d.kind === "ClassTemplateDecl" &&
        (d.inner ?? []).some((c) => c.kind === "CXXRecordDecl" && c.id === record),
    );
    if (template === undefined) return undefined;
    const params = (template.inner ?? [])
      .filter((c) => c.kind === "TemplateTypeParmDecl" || c.kind === "NonTypeTemplateParmDecl")
      .map((c) => c.name ?? "");
    if (params.some((p) => p === "")) return undefined;
    const pattern = new RegExp(`\\b(${params.join("|")})\\b`, "g");
    if (!pattern.test(t)) return undefined;
    for (const scope of localScopes) {
      const lt = scope.indexOf("<");
      if (lt < 0 || !scope.endsWith(">")) continue;
      if ((scope.slice(0, lt).split("::").pop() ?? "") !== recordDecl.name) continue;
      const args = splitTemplateArgs(scope.slice(lt + 1, -1));
      if (args.length !== params.length) continue;
      return t.replace(pattern, (p) => args[params.indexOf(p)] as string);
    }
    return undefined;
  };
  // (Its callers look for a typedef or an enumeration of the name, which a namespace of that name
  // never is: one is not read, V8's `namespace v8` blocks, a gigabyte of clang's tree in a unit.)
  const dumpOfNotClasses = (name: string): ClangNode[] =>
    indexed === undefined
      ? dumpOf(name)
      : (indexed.byName.get(name) ?? [])
          .filter(
            (d) =>
              !RECORD_KINDS.has(d.kind) &&
              d.kind !== "ClassTemplateDecl" &&
              d.kind !== "NamespaceDecl",
          )
          .map((d) => readDecl(indexed, d));
  /** The definitions of a name and type: more than one when template instances share them. */
  const candidates = new Map<string, ClangNode[]>();
  const lookup = (c: Callee): { decl: ClangNode | undefined; ambiguous: boolean } => {
    let all = candidates.get(sig(c.name, c.type));
    if (all === undefined) {
      const hits: ClangNode[] = [];
      const walk = (n: ClangNode): void => {
        if (
          (n.kind === "FunctionDecl" || n.kind === "CXXMethodDecl") &&
          n.name === c.name &&
          normType(n.type?.qualType ?? "") === c.type &&
          body(n) !== undefined
        ) {
          if (!hits.some((h) => symbolOf(h) === symbolOf(n))) hits.push(n);
          return;
        }
        for (const k of n.inner ?? []) walk(k);
      };
      for (const n of dumpOf(c.name)) walk(n);
      all = hits;
      candidates.set(sig(c.name, c.type), all);
    }
    if (all.length <= 1 || c.at === undefined) return { decl: all[0], ambiguous: all.length > 1 };
    // Template instances alike in name and type: the one this call calls, by the IR.
    const length = String(c.name.length);
    const called = irCalls(c.at.caller).filter((s) => s.includes(`${length}${c.name}`))[c.at.index];
    const decl = all.find((d) => symbolOf(d) === called);
    // (One the unit does not define: another unit's, by its symbol, not one alike here.
    // `Heap::GetRandomMmapAddr` calling the namespace's, in allocation.cc.)
    if (decl === undefined && called !== undefined && calls?.has(called) === false)
      return { decl: undefined, ambiguous: true };
    if (decl === undefined)
      throw new RaiseCError(
        `the instance of ${c.name} a call calls (${called ?? "not in the IR"})`,
      );
    return { decl, ambiguous: true };
  };
  /**
   * A function's key. A static function's name is its unit's alone (strtol.c's strtox is not
   * strtod.c's): its key carries the unit's. C++: its symbol, the mangled name, by which another
   * unit names it as a linker does (one of internal linkage, the unit's too).
   */
  const unitSuffix = (unit.split("/").pop() ?? unit).replace(/\.\w+$/, "").replace(/\W/g, "_");
  const keyBase = (decl: ClangNode, name: string): string => {
    const m = (decl as { mangledName?: string }).mangledName;
    if (bySymbol && isCxx && m !== undefined && m !== name)
      return decl.storageClass === "static" || /_GLOBAL__N/.test(m) ? `${m}__${unitSuffix}` : m;
    return decl.kind === "FunctionDecl" && decl.storageClass === "static"
      ? `${ident(name)}__${unitSuffix}`
      : ident(name);
  };
  const resolve: CalleeResolver = (c) => {
    // An indexed unit: the declaration the reference names, through its redeclarations.
    if (indexed !== undefined && c.id !== undefined) {
      const byId = keyById.get(c.id);
      if (byId !== undefined) return byId;
      const def = definitionIn(indexed, c.id);
      if (def !== undefined) {
        const already = keyById.get(def.id);
        if (already !== undefined) {
          keyById.set(c.id, already);
          return already;
        }
        const decl = readDecl(indexed, def);
        if (v8ApiLeaves && isV8Api(symbolOf(decl))) return undefined;
        const base = keyBase(decl, c.name);
        let key = base;
        for (let n = 2; found.has(key); n++) key = `${base}_${n}`;
        found.set(key, decl);
        keyById.set(c.id, key);
        keyById.set(def.id, key);
        keyBySymbol.set(symbolOf(decl), key);
        return key;
      }
    }
    // (The declaration the reference names, of a symbol the unit does not define: its own, not a
    // function alike in name and type that the unit does define, `NoHeap::operator new` for
    // `Malloced::operator new`; another unit's, by its symbol.)
    const named = indexed !== undefined && c.id !== undefined ? symbolIn(indexed, c.id) : undefined;
    const known = keyOf.get(sig(c.name, c.type));
    const { decl, ambiguous } = lookup(c);
    if (named !== undefined && decl !== undefined && symbolOf(decl) !== named) return undefined;
    if (!ambiguous && known !== undefined) return known;
    if (decl === undefined || (v8ApiLeaves && isV8Api(symbolOf(decl)))) return undefined;
    const bySymbol = keyBySymbol.get(symbolOf(decl));
    if (bySymbol !== undefined) return bySymbol;
    const base = keyBase(decl, c.name);
    let key = base;
    for (let n = 2; found.has(key); n++) key = `${base}_${n}`;
    found.set(key, decl);
    keyBySymbol.set(symbolOf(decl), key);
    if (!ambiguous) keyOf.set(sig(c.name, c.type), key);
    return key;
  };
  const resolveGlobal: GlobalResolver = (name, type, id) => {
    // An indexed unit: the declaration the reference names (a class template instance's static
    // member, not its pattern's), through its redeclarations, the one with an initializer.
    if (indexed !== undefined && id !== undefined && indexed.byId.has(id)) {
      let first = id;
      for (let g = 0; indexed.previous.has(first) && g < 1000; g++)
        first = indexed.previous.get(first) as string;
      for (let at: string | undefined = first, g = 0; at !== undefined && g < 1000; g++) {
        const d = indexed.byId.get(at);
        if (d !== undefined && d.kind === "VarDecl") {
          const n = readDecl(indexed, d);
          if (initOf(n) !== undefined) return n;
        }
        at = indexed.next.get(at);
      }
    }
    const nodes = dumpOf(name);
    let hit: ClangNode | undefined;
    const walk = (n: ClangNode, inFunction: boolean): void => {
      if (hit !== undefined) return;
      if (
        n.kind === "VarDecl" &&
        !inFunction &&
        n.name === name &&
        normType(n.type?.qualType ?? "") === type &&
        initOf(n) !== undefined
      ) {
        hit = n;
        return;
      }
      const fn = n.kind === "FunctionDecl" || n.kind === "CXXMethodDecl";
      for (const k of n.inner ?? []) walk(k, inFunction || fn);
    };
    for (const n of nodes) walk(n, false);
    return hit;
  };
  /**
   * A class's definition by its record type (`struct v8::base::Magic<uint32_t>`): the record of
   * its name; a class template's instance, the one with its arguments.
   */
  const foundRecords = new Map<string, ClangNode | undefined>();
  // A class local to the function being raised (or to the function whose local class's member
  // is being raised), by its name alone: that one, not another class of the name.
  const localRecord = (record: string): ClangNode | undefined => {
    if (indexed === undefined || raisingFn?.id === undefined) return undefined;
    // (Spelled with the namespace its function is in, `std::__cxx11::_Guard`: its last name.)
    const spelled = record.replace(/^(struct|class|union) /, "");
    if (!/^(?:[A-Za-z_]\w*::)*[A-Za-z_]\w*$/.test(spelled)) return undefined;
    const name = spelled.split("::").pop() as string;
    const scopes = new Set<string>();
    for (
      let at: IndexedDecl | undefined = indexed.byId.get(raisingFn.id), k = 0;
      at && k < 8;
      k++
    ) {
      if (at.owner !== undefined) scopes.add(at.owner);
      if (FUNCTION_KINDS.has(at.kind) && at.id !== undefined) scopes.add(at.id);
      at = at.parent === undefined ? undefined : indexed.byId.get(at.parent);
    }
    const hits = (indexed.byName.get(name) ?? []).filter(
      (d) => RECORD_KINDS.has(d.kind) && d.owner !== undefined && scopes.has(d.owner),
    );
    for (const d of hits) {
      const n = readDecl(indexed, d);
      if ((n as { completeDefinition?: boolean }).completeDefinition === true) return n;
    }
    return undefined;
  };
  const findRecord = (record: string): ClangNode | undefined => {
    if (indexed === undefined) return undefined;
    // (Once per record type: each candidate is read from the dump and parsed, and V8's classes
    // have thousands of instances.)
    if (foundRecords.has(record)) return foundRecords.get(record);
    const found = findRecordUncached(record);
    foundRecords.set(record, found);
    return found;
  };
  // A lambda's closure class, by its type's name (`class (lambda at f.cc:3:42)`): the class of the
  // LambdaExpr of that type, in the function it is in (indexed, unnamed). Read once.
  let lambdaClasses: Map<string, ClangNode> | undefined;
  const lambdaClass = (record: string): ClangNode | undefined => {
    if (indexed === undefined) return undefined;
    if (lambdaClasses === undefined) {
      lambdaClasses = new Map();
      const owners = new Set<string>();
      for (const d of indexed.byId.values())
        if (d.name === "" && RECORD_KINDS.has(d.kind) && d.owner !== undefined) owners.add(d.owner);
      const found = lambdaClasses;
      const walk = (n: ClangNode): void => {
        if (n.kind === "LambdaExpr") {
          const cls = (n.inner ?? [])[0];
          const key = recordKey(parseRecordName(n.type?.qualType ?? ""));
          if (cls !== undefined && !found.has(key)) found.set(key, cls);
        }
        for (const k of n.inner ?? []) walk(k);
      };
      for (const o of owners) {
        const d = indexed.byId.get(o);
        if (d !== undefined) walk(readDecl(indexed, d));
      }
    }
    return lambdaClasses.get(recordKey(parseRecordName(record)));
  };
  /**
   * An enumerator spelled with its scopes, `v8::EXTERNAL` (V8's `VMState<v8::EXTERNAL>`), by its
   * value: of the enumerators of its name, those whose scopes (namespaces, classes, their enum's
   * name) end with the ones spelled; when they have one value. Undefined otherwise. (By its last
   * name alone it can be another enumeration's: V8 has more than one `EXTERNAL`.)
   */
  const qualifiedEnumerator = (spelled: string): bigint | undefined => {
    const written = spelled.trim().replace(/^::/, "");
    if (indexed === undefined || !/^(?:[A-Za-z_]\w*::)+[A-Za-z_]\w*$/.test(written))
      return undefined;
    const cut = written.lastIndexOf("::");
    const name = written.slice(cut + 2);
    const qual = written.slice(0, cut);
    const scopesOf = (d: IndexedDecl): string[] => {
      const classes: string[] = [];
      for (
        let up = d.parent === undefined ? undefined : indexed.byId.get(d.parent), k = 0;
        up !== undefined && RECORD_KINDS.has(up.kind) && k < 8;
        up = up.parent === undefined ? undefined : indexed.byId.get(up.parent), k++
      )
        classes.unshift(up.name);
      const outer = [namespacesOf(indexed, d), ...classes].filter((x) => x !== "").join("::");
      const e = enumOf(d);
      const own = e?.name ?? "";
      const inOwn = outer === "" ? own : `${outer}::${own}`;
      // (A scoped enumeration's, `enum class EmbedderStateTag { OTHER }`, is named only in it:
      // `v8::OTHER` is StateTag's.)
      if (e !== undefined && scopedEnum(e)) return [inOwn];
      return own === "" ? [outer] : [outer, inOwn];
    };
    const values = new Set(
      (indexed.byName.get(name) ?? [])
        .filter(
          (d) =>
            d.kind === "EnumConstantDecl" &&
            scopesOf(d).some((s) => s === qual || s.endsWith(`::${qual}`)),
        )
        .map((d) => enumValue(name, d.id)),
    );
    const [only] = values;
    return values.size === 1 ? only : undefined;
  };
  const findRecordUncached = (record: string): ClangNode | undefined => {
    if (indexed === undefined) return undefined;
    if (/^(?:class |struct )?\(lambda at [^()]*\)$/.test(record)) return lambdaClass(record);
    const bare = record.replace(/^(struct|class|union) /, "");
    // (An integer argument without its suffix: `256UL` is `256`; a bool as clang's dump has it,
    // `true` as -1 or 1.)
    const canon = (t: string): string => {
      // (An argument's tag as written, V8's `HashTable<class NameDictionary, ..>`: none.)
      const c = recordKey(
        t.replace(/^\s*((?:const |volatile )*)(?:struct|class|union|enum) /, "$1"),
      )
        .replace(/\s+/g, "")
        // (An enumeration's value as a cast, `(_Lock_policy)2U`: the number.)
        .replace(/^\([A-Za-z_][\w:]*\)(?=-?\d)/, "")
        .replace(/^(-?\d+)[uUlL]*$/, "$1")
        .replace(/^true$/, "1")
        .replace(/^false$/, "0")
        // (A declaration's, `&ures_close_78`: by its name.)
        .replace(/^&/, "");
      // (An enumerator, `__gnu_cxx::_S_atomic`, as the instance records it: its value. Spelled
      // with its scopes, by them; else by its name.)
      const scoped = qualifiedEnumerator(t);
      if (scoped !== undefined) return String(scoped);
      const e = /^[A-Za-z_]\w*$/.test(c) ? enumValue(c) : undefined;
      return e === undefined ? c : String(e);
    };
    // (A pack's arguments, a variadic template's, `tuple<void *&, unsigned long &>`: each.)
    const templateArgs = (node: ClangNode): ClangNode[] =>
      (node.inner ?? [])
        .filter((a) => a.kind === "TemplateArgument")
        .flatMap((a) => ((a as { isPack?: boolean }).isPack === true ? (a.inner ?? []) : [a]));
    const argsOf = (node: ClangNode): string[] =>
      templateArgs(node).map((a) => {
        const named = (a as { decl?: { name?: string } }).decl?.name;
        const v = canon(
          a.type?.qualType ?? named ?? String((a as { value?: unknown }).value ?? ""),
        );
        return v === "-1" && a.type === undefined ? "1" : v;
      });
    // The candidate whose arguments these are (a type spelled without its default arguments,
    // `basic_string_view<char>`: the ones it spells).
    // (An argument with its namespaces, as far as it is spelled with them: `fallback::ondemand::
    // object` is not `dom::object`.)
    const qualified = (t: string): string =>
      t
        .replace(/^(?:const |volatile )*(?:struct|class|union|enum) /, "")
        .replace(/\s+/g, "")
        .replace(/^::/, "");
    const qualArgsOf = (node: ClangNode): string[] =>
      templateArgs(node).map((a) => qualified(a.type?.qualType ?? ""));
    const pick = (from: Iterable<ClangNode>, name: string): ClangNode | undefined => {
      // (Read once: a generator's are read twice below.)
      const candidates = [...from];
      const lt = name.indexOf("<");
      const spelled = (
        lt < 0 ? [] : splitTemplateArgs(name.slice(lt + 1, name.lastIndexOf(">")))
      ).filter((a) => a.trim() !== "");
      // (Or spelled with a typedef, `StrongRootAllocator<Address>`: its type, as an instance's.)
      const wantAlias = spelled.map((a) => {
        const bare = a.trim().replace(/^(?:[A-Za-z_]\w*::)+/, "");
        const t = /^[A-Za-z_]\w*$/.test(bare) ? typedef(bare) : undefined;
        return canon(t ?? a);
      });
      const want = spelled.map(canon);
      const wantQ = spelled.map(qualified);
      const matching: ClangNode[] = [];
      for (const node of candidates) {
        if ((node as { completeDefinition?: boolean }).completeDefinition !== true) continue;
        const args = argsOf(node);
        // (Arguments past those spelled are its defaults: not a pack's, which has none.
        // `tuple<Tagged<Object> &, long &>` is not `tuple<Tagged<Object> &, long &, long &>`.)
        const packed = (node.inner ?? []).some(
          (a) =>
            a.kind === "TemplateArgument" &&
            (a as { isPack?: boolean }).isPack === true &&
            (a.inner ?? []).length > 0,
        );
        const same = (xs: string[]): boolean =>
          xs.slice(0, want.length).join(",") === want.join(",") ||
          xs.slice(0, want.length).join(",") === wantAlias.join(",");
        if (
          (args.length === want.length || (args.length > want.length && !packed)) &&
          same(args) &&
          (want.length > 0 || args.length === 0)
        )
          matching.push(node);
      }
      // (Spelled with its default arguments alone, `__shared_count<>`: the one instance there
      // is, whose arguments are those defaults.)
      // (Not the class template's pattern, also without arguments, whose members are
      // dependent.)
      if (want.length === 0) {
        const complete = candidates.filter(
          (node) =>
            node.kind === "ClassTemplateSpecializationDecl" &&
            (node as { completeDefinition?: boolean }).completeDefinition === true,
        );
        if (complete.length === 1) return complete[0];
        // (Of several, a variadic one's of no arguments, `tuple<>`: the one whose are none.)
        const none = complete.filter((node) => argsOf(node).length === 0);
        if (none.length === 1) return none[0];
      }
      // (None: an argument named in its class template's scope, `pair<.., OptionInfo>`, an
      // instance's `pair<.., OptionsParser<Opts>::OptionInfo>`: without template scopes, when one
      // candidate has them.)
      if (matching.length === 0 && want.length > 0) {
        const unscoped = (t: string): string => {
          let x = t;
          for (let prev = "", g = 0; prev !== x && g < 8; g++) {
            prev = x;
            x = x.replace(/\b[A-Za-z_]\w*<[^<>]*(?:<[^<>]*(?:<[^<>]*>[^<>]*)*>[^<>]*)*>::/g, "");
          }
          return x;
        };
        const w = want.map(unscoped).join(",");
        const loose = candidates.filter(
          (node) =>
            (node as { completeDefinition?: boolean }).completeDefinition === true &&
            argsOf(node).slice(0, want.length).map(unscoped).join(",") === w,
        );
        if (loose.length === 1) return loose[0];
        // (Of several, `OptionsParser<Opts>`'s and `OptionsParser<Opts2>`'s: the instance the
        // function being raised is of, by its symbol.)
        const keyed = new Map(loose.map((node) => [`<${argsOf(node).join(",")}>`, node]));
        const mine = ofRaisingSymbol([...keyed.keys()]);
        if (mine.length === 1) return keyed.get(mine[0] as string);
      }
      // (An argument clang spells as written, not as its value, `_Hash_node_value<.., __hash_cached
      // ::value>` in a `_Hashtable_base` instance's member: the instance of the template whose
      // arguments the symbol of the function being raised gives, `_Hash_node_value<.., true>`,
      // when one candidate has them.)
      if (matching.length === 0 && want.length > 0) {
        const head = name.slice(0, lt).split("::").pop() ?? "";
        const named = symbolInstances(head).map((xs) => xs.map(canon).join(","));
        const hits = candidates.filter(
          (node) =>
            (node as { completeDefinition?: boolean }).completeDefinition === true &&
            named.includes(argsOf(node).join(",")),
        );
        if (hits.length === 1) return hits[0];
      }
      if (matching.length <= 1) return matching[0];
      // Several of these arguments without their namespaces: the one whose arguments have the
      // namespaces they are spelled with.
      const byScope = matching.find((node) => {
        const qa = qualArgsOf(node);
        return wantQ.every(
          (w, i) => !w.includes("::") || qa[i] === w || (qa[i] ?? "").endsWith(`::${w}`),
        );
      });
      return byScope ?? matching[0];
    };
    // A class nested in a class template's instance (`std::basic_string<char>::_Alloc_hider`,
    // `_Optional_payload_base<T>::_Storage<T>`): the member class, or member class template's
    // instance, of that name in the instance.
    let depth = 0;
    let cut = -1;
    for (let i = 0; i < bare.length; i++) {
      const c = bare[i];
      if (c === "<") depth++;
      else if (c === ">") depth--;
      else if (c === ":" && bare[i + 1] === ":" && depth === 0) cut = i;
    }
    if (cut > 0 && bare.slice(0, cut).includes("<")) {
      const outer = findRecord(`struct ${bare.slice(0, cut)}`);
      const name = bare.slice(cut + 2);
      const plain = name.replace(/<.*$/, "");
      const members = (outer?.inner ?? []).flatMap((c) =>
        c.kind === "ClassTemplateDecl" && c.name === plain
          ? (c.inner ?? []).filter((x) => x.kind === "ClassTemplateSpecializationDecl")
          : RECORD_KINDS.has(c.kind ?? "") && c.name === plain
            ? [c]
            : [],
      );
      return pick(members, name);
    }
    const lt = bare.indexOf("<");
    const path = (lt < 0 ? bare : bare.slice(0, lt)).split("::");
    const base = path.pop() ?? "";
    // (Its namespaces, as far as it is qualified: `fallback::ondemand::document`, not
    // `dom::document`; none matching, any.)
    const qual = path.filter((p) => p !== "").join("::");
    const all = ((indexed as UnitIndex).byName.get(base) ?? []).filter((d) =>
      RECORD_KINDS.has(d.kind),
    );
    // (A class nested in a class, V8's `StringTable::Data` among `v8::Data` and others: by the
    // classes it is in, then their namespaces.)
    const scopeOf = (d: IndexedDecl): string => {
      const classes: string[] = [];
      for (
        let up = d.parent === undefined ? undefined : (indexed as UnitIndex).byId.get(d.parent),
          k = 0;
        up !== undefined && RECORD_KINDS.has(up.kind) && k < 8;
        up = up.parent === undefined ? undefined : (indexed as UnitIndex).byId.get(up.parent), k++
      )
        classes.unshift(up.name);
      return [namespacesOf(indexed as UnitIndex, d), ...classes].filter((x) => x !== "").join("::");
    };
    const inSpaces =
      qual === ""
        ? all
        : all.filter((d) => {
            const sp = namespacesOf(indexed as UnitIndex, d);
            return sp === qual || sp.endsWith(`::${qual}`);
          });
    const inScope =
      qual === "" || inSpaces.length > 0
        ? []
        : all.filter((d) => {
            const sp = scopeOf(d);
            return sp === qual || sp.endsWith(`::${qual}`);
          });
    function* candidates(): Generator<ClangNode> {
      for (const d of inSpaces.length > 0 ? inSpaces : inScope.length > 0 ? inScope : all)
        yield readDecl(indexed as UnitIndex, d);
    }
    return pick(candidates(), bare);
  };
  const typedefScopes = new Map<string, Map<string, string>>();
  // C++: classes, from the index. (A large C unit is indexed too, and stays C: its records are
  // returned as C's are, the same in every unit.)
  /**
   * A type_info's name: its `__name`, a pointer to the string (constant data, shared by its
   * contents), which `operator==` compares before the strings. (A class of an anonymous namespace
   * is not marked `*` as GCC marks it: clang does not, so libstdc++ compares its name's string.)
   */
  const typeNameItem = (name: string): StaticItem => ({
    offset: 8,
    data: { kind: "u8", values: [...Buffer.from(name, "latin1"), 0] },
  });
  /** A class's name in a type_info: Itanium's mangling of it, and whether its unit's alone. */
  const classTypeName = (record: string): { name: string; local: boolean } => {
    const full = fullRecordKey(record).replace(/^(struct|class|union) /, "");
    const local = full.includes("(anonymous namespace)");
    const parts = full.replace(/\(anonymous namespace\)/g, "_GLOBAL__N_1").split("::");
    const name =
      parts.length === 1
        ? `${(parts[0] as string).length}${parts[0]}`
        : `N${parts.map((p) => `${p.length}${p}`).join("")}E`;
    return { name, local };
  };
  /**
   * A class's type_info (C++ RTTI), a static of every unit that names it, by its type's name:
   * std::type_info's vtable slot (unused) and its name, Itanium's mangling of the class (see
   * typeNameItem); then the class's bases, each its type_info and offset, as __ykDynCast
   * walks them. (A class in an anonymous namespace, its unit's alone.)
   */
  const typeinfoOf = (record: string): string => {
    const { name, local } = classTypeName(record);
    const key = `typeinfo:${name}${local ? `:${unit}` : ""}`;
    if (statics.has(key)) return key;
    const init: StaticItem[] = [typeNameItem(name)];
    statics.set(key, { size: 24, align: 8, init });
    // (A class clang never laid out, one only named, as an empty tag in a typeid is
    // (libstdc++'s `_Sp_make_shared_tag`): its bases from its definition, which has none.)
    const laid = layout(record);
    if (laid === undefined) {
      const decl = findRecord(record) as
        | { completeDefinition?: boolean; bases?: readonly unknown[] }
        | undefined;
      if (decl?.completeDefinition !== true || (decl.bases ?? []).length > 0)
        throw new RaiseCError(`the type_info of ${record}, a class not laid out with its bases`);
    }
    const bases = [...(laid?.bases ?? [])];
    init.push({ offset: 16, kind: "u64", value: BigInt(bases.length) });
    bases.forEach(([b, o], i) => {
      init.push({ offset: 24 + 16 * i, static: typeinfoOf(b), addend: 0 });
      init.push({ offset: 32 + 16 * i, kind: "u64", value: BigInt(o) });
    });
    statics.set(key, { size: 24 + 16 * bases.length, align: 8, init });
    return key;
  };
  /**
   * The type_info of a type not a class, by its spelling: a fundamental type, or a pointer to one
   * or to a class, its pointee's qualifiers kept (`PKc`); a typeid's own top-level qualifiers and
   * reference dropped, as C++ drops them. Its name is Itanium's mangling; it has no bases.
   */
  const typeinfoOfType = (spelling: string): string | undefined => {
    const mangle = (t: string, top: boolean): string | undefined => {
      // (A trailing qualifier is this type's, `char *const`; a leading one, before a pointer's
      // `*`, its pointee's, `const char *`.)
      let x = t.trim().replace(/\s*&&?$/, "");
      let q = "";
      for (let m = /\s+(const|volatile)$/.exec(x); m !== null; m = /\s+(const|volatile)$/.exec(x)) {
        q += ` ${m[1]}`;
        x = x.slice(0, m.index);
      }
      if (!x.endsWith("*"))
        for (
          let m = /^(const|volatile)\s+/.exec(x);
          m !== null;
          m = /^(const|volatile)\s+/.exec(x)
        ) {
          q += ` ${m[1]}`;
          x = x.slice(m[0].length);
        }
      const cv = `${/\bvolatile\b/.test(q) ? "V" : ""}${/\bconst\b/.test(q) ? "K" : ""}`;
      const prefix = top ? "" : cv;
      if (x.endsWith("*")) {
        const inner = mangle(x.slice(0, -1), false);
        return inner === undefined ? undefined : `${prefix}P${inner}`;
      }
      const fundamental = ownEntry(FUNDAMENTAL_MANGLING, x.replace(/\s+/g, " "));
      if (fundamental !== undefined) return `${prefix}${fundamental}`;
      let of: CType;
      try {
        of = parseType(x);
      } catch {
        return undefined;
      }
      if (of.k !== "rec" || top) return undefined;
      const c = classTypeName(of.name);
      return c.local ? undefined : `${prefix}${c.name}`;
    };
    const name = mangle(spelling, true);
    if (name === undefined) return undefined;
    const key = `typeinfo:${name}`;
    if (!statics.has(key))
      statics.set(key, {
        size: 24,
        align: 8,
        init: [typeNameItem(name), { offset: 16, kind: "u64", value: 0n }],
      });
    return key;
  };
  /** A function's symbol (its mangled name), through its redeclarations, by its id. */
  const symbolOfId = (fnId: string): string | undefined => {
    if (indexed === undefined) return undefined;
    let first = fnId;
    for (let g = 0; indexed.previous.has(first) && g < 1000; g++)
      first = indexed.previous.get(first) as string;
    for (let at: string | undefined = first, g = 0; at !== undefined && g < 1000; g++) {
      const m = indexed.byId.get(at)?.mangled;
      if (m !== undefined) return m;
      at = indexed.next.get(at);
    }
    return undefined;
  };
  const cxx: CxxUnit | undefined =
    indexed === undefined || !isCxx
      ? undefined
      : {
          // (A unit shaved alone names nothing another unit defines.)
          mangledOf: (fnId) => (bySymbol ? symbolOfId(fnId) : undefined),
          isStaticMember: (fnId) => {
            let id: string | undefined = fnId;
            for (let k = 0; k < 8 && id !== undefined; k++) {
              const d = indexed.byId.get(id);
              if (d !== undefined && readDecl(indexed, d).storageClass === "static") return true;
              id = indexed.previous.get(id);
            }
            return false;
          },
          namespaceOf: (fnId) => {
            const d = indexed.byId.get(fnId);
            return d === undefined ? "" : namespacesOf(indexed, d);
          },
          classOf: (fnId) => {
            const parent = indexed.byId.get(fnId)?.parent;
            const cls = parent === undefined ? undefined : indexed.byId.get(parent);
            if (cls === undefined || !RECORD_KINDS.has(cls.kind)) return undefined;
            // A class template's instance: its name with its arguments; a class nested in one,
            // qualified by it.
            const named = (c: IndexedDecl, depth: number): string => {
              const args =
                c.kind === "ClassTemplateSpecializationDecl"
                  ? (readDecl(indexed, c).inner ?? [])
                      .filter((a) => a.kind === "TemplateArgument")
                      // (A pack's arguments, a variadic template's: each.)
                      .flatMap((a) =>
                        (a as { isPack?: boolean }).isPack === true ? (a.inner ?? []) : [a],
                      )
                      .map((a) => {
                        if (a.type?.qualType !== undefined) return a.type.qualType;
                        // (A declaration's, `&ures_close_78`, as the layout dump spells it.)
                        const named = (a as { decl?: { name?: string } }).decl?.name;
                        if (named !== undefined) return `&${named}`;
                        // (A bool's true is dumped as -1.)
                        const v = String((a as { value?: unknown }).value ?? "");
                        return v === "-1" ? "1" : v;
                      })
                  : [];
              const own = `${c.name}${args.length > 0 ? `<${args.join(", ")}>` : ""}`;
              // (A local class, inside a function, is named alone, as the dump names it.)
              const outer =
                c.parent === undefined || c.owner !== undefined
                  ? undefined
                  : indexed.byId.get(c.parent);
              return outer !== undefined && RECORD_KINDS.has(outer.kind) && depth < 8
                ? `${named(outer, depth + 1)}::${own}`
                : own;
            };
            // (Its namespaces too: `simdjson::fallback::ondemand::parser`, not
            // `simdjson::dom::parser`.)
            const sp = namespacesOf(indexed, cls);
            const spaces = sp === "" ? [] : [`${sp}::`];
            return `${cls.tag ?? "struct"} ${spaces.join("")}${named(cls, 0)}`;
          },
          constructorOf: (record, type) => {
            // (Local classes of one name, libstdc++'s `_Guard` in each instance: each, until one
            // has a constructor of this type. The one of the function being raised, first.)
            const plainName = record.replace(/^(struct|class|union) /, "");
            const local = localRecord(record);
            const nodes = [
              ...(local !== undefined ? [local] : []),
              findRecord(record),
              ...(/^[A-Za-z_]\w*$/.test(plainName)
                ? (indexed.byName.get(plainName) ?? [])
                    .filter((d) => RECORD_KINDS.has(d.kind) && d.owner !== undefined)
                    .map((d) => readDecl(indexed, d))
                : []),
            ];
            // Its constructors, and its constructor templates' instances; by type (scopes
            // aside: a type can be spelled with or without them).
            const bare = (t: string): string =>
              normType(t.replace(/\b[A-Za-z_]\w*::/g, "").replace(/\s*\bnoexcept\b(\(.*\))?$/, ""));
            let all = nodes.flatMap((node) =>
              (node?.inner ?? []).flatMap((c) =>
                c.kind === "FunctionTemplateDecl" ? (c.inner ?? []) : [c],
              ),
            );
            // (A declaration of it found, not its definition, a nested class's, `Edits::Iterator`:
            // the complete one of its name in the class that encloses it.)
            if (!all.some((c) => c.kind === "CXXConstructorDecl")) {
              const parts =
                simpleClass(record) === "" ? [] : plainName.replace(/<.*>/g, "").split("::");
              const own = parts[parts.length - 1] ?? "";
              const outer = parts[parts.length - 2];
              const defs = (indexed.byName.get(own) ?? []).filter((x) => {
                if (!RECORD_KINDS.has(x.kind)) return false;
                if (
                  (readDecl(indexed, x) as { completeDefinition?: boolean }).completeDefinition !==
                  true
                )
                  return false;
                const p = x.parent === undefined ? undefined : indexed.byId.get(x.parent);
                return outer === undefined || p?.name === outer;
              });
              if (defs.length === 1)
                all = (readDecl(indexed, defs[0] as IndexedDecl).inner ?? []).flatMap((c) =>
                  c.kind === "FunctionTemplateDecl" ? (c.inner ?? []) : [c],
                );
            }
            // (A constructor template's own declaration in the instance has the type of its
            // instance: the one defined.)
            const matching = (same: (t: string) => boolean): ClangNode | undefined => {
              const hits = all.filter(
                (c) => c.kind === "CXXConstructorDecl" && same(c.type?.qualType ?? ""),
              );
              return hits.find((c) => definitionIn(indexed, c.id ?? "") !== undefined) ?? hits[0];
            };
            const ctor =
              matching((t) => normType(t) === normType(type)) ??
              matching((t) => bare(t) === bare(type));
            if (ctor === undefined) return undefined;
            const c = ctor as { isImplicit?: boolean; explicitlyDefaulted?: string };
            return {
              id: ctor.id ?? "",
              body: definitionIn(indexed, ctor.id ?? "") !== undefined,
              provided: c.isImplicit !== true && c.explicitlyDefaulted === undefined,
            };
          },
          destructorOf: (record) => {
            const dtor = ((localRecord(record) ?? findRecord(record))?.inner ?? []).find(
              (c) => c.kind === "CXXDestructorDecl",
            );
            if (dtor === undefined) return undefined;
            const d = dtor as { isImplicit?: boolean; explicitlyDefaulted?: string };
            return {
              id: dtor.id ?? "",
              body: definitionIn(indexed, dtor.id ?? "") !== undefined,
              provided: d.isImplicit !== true && d.explicitlyDefaulted === undefined,
            };
          },
          invokedBy: (methodId) => {
            const m = indexed.byId.get(methodId);
            const cls = m?.parent === undefined ? undefined : indexed.byId.get(m.parent);
            if (m?.name !== "__invoke" || cls === undefined || cls.name !== "") return undefined;
            const call = (readDecl(indexed, cls).inner ?? []).find(
              (c) => c.kind === "CXXMethodDecl" && c.name === "operator()",
            );
            return call?.id;
          },
          lambdaOf: (methodId) => {
            const m = indexed.byId.get(methodId);
            const cls = m?.parent === undefined ? undefined : indexed.byId.get(m.parent);
            const owner = cls?.owner === undefined ? undefined : indexed.byId.get(cls.owner);
            if (cls === undefined || owner === undefined || cls.name !== "") return undefined;
            let lambda: ClangNode | undefined;
            const walk = (n: ClangNode): void => {
              if (lambda !== undefined) return;
              if (n.kind === "LambdaExpr" && (n.inner ?? [])[0]?.id === cls.id) lambda = n;
              else for (const k of n.inner ?? []) walk(k);
            };
            walk(readDecl(indexed, owner));
            if (lambda === undefined) return undefined;
            const captures = (lambda.inner ?? []).slice(1, -1).map((init) => {
              let n = init;
              while (
                [
                  "ImplicitCastExpr",
                  "ExprWithCleanups",
                  "MaterializeTemporaryExpr",
                  "ParenExpr",
                  "CXXConstructExpr",
                ].includes(n.kind) &&
                n.inner?.[0] !== undefined
              )
                n = n.inner[0] as ClangNode;
              // (`this`, captured as its pointer; `*this`, as a copy of the object.)
              const deref =
                n.kind === "UnaryOperator" && n.opcode === "*" ? n.inner?.[0] : undefined;
              let thisOf = deref;
              while (
                thisOf !== undefined &&
                thisOf.kind !== "CXXThisExpr" &&
                thisOf.inner?.length === 1
              )
                thisOf = /^(ImplicitCastExpr|ParenExpr)$/.test(thisOf.kind)
                  ? thisOf.inner[0]
                  : undefined;
              return {
                id:
                  n.kind === "CXXThisExpr"
                    ? "this"
                    : thisOf?.kind === "CXXThisExpr"
                      ? "*this"
                      : (n.referencedDecl?.id ?? ""),
                byRef: (init as { valueCategory?: string }).valueCategory === "lvalue",
                type: n.type?.qualType ?? "",
              };
            });
            return { record: lambda.type?.qualType ?? "", captures };
          },
          typedefsOf: (fnId) => {
            const memo = typedefScopes.get(fnId);
            if (memo !== undefined) return memo;
            const out = new Map<string, string>();
            typedefScopes.set(fnId, out);
            let at = indexed.byId.get(fnId)?.parent;
            for (let depth = 0; at !== undefined && depth < 8; depth++) {
              const cls = indexed.byId.get(at);
              if (cls === undefined || !RECORD_KINDS.has(cls.kind)) break;
              for (const c of membersOf(indexed, cls, TYPEDEF_KINDS)) {
                const t = c.type?.desugaredQualType ?? c.type?.qualType;
                if (t !== undefined && !out.has(c.name ?? "")) out.set(c.name ?? "", t);
              }
              at = cls.parent;
            }
            // Then those of the classes its typedefs name (`traits_type`'s `char_type`), which
            // its members' types spell through them.
            for (const t of [...out.values()]) {
              if (!/^(?:(?:struct|class) )?[\w:]+<.*>$/.test(t)) continue;
              for (const c of findRecord(`struct ${t.replace(/^(struct|class) /, "")}`)?.inner ??
                []) {
                if (c.kind !== "TypedefDecl" && c.kind !== "TypeAliasDecl") continue;
                const u = c.type?.desugaredQualType ?? c.type?.qualType;
                if (u !== undefined && !out.has(c.name ?? "")) out.set(c.name ?? "", u);
              }
            }
            return out;
          },
          copyCtorOf: (record, move) => {
            const node = findRecord(record);
            const self = className(record);
            for (const c of node?.inner ?? []) {
              if (c.kind !== "CXXConstructorDecl") continue;
              const ps = (c.inner ?? []).filter((x) => x.kind === "ParmVarDecl");
              if (ps.length !== 1) continue;
              const pt = (ps[0]?.type?.qualType ?? "").trim();
              if (!pt.includes(self) || !(move ? /&&$/.test(pt) : /[^&]&$/.test(pt))) continue;
              return { id: c.id ?? "", body: definitionIn(indexed, c.id ?? "") !== undefined };
            }
            return undefined;
          },
          isFunctionName: (name) =>
            (indexed.byName.get(name) ?? []).some((d) => FUNCTION_KINDS.has(d.kind)),
          trivialAssign: (record) => {
            const dd = (
              findRecord(record) as
                | {
                    definitionData?: {
                      copyAssign?: { trivial?: boolean };
                      moveAssign?: { trivial?: boolean; nonTrivial?: boolean };
                    };
                  }
                | undefined
            )?.definitionData;
            // (A move-only class, ICU's CharString: its deleted copy is "trivial", its move is not.)
            return (
              dd?.copyAssign?.trivial === true &&
              dd.moveAssign?.trivial !== false &&
              dd.moveAssign?.nonTrivial !== true
            );
          },
          defaultConstructorOf: (record) => {
            const node = findRecord(record);
            const ctor = (node?.inner ?? []).find(
              (c) =>
                c.kind === "CXXConstructorDecl" &&
                (c as { explicitlyDeleted?: boolean }).explicitlyDeleted !== true &&
                !(c.inner ?? []).some((p) => p.kind === "ParmVarDecl"),
            );
            return (ctor as { mangledName?: string } | undefined)?.mangledName;
          },
          partsTrivial: (record) => {
            const node = findRecord(record) as
              | (ClangNode & {
                  bases?: { type?: { qualType?: string; desugaredQualType?: string } }[];
                })
              | undefined;
            if (node === undefined) return false;
            const trivial = (spelled: string): boolean => {
              let t: CType;
              try {
                t = parseType(spelled);
              } catch {
                return false;
              }
              while (t.k === "arr") t = t.of;
              if (t.k !== "rec") return true;
              const n = findRecord(t.name) as
                | { definitionData?: { dtor?: { trivial?: boolean } } }
                | undefined;
              return n?.definitionData?.dtor?.trivial === true;
            };
            return (
              (node.inner ?? [])
                .filter((c) => c.kind === "FieldDecl")
                .every((f) => trivial(f.type?.desugaredQualType ?? f.type?.qualType ?? "")) &&
              (node.bases ?? []).every((b) =>
                trivial(`struct ${b.type?.desugaredQualType ?? b.type?.qualType ?? ""}`),
              )
            );
          },
          fieldsDestroyTrivially: (record) => {
            // (clang's HasTrivialDestructorBody and FieldHasTrivialDestructorBody, by the dump; a
            // class not found, or a destructor defined elsewhere, counts as not trivial.)
            type Rec = {
              definitionData?: { dtor?: { trivial?: boolean } };
              bases?: {
                type?: { qualType?: string; desugaredQualType?: string };
                isVirtual?: boolean;
              }[];
              inner?: ClangNode[];
            };
            const fieldOk = (field: ClangNode): boolean => {
              const spelled = field.type?.desugaredQualType ?? field.type?.qualType ?? "";
              let t: CType;
              try {
                t = parseType(spelled);
              } catch {
                return false;
              }
              while (t.k === "arr") t = t.of;
              if (t.k !== "rec") return true;
              if (/^union /.test(t.name) && /\((?:anonymous|unnamed) /.test(t.name)) return false;
              return trivialBody(t.name, t.name, 0);
            };
            const trivialBody = (name: string, mostDerived: string, depth: number): boolean => {
              if (depth > 32) return false;
              const node = findRecord(name) as (ClangNode & Rec) | undefined;
              if (node === undefined) return false;
              if (node.definitionData?.dtor?.trivial === true) return true;
              const dtor = (node.inner ?? []).find((c) => c.kind === "CXXDestructorDecl");
              const body = (dtor?.inner ?? []).find((c) => c.kind === "CompoundStmt");
              if (body === undefined || (body.inner ?? []).length > 0) return false;
              if (!(node.inner ?? []).filter((c) => c.kind === "FieldDecl").every(fieldOk))
                return false;
              return (node.bases ?? []).every(
                (b) =>
                  (b.isVirtual === true && name !== mostDerived) ||
                  trivialBody(
                    b.type?.desugaredQualType ?? b.type?.qualType ?? "",
                    mostDerived,
                    depth + 1,
                  ),
              );
            };
            const node = findRecord(record) as (ClangNode & Rec) | undefined;
            return (
              node !== undefined &&
              (node.inner ?? []).filter((c) => c.kind === "FieldDecl").every(fieldOk)
            );
          },
          trivialMade: (record) => {
            const dd = (
              findRecord(record) as
                | {
                    definitionData?: {
                      defaultCtor?: { trivial?: boolean; exists?: boolean };
                      dtor?: { trivial?: boolean };
                    };
                  }
                | undefined
            )?.definitionData;
            return dd?.defaultCtor?.trivial === true && dd.dtor?.trivial === true;
          },
          passInRegisters: (record) => {
            const dd = (
              findRecord(record) as
                | { definitionData?: { canPassInRegisters?: boolean } }
                | undefined
            )?.definitionData;
            return dd === undefined ? undefined : dd.canPassInRegisters === true;
          },
          trivialCopy: (record) => {
            const dd = (
              findRecord(record) as
                | {
                    definitionData?: {
                      copyCtor?: { trivial?: boolean; nonTrivial?: boolean };
                      moveCtor?: { trivial?: boolean; nonTrivial?: boolean; exists?: boolean };
                    };
                  }
                | undefined
            )?.definitionData;
            // (A move-only class, unique_ptr: its deleted copy is "trivial", its move is not.)
            return (
              dd?.copyCtor?.trivial === true &&
              dd.moveCtor?.trivial !== false &&
              dd.moveCtor?.nonTrivial !== true
            );
          },
          memberTypeOf: (record, field) => {
            let rec: ClangNode | undefined;
            try {
              rec = findRecord(record);
            } catch {
              return undefined;
            }
            const f = (rec?.inner ?? []).find((c) => c.kind === "FieldDecl" && c.name === field);
            return f?.type?.desugaredQualType !== undefined ? f.type : undefined;
          },
          memberInitOf: (record, field) => {
            let rec = findRecord(record);
            // (An unnamed struct of a class, `MicroProps::(unnamed struct at f.h:117:5)`: the
            // class's unnamed record with that member, by its line when several have it.)
            const unnamed =
              /^(?:struct |class |union )?(.*?)::\((?:unnamed|anonymous)(?: struct| union| class)? at [^()]*?:(\d+):(\d+)\)$/.exec(
                record,
              );
            if (rec === undefined && unnamed !== null) {
              const outer = findRecord(`struct ${unnamed[1]}`) ?? findRecord(`class ${unnamed[1]}`);
              const cands = (outer?.inner ?? []).filter(
                (c) =>
                  RECORD_KINDS.has(c.kind) &&
                  (c.name === undefined || c.name === "") &&
                  (c.inner ?? []).some((x) => x.kind === "FieldDecl" && x.name === field),
              );
              rec =
                cands.find(
                  (c) =>
                    String((c as { loc?: { line?: number } }).loc?.line) === unnamed[2] &&
                    String((c as { loc?: { col?: number } }).loc?.col) === unnamed[3],
                ) ?? (cands.length === 1 ? cands[0] : undefined);
            }
            const f = (rec?.inner ?? []).find((c) => c.kind === "FieldDecl" && c.name === field);
            return f?.id === undefined ? undefined : cxx?.fieldInitOf(f.id);
          },
          staticMemberOf: (memberId) => {
            const d = indexed.byId.get(memberId);
            if (d?.kind !== "VarDecl") return undefined;
            const v = readDecl(indexed, d);
            return { id: v.id, kind: "VarDecl", name: v.name, type: v.type } as ClangNode;
          },
          fieldTypeOf: (fieldId) => {
            const d = indexed.byId.get(fieldId);
            return d?.kind === "FieldDecl" ? readDecl(indexed, d).type : undefined;
          },
          fieldInitOf: (fieldId) => {
            const d = indexed.byId.get(fieldId);
            if (d === undefined) return undefined;
            const initOfField = (x: IndexedDecl): ClangNode | undefined =>
              (readDecl(indexed, x).inner ?? []).find((c) => !/Attr$/.test(c.kind ?? ""));
            const own = initOfField(d);
            if (own !== undefined) return own;
            // (A class template's instance may not have it instantiated: its template's, alike.)
            const owner = d.parent === undefined ? undefined : indexed.byId.get(d.parent)?.name;
            for (const x of indexed.byName.get(d.name) ?? []) {
              if (x.kind !== "FieldDecl" || x.id === d.id) continue;
              if (x.parent === undefined || indexed.byId.get(x.parent)?.name !== owner) continue;
              const i = initOfField(x);
              if (i !== undefined) return i;
            }
            return undefined;
          },
          defaultArgOf: (fnId, index) => {
            const d = indexed.byId.get(fnId);
            if (d === undefined) return undefined;
            // The declaration that gives the defaults: any of the function's (they are written once).
            const decls = [d, ...[definitionIn(indexed, fnId)].filter((x) => x !== undefined)];
            const count = (readDecl(indexed, d).inner ?? []).filter(
              (c) => c.kind === "ParmVarDecl",
            ).length;
            // (A template's instance has none: its template's declaration of that name gives them.)
            const others = (indexed.byName.get(d.name) ?? []).filter((x) =>
              FUNCTION_KINDS.has(x.kind),
            );
            for (const x of [...decls, ...others]) {
              const parms = (readDecl(indexed, x as IndexedDecl).inner ?? []).filter(
                (c) => c.kind === "ParmVarDecl",
              );
              if (parms.length !== count) continue;
              const init = (parms[index]?.inner ?? []).find((c) => !c.kind.endsWith("Attr"));
              if (init !== undefined) return init;
            }
            return undefined;
          },
          isVirtual: (methodId) => {
            // (Any of its declarations: an out-of-line definition does not repeat `virtual`.)
            let first = methodId;
            for (let g = 0; indexed.previous.has(first) && g < 1000; g++)
              first = indexed.previous.get(first) as string;
            for (let at: string | undefined = first, g = 0; at !== undefined && g < 1000; g++) {
              const d = indexed.byId.get(at);
              if (
                d !== undefined &&
                (readDecl(indexed, d) as { virtual?: boolean }).virtual === true
              )
                return true;
              at = indexed.next.get(at);
            }
            return false;
          },
          isFinal: (methodId) => {
            const d = indexed.byId.get(methodId);
            if (d === undefined) return false;
            const hasFinal = (n: ClangNode): boolean =>
              (n.inner ?? []).some((c) => c.kind === "FinalAttr");
            if (hasFinal(readDecl(indexed, d))) return true;
            const cls = d.parent === undefined ? undefined : indexed.byId.get(d.parent);
            return cls !== undefined && hasFinal(readDecl(indexed, cls));
          },
          isAbstract: (record) =>
            (vtables().tables.get(vtableKey(record)) ?? []).some((t) => t.endsWith("[pure]")) ||
            !vtables().tables.has(vtableKey(record)),
          slotOf: (methodId, objectClass) => {
            const d = indexed.byId.get(methodId);
            const cls = d?.parent === undefined ? undefined : indexed.byId.get(d.parent);
            if (d === undefined || cls === undefined) return undefined;
            const node = readDecl(indexed, d);
            const slots = vtables().indices.get(cls.name);
            const exact = slots?.get(memberKey(node.name ?? "", node.type?.qualType ?? ""));
            if (exact !== undefined) return exact;
            // (Not in its class's indices, an abstract base's that no unit lays out: the object's
            // class's vtable, by the entry of its name and arity.)
            const fromObject = (): number | undefined => {
              const table =
                objectClass === undefined
                  ? undefined
                  : vtables().tables.get(vtableKey(objectClass));
              if (table === undefined) return undefined;
              const name = node.name ?? "";
              const arityOf = (sig: string): number => {
                const inner = sig.slice(sig.indexOf("(") + 1, sig.lastIndexOf(")")).trim();
                return inner === "" || inner === "void" ? 0 : splitTemplateArgs(inner).length;
              };
              const want = arityOf(node.type?.qualType ?? "");
              const hits = table.flatMap((t, i) => {
                const head = t.replace(/\(anonymous namespace\)::/g, "");
                const at = head.indexOf(`::${name}(`);
                return at >= 0 && arityOf(head.slice(at + name.length + 2)) === want ? [i] : [];
              });
              return hits.length === 1 ? hits[0] : undefined;
            };
            // (A class no vtable is laid out for, an interface, `Modifier`: its slots as the
            // Itanium ABI orders them, from its declarations.)
            const fromDecls = (): number | undefined => {
              const order = (c: IndexedDecl, depth: number): string[] => {
                if (depth > 16) return [];
                const node = readDecl(indexed, c);
                const bases = (
                  node as { bases?: { type?: { qualType?: string }; isVirtual?: boolean }[] }
                ).bases;
                const primary = bases?.find((b) => b.isVirtual !== true)?.type?.qualType;
                const baseDecl =
                  primary === undefined
                    ? undefined
                    : (indexed.byName.get(simpleClass(primary)) ?? []).find(
                        (x) =>
                          RECORD_KINDS.has(x.kind) &&
                          (readDecl(indexed, x) as { completeDefinition?: boolean })
                            .completeDefinition === true,
                      );
                const slots0 = baseDecl === undefined ? [] : order(baseDecl, depth + 1);
                const own: string[] = [];
                for (const m of node.inner ?? []) {
                  const isVirt = (m as { virtual?: boolean }).virtual === true;
                  if (m.kind === "CXXDestructorDecl" && isVirt) {
                    if (!slots0.some((k) => k.startsWith("~"))) own.push("~", "~[deleting]");
                    continue;
                  }
                  if (m.kind !== "CXXMethodDecl" || !isVirt) continue;
                  const k = memberKey(m.name ?? "", m.type?.qualType ?? "");
                  if (!slots0.includes(k)) own.push(k);
                }
                return [...slots0, ...own];
              };
              const all = order(cls, 0);
              const at = all.indexOf(memberKey(node.name ?? "", node.type?.qualType ?? ""));
              return at < 0 ? undefined : at;
            };
            if (slots === undefined) return fromObject() ?? fromDecls();
            // (Its parameters spelled otherwise there, a typedef's for its type, `UBool (UChar32)`
            // as `signed char (int)`: the one entry of its name and arity.)
            const arity = (sig: string): number => {
              const inner = sig.slice(sig.indexOf("(") + 1, sig.lastIndexOf(")")).trim();
              return inner === "" || inner === "void" ? 0 : splitTemplateArgs(inner).length;
            };
            const want = arity(node.type?.qualType ?? "");
            const name = node.name ?? "";
            const hits = [...slots].filter(
              ([k]) => k.startsWith(`${name}(`) && arity(k.slice(name.length)) === want,
            );
            return hits.length === 1 ? (hits[0] as [string, number])[1] : fromObject();
          },
          deletingSlotOf: (record) => {
            const simple = simpleClass(record);
            return vtables().indices.get(vtableKey(record))?.get(`~${simple}()[deleting]`);
          },
          classIdOf: (fnId) => {
            const parent = indexed.byId.get(fnId)?.parent;
            return parent !== undefined && RECORD_KINDS.has(indexed.byId.get(parent)?.kind ?? "")
              ? parent
              : undefined;
          },
          operatorDeleteOf: (record) =>
            ((localRecord(record) ?? findRecord(record))?.inner ?? []).find(
              (c) =>
                c.kind === "CXXMethodDecl" &&
                c.name === "operator delete" &&
                /^void \(void \*(?:, (?:std::)?size_t)?\)/.test(c.type?.qualType ?? ""),
            ),
          dropOf: (record, destroy) =>
            synthAtom(
              `${ident(simpleClass(record))}_drop`,
              `export function f(__this: number): void {\n${[
                ...destroy("__this", { k: "rec", name: record }),
                "__ykFree(__this)",
              ]
                .map((x) => `${x};`)
                .join("\n")}\n}`,
            ),
          vtableOf: (record, destroy, free, classId) => {
            const simple = simpleClass(record);
            // (A local class, of a function, as each instance of a function template has its
            // own: its vtable is its declaration's alone, its overriders its own methods.)
            const local =
              classId !== undefined && indexed.byId.get(classId)?.owner !== undefined
                ? classId
                : undefined;
            const vk = vtableKey(record);
            const key = `vtable:${unit}:${vk}${local === undefined ? "" : `@${local}`}`;
            if (statics.has(key)) return key;
            const entries = vtables().tables.get(vk);
            if (entries === undefined) throw new RaiseCError(`the vtable of ${record}`);
            const rec: CType = { k: "rec", name: record };
            const synth = synthAtom;
            const complete = (): string =>
              synth(
                `${ident(simple)}_destroy`,
                `export function f(__this: number): void {\n${destroy("__this", rec)
                  .map((x) => `${x};`)
                  .join("\n")}\n}`,
              );
            // An entry's function: its destructor's (complete, or deleting: then freed), or its
            // final overrider, with the method's declaration (a thunk's signature is its).
            const fnOf = (
              text: string,
            ): { key: string; method?: string | undefined } | undefined => {
              if (text.endsWith("[pure]")) return undefined;
              if (text.endsWith("[complete]")) return { key: complete() };
              if (text.endsWith("[deleting]"))
                return {
                  key: synth(
                    `${ident(simple)}_delete`,
                    `export function f(__this: number): void {\n${complete()}(__this);\n${free("__this", rec)};\n}`,
                  ),
                };
              {
                // The final overrider: a method of the class the entry names. (Its scope without
                // `(anonymous namespace)`, whose parenthesis is not the parameters'.)
                // (And a template instance's: its arguments, and the `[T = ..]` clang appends.)
                // (Its parameters spelled in its template's terms, `LookupImpl(Options *)`, with the
                // bindings clang appends, `[Options = yk::Opts, T = bool]`: the instance's types.)
                const bound = /\s*\[([A-Za-z_]\w* = .*)\]$/.exec(text)?.[1];
                const bindings = (bound === undefined ? [] : splitTemplateArgs(bound))
                  .map((b) => /^\s*([A-Za-z_]\w*) = ([\s\S]*)$/.exec(b))
                  .filter((m): m is RegExpExecArray => m !== null);
                let plain = text
                  .replace(/\(anonymous namespace\)::/g, "")
                  .replace(/\s*\[[A-Za-z_]\w* = .*\]$/, "");
                const plainOwnerText = plain;
                // (Each class's argument list before a `::`, balanced: `<B *, std::default_delete
                // <B>, ..>::_M_dispose`.)
                for (let i = 0, out = ""; i <= plain.length; i++) {
                  if (i === plain.length) {
                    plain = out;
                    break;
                  }
                  if (plain[i] === "<") {
                    let depth = 0;
                    let j = i;
                    for (; j < plain.length; j++) {
                      if (plain[j] === "<") depth++;
                      else if (plain[j] === ">" && --depth === 0) break;
                    }
                    if (plain.startsWith("::", j + 1)) {
                      i = j;
                      continue;
                    }
                  }
                  out += plain[i];
                }
                // (Its own parameters, the last balanced list: a local class's method's name
                // has its function's, `Convert(std::shared_ptr<..>)::AdaptedField::LookupImpl()`.)
                let open = plain.indexOf("(");
                for (let depth = 0, i = plain.lastIndexOf(")"); i >= 0; i--) {
                  if (plain[i] === ")") depth++;
                  else if (plain[i] === "(" && --depth === 0) {
                    open = i;
                    break;
                  }
                }
                const head = plain.slice(0, open);
                // (Its return type before its scope, `int N::eq`, not part of its class's name.)
                const owner =
                  (head.split("::").slice(-2, -1)[0] ?? "").split(/[\s*&]+/).pop() ?? "";
                const name = head.split("::").pop() ?? "";
                let params = plain.slice(open);
                for (const [, from, to] of bindings)
                  params = params.replace(
                    new RegExp(`(?<![\\w:])${from}(?![\\w])`, "g"),
                    (to ?? "").trim(),
                  );
                const want = memberKey(name, params);
                // (Of the classes of that name, the instance's, defined here or by its symbol: not
                // a class template's pattern, whose method is dependent.)
                const ids: string[] = [];
                const own = local !== undefined && owner === simple.replace(/<.*$/, "");
                // (The class's own method, of an instance of a class template: the class itself,
                // not another instance of its template, `Holder<int>`'s and not `Holder<char>`'s.)
                let selfMethod: string | undefined;
                let instanceMethod: string | undefined;
                const normArg = (a: string): string =>
                  a.replace(/^(struct|class|union|enum) /, "").replace(/\s+/g, "");
                const instance = instanceIn([plainOwnerText], owner);
                const instanceArgs =
                  instance === undefined
                    ? undefined
                    : splitTemplateArgs(instance.slice(instance.indexOf("<") + 1, -1))
                        .map(normArg)
                        .join(",");
                const self =
                  classId !== undefined &&
                  owner === simple &&
                  RECORD_KINDS.has(indexed.byId.get(classId)?.kind ?? "")
                    ? (indexed.byId.get(classId) as IndexedDecl)
                    : undefined;
                for (const d of own
                  ? [indexed.byId.get(local) as IndexedDecl]
                  : [
                      ...(self === undefined ? [] : [self]),
                      ...(indexed.byName.get(owner) ?? []).filter((x) => x !== self),
                    ]) {
                  if (!RECORD_KINDS.has(d.kind)) continue;
                  const node = readDecl(indexed, d);
                  const methods = (node.inner ?? []).filter((c) => c.kind === "CXXMethodDecl");
                  // (The local class's own: its one method of the name, the dump's text being
                  // another instance's, `LookupImpl(Options *)` for `LookupImpl(EnvironmentOptions
                  // *)`.)
                  const named = methods.filter((c) => c.name === name);
                  const m =
                    methods.find((c) => memberKey(c.name ?? "", c.type?.qualType ?? "") === want) ??
                    (own && named.length === 1 ? named[0] : undefined);
                  if (m?.id !== undefined) ids.unshift(m.id);
                  if (d === self && m?.id !== undefined) selfMethod = m.id;
                  // (Of the instance the entry names, `Held<short>` of `int Held<short>::get(int)
                  // const` in `Twice<short>`'s vtable: its arguments the class's own.)
                  if (m?.id !== undefined && instanceArgs !== undefined) {
                    const own = (node.inner ?? [])
                      .filter((c) => c.kind === "TemplateArgument")
                      .map((c) =>
                        normArg(
                          (c as { type?: { qualType?: string }; value?: unknown }).type?.qualType ??
                            String((c as { value?: unknown }).value ?? ""),
                        ),
                      );
                    if (own.length > 0 && own.join(",") === instanceArgs) instanceMethod = m.id;
                  }
                }
                // (An instance's method first, which has a symbol: a local class of a function
                // template is a class of each instance and of the pattern.)
                ids.sort(
                  (a, b) =>
                    Number(indexed.byId.get(b)?.mangled !== undefined) -
                    Number(indexed.byId.get(a)?.mangled !== undefined),
                );
                const first = instanceMethod ?? selfMethod;
                if (first !== undefined)
                  ids.splice(0, ids.length, first, ...ids.filter((x) => x !== first));
                let fnKey: string | undefined;
                let chosen: string | undefined;
                for (const id of ids) {
                  fnKey =
                    (definitionIn(indexed, id) !== undefined
                      ? resolve({ name, kind: "CXXMethodDecl", type: "", id })
                      : undefined) ?? (bySymbol ? symbolOfId(id) : undefined);
                  if (fnKey !== undefined) {
                    chosen = id;
                    break;
                  }
                }
                if (fnKey === undefined && ids.length > 0)
                  fnKey =
                    resolve({ name, kind: "CXXMethodDecl", type: "", id: ids[0] as string }) ??
                    undefined;
                if (fnKey === undefined) throw new RaiseCError(`the overrider ${text}`);
                return { key: fnKey, method: chosen ?? ids[0] };
              }
            };
            const init: StaticItem[] = [];
            // (Itanium's: offset-to-top and the RTTI before each address point, the class's
            // type_info, see typeinfoOf; the entries after it. The primary table's address point
            // is the static's start + 16; a secondary base's, its own row's, see secondaryVtables.)
            const group = vtables().groups.get(vk);
            const rows = group?.rows ?? [
              { text: "offset_to_top (0)" },
              { text: "RTTI" },
              ...entries.map((text) => ({ text })),
            ];
            rows.forEach((row, r) => {
              const offset = 8 * r;
              const off = /^(?:offset_to_top|vcall_offset|vbase_offset) \((-?\d+)\)$/.exec(
                row.text,
              );
              if (off !== null) {
                if (Number(off[1]) !== 0)
                  init.push({ offset, kind: "i64", value: BigInt(off[1] as string) });
                return;
              }
              if (/ RTTI$|^RTTI$/.test(row.text)) {
                init.push({ offset, static: typeinfoOf(record), addend: 0 });
                return;
              }
              const f = fnOf(row.text);
              if (f === undefined) return;
              if (row.adjust === undefined || row.adjust === 0) {
                init.push({ offset, fn: f.key });
                return;
              }
              // A secondary base's entry: a thunk, `this` moved back to the whole object first.
              const m = f.method === undefined ? undefined : indexed.byId.get(f.method);
              const node = m === undefined ? undefined : readDecl(indexed, m);
              const params = (node?.inner ?? []).filter((c) => c.kind === "ParmVarDecl");
              const result =
                node === undefined
                  ? ({ k: "void" } as CType)
                  : ctype({ qualType: returnTypeOf(node.type?.qualType ?? "void ()") });
              const sretThunk = result.k === "rec";
              const sig = [
                ...(sretThunk ? ["__ret: number"] : []),
                "__this: number",
                ...params.map((q, j) => `a${j}: ${tsType(ctype(q.type))}`),
              ];
              const call = [
                ...(sretThunk ? ["__ret"] : []),
                `(__this + ${row.adjust})`,
                ...params.map((_q, j) => `a${j}`),
              ];
              init.push({
                offset,
                fn: synth(
                  `${f.key}_thunk${-row.adjust}`,
                  `export function f(${sig.join(", ")}): ${tsType(result)} {\nreturn ${f.key}(${call.join(", ")});\n}`,
                ),
              });
            });
            statics.set(key, { size: 8 * rows.length, align: 8, init });
            return key;
          },
          typeinfoOf: (record) => typeinfoOf(record),
          typeinfoOfType: (spelling) => typeinfoOfType(spelling),
          secondaryVtables: (record) => {
            // (Not the primary's, which may be after a base with none.)
            const seen = new Set<number>([vptrOf(record) ?? 0]);
            return (vtables().groups.get(vtableKey(record))?.points ?? []).flatMap((p) => {
              if (seen.has(p.offset)) return [];
              seen.add(p.offset);
              return [{ offset: p.offset, at: 8 * p.row }];
            });
          },
          calledDirectly: (caller, methodId) => {
            const m = symbolOfId(methodId);
            return m !== undefined && irCalls(caller).includes(m);
          },
        };
  // The unit's vtables, as clang lays them out (its code generation dumps them): each class's
  // entries from its address point, and the slot of each virtual function it declares.
  let vt:
    | {
        tables: Map<string, string[]>;
        indices: Map<string, Map<string, number>>;
        /** The whole vtable group: every row (a thunk's `this` adjustment), each address point. */
        groups: Map<string, VtableGroup>;
      }
    | undefined;
  const vtables = (): NonNullable<typeof vt> => {
    if (vt !== undefined) return vt;
    const text = clangCached(
      clang,
      args,
      file,
      // (Every class's, also one whose vtable another unit emits, `-fforce-emit-vtables`: a
      // destructor here sets its vptr, a call here takes its slots.)
      [
        ...args,
        "-S",
        "-emit-llvm",
        "-o",
        "/dev/null",
        ...(isCxx ? ["-fforce-emit-vtables"] : []),
        "-Xclang",
        "-fdump-vtable-layouts",
        file,
      ],
    );
    const tables = new Map<string, string[]>();
    const indices = new Map<string, Map<string, number>>();
    const groups = new Map<string, VtableGroup>();
    for (const block of text.split(/\n\s*\n/)) {
      const lines = block.split("\n");
      const head = /^(Vtable for|VTable indices for) '(.+?)'/.exec(lines[0] ?? "");
      if (head === null) continue;
      const simple = simpleClass(head[2] as string);
      const rows = lines.flatMap((l) => {
        const m = /^\s*(\d+) \| (.*)$/.exec(l);
        return m === null ? [] : [[Number(m[1]), (m[2] as string).trim()] as const];
      });
      // (Also by its whole name: each instance of a class template has its own vtable,
      // `Holder<int>`'s overriders not `Holder<double>`'s. The dump's heading names the template
      // alone, `'Holder'`; its rows, the instance: `int Holder<char>::get(int) const`.)
      // (A class not a template's instance: by its own name alone, as before.)
      const instance = instanceIn(
        rows.map(([, t]) => t),
        simple,
      );
      const whole = instance === undefined ? simple : vtableName(instance);
      if (head[1] === "Vtable for") {
        // (The group: rows in order, an entry's `this` adjustment after it, a subobject's address
        // point before its first entry.)
        const group: VtableGroup = { rows: [], points: [] };
        for (const l of lines) {
          const row = /^\s*(\d+) \| (.*)$/.exec(l);
          if (row !== null) {
            group.rows.push({ text: (row[2] as string).trim() });
            continue;
          }
          const adj = /^\s*\[this adjustment: (-?\d+) non-virtual\]/.exec(l);
          const last = group.rows[group.rows.length - 1];
          if (adj !== null && last !== undefined) last.adjust = Number(adj[1]);
          const point = /^\s*-- \((.+), (\d+)\) vtable address --/.exec(l);
          if (point !== null)
            group.points.push({ offset: Number(point[2]), row: group.rows.length });
        }
        groups.set(simple, group);
        groups.set(whole, group);
        // The primary vtable: the entries after its offset-to-top and RTTI, up to a secondary one.
        const after = rows.filter(([i]) => i >= 2);
        const end = after.findIndex(([, t]) =>
          /^(offset_to_top|vcall_offset|vbase_offset)/.test(t),
        );
        const entries = (end < 0 ? after : after.slice(0, end)).map(([, t]) => t);
        tables.set(simple, entries);
        tables.set(whole, entries);
      } else {
        const m = new Map<string, number>();
        for (const [i, t] of rows) {
          const marker = /\[(complete|deleting)\]$/.exec(t)?.[1];
          const bare = t.replace(/\s*\[(pure|complete|deleting)\]$/, "");
          const name = bare.slice(0, bare.indexOf("(")).split("::").pop()?.split(" ").pop() ?? "";
          m.set(
            memberKey(name, bare.slice(bare.indexOf("("))) +
              (marker !== undefined ? `[${marker}]` : ""),
            i,
          );
        }
        indices.set(simple, m);
        indices.set(whole, m);
      }
    }
    vt = { tables, indices, groups };
    return vt;
  };
  /** A record's key in the vtables: its whole name where the unit lays it out, else its own. */
  const vtableKey = (record: string): string => {
    const whole = vtableName(record);
    return whole.includes("<") && (vtables().tables.has(whole) || vtables().groups.has(whole))
      ? whole
      : simpleClass(record);
  };
  // The whole unit's declarations, read once, when an enumeration constant or offsetof is used.
  let whole: ClangNode | undefined;
  const wholeUnit = (): ClangNode => {
    whole ??= parseClang(
      clangDump(clang, [...args, "-fsyntax-only", "-Xclang", "-ast-dump=json", file], {
        args,
        file,
      }),
    );
    return whole;
  };
  // offsetof: clang's -ast-print writes each one's member, in the order of the unit's nodes.
  let offsets: Map<string, [string, string]> | undefined;
  const designators = (printed: string): [string, string][] =>
    // (A type may be an unnamed record's, `struct (unnamed struct at f.c:110:51)`.)
    [...printed.matchAll(/__builtin_offsetof\(((?:[^,()]|\([^()]*\))+),([^()]*)\)/g)].map(
      (m) => [m[1] as string, m[2] as string] as [string, string],
    );
  const offsetNodes = (root: unknown): ClangNode[] => {
    const nodes: ClangNode[] = [];
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) for (const x of v) walk(x);
      else if (v !== null && typeof v === "object") {
        if ((v as ClangNode).kind === "OffsetOfExpr") nodes.push(v as ClangNode);
        for (const x of Object.values(v)) walk(x);
      }
    };
    walk(root);
    return nodes;
  };
  // A large unit's (V8's: its whole printing is more than a string holds): the function's own,
  // printed alone (-ast-dump-filter selects -ast-print's declarations too), each match under its
  // `Printing <qualified name>:` header. Of those named as the function is, with as many offsetofs,
  // the members they write, when all agree; else none.
  // The blocks printed for the declaration's name: those whose header is its qualified name
  // (from the index: its namespaces, the classes it is a member of), else those whose last name
  // is its name.
  const printedBlocks = new Map<string, string[]>();
  const blocksOf = (fn: ClangNode): string[] => {
    const key = fn.id ?? rangeKey(fn);
    const known = printedBlocks.get(key);
    if (known !== undefined) return known;
    const name = fn.name ?? "";
    const out: string[] = [];
    printedBlocks.set(key, out);
    if (name === "") return out;
    const printed = clangCached(clang, args, file, [
      ...args,
      "-fsyntax-only",
      "-Xclang",
      "-ast-print",
      "-Xclang",
      `-ast-dump-filter=${name}`,
      file,
    ]);
    const blocks = printed.split(/^Printing (.*):$/m);
    let full: string | undefined;
    const at = fn.id === undefined ? undefined : indexed?.byId.get(fn.id);
    if (at !== undefined && indexed !== undefined) {
      const classes: string[] = [];
      for (let x = at, k = 0; x.parent !== undefined && k < 8; k++) {
        const up = indexed.byId.get(x.parent);
        if (up === undefined || !RECORD_KINDS.has(up.kind)) break;
        classes.unshift(up.name);
        x = up;
      }
      full = [namespacesOf(indexed, at), ...classes, name].filter((p) => p !== "").join("::");
    }
    const exact: string[] = [];
    const named: string[] = [];
    for (let i = 1; i + 1 < blocks.length; i += 2) {
      const header = (blocks[i] as string).replace(/<[^:]*>/g, "");
      if (header.split("::").pop() !== name) continue;
      (header === full ? exact : named).push(blocks[i + 1] as string);
    }
    out.push(...(exact.length > 0 ? exact : named));
    return out;
  };
  /** Of the blocks with as many of a thing as the declaration has, the things, when all agree. */
  const agreed = <T>(
    fn: ClangNode,
    count: number,
    read: (block: string) => T[],
  ): T[] | undefined => {
    const lists = blocksOf(fn)
      .map(read)
      .filter((l) => l.length === count);
    const first = lists[0];
    if (first === undefined) return undefined;
    const same = (a: T[], b: T[]): boolean => JSON.stringify(a) === JSON.stringify(b);
    return lists.every((l) => same(l, first)) ? first : undefined;
  };
  // A large unit's (V8's: its whole printing is more than a string holds): the declaration's own,
  // printed alone (-ast-dump-filter selects -ast-print's declarations too).
  const byFunction = new Map<string, Map<string, [string, string]>>();
  const offsetInFunction = (e: ClangNode, fn: ClangNode): [string, string] | undefined => {
    const key = fn.id ?? rangeKey(fn);
    let found = byFunction.get(key);
    if (found === undefined) {
      found = new Map();
      byFunction.set(key, found);
      const nodes = offsetNodes(fn);
      const ds = nodes.length > 0 ? agreed(fn, nodes.length, designators) : undefined;
      if (ds !== undefined)
        nodes.forEach((n, i) => found?.set(rangeKey(n), ds[i] as [string, string]));
    }
    return found.get(rangeKey(e));
  };
  // An asm statement's text (clang's JSON has none), from the function printed: each `asm (..)`
  // in order.
  const asmTexts = (block: string): string[] => {
    const out: string[] = [];
    for (const m of block.matchAll(/\basm\s+(?:volatile\s+)?\(/g)) {
      let depth = 0;
      let i = (m.index ?? 0) + m[0].length - 1;
      let inString = false;
      for (; i < block.length; i++) {
        const c = block[i];
        if (inString) {
          if (c === "\\") i++;
          else if (c === '"') inString = false;
        } else if (c === '"') inString = true;
        else if (c === "(") depth++;
        else if (c === ")" && --depth === 0) break;
      }
      out.push(block.slice(m.index ?? 0, i + 1));
    }
    return out;
  };
  const asmByFunction = new Map<string, Map<string, string>>();
  const asmOf = (s: ClangNode, fn?: ClangNode): string | undefined => {
    if (indexed === undefined || fn === undefined) return undefined;
    const key = fn.id ?? rangeKey(fn);
    let found = asmByFunction.get(key);
    if (found === undefined) {
      found = new Map();
      asmByFunction.set(key, found);
      const nodes: ClangNode[] = [];
      const walk = (v: unknown): void => {
        if (Array.isArray(v)) for (const x of v) walk(x);
        else if (v !== null && typeof v === "object") {
          if ((v as ClangNode).kind === "GCCAsmStmt") nodes.push(v as ClangNode);
          for (const x of Object.values(v)) walk(x);
        }
      };
      walk(fn);
      const texts = nodes.length > 0 ? agreed(fn, nodes.length, asmTexts) : undefined;
      if (texts !== undefined) nodes.forEach((n, i) => found?.set(rangeKey(n), texts[i] as string));
    }
    return found.get(rangeKey(s));
  };
  const offsetOf = (e: ClangNode, fn?: ClangNode): number | undefined => {
    if (indexed !== undefined && fn !== undefined) {
      const d = offsetInFunction(e, fn);
      return d === undefined ? undefined : offsetOfDesignator(...d);
    }
    if (offsets === undefined) {
      const printed = clangCached(clang, args, file, [
        ...args,
        "-fsyntax-only",
        "-Xclang",
        "-ast-print",
        file,
      ]);
      // (A type may be an unnamed record's, `struct (unnamed struct at f.c:110:51)`.)
      const written = [
        ...printed.matchAll(/__builtin_offsetof\(((?:[^,()]|\([^()]*\))+),([^()]*)\)/g),
      ].map((m) => [m[1] as string, m[2] as string] as [string, string]);
      const nodes: ClangNode[] = [];
      const walk = (v: unknown): void => {
        if (Array.isArray(v)) for (const x of v) walk(x);
        else if (v !== null && typeof v === "object") {
          if ((v as ClangNode).kind === "OffsetOfExpr") nodes.push(v as ClangNode);
          for (const x of Object.values(v)) walk(x);
        }
      };
      for (const d of eachDecl()) walk(d);
      offsets = new Map();
      if (nodes.length === written.length)
        nodes.forEach((n, i) => offsets?.set(rangeKey(n), written[i] as [string, string]));
    }
    const d = offsets.get(rangeKey(e));
    return d === undefined ? undefined : offsetOfDesignator(...d);
  };
  // Enumeration constants, from the whole unit's declarations.
  let enums: Map<string, bigint> | undefined;
  const enumValue = (name: string, id?: string): bigint | undefined => {
    // (By id: the constant's own enumeration, in an indexed unit.)
    if (id !== undefined && indexed !== undefined) {
      const known = enumsById.get(id);
      if (known !== undefined) return known;
      const c = indexed.byId.get(id);
      const owner = c === undefined ? undefined : enumOf(c);
      if (owner !== undefined) {
        let next = 0n;
        for (const k of readDecl(indexed, owner).inner ?? []) {
          if (k.kind !== "EnumConstantDecl") continue;
          const v = enumInitValue(k);
          if (v !== undefined) next = BigInt(v);
          enumsById.set(k.id ?? "", next);
          next += 1n;
        }
        const v = enumsById.get(id);
        if (v !== undefined) return v;
      }
    }
    if (enums === undefined) {
      const values = new Map<string, bigint>();
      const walk = (n: ClangNode): void => {
        if (n.kind === "EnumDecl") {
          let next = 0n;
          for (const c of n.inner ?? []) {
            if (c.kind !== "EnumConstantDecl") continue;
            const v = enumInitValue(c);
            if (v !== undefined) next = BigInt(v);
            values.set(c.name ?? "", next);
            next += 1n;
          }
        }
        for (const k of n.inner ?? []) walk(k);
      };
      // (An indexed unit's enumerations each by itself, in order: a namespace's whole extent can be
      // larger than a string holds, V8's v8::internal.)
      if (indexed !== undefined)
        for (const e of [...enumDecls()].sort((a, b) => a.start - b.start))
          walk(readDecl(indexed, e));
      else
        for (const d of eachDecl(
          new Set(["EnumDecl", "TypedefDecl", "NamespaceDecl", "LinkageSpecDecl"]),
        ))
          walk(d);
      enums = values;
    }
    return enums.get(name);
  };
  const enumsById = new Map<string, bigint>();
  // An enumeration constant's enumeration: the EnumDecl whose extent holds it.
  const enumOf = (c: IndexedDecl): IndexedDecl | undefined => {
    if (indexed === undefined) return undefined;
    let best: IndexedDecl | undefined;
    for (const e of enumDecls()) if (e.start < c.start && c.end <= e.end) best = e;
    return best;
  };
  /**
   * A class template's parameters, by its name (`VMState`, with a tag or scopes or not): each
   * one's enumeration's name when it is a value of one (`StateTag`), else undefined; undefined
   * when the unit has no one template of the name, or its templates' parameters differ.
   */
  const paramTypes = new Map<string, (string | undefined)[] | undefined>();
  const templateParamTypes = (template: string): (string | undefined)[] | undefined => {
    const name =
      template
        .replace(/^(?:struct|class|union) /, "")
        .split("::")
        .pop() ?? "";
    if (paramTypes.has(name)) return paramTypes.get(name);
    const seen = new Set<string>();
    for (const d of (indexed as UnitIndex | undefined)?.byName.get(name) ?? []) {
      if (d.kind !== "ClassTemplateDecl") continue;
      // (One too long to read: not known.)
      let node: ClangNode;
      try {
        node = readDecl(indexed as UnitIndex, d);
      } catch {
        paramTypes.set(name, undefined);
        return undefined;
      }
      const types = (node.inner ?? [])
        .filter((c) => /TemplateParmDecl$/.test(c.kind))
        .map((c) => {
          if (c.kind !== "NonTypeTemplateParmDecl") return undefined;
          const t = (c.type?.desugaredQualType ?? c.type?.qualType ?? "").replace(/^enum /, "");
          const bare = t.split("::").pop() ?? "";
          return enumDecls().some((e) => e.name === bare) ? bare : undefined;
        });
      seen.add(JSON.stringify(types));
    }
    const [only] = seen;
    const v =
      seen.size === 1
        ? (JSON.parse(only as string) as (string | null)[]).map((x) => x ?? undefined)
        : undefined;
    paramTypes.set(name, v);
    return v;
  };
  const scopedEnums = new Map<string, boolean>();
  const scopedEnum = (e: IndexedDecl): boolean => {
    let v = scopedEnums.get(e.id);
    if (v === undefined) {
      v =
        (readDecl(indexed as UnitIndex, e) as { scopedEnumTag?: string }).scopedEnumTag !==
        undefined;
      scopedEnums.set(e.id, v);
    }
    return v;
  };
  let enumList: IndexedDecl[] | undefined;
  const enumDecls = (): IndexedDecl[] => {
    enumList ??= [...(indexed as UnitIndex).byId.values()].filter((d) => d.kind === "EnumDecl");
    return enumList;
  };
  const typedef: TypedefResolver = (name) => {
    let hit: string | undefined;
    let anonymous: ClangNode | undefined;
    const walk = (n: ClangNode, inRecord: boolean): void => {
      if (hit !== undefined) return;
      // (A C++ alias, `using token_position = const uint32_t *;`, of a namespace: as a typedef. One
      // in a class is the class's, its members' to name.)
      if (
        (n.kind === "TypedefDecl" || (n.kind === "TypeAliasDecl" && !inRecord)) &&
        n.name === name
      ) {
        const t = n.type?.desugaredQualType ?? n.type?.qualType;
        // `typedef struct { .. } Ctx;`: the desugared type is the typedef's own name.
        // (In C++, the record or enumeration takes the typedef's name, qualified by its
        // namespace: `icu_78::EmbeddingType`.)
        if (t === name || t?.endsWith(`::${name}`) === true) anonymous = n;
        else hit = t;
        return;
      }
      const record = [
        "CXXRecordDecl",
        "ClassTemplateDecl",
        "ClassTemplateSpecializationDecl",
      ].includes(n.kind);
      for (const k of n.inner ?? []) walk(k, inRecord || record);
    };
    for (const n of dumpOfNotClasses(name)) walk(n, false);
    if (hit !== undefined) return hit;
    if (anonymous !== undefined) return unnamedRecord(anonymous);
    // A member typedef of a class template's instance (`typename iterator_traits<char *>::
    // difference_type`): the instance's.
    // (Or of a class named in a dependent type, `typename _Prime_rehash_policy::_State`: not any
    // qualified name, whose qualifier may be a namespace's.)
    const member =
      /^(?:typename )?(.*>)::([A-Za-z_]\w*)$/.exec(name) ??
      /^typename ([A-Za-z_][\w:]*)::([A-Za-z_]\w*)$/.exec(name);
    if (member !== null) {
      // (In the class, or a base: `iterator_traits<It>` derives `__iterator_traits<It>`.)
      const inClass = (cls: ClangNode | undefined, depth: number): string | undefined => {
        for (const c of cls?.inner ?? [])
          if ((c.kind === "TypedefDecl" || c.kind === "TypeAliasDecl") && c.name === member[2]) {
            const t = c.type?.desugaredQualType ?? c.type?.qualType;
            if (t !== undefined) return t;
          }
        if (depth > 8) return undefined;
        for (const b of (
          cls as
            | { bases?: { type?: { qualType?: string; desugaredQualType?: string } }[] }
            | undefined
        )?.bases ?? []) {
          const bt = b.type?.desugaredQualType ?? b.type?.qualType;
          if (bt === undefined) continue;
          const hit = inClass(
            findRecord(`struct ${bt.replace(/^(struct|class) /, "")}`),
            depth + 1,
          );
          if (hit !== undefined) return hit;
        }
        return undefined;
      };
      // (A qualifier that is itself an alias, V8's `typename Bits1::HasPrototypeSlotBit::
      // FieldType`: the class it names, `BitField<bool, 7, 1>`.)
      let fr = findRecord(`struct ${member[1]}`);
      if (fr === undefined && member[1] !== name) {
        const q = typedef(`typename ${member[1]}`) ?? typedef(member[1] as string);
        if (q !== undefined && q !== member[1])
          fr = findRecord(`struct ${q.replace(/^(?:struct|class) /, "")}`);
      }
      const hit = inClass(fr, 0);
      if (hit !== undefined) return hit;
    }
    // A namespace's typedef or alias by its qualified name (`std::string`), in an indexed unit:
    // the one of that bare name inside a namespace of the qualifier's name.
    const scoped = /^(?:([A-Za-z_]\w*)::)+([A-Za-z_]\w*)$/.exec(name);
    if (indexed !== undefined && scoped !== null) {
      const [space, bare] = [scoped[1] as string, scoped[2] as string];
      const spaces = (indexed.byName.get(space) ?? []).filter((d) => d.kind === "NamespaceDecl");
      for (const d of indexed.byName.get(bare) ?? []) {
        if (d.kind !== "TypedefDecl" && d.kind !== "TypeAliasDecl") continue;
        if (d.parent !== undefined || !spaces.some((s) => s.start < d.start && d.end <= s.end))
          continue;
        const n = readDecl(indexed, d);
        const t = n.type?.desugaredQualType ?? n.type?.qualType;
        if (t !== undefined && t !== name && !/\b_[A-Z]\w*\b/.test(t)) return t;
      }
    }
    // An alias template's instance (`ada::result<url_aggregator>`, `template <class T> using
    // result = tl::expected<T, errors>`): its type with the arguments for its parameters.
    const lt = name.indexOf("<");
    // (A class template's instance of the same bare name, `std::basic_string<..>` against
    // `std::pmr::basic_string<..>`, is the class: its layout says so.)
    const isClass = ["struct", "class", "union"].some(
      (tag) => layout(recordKey(`${tag} ${name}`)) !== undefined,
    );
    if (lt > 0 && name.endsWith(">") && !isClass) {
      const bareAlias = name.slice(0, lt).split("::").pop() ?? "";
      const args = splitTemplateArgs(name.slice(lt + 1, -1));
      // (Qualified, `std::vector<..>`: an alias template of that namespace, not one of the bare
      // name in another, std::pmr's vector.)
      const space = name
        .slice(0, lt)
        .replace(/^(?:typename |::)/, "")
        .split("::")
        .slice(0, -1)
        .join("::");
      const inSpace = (n: ClangNode): boolean => {
        if (space === "" || indexed === undefined || n.id === undefined) return true;
        const d = indexed.byId.get(n.id);
        // (libstdc++'s inline namespaces, `std::__cxx11`, as the name leaves them out.)
        // (libstdc++'s inline namespace, `std::__cxx11`; not its others, `std::__detail`.)
        const plain = (x: string): string => x.replace(/::__cxx11\b/g, "");
        if (d === undefined) return true;
        const full = namespacesOf(indexed, d);
        // (Or written as far as it is qualified, `__detail::__unique_ptr_t` in std.)
        return plain(full) === plain(space) || full === space || full.endsWith(`::${space}`);
      };
      for (const n of dumpOf(bareAlias)) {
        if (n.kind !== "TypeAliasTemplateDecl" || n.name !== bareAlias || !inSpace(n)) continue;
        const paramDecls = (n.inner ?? []).filter(
          (c) => c.kind === "TemplateTypeParmDecl" || c.kind === "NonTypeTemplateParmDecl",
        );
        const params = paramDecls.map((c) => c.name ?? "");
        // A parameter the instance leaves out: its default, itself in the parameters before it.
        paramDecls.forEach((c, i) => {
          if (args[i] !== undefined) return;
          let dflt = (c as { defaultArg?: { type?: { qualType?: string } } }).defaultArg?.type
            ?.qualType;
          if (dflt === undefined) return;
          params.slice(0, i).forEach((pn, j) => {
            if (pn !== "" && args[j] !== undefined)
              dflt = (dflt as string).replace(new RegExp(`\\b${pn}\\b`, "g"), args[j] as string);
          });
          args[i] = dflt;
        });
        const alias = (n.inner ?? []).find((c) => c.kind === "TypeAliasDecl");
        let t = alias?.type?.qualType;
        if (t === undefined) continue;
        // (An alias of the template of its own name, `template <class... _Tp> using
        // unordered_map = std::unordered_map<_Tp...>`: the class it names.)
        if (new RegExp(`^(?:std::)?${bareAlias}<`).test(t.replace(/^(?:typename |::)/, "")))
          continue;
        paramDecls.forEach((c, i) => {
          const pn = params[i] as string;
          if (pn === "") return;
          // (A pack, `_Tp...`: every argument from its place.)
          if ((c as { isParameterPack?: boolean }).isParameterPack === true) {
            t = (t as string).replace(
              new RegExp(`\\b${pn}\\.\\.\\.`, "g"),
              args.slice(i).join(", "),
            );
            return;
          }
          if (args[i] !== undefined)
            t = (t as string).replace(new RegExp(`\\b${pn}\\b`, "g"), args[i] as string);
        });
        // (A class template's member alias, libstdc++'s `_Rb_tree::_Compatible_tree<_Cmp2> =
        // _Rb_tree<_Key, _Val, _KeyOfValue, _Cmp2, _Alloc>`: the class's parameters too, from its
        // instance the function is a member of.)
        return memberAliasOfInstance(n, t) ?? t;
      }
    }
    // An enumeration (`enum e`, `ns::e`): its underlying type, fixed (`enum class e : uint8_t`,
    // and int for a scoped one) or chosen by the compiler (int, or unsigned int when no
    // enumerator is negative).
    const bare =
      name
        .replace(/^enum /, "")
        .split("::")
        .pop() ?? name;
    let found: ClangNode | undefined;
    // A name in a class template's instance (`StringSearch<unsigned char>::SearchStrategy`): an
    // enumeration the template declares, else a class (not an enumeration of its bare name
    // elsewhere).
    const inTemplate = /^(?:enum )?(.*?)<.*>::(\w+)$/.exec(name);
    if (inTemplate !== null) {
      const owner = (inTemplate[1] as string).split("::").pop() ?? "";
      const inClass = (n: ClangNode, depth: number): void => {
        if (found !== undefined || depth > 2) return;
        if (n.kind === "EnumDecl" && n.name === bare) {
          found = n;
          return;
        }
        if (depth === 0 || n.kind === "CXXRecordDecl")
          for (const k of n.inner ?? []) inClass(k, depth + 1);
      };
      const findOwner = (n: ClangNode): void => {
        if (found !== undefined) return;
        if (n.kind === "ClassTemplateDecl" && n.name === owner) inClass(n, 0);
        else for (const k of n.inner ?? []) findOwner(k);
      };
      for (const n of dumpOf(owner)) findOwner(n);
      if (found === undefined) return undefined;
    }
    // (A qualified name in an indexed unit, `simdutf::result`: an enumeration inside a namespace or
    // class of the qualifier's name, not one of the bare name elsewhere: an enum `result` of
    // another library is not simdutf's struct.)
    const qualifier =
      inTemplate === null
        ? name
            .replace(/^enum /, "")
            .split("::")
            .slice(0, -1)
        : [];
    if (found === undefined && indexed !== undefined && qualifier.length > 0) {
      const scopes = (indexed.byName.get(qualifier[qualifier.length - 1] as string) ?? []).filter(
        (d) => d.kind === "NamespaceDecl" || d.kind === "CXXRecordDecl",
      );
      const enums = (indexed.byName.get(bare) ?? []).filter((d) => d.kind === "EnumDecl");
      // (One whose own scopes are the qualifier's, first: `v8::internal::Representation` is not
      // the enumeration `v8::internal::wasm::ValueTypeBase::Representation`, deeper in the
      // namespace, when a class is laid out by that name.)
      const want = [...qualifier, bare].join("::");
      const qualified = (d: IndexedDecl): string => {
        const classes: string[] = [];
        for (let x = d, k = 0; x.parent !== undefined && k < 8; k++) {
          const up = indexed.byId.get(x.parent);
          if (up === undefined || !RECORD_KINDS.has(up.kind)) break;
          classes.unshift(up.name);
          x = up;
        }
        return [namespacesOf(indexed, d), ...classes, d.name]
          .filter((p) => p !== "")
          .join("::")
          .replace(/::__cxx11\b/g, "");
      };
      const own = enums.find((d) => {
        const q = qualified(d);
        return q === want || q.endsWith(`::${want}`);
      });
      const isClass = ["struct", "class", "union"].some(
        (tag) => layout(recordKey(`${tag} ${name.replace(/^enum /, "")}`)) !== undefined,
      );
      const hit =
        own ??
        (isClass
          ? undefined
          : enums.find((d) => scopes.some((c) => c.start < d.start && d.end <= c.end)));
      if (hit !== undefined) found = readDecl(indexed, hit);
      // (None there, and the name is a class's: the class. A namespace alias, `icu::`, or a C
      // enumeration named through a namespace finds its enumeration below.)
      else if (scopes.length > 0 && isClass) return undefined;
    }
    // (The same in a unit without an index, over the whole unit's declarations, nested: `other::
    // status`, a struct, is not `yk::status`, an enumeration.)
    if (found === undefined && indexed === undefined && qualifier.length > 0) {
      const scope = qualifier[qualifier.length - 1] as string;
      const walk = (n: ClangNode, inScope: boolean): void => {
        if (found !== undefined) return;
        if (inScope && n.kind === "EnumDecl" && n.name === bare) {
          found = n;
          return;
        }
        const scoping = n.kind === "NamespaceDecl" || n.kind === "CXXRecordDecl";
        if (n.kind === "TranslationUnitDecl" || n.kind === "LinkageSpecDecl" || scoping)
          for (const k of n.inner ?? []) walk(k, scoping ? n.name === scope : inScope);
      };
      walk(wholeUnit(), false);
      if (
        found === undefined &&
        ["struct", "class", "union"].some(
          (tag) => layout(recordKey(`${tag} ${name.replace(/^enum /, "")}`)) !== undefined,
        )
      )
        return undefined;
    }
    const find = (n: ClangNode): void => {
      if (found !== undefined) return;
      if (n.kind === "EnumDecl" && n.name === bare) {
        found = n;
        return;
      }
      for (const k of n.inner ?? []) find(k);
    };
    if (found === undefined) for (const n of dumpOfNotClasses(bare)) find(n);
    if (found === undefined) return undefined;
    const fixed = (
      found as { fixedUnderlyingType?: { qualType?: string; desugaredQualType?: string } }
    ).fixedUnderlyingType;
    if (fixed !== undefined) return fixed.desugaredQualType ?? fixed.qualType;
    if ((found as { scopedEnumTag?: string }).scopedEnumTag !== undefined) return "int";
    const negative = (found.inner ?? []).some(
      (c) => c.kind === "EnumConstantDecl" && (enumValue(c.name ?? "") ?? 0n) < 0n,
    );
    return negative ? "int" : "unsigned int";
  };
  /**
   * A typedef of an unnamed record: the layout dump's name for it (`struct (unnamed at f.c:1:9)`),
   * the unnamed layout with the record's fields, in order (an indexed unit: the record by id).
   */
  const unnamedRecord = (typedef: ClangNode): string | undefined => {
    let id: string | undefined;
    const find = (n: ClangNode): void => {
      const d =
        (n as { decl?: { id?: string; kind?: string }; ownedTagDecl?: { id?: string } })
          .ownedTagDecl ?? (n as { decl?: { id?: string; kind?: string } }).decl;
      if (id === undefined && d?.id !== undefined) id = d.id;
      for (const k of n.inner ?? []) find(k);
    };
    find(typedef);
    if (id === undefined) return undefined;
    // The record (or enumeration) by id: the index's, else the whole unit's top level.
    let node: ClangNode | undefined;
    if (indexed !== undefined) {
      const rec = indexed.byId.get(id);
      node = rec === undefined ? undefined : readDecl(indexed, rec);
    }
    // (Ids are addresses in one dump: the filtered dump that gave the typedef has its tag too.)
    else
      node =
        dumpOf(typedef.name ?? "").find((d) => d.id === id) ??
        (wholeUnit().inner ?? []).find((d) => d.id === id);
    if (node === undefined) return undefined;
    // `typedef enum { A, B } e;`: its underlying type, as clang chooses it (unsigned int when no
    // enumerator is negative, else int).
    if (node.kind === "EnumDecl") {
      const fixed = (node as { fixedUnderlyingType?: { qualType?: string } }).fixedUnderlyingType;
      if (fixed?.qualType !== undefined) return fixed.qualType;
      let next = 0n;
      let negative = false;
      for (const c of node.inner ?? []) {
        if (c.kind !== "EnumConstantDecl") continue;
        const v = enumInitValue(c);
        if (v !== undefined) next = BigInt(v);
        if (next < 0n) negative = true;
        next += 1n;
      }
      return negative ? "int" : "unsigned int";
    }
    // (A named one, `typedef struct UDataMemory UDataMemory;` in C++, where the typedef reads as
    // its record: the record.)
    if (node.name !== undefined && node.name !== "" && RECORD_KINDS.has(node.kind))
      return `${(node as { tagUsed?: string }).tagUsed ?? "struct"} ${node.name}`;
    // (An anonymous member record, `union { u128 r; struct { u64 l, h; }; }`, by its type, as the
    // layouts key it.)
    // (Not an unnamed bit-field, `uint32_t : 1;`: padding, which the layouts do not list.)
    const fields = (node.inner ?? [])
      .filter(
        (f) =>
          f.kind === "FieldDecl" &&
          !((f as { isBitfield?: boolean }).isBitfield === true && (f.name ?? "") === ""),
      )
      .map(memberName);
    // (No fields to tell it by: not one of the unnamed records.)
    if (fields.length === 0) return undefined;
    layout(""); // the layouts, read
    const same = [...(layouts ?? [])]
      .filter(
        ([key, l]) =>
          // (Each once: not again under its `::`-qualified key.)
          !key.startsWith("::") &&
          /\(unnamed at /.test(key) &&
          [...l.fields.keys()].join(",") === fields.join(","),
      )
      .map(([key]) => key);
    // (Several with these fields, musl's `struct { union { .. } __u; }` typedefs: the one declared
    // where this record is, by its line and column.)
    if (same.length > 1) {
      const loc = (
        node as {
          loc?: { line?: number; col?: number; spellingLoc?: { line?: number; col?: number } };
        }
      ).loc;
      const line = loc?.line ?? loc?.spellingLoc?.line;
      const col = loc?.col ?? loc?.spellingLoc?.col;
      const at = same.filter((k) =>
        line !== undefined ? k.endsWith(`:${line}:${col})`) : k.endsWith(`:${col})`),
      );
      if (at.length === 1) return at[0];
    }
    return same[0];
  };
  let layouts: Map<string, RecordLayout> | undefined;
  // (Layouts by their names without template-qualified scopes: each with its full name.)
  let looseLayouts: Map<string, [string, RecordLayout][]> | undefined;
  const layout: LayoutResolver = (name) => {
    if (layouts === undefined) {
      const run = (more: readonly string[]): string =>
        clangCached(clang, args, file, [...args, ...more, file]);
      let dump: string;
      try {
        // (No crash reproducer left behind: 15 MB a unit of V8.)
        dump = run([
          "-fsyntax-only",
          "-fno-crash-diagnostics",
          "-Xclang",
          "-fdump-record-layouts-complete",
        ]);
      } catch {
        // clang 18 can crash dumping every record of libstdc++'s headers: the records code
        // generation lays out, then.
        dump = run(["-S", "-emit-llvm", "-o", "/dev/null", "-Xclang", "-fdump-record-layouts"]);
      }
      layouts = recordLayouts(dump);
    }
    // An enumeration's argument as clang spells it in a type, a cast (`_Sp_counted_deleter<..,
    // (_Lock_policy)2U>`): the dump's, its enumerator (`__gnu_cxx::_S_atomic`), first.
    if (/[<,]\s*\([A-Za-z_][\w:]*\)-?\d/.test(name)) {
      const named = name.replace(
        /([<,]\s*)\(([A-Za-z_][\w:]*)\)(-?\d+)[uUlL]*(?=\s*[,>])/g,
        (m, pre: string, type: string, n: string) => {
          const bare = type.split("::").pop() ?? type;
          for (const d of dumpOfNotClasses(bare)) {
            const walk = (x: ClangNode): string | undefined => {
              if (x.kind === "EnumDecl" && x.name === bare) {
                let next = 0n;
                for (const k of x.inner ?? []) {
                  if (k.kind !== "EnumConstantDecl") continue;
                  const v = enumInitValue(k);
                  if (v !== undefined) next = BigInt(v);
                  if (next === BigInt(n)) return k.name;
                  next += 1n;
                }
                return undefined;
              }
              for (const c of x.inner ?? []) {
                const r = walk(c);
                if (r !== undefined) return r;
              }
              return undefined;
            };
            const hit = walk(d);
            if (hit !== undefined) return `${pre}${hit}`;
          }
          return m;
        },
      );
      if (named !== name) {
        const l = layout(named);
        if (l !== undefined) return l;
      }
    }
    // (Of records the dump names alike, local classes of a function template's instances: the
    // one whose bases are of the instance the function being raised is of.)
    {
      const own = recordKey(name);
      // (Not a name with namespaces the dump has exactly, `class simdjson::fallback::ondemand::
      // parser` of the parsers of each implementation: that one, see below.)
      const qualified = fullRecordKey(name);
      if (layouts.has(`${own}#2`) && !(qualified !== own && layouts.has(`::${qualified}`))) {
        const variants: RecordLayout[] = [];
        for (let n = 1; ; n++) {
          const v = layouts.get(n === 1 ? own : `${own}#${n}`);
          if (v === undefined) break;
          variants.push(v);
        }
        // (The function's own local class of the name: the one with its fields.)
        const local = localRecord(name);
        if (local !== undefined) {
          const names = (local.inner ?? [])
            .filter((c) => c.kind === "FieldDecl")
            .map((c) => c.name ?? "")
            .join(",");
          const byFields = variants.filter((v) => [...v.fields.keys()].join(",") === names);
          // (One shape, as code reads it, kept twice: the same fields at the same offsets, of a
          // size, a pointer's whatever it points to, `basic_string<char> *` and
          // `basic_string<char32_t> *` of `_M_guarded`: either.)
          const layoutShape = (v: RecordLayout): string =>
            JSON.stringify([
              v.size,
              [...(v.bases ?? [])],
              [...v.fields].map(([k, f]) => [
                k,
                f.offset,
                /[*&]\s*$/.test(f.type) ? "pointer" : f.type,
              ]),
            ]);
          if (byFields.length > 0 && new Set(byFields.map(layoutShape)).size === 1)
            return byFields[0];
        }
        const described = new Map(variants.map((v) => [[...(v.bases?.keys() ?? [])].join(";"), v]));
        const mine = ofRaisingSymbol([...described.keys()]);
        if (mine.length === 1) return described.get(mine[0] as string);
      }
    }
    // A name with namespaces (`class simdjson::fallback::ondemand::parser`, or `ondemand::
    // json_iterator` as written in a namespace): the record of those namespaces, by its last ones.
    // (recordKey's name without them is any of the records of that name.)
    const full = fullRecordKey(name);
    if (full !== recordKey(name)) {
      const exact = layouts.get(`::${full}`);
      if (exact !== undefined) return exact;
      const tag = /^(struct|class|union) /.exec(full)?.[0] ?? "";
      const body = full.slice(tag.length);
      let found: RecordLayout | undefined;
      let count = 0;
      for (const [k, l] of layouts) {
        if (!k.startsWith("::")) continue;
        const kb = k.slice(2).replace(/^(struct|class|union) /, "");
        if (kb === body || kb.endsWith(`::${body}`)) {
          if (found !== l) count++;
          found = l;
        }
      }
      if (count === 1) return found;
    } else if (contextSpaces !== "") {
      // Without namespaces, of a name several namespaces have a class of: the one nearest the
      // function's own namespaces, from the innermost out.
      const tag = /^(struct|class|union) /.exec(full)?.[0] ?? "";
      const body = full.slice(tag.length);
      const byScope = new Map<string, RecordLayout>();
      for (const [k, l] of layouts) {
        if (!k.startsWith("::")) continue;
        const kb = k.slice(2).replace(/^(struct|class|union) /, "");
        if (kb.endsWith(`::${body}`)) byScope.set(kb.slice(0, -body.length - 2), l);
      }
      if (byScope.size > 1) {
        const parts = contextSpaces.split("::");
        for (let n = parts.length; n >= 0; n--) {
          const hit = byScope.get(parts.slice(0, n).join("::"));
          if (hit !== undefined) return hit;
        }
      }
    }
    // (An enumeration's argument as its value, `_Sp_counted_deleter<.., 2>` as an instance's
    // arguments record it, against the dump's enumerator, `_S_atomic`: the layout whose
    // arguments are these, an enumerator equal to its value.)
    const byEnumerator = (want: string): RecordLayout | undefined => {
      const lt = want.indexOf("<");
      if (lt <= 0 || !/[<,]\s*-?\d+\s*[,>]/.test(want)) return undefined;
      const head = want.slice(0, lt + 1);
      // (Argument by argument, a nested class's too, `<.., 2>::_Impl`; an enumerator whole with
      // its scopes, `v8::EXTERNAL`, by them: by its name alone it can be another enumeration's.)
      const tokens = (x: string): string[] =>
        x
          .split(/([<>,])/)
          .map((t) => t.trim())
          .filter((t) => t !== "");
      // (A bare one, as the dump writes `VMState<EXTERNAL>`: any value an enumerator of its name has
      // in the unit, V8's two `EXTERNAL`s' 5 and 6; then only when one layout matches.)
      // (Of the enumeration its template's parameter is, when the template says: `VMState<OTHER>`
      // is StateTag's OTHER, not EmbedderStateTag's.)
      const params = templateParamTypes(head.slice(0, -1));
      const valuesOf = (a: string, at: number | undefined): bigint[] => {
        if (!/^[A-Za-z_]\w*$/.test(a)) {
          const v = qualifiedEnumerator(a);
          return v === undefined ? [] : [v];
        }
        const of = at === undefined ? undefined : params?.[at];
        const all = (indexed?.byName.get(a) ?? [])
          .filter((d) => d.kind === "EnumConstantDecl")
          .filter((d) => of === undefined || enumOf(d)?.name === of)
          .map((d) => enumValue(a, d.id))
          .filter((v): v is bigint => v !== undefined);
        const v = enumValue(a);
        return all.length > 0 ? all : v === undefined || of !== undefined ? [] : [v];
      };
      const wt = tokens(want);
      // (Each token's argument of the template, at its first level.)
      const argAt: (number | undefined)[] = [];
      for (let i = 0, depth = 0, n = 0; i < wt.length; i++) {
        const t = wt[i];
        if (t === "<") depth++;
        else if (t === ">") depth--;
        else if (t === "," && depth === 1) n++;
        argAt.push(depth === 1 && t !== "<" && t !== "," ? n : undefined);
      }
      const hits: RecordLayout[] = [];
      for (const [k, l] of layouts ?? []) {
        if (!k.startsWith(head)) continue;
        const kt = tokens(k);
        if (
          kt.length === wt.length &&
          kt.every(
            (a, i) =>
              a === wt[i] ||
              (/^-?\d+$/.test(wt[i] ?? "") &&
                valuesOf(a, argAt[i]).includes(BigInt(wt[i] as string))),
          ) &&
          !hits.includes(l)
        )
          hits.push(l);
      }
      return hits.length === 1 ? hits[0] : undefined;
    };
    {
      const l = byEnumerator(recordKey(name));
      if (l !== undefined) return l;
    }
    // (An explicit specialization, whose layout the dump names by its arguments as written, a
    // typedef's name, `StrongRootAllocator<Address>`, against the instance's canonical `<unsigned
    // long>`: the one layout whose arguments are these, a typedef's of its type.)
    {
      const want = recordKey(name);
      const lt = want.indexOf("<");
      // (Only of a name the dump has no layout of: `atomic<long>` is its own, not `atomic<_Bool>`.)
      if (lt > 0 && !layouts.has(want)) {
        const head = want.slice(0, lt + 1);
        const tokens = (x: string): string[] =>
          x
            .split(/([<>,]|::)/)
            .map((t) => t.trim())
            .filter((t) => t !== "");
        const wt = tokens(want);
        const aliased = new Map<string, string | undefined>();
        const alias = (a: string): string | undefined => {
          // (A type's own name, `_Bool`, `long`, is no typedef.)
          if (BUILTIN_TYPE_WORDS.has(a)) return undefined;
          if (!aliased.has(a)) {
            const t = typedef(a);
            aliased.set(a, t === undefined ? undefined : recordKey(t));
          }
          return aliased.get(a);
        };
        const hits = new Set<RecordLayout>();
        for (const [k, l] of layouts) {
          if (!k.startsWith(head) || k === want) continue;
          const kt = tokens(k);
          if (
            kt.length === wt.length &&
            kt.some((a, i) => a !== wt[i]) &&
            kt.every((a, i) => a === wt[i] || (/^[A-Za-z_]\w*$/.test(a) && alias(a) === wt[i]))
          )
            hits.add(l);
        }
        if (hits.size === 1) return [...hits][0];
      }
    }
    // (A variadic template's instance of no arguments spelled without them, `std::tuple`: the
    // dump's `tuple<>`.)
    if (!name.includes("<")) {
      const empty = layouts.get(recordKey(`${name}<>`));
      if (empty !== undefined) return empty;
    }
    // (A class template's instance spelled with its default arguments, which the dump omits.)
    // (And, last, an argument named in its class's scope, `__shared_ptr<BaseOptionField>`, the
    // dump's `__shared_ptr<OptionsParser<DebugOptions>::BaseOptionField>`: by the names without
    // template-qualified scopes, when one layout has them.)
    const loose = (k: string): string => {
      let x = k;
      for (let prev = "", g = 0; prev !== x && g < 8; g++) {
        prev = x;
        x = x.replace(/\b[A-Za-z_]\w*<[^<>]*(?:<[^<>]*(?:<[^<>]*>[^<>]*)*>[^<>]*)*>::/g, "");
      }
      return x;
    };
    if (looseLayouts === undefined) {
      looseLayouts = new Map();
      for (const [k, l] of layouts) {
        if (k.startsWith("::")) continue;
        const lk = loose(k);
        if (lk === k) continue;
        looseLayouts.set(lk, [...(looseLayouts.get(lk) ?? []), [k, l]]);
      }
    }
    // (Of several, `OptionsParser<X>::BaseOptionField` of each X: the one whose scope the class
    // being raised names, `__shared_ptr_access<OptionsParser<DebugOptions>::BaseOptionField>`.)
    const here = localScopes.map((x) => recordKey(x).replace(/\s+/g, "")).join(" ");
    const byLoose = (k: string): RecordLayout | undefined => {
      const hits = looseLayouts?.get(loose(k)) ?? [];
      if (hits.length <= 1) return hits[0]?.[1];
      const scoped = hits.filter(([full]) =>
        [...full.matchAll(/\b[A-Za-z_]\w*<[^<>]*(?:<[^<>]*>[^<>]*)*>::\w+/g)].every((m) =>
          here.includes(m[0].replace(/\s+/g, "")),
        ),
      );
      if (scoped.length === 1) return scoped[0]?.[1];
      const bySymbol = ofRaisingSymbol(hits.map(([full]) => full));
      return bySymbol.length === 1 ? hits.find(([full]) => full === bySymbol[0])?.[1] : undefined;
    };
    let key = recordKey(name);
    for (let tries = 0; tries < 8; tries++) {
      // (With a default argument left out, an enumeration's spelled by its enumerator too:
      // `SharedMutexGuard<1, 0>` is the dump's `SharedMutexGuard<v8::base::kShared>`.)
      const l = layouts.get(key) ?? byLoose(key) ?? (tries > 0 ? byEnumerator(key) : undefined);
      if (l !== undefined) return l;
      // (Its first argument list, and what follows it: `basic_string<..>::_Alloc_hider`.)
      const lt = key.indexOf("<");
      let gt = -1;
      for (let i = lt, depth = 0; lt >= 0 && i < key.length && gt < 0; i++) {
        if (key[i] === "<") depth++;
        else if (key[i] === ">" && --depth === 0) gt = i;
      }
      if (gt < 0) break;
      const args = splitTemplateArgs(key.slice(lt + 1, gt));
      // (To none: `_Sp_counted_base<2>`, its one argument its default, is the dump's
      // `_Sp_counted_base<>`.)
      if (args.length < 1 || (args.length === 1 && args[0] === "")) break;
      key = `${key.slice(0, lt + 1)}${args.slice(0, -1).join(", ")}${key.slice(gt)}`;
    }
    // (Default arguments spelled at any depth, `<const char *, basic_string<char, char_traits<
    // char>, allocator<char>>>`: the layout whose arguments are a prefix of these, at each.)
    const want = recordKey(name);
    const lt = want.indexOf("<");
    if (lt < 0) {
      // An unnamed record clang names by its typedef (`typedef struct { .. } niels_s;` is
      // `struct niels_s` in a desugared type): the unnamed layout of that typedef.
      const tag = /^(?:struct|union) (\w+)$/.exec(name.trim());
      if (tag === null || name.trim() === `struct ${UNNAMED_GUARD}`) return undefined;
      // (Its typedefs alone: a class of that name can be past a string's length to read, V8's
      // `Builtins` at 1 GB.)
      const typedefs =
        indexed === undefined
          ? dumpOf(tag[1] as string)
          : (indexed.byName.get(tag[1] as string) ?? [])
              .filter((d) => d.kind === "TypedefDecl")
              .map((d) => readDecl(indexed, d));
      for (const n of typedefs) {
        if (n.kind !== "TypedefDecl" || n.name !== tag[1]) continue;
        const key2 = unnamedRecord(n);
        if (key2 !== undefined && key2 !== name) return layouts.get(key2);
      }
      return undefined;
    }
    const head = want.slice(0, lt + 1);
    let byHead = layoutsByHead.get(head);
    if (byHead === undefined) {
      byHead = [...layouts.keys()].filter((k) => k.startsWith(head));
      layoutsByHead.set(head, byHead);
    }
    for (const k of byHead) if (argsPrefix(k, want)) return layouts.get(k);
    // (Last: libstdc++'s default arguments at any depth left out, `basic_string<char,
    // char_traits<char>, allocator<char>>` as `basic_string<char>`, and an argument that is an
    // expression, `__hash_cached::value`, any: the one layout of these, `_Hash_node_value<pair<
    // const basic_string<char>, Info>, 1>`.)
    const noDefaults = (k: string): string => {
      let x = k.replace(/\s+/g, "");
      for (let prev = "", g = 0; prev !== x && g < 8; g++) {
        prev = x;
        x = x
          .replace(/,char_traits<[^<>]*>(?=[,>])/g, "")
          .replace(/,allocator<[^<>]*(?:<[^<>]*(?:<[^<>]*>[^<>]*)*>[^<>]*)*>(?=>)/g, "");
      }
      return x;
    };
    // (And an argument named in its class template's scope, `pair<const basic_string<char>,
    // OptionInfo>`, the dump's `OptionsParser<Opts>::OptionInfo`: without template scopes, of
    // several the one whose scopes the class being raised names, as byLoose.)
    const tokens = (k: string): string[] =>
      noDefaults(loose(k))
        .split(/([<>,])/)
        .filter((t) => t !== "");
    const wt = tokens(want);
    // (recordKey leaves `__hash_cached::value` as `value`.)
    const expression = (t: string | undefined): boolean =>
      t === "value" || /::value$/.test(t ?? "");
    const one = (hits: string[]): RecordLayout | undefined => {
      if (hits.length === 1) return layouts?.get(hits[0] as string);
      const scoped = hits.filter((full) =>
        [...full.matchAll(/\b[A-Za-z_]\w*<[^<>]*(?:<[^<>]*>[^<>]*)*>::\w+/g)].every((m) =>
          here.includes(m[0].replace(/\s+/g, "")),
        ),
      );
      if (scoped.length === 1) return layouts?.get(scoped[0] as string);
      const bySymbol = ofRaisingSymbol(hits);
      return bySymbol.length === 1 ? layouts?.get(bySymbol[0] as string) : undefined;
    };
    if (wt.some(expression)) {
      const hit = one(
        byHead.filter((k) => {
          const kt = tokens(k);
          return kt.length === wt.length && kt.every((t, i) => t === wt[i] || expression(wt[i]));
        }),
      );
      if (hit !== undefined) return hit;
    } else {
      // (Its trailing arguments too, a default the dump leaves out: `__shared_ptr<.., 2>`'s
      // lock policy.)
      for (let w = want, tries = 0; tries < 4; tries++) {
        const nw = noDefaults(loose(w));
        const hit = one(byHead.filter((k) => noDefaults(loose(k)) === nw));
        if (hit !== undefined) return hit;
        let gt = -1;
        for (let i = lt, depth = 0; i < w.length && gt < 0; i++) {
          if (w[i] === "<") depth++;
          else if (w[i] === ">" && --depth === 0) gt = i;
        }
        if (gt < 0) break;
        const args = splitTemplateArgs(w.slice(lt + 1, gt));
        if (args.length < 2) break;
        w = `${w.slice(0, lt + 1)}${args.slice(0, -1).join(", ")}${w.slice(gt)}`;
      }
    }
    // (One code generation does not lay out, a type of a function it does not emit,
    // `std::pair<__normal_iterator<char *, basic_string<char>>, bool>`: laid out as clang lays it
    // out for its sizeof, in a unit of this one and that, once.)
    const bare = name.replace(/^(?:struct|class|union) /, "");
    if (/::/.test(bare) && !/\((?:unnamed|anonymous|lambda)/.test(bare) && !forced.has(bare)) {
      forced.add(bare);
      const work = mkdtempSync(join(tmpdir(), "yakcc-layout-"));
      try {
        // (Kept by the type it lays out: the probe's and the header's paths are temporary.)
        const more = recordLayouts(
          keptText(clang, args, file, ["layout of", bare, ...args], () => {
            const probe = join(work, "probe.cpp");
            // (The unit once, precompiled: a probe that includes it compiles all of it again, 85
            // times a raise of ada, each as long as a V8 unit's compile.)
            const pch = unitPch();
            writeFileSync(
              probe,
              pch !== undefined
                ? `static_assert(sizeof(${bare}) > 0, "");\n`
                : `#include ${JSON.stringify(file)}\nstatic_assert(sizeof(${bare}) > 0, "");\n`,
            );
            return execFileSync(
              clang,
              [
                ...args,
                ...(pch !== undefined ? ["-include-pch", pch] : []),
                "-fsyntax-only",
                "-Xclang",
                "-fdump-record-layouts",
                probe,
              ],
              {
                encoding: "utf8",
                maxBuffer: 1 << 30,
                stdio: ["ignore", "pipe", "ignore"],
              },
            );
          }),
        );
        let added = false;
        for (const [k, l] of more)
          if (!layouts.has(k)) {
            layouts.set(k, l);
            added = true;
          }
        if (added) {
          layoutsByHead.clear();
          looseLayouts = undefined;
          return layout(name);
        }
      } catch {
        // (Not a type clang can name there: none.)
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    }
    return undefined;
  };
  // (Types laid out by their sizeof, each once: see layout.)
  const forced = new Set<string>();
  // The unit as a precompiled header, for those probes, made once; none (undefined) if clang
  // cannot make one, and the probes include the unit.
  let pchPath: string | null | undefined;
  const unitPch = (): string | undefined => {
    if (pchPath === undefined) {
      pchPath = null;
      const dir = mkdtempSync(join(tmpdir(), "yakcc-pch-"));
      unitTemps.push(dir);
      const out = join(dir, "unit.pch");
      try {
        execFileSync(clang, [...args, "-x", "c++-header", file, "-o", out], {
          stdio: ["ignore", "ignore", "ignore"],
        });
        pchPath = out;
      } catch {
        pchPath = null;
      }
    }
    return pchPath ?? undefined;
  };
  const layoutsByHead = new Map<string, string[]>();
  // Module state: each static the atoms use, keyed and defined (when this unit defines it).
  const statics = new Map<string, StaticDef>();
  const staticKeys = new Map<string, string | undefined>(); // decl id (or name) -> key
  const definitionOf = (name: string, type: string): ClangNode | undefined => {
    let decl: ClangNode | undefined;
    let tentative: ClangNode | undefined;
    const walk = (n: ClangNode, inFunction: boolean): void => {
      if (
        n.kind === "VarDecl" &&
        !inFunction &&
        n.name === name &&
        (type === "" ||
          normType(n.type?.qualType ?? "").replace(/\[\d*\]/g, "[]") ===
            type.replace(/\[\d*\]/g, "[]")) &&
        n.storageClass !== "extern"
      ) {
        if (initOf(n) !== undefined) decl ??= n;
        else tentative ??= n;
      }
      const fn = n.kind === "FunctionDecl" || n.kind === "CXXMethodDecl";
      for (const k of n.inner ?? []) walk(k, inFunction || fn);
    };
    for (const n of dumpOf(name)) walk(n, false);
    return decl ?? tentative;
  };
  /** Whether the unit declares a global of the name weak (`__attribute__((weak))`). */
  const weakDecl = (name: string): boolean => {
    let hit = false;
    const walk = (n: ClangNode, inFunction: boolean): void => {
      if (hit) return;
      if (
        n.kind === "VarDecl" &&
        !inFunction &&
        n.name === name &&
        (n.inner ?? []).some((k) => k.kind === "WeakAttr")
      )
        hit = true;
      const fn = n.kind === "FunctionDecl" || n.kind === "CXXMethodDecl";
      for (const k of n.inner ?? []) walk(k, inFunction || fn);
    };
    for (const n of dumpOf(name)) walk(n, false);
    return hit;
  };
  /**
   * A function's inline request, as clang's code generation reads it from the definition and its
   * earlier declarations: `noinline` first, then `always_inline` (both inherited onto the
   * definition), then the `inline` keyword on any declaration (#2153).
   */
  const inlineOf = (fn: ClangNode): "always" | "hint" | "never" | undefined => {
    const attrs = (fn.inner ?? []).map((k) => k.kind);
    if (attrs.includes("NoInlineAttr")) return "never";
    if (attrs.includes("AlwaysInlineAttr")) return "always";
    const inline = (d: ClangNode): boolean => (d as { inline?: boolean }).inline === true;
    if (inline(fn)) return "hint";
    // (Its other declarations, by name and type: the ids are of another dump of the unit.)
    let hit = false;
    const walk = (n: ClangNode): void => {
      if (hit) return;
      if (
        n.kind === fn.kind &&
        n.name === fn.name &&
        n.type?.qualType === fn.type?.qualType &&
        inline(n)
      )
        hit = true;
      for (const k of n.inner ?? []) if (k.kind?.endsWith("Stmt") !== true) walk(k);
    };
    for (const n of dumpOf(fn.name ?? "")) walk(n);
    return hit ? "hint" : undefined;
  };
  /** The globals the atoms use that the unit declares weak and does not define. */
  const weakRefs = new Set<string>();
  /** A thread-local global of the name this unit declares, if any. */
  const threadLocalDecl = (name: string): ClangNode | undefined => {
    let hit: ClangNode | undefined;
    const walk = (n: ClangNode, inFunction: boolean): void => {
      if (hit !== undefined) return;
      if (n.kind === "VarDecl" && !inFunction && n.name === name && threadLocal(n)) hit = n;
      const fn = n.kind === "FunctionDecl" || n.kind === "CXXMethodDecl";
      for (const k of n.inner ?? []) walk(k, inFunction || fn);
    };
    for (const n of dumpOf(name)) walk(n, false);
    return hit;
  };
  /** A function's definition by its declaration's id (a constexpr function a constant calls). */
  const functionById = (f: ClangNode): ClangNode | undefined => {
    let hit: ClangNode | undefined;
    const walk = (n: ClangNode): void => {
      if (hit !== undefined) return;
      if (
        (n.kind === "FunctionDecl" || n.kind === "CXXMethodDecl") &&
        (n.id === f.id || (n as { previousDecl?: string }).previousDecl === f.id) &&
        (n.inner ?? []).some((k) => k.kind === "CompoundStmt")
      ) {
        hit = n;
        return;
      }
      for (const k of n.inner ?? []) walk(k);
    };
    for (const n of dumpOf(f.name ?? "")) walk(n);
    return hit;
  };
  /**
   * A function's local static's key, by the function's symbol: its unit's; C++ of several units,
   * one of an external function (an inline one's in every unit that has it is one object, as
   * the language makes it), every unit's alike.
   */
  const localStaticKeyByName = (fnSymbol: string, name: string): string =>
    bySymbol && /^_Z/.test(fnSymbol) && !/^_ZL|L\d|_GLOBAL__N|\$_/.test(fnSymbol)
      ? `${fnSymbol}.${name}`
      : `${unit}:${fnSymbol}.${name}`;
  // Two statics of one name in one function are two objects (C: one in each of two blocks, or a
  // macro's `static yk fn_;` expanded twice): the first has the name's key, each later one the
  // key and its count, in the order their declarations are met.
  const localStaticOwners = new Map<string, string[]>();
  const localStaticKey = (fnSymbol: string, name: string, id?: string): string => {
    const base = localStaticKeyByName(fnSymbol, name);
    if (id === undefined) return base;
    const owners = localStaticOwners.get(base) ?? [];
    localStaticOwners.set(base, owners);
    if (!owners.includes(id)) owners.push(id);
    const n = owners.indexOf(id);
    return n === 0 ? base : `${base}~${n + 1}`;
  };
  // C++ globals whose initializers run code: each constructed by an atom of its own, a function
  // whose body declares it (as a static local is constructed where it is declared), by the
  // global's key; in the unit's order.
  const initializers: { key: string; order: number }[] = [];
  const dynamicGlobal = (key: string, decl: ClangNode): void => {
    const t = ctype(decl.type);
    statics.set(key, { size: Math.max(1, sizeOf(t)), align: Math.max(1, alignOf(t)), init: [] });
    statics.set(`${key}#guard`, { size: 1, align: 1, init: [] });
    const initKey = `__yk_init__${key.replace(/\W/g, "_")}`;
    if (found.has(initKey)) return;
    found.set(initKey, {
      kind: "FunctionDecl",
      id: `yk-init:${key}`,
      name: initKey,
      type: { qualType: "void (void)" },
      inner: [
        {
          kind: "CompoundStmt",
          inner: [
            {
              kind: "DeclStmt",
              inner: [{ ...decl, storageClass: "static", ykGlobalKey: key } as ClangNode],
            },
          ],
        },
      ],
    } as ClangNode);
    const at = decl.id === undefined ? undefined : indexed?.byId.get(decl.id)?.start;
    initializers.push({ key: initKey, order: at ?? Number.MAX_SAFE_INTEGER });
  };
  // The function being raised, and the static locals of the functions enclosing one (by id).
  let raising: ClangNode | undefined;
  const enclosingLocals = new Map<string, Map<string, ClangNode>>();
  /**
   * A static local of a function enclosing the one being raised (a lambda's, whose symbol is
   * `_ZZ<the enclosing function's encoding>E...`): its declaration, and that function's symbol.
   */
  const enclosingLocal = (id: string): { decl: ClangNode; fn: string } | undefined => {
    const sym = raising === undefined ? undefined : symbolOf(raising);
    if (indexed === undefined || sym === undefined || !sym.startsWith("_ZZ")) return undefined;
    for (let i = sym.indexOf("E", 3); i > 0; i = sym.indexOf("E", i + 1)) {
      // (An `extern "C"` function's encoding is its name alone, `5yk_in`, and its symbol the name.)
      const encoding = sym.slice(3, i);
      const plain = /^(\d+)(\w+)$/.exec(encoding);
      const fn =
        plain !== null && (plain[2] as string).length === Number(plain[1])
          ? indexed.byMangled.has(`_Z${encoding}`)
            ? `_Z${encoding}`
            : (plain[2] as string)
          : `_Z${encoding}`;
      const at = indexed.byMangled.get(fn);
      if (at === undefined) continue;
      let locals = enclosingLocals.get(fn);
      if (locals === undefined) {
        const found = new Map<string, ClangNode>();
        const walk = (n: ClangNode): void => {
          if (n.kind === "VarDecl" && n.storageClass === "static" && n.id !== undefined)
            found.set(n.id, n);
          for (const c of n.inner ?? []) walk(c);
        };
        walk(readDecl(indexed, at));
        locals = found;
        enclosingLocals.set(fn, locals);
      }
      const decl = locals.get(id);
      if (decl !== undefined) return { decl, fn };
    }
    return undefined;
  };
  // (A thread-local's refusal, by the reference's id: each atom that uses it is refused.)
  const threadRefused = new Map<string, ClangNode>();
  const staticHook = (d: ClangNode, fnName?: string, dynamic = false): string | undefined => {
    const refusedAs = threadRefused.get(`${fnName ?? ""}:${d.id ?? d.name}`);
    if (refusedAs !== undefined) refuseThreadLocal(refusedAs);
    const refuseIfThreadLocal = (n: ClangNode | undefined): void => {
      if (n === undefined || !threadLocal(n) || oneThread) return;
      threadRefused.set(`${fnName ?? ""}:${d.id ?? d.name}`, n);
      refuseThreadLocal(n);
    };
    // A lambda's read of its enclosing function's static local: that function's static (#1652).
    if (fnName === undefined && d.id !== undefined) {
      const local = enclosingLocal(d.id);
      if (local !== undefined) return staticHook(local.decl, local.fn, dynamic);
    }
    // C++ of several units: a global by its symbol (a class's static member, a namespace's
    // variable); one this unit only declares, another's (see c-files), as a linker resolves it.
    if (bySymbol && isCxx && fnName === undefined && indexed !== undefined && d.id !== undefined) {
      const m = symbolOfId(d.id);
      if (m !== undefined && m !== d.name) {
        const id = `g:${m}`;
        if (staticKeys.has(id)) return staticKeys.get(id);
        let def: ClangNode | undefined;
        let first = d.id;
        for (let g = 0; indexed.previous.has(first) && g < 1000; g++)
          first = indexed.previous.get(first) as string;
        for (let at: string | undefined = first, g = 0; at !== undefined && g < 1000; g++) {
          const r = indexed.byId.get(at);
          if (r !== undefined && r.kind === "VarDecl") {
            const n = readDecl(indexed, r);
            const inClass =
              r.parent !== undefined && RECORD_KINDS.has(indexed.byId.get(r.parent)?.kind ?? "");
            refuseIfThreadLocal(n);
            if (initOf(n) !== undefined || (!inClass && n.storageClass !== "extern")) def = n;
          }
          at = indexed.next.get(at);
        }
        const internal = def?.storageClass === "static" || /_GLOBAL__N/.test(m);
        const key = internal ? `${m}__${unitSuffix}` : m;
        staticKeys.set(id, key);
        if (def === undefined) return key;
        try {
          statics.set(
            key,
            staticDefinition(def, {
              staticKey: (g) => staticHook(g),
              constInit: (g) => {
                const c = resolveGlobal(g.name ?? "", normType(g.type?.qualType ?? ""), g.id);
                return c === undefined ? undefined : initOf(c);
              },
              fnDef: functionById,
              fnKey: (f) =>
                resolve({
                  name: f.name ?? "",
                  kind: f.kind,
                  type: normType(f.type?.qualType ?? ""),
                  id: f.id,
                }) ??
                (f.id !== undefined ? symbolOfId(f.id) : undefined) ??
                f.name ??
                "",
            }),
          );
        } catch (e) {
          const fromIR = (() => {
            try {
              return irConstantStatic(unitIR(), m);
            } catch {
              return undefined;
            }
          })();
          if (fromIR === undefined && isCxx && initializerRuns(def) !== undefined) {
            dynamicGlobal(key, def);
            return key;
          }
          if (fromIR === undefined)
            throw new RaiseCError(
              `the static "${d.name}": ${e instanceof Error ? e.message : String(e)}`,
            );
          statics.set(key, fromIR);
        }
        return key;
      }
    }
    const id = fnName === undefined ? `g:${d.name}` : (d.id ?? "");
    if (fnName !== undefined) refuseIfThreadLocal(d);
    if (staticKeys.has(id)) return staticKeys.get(id);
    if (dynamic && fnName !== undefined) {
      const key = localStaticKey(fnName, d.name ?? "", d.id);
      const t = ctype(d.type);
      statics.set(key, { size: Math.max(1, sizeOf(t)), align: Math.max(1, alignOf(t)), init: [] });
      statics.set(`${key}#guard`, { size: 1, align: 1, init: [] });
      staticKeys.set(id, key);
      return key;
    }
    staticKeys.set(id, undefined); // a cycle through initializers resolves to the key set below
    let key: string;
    let decl: ClangNode | undefined;
    if (fnName !== undefined) {
      key = localStaticKey(fnName, d.name ?? "", d.id);
      decl = d;
    } else {
      decl = definitionOf(d.name ?? "", normType(d.type?.qualType ?? ""));
      // (One only declared here, `extern thread_local`, as much as one defined.)
      const tl = threadLocal(decl) ? decl : threadLocalDecl(d.name ?? "");
      if (tl !== undefined && !oneThread) staticKeys.delete(id);
      refuseIfThreadLocal(tl);
      key = decl?.storageClass === "static" ? `${unit}:${d.name}` : (d.name ?? "");
      // (Declared weak and not defined here: the link may leave it at 0, `&yk_frame_count ==
      // NULL` in a program with no frame table.)
      if (decl === undefined && weakDecl(d.name ?? "")) weakRefs.add(key);
    }
    staticKeys.set(id, key);
    if (decl !== undefined) {
      try {
        statics.set(
          key,
          staticDefinition(decl, {
            staticKey: (g) => staticHook(g),
            constInit: (g) => {
              const c = resolveGlobal(g.name ?? "", normType(g.type?.qualType ?? ""), g.id);
              return c === undefined ? undefined : initOf(c);
            },
            fnDef: functionById,
            fnKey: (f) =>
              resolve({
                name: f.name ?? "",
                kind: f.kind,
                type: normType(f.type?.qualType ?? ""),
                id: f.id,
              }) ??
              f.name ??
              "",
          }),
        );
      } catch (e) {
        // (C++: a constant whose initializer the evaluator does not fold, a constexpr call's:
        // its bytes as code generation emits them.)
        // (A class template's static member declared in its class: the mangled name is its
        // definition's, a redeclaration.)
        let mangled = (decl as { mangledName?: string }).mangledName;
        if (mangled === undefined && indexed !== undefined && decl.id !== undefined) {
          let first = decl.id;
          for (let g = 0; indexed.previous.has(first) && g < 100; g++)
            first = indexed.previous.get(first) as string;
          for (let at: string | undefined = first, g = 0; at !== undefined && g < 100; g++) {
            const r = indexed.byId.get(at);
            if (r?.mangled !== undefined) {
              mangled = r.mangled;
              break;
            }
            at = indexed.next.get(at);
          }
        }
        // (An inline static member, C++17, has no definition to name it: its class's mangled
        // prefix, from a member function's, and its own name.)
        const owner = decl.id === undefined ? undefined : indexed?.byId.get(decl.id)?.parent;
        if (mangled === undefined && owner !== undefined && indexed !== undefined) {
          const rec = indexed.byId.get(owner);
          for (const m of rec === undefined ? [] : (readDecl(indexed, rec).inner ?? [])) {
            const mm =
              (m as { mangledName?: string }).mangledName ??
              (m.id === undefined ? undefined : indexed.byId.get(m.id)?.mangled);
            const mn = m.name ?? "";
            if (mm === undefined || !mm.startsWith("_ZN") || !/^[A-Za-z_]\w*$/.test(mn)) continue;
            const k = mm.indexOf(`${mn.length}${mn}E`);
            if (k < 0) continue;
            const n = d.name ?? "";
            mangled = `_ZN${mm.slice(3, k)}${n.length}${n}E`;
            break;
          }
        }
        // (Else the one global of the unit's IR named for its class and itself.)
        if (mangled === undefined && owner !== undefined && indexed !== undefined) {
          const cls = indexed.byId.get(owner)?.name ?? "";
          const n = d.name ?? "";
          const want = `${cls.length}${cls}`;
          const hits = [...unitIR().matchAll(/^@(_Z\w+) = /gm)]
            .map((m) => m[1] as string)
            .filter((g) => g.includes(want) && g.endsWith(`${n.length}${n}E`));
          if (hits.length === 1) mangled = hits[0];
        }
        let fromIR: StaticDef | undefined;
        try {
          fromIR =
            mangled === undefined || indexed === undefined
              ? undefined
              : irConstantStatic(unitIR(), mangled);
        } catch {
          fromIR = undefined;
        }
        if (
          fromIR === undefined &&
          isCxx &&
          fnName === undefined &&
          initializerRuns(decl) !== undefined
        ) {
          dynamicGlobal(key, decl);
          return key;
        }
        if (fromIR === undefined)
          throw new RaiseCError(
            `the static "${d.name}": ${e instanceof Error ? e.message : String(e)}`,
          );
        statics.set(key, fromIR);
      }
    }
    return key;
  };
  // Statics another unit uses and this one defines (first: the functions their initializers
  // name in this unit are then raised with the rest).
  if (defineStatics.length > 0) {
    const saved = [
      unitTypedef,
      unitLayout,
      unitLongDouble64,
      unitEnumValue,
      unitOffsetOf,
      unitPointer32,
    ] as const;
    unitTypedef = typedef;
    unitLayout = layout;
    unitLongDouble64 = args.includes("-mlong-double-64");
    unitPointer32 = pointer32;
    unitEnumValue = enumValue;
    unitOffsetOf = offsetOf;
    try {
      for (const name of defineStatics) {
        // (C++ of several units: by its symbol, the declaration with that mangled name.)
        const bySym =
          bySymbol && indexed !== undefined
            ? [...indexed.byId.values()].find((x) => x.kind === "VarDecl" && x.mangled === name)
            : undefined;
        staticHook(
          bySym !== undefined && indexed !== undefined
            ? readDecl(indexed, bySym)
            : ({ kind: "VarDecl", name, type: { qualType: "" } } as ClangNode),
        );
      }
    } finally {
      [unitTypedef, unitLayout, unitLongDouble64, unitEnumValue, unitOffsetOf, unitPointer32] =
        saved;
    }
  }
  const atoms = new Map<
    string,
    {
      source: string;
      externals: string[];
      signature?: CSignature;
      calls?: CCalls;
      pointerConversions?: readonly boolean[];
      inline?: "always" | "hint" | "never";
    }
  >();
  const synthesized = new Set<string>(); // atoms written, not raised (a class's destructors)
  /** An atom written, not raised, by its name (a new one's, if a raised atom has it). */
  const synthAtom = (name: string, source: string): string => {
    let k = name;
    for (let n = 2; found.has(k) || (atoms.has(k) && !synthesized.has(k)); n++) k = `${name}_${n}`;
    if (!atoms.has(k)) {
      atoms.set(k, { source, externals: [] });
      synthesized.add(k);
    }
    return k;
  };
  const refused = new Map<string, string>(oversizedRoots);
  // A root asked for by a name or symbol no function of the unit has is refused, not dropped: a
  // shave of it otherwise reported nothing about it. (A base object's constructor or destructor,
  // `C2`/`D2`, is the symbol code generation emits; clang's tree names the complete object's.)
  for (const f of filters) {
    // (A name is clang's dump filter, which matches every function whose name contains it.)
    if (found.has(f) || keyBySymbol.has(f) || oversizedRoots.has(f)) continue;
    const name = !/^_Z\w+$/.test(f);
    if (name && (!/^[A-Za-z_]\w*$/.test(f) || [...found.keys()].some((k) => k.includes(f))))
      continue;
    const complete = f.replace(/^(_Z.*?[CD])2(E|I)/, "$11$2");
    refused.set(
      f,
      complete !== f && indexed?.byMangled.has(complete) === true
        ? `no function of the unit is ${f}: its constructor or destructor is raised as the complete object's, ${complete}`
        : `no function of the unit is ${f}`,
    );
  }
  const done = new Set<string>();
  for (let progress = true; progress; ) {
    progress = false;
    for (const [key, fn] of [...found]) {
      if (done.has(key)) continue;
      done.add(key);
      progress = true;
      const externals = new Set<string>();
      raising = fn;
      try {
        let signature: CSignature | undefined;
        let calls: CCalls | undefined;
        let pointerConversions: readonly boolean[] | undefined;
        const inline = inlineOf(fn);
        const source = raiseCFunction(fn, resolve, externals, resolveGlobal, {
          typedef,
          layout,
          static: staticHook,
          longDouble64: args.includes("-mlong-double-64"),
          pointer32,
          ...(vaModel !== undefined ? { vaModel } : {}),
          enumValue,
          offsetOf,
          asmText: asmOf,
          ...(cxx !== undefined ? { cxx } : {}),
          signature: (s) => {
            signature = s;
          },
          calls: (c) => {
            calls = c;
          },
          pointerConversions: (p) => {
            pointerConversions = p;
          },
        });
        atoms.set(key, {
          source,
          externals: [...externals],
          ...(signature !== undefined ? { signature } : {}),
          ...(calls !== undefined ? { calls } : {}),
          ...(pointerConversions !== undefined ? { pointerConversions } : {}),
          ...(inline !== undefined ? { inline } : {}),
        });
      } catch (e) {
        // (A machine out of a resource, a full disk while a layout is dumped, is not a refusal of
        // the function: the unit fails, and is not kept by YAKCC_UNIT_CACHE, which kept a refusal
        // of it and gave it back on every later run, the disk freed.)
        if (outOfResource(e)) throw e;
        refused.set(
          key,
          e instanceof Error
            ? process.env.YAKCC_RAISE_STACKS !== undefined
              ? `${e.message}\n${e.stack}`
              : e.message
            : String(e),
        );
      }
    }
  }
  // The unit's file-scope asm (`__asm__(".globl setjmp ...")`), which no atom holds: as code
  // generation emits it, exact. (Looked for only when the unit may have one: a top-level asm
  // declaration in the index, or `asm` in the preprocessed text.)
  const mayAsm =
    indexed !== undefined
      ? indexed.decls.some((d) => d.kind === "FileScopeAsmDecl")
      : /\b(?:__asm__|__asm|asm)\b/.test(preprocessed ?? "asm");
  const moduleAsm = mayAsm ? moduleAsmOf(unitIR()) : [];
  return {
    file,
    atoms,
    refused,
    statics,
    staticRefs: new Set([...staticKeys.values()].filter((k): k is string => k !== undefined)),
    ...(moduleAsm.length > 0 ? { moduleAsm } : {}),
    ...(weakRefs.size > 0 ? { weak: [...weakRefs].sort() } : {}),
    initializers: initializers
      .filter((i) => atoms.has(i.key))
      .sort((a, b) => a.order - b.order)
      .map((i) => i.key),
  };
}

/**
 * A unit's file-scope asm from its LLVM IR: each `module asm` line's text, in order (LLVM's
 * `\XX` escapes read back).
 */
export function moduleAsmOf(ir: string): string[] {
  const lines: string[] = [];
  for (const m of ir.matchAll(/^module asm "(.*)"$/gm))
    lines.push(
      // (LLVM's string escapes: `\\` a backslash, `\XX` a byte by its hex.)
      (m[1] as string).replace(/\\(\\|[0-9A-Fa-f]{2})/g, (_, h: string) =>
        h === "\\" ? "\\" : String.fromCharCode(Number.parseInt(h, 16)),
      ),
    );
  return lines;
}

/**
 * A constant global as code generation emits it (C++: `static constexpr std::array<..> t =
 * build();`, whose value clang's AST does not carry): its bytes from the unit's LLVM IR, each
 * pointer in it to another constant global (a string) as that global's bytes, constant data.
 * Undefined when the global is not a constant the parser reads.
 */
export function irConstantStatic(ir: string, symbol: string): StaticDef | undefined {
  const globalLine = (name: string): string | undefined => {
    const q = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = new RegExp(`^@(?:"${q}"|${q}) = [^\\n]*?\\b(constant|global) ([^\\n]*)$`, "m").exec(
      ir,
    );
    if (m === null) return undefined;
    // (A writable one, C++'s constant-initialized object, `static UInitOnce once {};` of a
    // constexpr constructor: its initializer is its value, unless code at startup sets it.)
    if (m[1] === "global") {
      const dynamic = [
        ...ir.matchAll(/^define internal void @__cxx_global_var_init[^\n]*\{\n([\s\S]*?)^\}/gm),
      ].some(
        (f) => (f[1] as string).includes(`@${name}`) || (f[1] as string).includes(`@"${name}"`),
      );
      if (dynamic) return undefined;
    }
    return m[2];
  };
  const named = new Map<string, string>();
  const typeOfNamed = (n: string): string => {
    let t = named.get(n);
    if (t === undefined) {
      const q = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const m = new RegExp(`^${q} = type ([^\\n]*)$`, "m").exec(ir);
      if (m === null) throw new RaiseCError(`the IR type ${n}`);
      t = m[1] as string;
      named.set(n, t);
    }
    return t;
  };
  type T =
    | { k: "int"; size: number }
    | { k: "ptr" }
    | { k: "f"; size: number }
    | { k: "arr"; n: number; of: T }
    | { k: "struct"; fields: T[]; packed: boolean };
  const sizeAlign = (t: T): [number, number] => {
    switch (t.k) {
      case "int":
      case "f":
        return [t.size, Math.min(t.size, 16)];
      case "ptr":
        return [8, 8];
      case "arr": {
        const [s, a] = sizeAlign(t.of);
        return [s * t.n, a];
      }
      case "struct": {
        let off = 0;
        let al = 1;
        for (const f of t.fields) {
          const [fs, fa] = sizeAlign(f);
          const a = t.packed ? 1 : fa;
          off = Math.ceil(off / a) * a + fs;
          al = Math.max(al, a);
        }
        return [Math.ceil(off / al) * al, al];
      }
    }
  };
  // A cursor over one global's text: a type, then its value.
  const parse = (source: string, bytes: number[], ptrs: [number, string][], depth: number) => {
    let text = source;
    let i = 0;
    const ws = () => {
      while (text[i] === " ") i++;
    };
    const take = (s: string): boolean => {
      ws();
      if (text.startsWith(s, i)) {
        i += s.length;
        return true;
      }
      return false;
    };
    const expect = (s: string) => {
      if (!take(s)) throw new RaiseCError(`IR: "${s}" at ${text.slice(i, i + 40)}`);
    };
    const word = (): string => {
      ws();
      const m = /^(?:%"[^"]*"|@"[^"]*"|c"[^"]*"|[%@]?[\w.$-]+)/.exec(text.slice(i));
      if (m === null) throw new RaiseCError(`IR: a word at ${text.slice(i, i + 40)}`);
      i += m[0].length;
      return m[0];
    };
    const type = (): T => {
      ws();
      if (take("[")) {
        const n = Number(word());
        expect("x");
        const of = type();
        expect("]");
        return { k: "arr", n, of };
      }
      const packed = take("<{");
      if (packed || take("{")) {
        const fields: T[] = [];
        if (!take(packed ? "}>" : "}")) {
          do fields.push(type());
          while (take(","));
          expect(packed ? "}>" : "}");
        }
        return { k: "struct", fields, packed };
      }
      const w = word();
      if (/^i\d+$/.test(w)) return { k: "int", size: Math.ceil(Number(w.slice(1)) / 8) };
      if (w === "ptr") return { k: "ptr" };
      if (w === "float") return { k: "f", size: 4 };
      if (w === "double") return { k: "f", size: 8 };
      if (w.startsWith("%")) {
        const inner = typeOfNamed(w);
        const save = [text, i] as const;
        text = inner;
        i = 0;
        const t = type();
        [text, i] = save;
        return t;
      }
      throw new RaiseCError(`IR: the type ${w}`);
    };
    const put = (at: number, size: number, v: bigint) => {
      for (let b = 0; b < size; b++) bytes[at + b] = Number((v >> BigInt(8 * b)) & 0xffn);
    };
    const value = (t: T, at: number): void => {
      ws();
      if (take("zeroinitializer") || take("undef") || take("poison") || take("null")) return;
      if (t.k === "arr" && text.startsWith('c"', i)) {
        const lit = word().slice(2, -1);
        let o = at;
        for (let j = 0; j < lit.length; j++) {
          if (lit[j] === "\\") {
            bytes[o++] = Number.parseInt(lit.slice(j + 1, j + 3), 16);
            j += 2;
          } else bytes[o++] = lit.charCodeAt(j);
        }
        return;
      }
      if (t.k === "arr") {
        expect("[");
        const [es] = sizeAlign(t.of);
        for (let n = 0; n < t.n; n++) {
          if (n > 0) expect(",");
          type();
          value(t.of, at + n * es);
        }
        expect("]");
        return;
      }
      if (t.k === "struct") {
        expect(t.packed ? "<{" : "{");
        let off = 0;
        t.fields.forEach((f, n) => {
          if (n > 0) expect(",");
          const [fs, fa] = sizeAlign(f);
          off = Math.ceil(off / (t.packed ? 1 : fa)) * (t.packed ? 1 : fa);
          type();
          value(f, at + off);
          off += fs;
        });
        expect(t.packed ? "}>" : "}");
        return;
      }
      const w = word();
      if (t.k === "int") {
        put(at, t.size, w === "true" ? 1n : w === "false" ? 0n : BigInt(w));
        return;
      }
      if (t.k === "ptr" && w.startsWith("@")) {
        ptrs.push([at, w.slice(1).replace(/^"(.*)"$/, "$1")]);
        return;
      }
      if (t.k === "f" && /^0x[0-9A-Fa-f]+$/.test(w)) {
        put(at, 8, BigInt(w));
        if (t.size === 4) throw new RaiseCError("IR: a float constant");
        return;
      }
      throw new RaiseCError(`IR: the value ${w}${depth}`);
    };
    const t = type();
    value(t, 0);
    return t;
  };
  const line = globalLine(symbol);
  if (line === undefined) return undefined;
  const bytes: number[] = [];
  const ptrs: [number, string][] = [];
  const text = line.replace(/, (?:comdat\b|align \d+|section ).*$/, "");
  const t = parse(text, bytes, ptrs, 0);
  const [size, align] = sizeAlign(t);
  const init: StaticItem[] = [];
  bytes.forEach((b, o) => {
    if (b !== 0) init.push({ offset: o, kind: "u8", value: b });
  });
  for (const [o, g] of ptrs) {
    const gl = globalLine(g);
    if (gl === undefined) throw new RaiseCError(`IR: the global ${g}`);
    const gb: number[] = [];
    const gp: [number, string][] = [];
    const gt = parse(gl.replace(/, (?:comdat\b|align \d+|section ).*$/, ""), gb, gp, 1);
    if (gp.length > 0) throw new RaiseCError(`IR: the global ${g} holds addresses`);
    const n = sizeAlign(gt)[0];
    init.push({
      offset: o,
      data: { kind: "u8", values: Array.from({ length: n }, (_, j) => gb[j] ?? 0) },
    });
  }
  return { size, align, init };
}

/** The call or construction a variable's initializer runs (C++), outside unevaluated operands. */
/**
 * A call of a builtin that is a constant (`NAN` is glibc's `__builtin_nanf("")`, `INFINITY` its
 * `__builtin_inff()`): its value, a number; undefined for any other call, or a NaN with a payload.
 */
function constantBuiltin(n: ClangNode): number | undefined {
  if (n.kind !== "CallExpr") return undefined;
  const [callee, ...args] = n.inner ?? [];
  const name =
    (stripCasts(callee as ClangNode).referencedDecl as ClangNode | undefined)?.name ?? "";
  if (/^__builtin_(?:inf|huge_val)[fl]?$/.test(name) && args.length === 0)
    return Number.POSITIVE_INFINITY;
  if (/^__builtin_nan[fl]?$/.test(name) && args.length === 1) {
    let a = args[0] as ClangNode;
    while (a.kind !== "StringLiteral" && a.inner?.length === 1) a = a.inner[0] as ClangNode;
    if (a.kind === "StringLiteral" && a.value === '""') return Number.NaN;
  }
  return undefined;
}

function initializerRuns(decl: ClangNode): ClangNode | undefined {
  const runs = (n: ClangNode): ClangNode | undefined => {
    if (constantBuiltin(n) !== undefined) return undefined;
    if (
      /^(CallExpr|CXXMemberCallExpr|CXXOperatorCallExpr|CXXConstructExpr|CXXTemporaryObjectExpr|LambdaExpr)$/.test(
        n.kind,
      )
    )
      return n;
    if (n.kind === "UnaryExprOrTypeTraitExpr") return undefined;
    for (const k of n.inner ?? []) {
      const r = runs(k);
      if (r !== undefined) return r;
    }
    return undefined;
  };
  const e = initOf(decl);
  return e === undefined ? undefined : runs(e);
}

/**
 * A static's definition: its size and alignment, and its initializer evaluated to items (C's
 * static initializers are constant: numbers, addresses of statics and functions, string
 * literals). A static with no initializer is zero.
 */
function staticDefinition(
  decl: ClangNode,
  hooks: {
    readonly staticKey: (d: ClangNode) => string | undefined;
    readonly fnKey: (d: ClangNode) => string;
    /** A constant variable's initializer (C++: `constexpr int n = a * b;`). */
    readonly constInit?: (d: ClangNode) => ClangNode | undefined;
    /** A function's definition (a constexpr call: `std::numeric_limits<T>::max()`). */
    readonly fnDef?: (d: ClangNode) => ClangNode | undefined;
  },
): StaticDef {
  // (An offsetof in the initializer is found in this declaration, not the function raised.)
  const savedFn = raisingFn;
  const savedOuter = raisingOuter;
  if (savedFn !== undefined) raisingOuter = [...raisingOuter, savedFn];
  raisingFn = decl;
  try {
    // (As a constant: a variable template's instance names its arguments, see instanceArgument.)
    return inConstant(decl, () => staticDefinitionOf(decl, hooks));
  } finally {
    raisingFn = savedFn;
    raisingOuter = savedOuter;
  }
}

function staticDefinitionOf(
  decl: ClangNode,
  hooks: Parameters<typeof staticDefinition>[1],
): StaticDef {
  const t = ctype(decl.type);
  const init: StaticItem[] = [];
  const typeOf = (e: ClangNode): CType => ctype(e.type);
  // (C++: an initializer that runs code, a call or a constructor, is not C's constant one: the
  // unit's code generation has its value.)
  {
    const code = initializerRuns(decl);
    // (A static of a class of V8's API made by V8's code, node/src's `static const v8::CFunction
    // fast_copy(v8::CFunction::Make(..))`: V8's state, for its fast calls, which the runtime's
    // leaves take no part of: zero.)
    if (
      code !== undefined &&
      /^(?:const )?v8::(?!base::|internal::|bigint::)\w/.test(decl.type?.qualType ?? "")
    )
      return { size: Math.max(1, sizeOf(t)), align: Math.max(1, alignOf(t)), init: [] };
    if (code !== undefined) throw new RaiseCError(`the initializer ${code.kind}`);
  }
  /** A constant scalar: a number or bigint, or an address (a static, a function, a string). */
  type Const =
    | { k: "v"; v: number | bigint }
    | { k: "static"; key: string; addend: number }
    | { k: "fn"; key: string }
    | { k: "data"; kind: string; values: number[] };
  /**
   * An integer constant as C has it in its type: wrapped to the type's width, and unsigned as not
   * negative (so `0xc0000000u >> 6` shifts in zeros, and `0u - 0xa0` is large, as musl's UTF-8
   * table needs). Anything not an integer type is left as it is.
   */
  const fit = (n: ClangNode, v: bigint): bigint => {
    let t: CType;
    try {
      t = typeOf(n);
    } catch {
      return v;
    }
    const m = /^([iu])(8|16|32|64|128)$/.exec(t.k);
    if (m !== null)
      return m[1] === "u" ? BigInt.asUintN(Number(m[2]), v) : BigInt.asIntN(Number(m[2]), v);
    return t.k === "bool" ? (v !== 0n ? 1n : 0n) : v;
  };
  const scalar = (e: ClangNode): Const => {
    const kids = e.inner ?? [];
    const k0 = kids[0] as ClangNode;
    switch (e.kind) {
      case "ParenExpr":
      case "ConstantExpr":
        return scalar(k0);
      case "SubstNonTypeTemplateParmExpr":
        return scalar(kids[kids.length - 1] as ClangNode);
      case "IntegerLiteral":
        return { k: "v", v: BigInt(e.value ?? "0") };
      case "CXXNullPtrLiteralExpr":
      case "GNUNullExpr": // C++'s NULL, GCC's __null
        return { k: "v", v: 0n };
      // A constant condition's choice (`flags & X ? a : b`, OpenSSL's cipher tables).
      case "ConditionalOperator": {
        const c = scalar(k0);
        if (c.k !== "v")
          throw new RaiseCError("a condition in an initializer that is not a number");
        return scalar(kids[c.v !== 0n && c.v !== 0 ? 1 : 2] as ClangNode);
      }
      case "DeclRefExpr": {
        const d = e.referencedDecl as ClangNode;
        const v = d.kind === "EnumConstantDecl" ? unitEnumValue(d.name ?? "", d.id) : undefined;
        if (v !== undefined) return { k: "v", v };
        // Another constant's value (its initializer, folded the same way).
        if (d.kind === "VarDecl" && /\bconst\b/.test(d.type?.qualType ?? "")) {
          const i = hooks.constInit?.(d);
          if (i !== undefined) return inConstant(d, () => scalar(i));
        }
        break;
      }
      // A scalar's braces (`intptr_t{-1}`): its one value, or zero.
      case "InitListExpr":
        if (kids.length === 0) return { k: "v", v: 0n };
        if (kids.length === 1) {
          const v = scalar(k0);
          return v.k === "v" && typeof v.v === "bigint" ? { k: "v", v: fit(e, v.v) } : v;
        }
        break;
      // A constexpr function of no arguments whose body is its return (`numeric_limits<T>::
      // max()`): the value it returns.
      case "CallExpr": {
        const known = constantBuiltin(e);
        if (known !== undefined) return { k: "v", v: known };
        const callee = stripCasts(k0);
        const d = callee.referencedDecl as ClangNode | undefined;
        if (kids.length !== 1 || d === undefined || hooks.fnDef === undefined) break;
        const body = hooks.fnDef(d)?.inner?.find((k) => k.kind === "CompoundStmt");
        const ret = body?.inner?.length === 1 ? body.inner[0] : undefined;
        if (ret?.kind !== "ReturnStmt" || ret.inner?.[0] === undefined) break;
        const v = scalar(ret.inner[0]);
        return v.k === "v" && typeof v.v === "bigint" ? { k: "v", v: fit(e, v.v) } : v;
      }
      case "CharacterLiteral":
        return { k: "v", v: BigInt(Number(e.value)) };
      // GNU C's `&&label` (a dispatch table of labels): the label's number (labelValue).
      case "AddrLabelExpr":
        return { k: "v", v: BigInt(labelValue(e.name ?? "")) };
      // (A type trait, `__is_same(int, int)`, std::is_same_v's: as clang computed it, 1 or 0.)
      case "TypeTraitExpr":
        return { k: "v", v: typeTraitValue(e) ? 1n : 0n };
      // (C++'s bool literal: 1 or 0.)
      case "CXXBoolLiteralExpr":
        return {
          k: "v",
          v: e.value === "true" || (e as { value?: unknown }).value === true ? 1n : 0n,
        };
      case "FloatingLiteral":
        return { k: "v", v: Number(e.value) };
      case "UnaryExprOrTypeTraitExpr": {
        const arg = (e as { argType?: { qualType: string; desugaredQualType?: string } }).argType;
        const at = arg !== undefined ? ctype(arg) : typeOf(k0);
        return { k: "v", v: BigInt(e.name === "sizeof" ? sizeOf(at) : alignOf(at)) };
      }
      case "OffsetOfExpr": {
        const v = offsetInContexts(e);
        if (v === undefined) throw new RaiseCError("an offsetof whose member is not known");
        return { k: "v", v: BigInt(v) };
      }
      case "ImplicitCastExpr":
      case "CStyleCastExpr":
      case "CXXStaticCastExpr":
      case "CXXFunctionalCastExpr":
      case "CXXReinterpretCastExpr": {
        const ck = e.castKind ?? "";
        if (ck === "ArrayToPointerDecay" || ck === "FunctionToPointerDecay") return address(k0);
        const v = scalar(k0);
        const to = typeOf(e);
        if (v.k !== "v") {
          // An address through a pointer cast, or as an integer of its width (`uintptr_t`); not
          // one narrower, which would be part of an address.
          if (to.k !== "ptr" && sizeOf(to) < 8)
            throw new RaiseCError(`an address as an integer of ${sizeOf(to)} bytes`);
          return v;
        }
        if (ck === "NullToPointer") return { k: "v", v: 0n };
        if (to.k === "f64" || to.k === "f32") return { k: "v", v: Number(v.v) };
        if (typeof v.v === "number") return { k: "v", v: fit(e, BigInt(Math.trunc(v.v))) };
        return { k: "v", v: fit(e, v.v) };
      }
      case "UnaryOperator": {
        if (e.opcode === "&") return address(k0);
        const v = scalar(k0);
        if (v.k !== "v") throw new RaiseCError(`"${e.opcode}" of an address`);
        if (e.opcode === "-") return { k: "v", v: typeof v.v === "bigint" ? fit(e, -v.v) : -v.v };
        if (e.opcode === "~" && typeof v.v === "bigint") return { k: "v", v: fit(e, ~v.v) };
        if (e.opcode === "+") return v;
        if (e.opcode === "!") return { k: "v", v: v.v ? 0n : 1n };
        break;
      }
      case "BinaryOperator": {
        const a = scalar(k0);
        const b = scalar(kids[1] as ClangNode);
        const op = e.opcode ?? "";
        // An address plus or minus a constant (`buf + UNGET`).
        if ((a.k === "static" || a.k === "data") && b.k === "v" && (op === "+" || op === "-")) {
          const tt = typeOf(k0);
          const size = tt.k === "ptr" && tt.to.k !== "void" ? sizeOf(tt.to) : 1;
          const n = Number(b.v) * size * (op === "-" ? -1 : 1);
          if (a.k === "static") return { ...a, addend: a.addend + n };
          throw new RaiseCError("an offset into a string literal");
        }
        if (a.k !== "v" || b.k !== "v") throw new RaiseCError(`"${op}" of addresses`);
        if (typeof a.v === "number" || typeof b.v === "number") {
          const x = Number(a.v);
          const y = Number(b.v);
          const r: Record<string, number> = { "+": x + y, "-": x - y, "*": x * y, "/": x / y };
          if (r[op] === undefined) throw new RaiseCError(`"${op}" on doubles in an initializer`);
          return { k: "v", v: r[op] as number };
        }
        const x = a.v;
        const y = b.v;
        const r: Record<string, () => bigint> = {
          "+": () => x + y,
          "-": () => x - y,
          "*": () => x * y,
          "/": () => x / y,
          "%": () => x % y,
          "<<": () => x << y,
          ">>": () => x >> y,
          "&": () => x & y,
          "|": () => x | y,
          "^": () => x ^ y,
          // Comparisons and logic: C's int 0 or 1.
          "==": () => (x === y ? 1n : 0n),
          "!=": () => (x !== y ? 1n : 0n),
          "<": () => (x < y ? 1n : 0n),
          "<=": () => (x <= y ? 1n : 0n),
          ">": () => (x > y ? 1n : 0n),
          ">=": () => (x >= y ? 1n : 0n),
          "&&": () => (x !== 0n && y !== 0n ? 1n : 0n),
          "||": () => (x !== 0n || y !== 0n ? 1n : 0n),
        };
        if (r[op] === undefined) throw new RaiseCError(`"${op}" in an initializer`);
        return { k: "v", v: fit(e, (r[op] as () => bigint)()) };
      }
    }
    throw new RaiseCError(`the initializer ${e.kind}`);
  };
  const address = (e: ClangNode): Const => {
    let n = stripParens(e);
    // (`__func__`, `__PRETTY_FUNCTION__`: its string, as CHECK's assertion info records it.)
    if (n.kind === "PredefinedExpr" && n.inner?.[0]?.kind === "StringLiteral")
      n = n.inner[0] as ClangNode;
    if (n.kind === "StringLiteral") return { k: "data", ...cStringUnits(n.value ?? '""') };
    if (n.kind === "DeclRefExpr") {
      const d = n.referencedDecl as ClangNode;
      if (d.kind === "FunctionDecl") return { k: "fn", key: hooks.fnKey(d) };
      const key = hooks.staticKey(d);
      if (key !== undefined) return { k: "static", key, addend: 0 };
    }
    if (n.kind === "ArraySubscriptExpr") {
      const base = address(stripCasts((n.inner ?? [])[0] as ClangNode));
      const i = scalar((n.inner ?? [])[1] as ClangNode);
      if (base.k === "static" && i.k === "v")
        return { ...base, addend: base.addend + Number(i.v) * sizeOf(typeOf(n)) };
    }
    if (n.kind === "MemberExpr" && (n as { isArrow?: boolean }).isArrow !== true) {
      const base = address((n.inner ?? [])[0] as ClangNode);
      const field = layoutOf(typeOf((n.inner ?? [])[0] as ClangNode)).fields.get(memberName(n));
      if (base.k === "static" && field !== undefined)
        return { ...base, addend: base.addend + field.offset };
    }
    // A compound literal at file scope (C: `(const char *const[]){"a", "b", NULL}` as a table's
    // field) is an unnamed object of static storage: laid out after the static whose initializer
    // names it, as a std::initializer_list's array is below, and its address that place.
    if (n.kind === "CompoundLiteralExpr") {
      const self = hooks.staticKey(decl);
      const lt = typeOf(n);
      if (self !== undefined) {
        const a = Math.max(1, alignOf(lt));
        const where = Math.ceil(end / a) * a;
        end = where + sizeOf(lt);
        endAlign = Math.max(endAlign, a);
        put((n.inner ?? [])[0] as ClangNode | undefined, lt, where);
        return { k: "static", key: self, addend: where };
      }
    }
    throw new RaiseCError(`the address of ${n.kind} in an initializer`);
  };
  /** The bytes of the bit-fields initialized: offset -> its bits. */
  const bitBytes = new Map<number, number>();
  // The static's end: past its type, the arrays its std::initializer_lists hold.
  let end = sizeOf(t);
  let endAlign = alignOf(t);
  const put = (e: ClangNode | undefined, ty: CType, offset: number): void => {
    let n = e === undefined || e.kind === "ImplicitValueInitExpr" ? undefined : stripParens(e);
    while (n !== undefined && /^(ExprWithCleanups|ConstantExpr)$/.test(n.kind))
      n = stripParens((n.inner ?? [])[0] as ClangNode);
    if (n?.kind === "CXXStdInitializerListExpr" && ty.k === "rec") {
      // A std::initializer_list (C++, `constexpr std::initializer_list<T> table{..}`, V8's string
      // tables): its array is the static's too, laid out after it, and the list its address and
      // length (libstdc++'s _M_array and _M_len; libc++'s __begin_ and __size_).
      let arr = (n.inner ?? [])[0] as ClangNode | undefined;
      while (arr !== undefined && arr.kind !== "InitListExpr")
        arr = (arr.inner ?? [])[0] as ClangNode | undefined;
      const self = hooks.staticKey(decl);
      if (arr === undefined || self === undefined)
        throw new RaiseCError("the initializer CXXStdInitializerListExpr");
      const at = ctype(arr.type);
      const l = layoutOf(ty);
      const ptr = l.fields.get("_M_array") ?? l.fields.get("__begin_");
      const len = l.fields.get("_M_len") ?? l.fields.get("__size_");
      if (at.k !== "arr" || ptr === undefined || len === undefined)
        throw new RaiseCError("the initializer CXXStdInitializerListExpr");
      const a = alignOf(at);
      const where = Math.ceil(end / a) * a;
      end = where + sizeOf(at);
      endAlign = Math.max(endAlign, a);
      init.push({ offset: offset + ptr.offset, static: self, addend: where });
      if ((at.size ?? 0) !== 0)
        init.push({ offset: offset + len.offset, kind: "u64", value: BigInt(at.size ?? 0) });
      put(arr, at, where);
      return;
    }
    if (ty.k === "arr") {
      const count = ty.size ?? 0;
      const size = sizeOf(ty.of);
      if (n?.kind === "StringLiteral") {
        const u = cStringUnits(n.value ?? '""');
        u.values.slice(0, count).forEach((b, i) => {
          if (b !== 0) init.push({ offset: offset + i * size, kind: u.kind, value: b });
        });
        return;
      }
      const items = n === undefined ? [] : initItems(n);
      items.forEach((it, i) => put(it, ty.of, offset + i * size));
      return;
    }
    if (ty.k === "rec") {
      const l = layoutOf(ty);
      const items = n === undefined ? [] : initItems(n);
      // A union's initializer is the member clang names (an anonymous one by its type), else its
      // first.
      const member = isUnion(ty.name) ? unionMember(n) : undefined;
      const chosen = member === undefined ? undefined : l.fields.get(member);
      if (chosen !== undefined && chosen.bit === undefined) {
        put(items[0], parseType(chosen.type), offset + chosen.offset);
        return;
      }
      let i = 0;
      for (const [name, f] of l.fields) {
        const item = items[i];
        if (f.bit !== undefined) {
          if (item !== undefined && item.kind !== "ImplicitValueInitExpr") {
            const c = scalar(item);
            if (c.k !== "v") throw new RaiseCError(`an initializer of the bit-field "${name}"`);
            // Its bits, into the bytes they fall in (the record's other bit-fields share them).
            const v = BigInt.asUintN(f.bit.width, BigInt(c.v));
            for (let j = 0; j < f.bit.width; j++)
              if (((v >> BigInt(j)) & 1n) === 1n) {
                const at = offset * 8 + f.bit.start + j;
                bitBytes.set(at >> 3, (bitBytes.get(at >> 3) ?? 0) | (1 << (at & 7)));
              }
          }
        } else put(item, parseType(f.type), offset + f.offset);
        i++;
        if (isUnion(ty.name)) break;
      }
      return;
    }
    if (n === undefined) return; // zero
    const c = scalar(n);
    if (c.k === "v") {
      if (c.v === 0n || c.v === 0) return;
      const kind = dataKind(ty);
      const v =
        ty.k === "f64" || ty.k === "f32"
          ? Number(c.v)
          : ty.k === "ptr" && unitPointer32
            ? Number(BigInt.asIntN(32, BigInt(c.v)))
            : wide(ty) || ty.k === "ptr"
              ? BigInt.asUintN(64, BigInt(c.v))
              : Number(BigInt.asIntN(32, BigInt(c.v)));
      init.push({
        offset,
        kind: ty.k === "ptr" ? (unitPointer32 ? "u32" : "u64") : kind,
        value: v,
      });
    } else {
      // (An address: 4 bytes on an ILP32 target, 8 otherwise.)
      const width = unitPointer32 ? { width: 4 as const } : {};
      if (c.k === "static") init.push({ offset, static: c.key, addend: c.addend, ...width });
      else if (c.k === "fn") init.push({ offset, fn: c.key, ...width });
      else init.push({ offset, data: { kind: c.kind, values: c.values }, ...width });
    }
  };
  put(initOf(decl), t, 0);
  for (const [at, value] of bitBytes) init.push({ offset: at, kind: "u8", value });
  return { size: end, align: endAlign, init };
}

/**
 * A variable-length array's bound (C, as its type spells it) as clang's nodes would be: names of
 * the declarations given, integers, sizeof of a type, parentheses, and C's unary, binary and
 * conditional operators, each value a long (a pointer only as a condition). Undefined otherwise.
 */
function parseBound(text: string, named: ReadonlyMap<string, ClangNode>): ClangNode | undefined {
  const LONG = { qualType: "long" };
  const INT = { qualType: "int" };
  const toks = text.match(
    /sizeof\s*\([^()]*\)|0[xX][0-9a-fA-F]+[uUlL]*|\d+[uUlL]*|[A-Za-z_]\w*|<<|>>|<=|>=|==|!=|&&|\|\||[-+*\/%<>&|^!~?:()]/g,
  );
  if (toks === null || toks.join("").replace(/\s/g, "") !== text.replace(/\s/g, ""))
    return undefined;
  let i = 0;
  const peek = (): string | undefined => toks[i];
  const lit = (v: bigint): ClangNode =>
    ({
      kind: "IntegerLiteral",
      type: LONG,
      valueCategory: "prvalue",
      value: String(v),
    }) as unknown as ClangNode;
  const asLong = (x: ClangNode): ClangNode =>
    x.type?.qualType === "long"
      ? x
      : ({
          kind: "ImplicitCastExpr",
          type: LONG,
          valueCategory: "prvalue",
          castKind: "IntegralCast",
          inner: [x],
        } as unknown as ClangNode);
  const isPtr = (x: ClangNode): boolean => /\*\s*$/.test(x.type?.qualType ?? "");
  const bin = (op: string, a: ClangNode, b: ClangNode): ClangNode => {
    const cmp = ["<", ">", "<=", ">=", "==", "!=", "&&", "||"].includes(op);
    const logic = op === "&&" || op === "||";
    return {
      kind: "BinaryOperator",
      opcode: op,
      type: cmp ? INT : LONG,
      valueCategory: "prvalue",
      inner: logic ? [a, b] : [asLong(a), asLong(b)],
    } as unknown as ClangNode;
  };
  const primary = (): ClangNode | undefined => {
    const t = toks[i++];
    if (t === undefined) return undefined;
    if (t === "(") {
      const e = ternary();
      if (toks[i++] !== ")") return undefined;
      return e;
    }
    if (t === "-" || t === "!" || t === "~" || t === "+") {
      const e = primary();
      if (e === undefined) return undefined;
      if (t === "+") return asLong(e);
      return {
        kind: "UnaryOperator",
        opcode: t,
        type: t === "!" ? INT : LONG,
        valueCategory: "prvalue",
        inner: [t === "!" ? e : asLong(e)],
      } as unknown as ClangNode;
    }
    if (/^sizeof/.test(t)) {
      try {
        return lit(BigInt(sizeOf(parseType((/\(([^()]*)\)/.exec(t)?.[1] ?? "").trim()))));
      } catch {
        return undefined;
      }
    }
    if (/^\d|^0[xX]/.test(t)) return lit(BigInt(t.replace(/[uUlL]+$/, "")));
    const d = named.get(t);
    if (d === undefined) return undefined;
    const type = d.type ?? LONG;
    return {
      kind: "ImplicitCastExpr",
      type,
      valueCategory: "prvalue",
      castKind: "LValueToRValue",
      inner: [
        {
          kind: "DeclRefExpr",
          type,
          valueCategory: "lvalue",
          referencedDecl: { id: d.id, kind: d.kind, name: d.name, type },
        },
      ],
    } as unknown as ClangNode;
  };
  const LEVELS = [
    ["||"],
    ["&&"],
    ["|"],
    ["^"],
    ["&"],
    ["==", "!="],
    ["<", ">", "<=", ">="],
    ["<<", ">>"],
    ["+", "-"],
    ["*", "/", "%"],
  ];
  const level = (k: number): ClangNode | undefined => {
    if (k === LEVELS.length) return primary();
    let a = level(k + 1);
    while (a !== undefined && (LEVELS[k] as string[]).includes(peek() ?? "")) {
      const op = toks[i++] as string;
      const b = level(k + 1);
      if (b === undefined) return undefined;
      if ((isPtr(a) || isPtr(b)) && !["&&", "||"].includes(op)) return undefined;
      a = bin(op, a, b);
    }
    return a;
  };
  const ternary = (): ClangNode | undefined => {
    const c = level(0);
    if (c === undefined || peek() !== "?") return c === undefined || isPtr(c) ? undefined : c;
    i++;
    const a = ternary();
    if (toks[i++] !== ":") return undefined;
    const b = ternary();
    if (a === undefined || b === undefined || isPtr(a) || isPtr(b)) return undefined;
    return {
      kind: "ConditionalOperator",
      type: LONG,
      valueCategory: "prvalue",
      inner: [c, asLong(a), asLong(b)],
    } as unknown as ClangNode;
  };
  const e = ternary();
  return e === undefined || i !== toks.length ? undefined : asLong(e);
}

/**
 * A condition's value when it is a constant: a bool literal, a constant expression clang
 * evaluated, or a constexpr variable of one (`static constexpr bool LOG_ENABLED = false`).
 */
function constantBool(
  c: ClangNode,
  depth = 0,
  initOfConst: (d: ClangNode) => ClangNode | undefined = () => undefined,
): boolean | undefined {
  if (depth > 6) return undefined;
  if (c.kind === "CXXBoolLiteralExpr")
    return c.value === "true" || (c as { value?: unknown }).value === true;
  if (
    c.kind === "ConstantExpr" &&
    c.value !== undefined &&
    /^(true|false|0|1)$/.test(String(c.value))
  )
    return String(c.value) === "true" || String(c.value) === "1";
  if (["ImplicitCastExpr", "ParenExpr", "ConstantExpr", "ExprWithCleanups"].includes(c.kind)) {
    const k = (c.inner ?? [])[0];
    return k === undefined ? undefined : constantBool(k, depth + 1, initOfConst);
  }
  if (c.kind === "DeclRefExpr" && c.referencedDecl !== undefined) {
    const init = initOfConst(c.referencedDecl as ClangNode);
    return init === undefined ? undefined : constantBool(init, depth + 1, initOfConst);
  }
  return undefined;
}
/** Whether a statement has a label in it (a goto may enter it). */
function hasLabel(s: ClangNode): boolean {
  return s.kind === "LabelStmt" || (s.inner ?? []).some(hasLabel);
}

let cpuidHeader: string | undefined;
/**
 * Whether an asm statement is clang's `cpuid` (`__cpuid(leaf, a, b, c, d)`, `__cpuid_count(leaf,
 * sub, ..)`): four outputs and the leaf (and subleaf), spelled at an `__asm` of clang's
 * cpuid.h (a JSON dump has no asm text).
 */
/**
 * Whether an asm statement's template is empty (`asm volatile("" : : "rm"(p) : "memory")`, ICU's
 * U_ALIASING_BARRIER): an optimizer's barrier, no instruction. (Its text, at its spelling's offset
 * in its file, as clang's JSON does not carry it.)
 */
const asmSources = new Map<string, string>();
/** The file of the unit being shaved: where a location without its own file is. */
let unitFile = "";
/** Whether the unit being shaved is C++. */
let isCxxUnit = false;
/**
 * The functions of the unit whose every asm statement has an empty template, by their symbols,
 * as code generation emits them (`asm sideeffect ""`): when clang's dump does not say which file
 * a macro's asm is spelled in (ICU's U_ALIASING_BARRIER, in char16ptr.h).
 */
let unitEmptyAsm: () => ReadonlySet<string> = () => new Set();
let raisingSymbol = "";
/**
 * A symbol, and for a complete-object constructor or destructor (`C1`, `D1`) its base-object one
 * (`C2`, `D2`) too: the one clang's IR defines for the body when it emits only that, as it does for
 * ICU's `ConstChar16Ptr::~ConstChar16Ptr` (the same statements). A nested name of plain source
 * names only (`_ZN6icu_7814ConstChar16PtrD1Ev`); anything else, the symbol alone.
 */
function baseObjectVariants(symbol: string): string[] {
  const m = /^_ZN[rVK]*/.exec(symbol);
  if (m === null) return [symbol];
  let i = m[0].length;
  let names = 0;
  for (;;) {
    const len = /^\d+/.exec(symbol.slice(i));
    if (len === null) break;
    i += len[0].length + Number(len[0]);
    names++;
  }
  if (names === 0 || !/^[CD]1E/.test(symbol.slice(i))) return [symbol];
  return [symbol, `${symbol.slice(0, i + 1)}2${symbol.slice(i + 2)}`];
}

function isEmptyAsm(s: ClangNode): boolean {
  type Loc = { offset?: number; file?: string; spellingLoc?: Loc };
  const begin = (s as { range?: { begin?: Loc } }).range?.begin;
  const loc = begin?.spellingLoc ?? begin;
  const file = loc?.file ?? (begin?.spellingLoc === undefined ? unitFile : undefined);
  if (loc?.offset === undefined || file === undefined || file === "") return false;
  let text = asmSources.get(file);
  if (text === undefined) {
    try {
      text = readFileSync(file, "latin1");
    } catch {
      text = "";
    }
    asmSources.set(file, text);
  }
  return /^(?:__)?asm(?:__)?\s*(?:(?:__)?volatile(?:__)?\s*)?\(\s*""\s*[:)]/.test(
    text.slice(loc.offset, loc.offset + 120),
  );
}

/** An asm statement's source text (clang's JSON leaves it out), from its file by its range. */
function asmText(s: ClangNode): string | undefined {
  type Loc = { offset?: number; file?: string; tokLen?: number };
  const r = (
    s as { range?: { begin?: { spellingLoc?: Loc } & Loc; end?: { spellingLoc?: Loc } & Loc } }
  ).range;
  const b = r?.begin?.spellingLoc ?? r?.begin;
  const e = r?.end?.spellingLoc ?? r?.end;
  const file = b?.file ?? (r?.begin?.spellingLoc === undefined ? unitFile : undefined) ?? unitFile;
  if (b?.offset === undefined || e?.offset === undefined || file === "") return undefined;
  try {
    return readFileSync(file, "latin1").slice(b.offset, e.offset + (e.tokLen ?? 1));
  } catch {
    return undefined;
  }
}

/** `cld; rep ; stos` with V8's operands (src/utils/memcopy.h): its word's width in bytes. */
function repStosWidth(s: ClangNode): 1 | 2 | 4 | 8 | undefined {
  if ((s.inner ?? []).length !== 3) return undefined;
  // (As the function prints it, `"cld;rep ; stosq"`, or as its source has it, V8's STOS macro.)
  const text = (unitAsmText(s, raisingFn) ?? asmText(s))?.replace(/\s+/g, " ").replace(/" ?"/g, "");
  if (text === undefined) return undefined;
  const m =
    /^asm volatile ?\( ?"cld;rep ; (?:" ?STOS|stos([bwlq])") ?: ?"\+&c" ?\([^)]*\), ?"\+&D" ?\([^)]*\) ?: ?"a" ?\(/.exec(
      text,
    );
  if (m === null) return undefined;
  // (V8's STOS: stosq on x64, the target here.)
  const op = m[1] ?? "q";
  return ({ b: 1, w: 2, l: 4, q: 8 } as const)[op as "b" | "w" | "l" | "q"];
}

function isCpuid(s: ClangNode): boolean {
  const n = (s.inner ?? []).length;
  if (n !== 5 && n !== 6) return false;
  const loc = (s as { range?: { begin?: { spellingLoc?: { offset?: number; file?: string } } } })
    .range?.begin?.spellingLoc;
  if (loc?.offset === undefined) return false;
  if (loc.file !== undefined && !loc.file.endsWith("/cpuid.h")) return false;
  if (cpuidHeader === undefined) {
    try {
      const dir = execFileSync("clang", ["-print-resource-dir"], { encoding: "utf8" }).trim();
      cpuidHeader = readFileSync(join(dir, "include", "cpuid.h"), "utf8");
    } catch {
      cpuidHeader = "";
    }
  }
  // (x86-64's spelling keeps rbx around it: `xchgq %rbx,%q1; cpuid; xchgq %rbx,%q1`.)
  const text = cpuidHeader.slice(loc.offset, loc.offset + 200);
  return /^__asm\b/.test(text) && /\bcpuid\b/.test(text.slice(0, text.indexOf(":") >>> 0));
}

/** An intrinsic's operands (v: a vector, p: an address, s: a scalar) and result (v, or a scalar). */
interface VectorOp {
  readonly args: readonly ("v" | "p" | "s")[];
  readonly result: "v" | "s";
  /** Its lanes stored at `@R` (a vector result), or its value (a scalar result: the one string). */
  readonly lanes: (a: readonly string[], r: string) => string[];
}
const at = (b: string, i: number): string => (i === 0 ? b : `(${b} + ${i})`);
const n16 = Array.from({ length: 16 }, (_, i) => i);
const n8 = n16.slice(0, 8);
const n4 = n16.slice(0, 4);
const ld8 = (v: string, i: number): string => `__ykLoad8(${at(v, i)})`;
const ld16 = (v: string, i: number): string => `__ykLoad16(${at(v, i)})`;
const ld32 = (v: string, i: number): string => `__ykLoad32(${at(v, i)})`;
const s8 = (x: string): string => `((${x} << 24) >> 24)`;
const s16 = (x: string): string => `((${x} << 16) >> 16)`;
const st8 = (i: number, x: string): string => `__ykStore8(${at("@R", i)}, (${x}) & 255)`;
const st16 = (i: number, x: string): string => `__ykStore16(${at("@R", i)}, (${x}) & 65535)`;
const st32 = (i: number, x: string): string => `__ykStore32(${at("@R", i)}, (${x}) >>> 0)`;
const sat16 = (x: string): string => `Math.max(-32768, Math.min(32767, ${x}))`;
/** The intrinsics (Intel's definitions, lane by lane, little-endian). */
const VECTOR_OPS: Readonly<Record<string, VectorOp>> = {
  _mm_loadu_si128: {
    args: ["p"],
    result: "v",
    lanes: ([p]) =>
      [0, 8].map((i) => `__ykStore64(${at("@R", i)}, __ykLoad64(${at(p as string, i)}))`),
  },
  _mm_storeu_si128: {
    args: ["p", "v"],
    result: "s",
    lanes: ([p, v]) => [
      `(${[0, 8].map((i) => `__ykStore64(${at(p as string, i)}, __ykLoad64(${at(v as string, i)}))`).join(", ")}, undefined)`,
    ],
  },
  _mm_setzero_si128: {
    args: [],
    result: "v",
    lanes: () => [0, 8].map((i) => `__ykStore64(${at("@R", i)}, 0n)`),
  },
  _mm_set1_epi8: { args: ["s"], result: "v", lanes: ([x]) => n16.map((i) => st8(i, x as string)) },
  _mm_set1_epi16: {
    args: ["s"],
    result: "v",
    lanes: ([x]) => n8.map((i) => st16(2 * i, x as string)),
  },
  _mm_set1_epi32: {
    args: ["s"],
    result: "v",
    lanes: ([x]) => n4.map((i) => st32(4 * i, x as string)),
  },
  _mm_set1_epi64x: {
    args: ["s"],
    result: "v",
    lanes: ([x]) => [0, 8].map((i) => `__ykStore64(${at("@R", i)}, ${x})`),
  },
  // (_mm_set_*: the highest lane first; _mm_setr_*: the lowest.)
  _mm_set_epi8: {
    args: n16.map(() => "s"),
    result: "v",
    lanes: (a) => n16.map((i) => st8(i, a[15 - i] as string)),
  },
  _mm_setr_epi8: {
    args: n16.map(() => "s"),
    result: "v",
    lanes: (a) => n16.map((i) => st8(i, a[i] as string)),
  },
  _mm_set_epi16: {
    args: n8.map(() => "s"),
    result: "v",
    lanes: (a) => n8.map((i) => st16(2 * i, a[7 - i] as string)),
  },
  _mm_set_epi32: {
    args: n4.map(() => "s"),
    result: "v",
    lanes: (a) => n4.map((i) => st32(4 * i, a[3 - i] as string)),
  },
  _mm_set_epi64x: {
    args: ["s", "s"],
    result: "v",
    lanes: ([hi, lo]) => [`__ykStore64(@R, ${lo})`, `__ykStore64((@R + 8), ${hi})`],
  },
  _mm_cmpeq_epi8: {
    args: ["v", "v"],
    result: "v",
    lanes: ([a, b]) =>
      n16.map((i) => st8(i, `${ld8(a as string, i)} === ${ld8(b as string, i)} ? 255 : 0`)),
  },
  _mm_or_si128: {
    args: ["v", "v"],
    result: "v",
    lanes: ([a, b]) =>
      [0, 8].map(
        (i) =>
          `__ykStore64(${at("@R", i)}, __ykLoad64(${at(a as string, i)}) | __ykLoad64(${at(b as string, i)}))`,
      ),
  },
  _mm_and_si128: {
    args: ["v", "v"],
    result: "v",
    lanes: ([a, b]) =>
      [0, 8].map(
        (i) =>
          `__ykStore64(${at("@R", i)}, __ykLoad64(${at(a as string, i)}) & __ykLoad64(${at(b as string, i)}))`,
      ),
  },
  _mm_movemask_epi8: {
    args: ["v"],
    result: "s",
    lanes: ([a]) => [n16.map((i) => `((${ld8(a as string, i)} >>> 7) << ${i})`).join(" | ")],
  },
  _mm_add_epi32: {
    args: ["v", "v"],
    result: "v",
    lanes: ([a, b]) =>
      n4.map((i) => st32(4 * i, `${ld32(a as string, 4 * i)} + ${ld32(b as string, 4 * i)}`)),
  },
  _mm_slli_epi32: {
    args: ["v", "s"],
    result: "v",
    lanes: ([a, n]) =>
      n4.map((i) => st32(4 * i, `(${n} > 31 ? 0 : ${ld32(a as string, 4 * i)} << ${n})`)),
  },
  _mm_subs_epu16: {
    args: ["v", "v"],
    result: "v",
    lanes: ([a, b]) =>
      n8.map((i) =>
        st16(2 * i, `Math.max(0, ${ld16(a as string, 2 * i)} - ${ld16(b as string, 2 * i)})`),
      ),
  },
  // The sums of absolute differences of each half's 8 bytes, in its 64-bit lane.
  _mm_sad_epu8: {
    args: ["v", "v"],
    result: "v",
    lanes: ([a, b]) =>
      [0, 8].map(
        (h) =>
          `__ykStore64(${at("@R", h)}, BigInt(${n8.map((j) => `Math.abs(${ld8(a as string, h + j)} - ${ld8(b as string, h + j)})`).join(" + ")}))`,
      ),
  },
  // Unsigned bytes of a times signed bytes of b, pairs added, saturated to 16 bits.
  _mm_maddubs_epi16: {
    args: ["v", "v"],
    result: "v",
    lanes: ([a, b]) =>
      n8.map((i) =>
        st16(
          2 * i,
          sat16(
            `${ld8(a as string, 2 * i)} * ${s8(ld8(b as string, 2 * i))} + ${ld8(a as string, 2 * i + 1)} * ${s8(ld8(b as string, 2 * i + 1))}`,
          ),
        ),
      ),
  },
  // Signed 16-bit lanes multiplied, pairs added into 32 bits.
  _mm_madd_epi16: {
    args: ["v", "v"],
    result: "v",
    lanes: ([a, b]) =>
      n4.map((i) =>
        st32(
          4 * i,
          `${s16(ld16(a as string, 4 * i))} * ${s16(ld16(b as string, 4 * i))} + ${s16(ld16(a as string, 4 * i + 2))} * ${s16(ld16(b as string, 4 * i + 2))}`,
        ),
      ),
  },
  __builtin_ia32_pshufd: {
    args: ["v", "s"],
    result: "v",
    lanes: ([a, imm]) =>
      n4.map((i) => st32(4 * i, `__ykLoad32(${a} + 4 * ((${imm} >> ${2 * i}) & 3))`)),
  },
  _mm_cvtsi128_si32: {
    args: ["v"],
    result: "s",
    lanes: ([a]) => [`(${ld32(a as string, 0)} | 0)`],
  },
};

/** (A name no record has: guards the typedef fallback above from recursion.) */
const UNNAMED_GUARD = "\u0000";
let flattened = 0;
/**
 * A switch whose body's labels gotos from outside it name (llhttp's state machine: each case a
 * labelled block, the blocks after the switch going back into them): the switch of its case
 * values, each a goto to its statement (labelled, given a label where it has none), then its body's
 * statements in order (so a fall-through is still one), and a label after them that a break of
 * the switch goes to (and a value with no case). The block is then one region of labels the gotos
 * dispatch over (see blockTargets). Other nodes are kept; a subtree with no such switch is the same
 * object.
 */
function flattenEnteredSwitches(n: ClangNode): ClangNode {
  const all = n.inner;
  if (all === undefined) return n;
  let changed = false;
  let kids = all.map((k) => {
    const l = flattenEnteredSwitches(k);
    if (l !== k) changed = true;
    return l;
  });
  if (n.kind === "CompoundStmt") {
    const out: ClangNode[] = [];
    kids.forEach((k, i) => {
      const others = [...kids.slice(0, i), ...kids.slice(i + 1)];
      const flat = k.kind === "SwitchStmt" ? flattenSwitch(k, others) : undefined;
      if (flat === undefined) out.push(k);
      else {
        out.push(...flat);
        changed = true;
      }
    });
    kids = out;
    // A label first in an endless loop's body (`for (;;) { redo: .. }`, OpenSSL's RSA key
    // generation, entered by a goto after the loop): the loop's own, as going to it is.
    kids = kids.map((k) => {
      const parts = k.inner ?? [];
      const body = parts[parts.length - 1];
      const endless =
        (k.kind === "ForStmt" &&
          parts.length === 5 &&
          parts.slice(0, 4).every((x) => x === null || x === undefined || x.kind === undefined)) ||
        false;
      const first = body?.kind === "CompoundStmt" ? (body.inner ?? [])[0] : undefined;
      if (!endless || body === undefined || first?.kind !== "LabelStmt") return k;
      changed = true;
      const loop = {
        ...k,
        inner: [
          ...parts.slice(0, 4),
          { ...body, inner: [...(first.inner ?? []), ...(body.inner ?? []).slice(1)] },
        ],
      } as ClangNode;
      return { ...first, inner: [loop] } as ClangNode;
    });
    // A while loop the statements before it enter (see enterLoop), each in turn.
    for (let i = 0; i < kids.length; i++) {
      if (kids[i]?.kind !== "WhileStmt") continue;
      const entered = enterLoop(kids, i);
      if (entered === undefined) continue;
      kids = entered.kids;
      i = entered.at;
      changed = true;
    }
  }
  return changed ? ({ ...n, inner: kids } as ClangNode) : n;
}

let entries = 0;
/**
 * A while loop that gotos in the statements before it enter at labels of its body (brotli's
 * ShannonEntropy: `if (odd) goto L; while (c) { a; L: b; }`; SQLite's FTS5 tokenizer, from inside
 * an earlier loop, at labels in the branches of an if): an entry variable `e`, declared first in
 * the block; each such goto sets `e` to its label's number and goes to the loop (labelled `P`), and
 * the loop runs while `e || c`. In its body a statement on the way to a label runs only when `e`
 * is 0, an if on the way takes the branch the entry is in while `e` is set, and the label sets `e`
 * to 0. (Only ifs and blocks on the way, and no initialized declaration before a label in its
 * block.) The
 * block's statements, and where the loop is now, or undefined.
 */
function enterLoop(
  kids: readonly ClangNode[],
  at: number,
): { kids: ClangNode[]; at: number } | undefined {
  const loop = kids[at] as ClangNode;
  const [c, body, ...more] = loop.inner ?? [];
  if (c === undefined || body === undefined || more.length > 0) return undefined;
  // The labels of the body (not inside a loop or switch of it) the statements before name.
  const before = kids.slice(0, at);
  const named = new Set<string>();
  const gotos = (x: ClangNode): void => {
    if (x.kind === "GotoStmt")
      named.add((x as { targetLabelDeclId?: string }).targetLabelDeclId ?? "");
    for (const k of x.inner ?? []) gotos(k);
  };
  before.forEach(gotos);
  const labels = new Map<string, number>();
  const find = (x: ClangNode): void => {
    if (["ForStmt", "WhileStmt", "DoStmt", "SwitchStmt"].includes(x.kind)) return;
    const id = (x as { declId?: string }).declId;
    if (x.kind === "LabelStmt" && id !== undefined && named.has(id))
      labels.set(id, labels.size + 1);
    for (const k of x.inner ?? []) find(k);
  };
  find(body);
  if (labels.size === 0) return undefined;
  // (Gotos to them only before the loop.)
  const into = (x: ClangNode): boolean =>
    (x.kind === "GotoStmt" &&
      labels.has((x as { targetLabelDeclId?: string }).targetLabelDeclId ?? "")) ||
    (x.inner ?? []).some(into);
  if (into(body) || kids.slice(at + 1).some(into)) return undefined;
  const n = entries++;
  const INT = { qualType: "int" };
  const varId = `yk-entry-var-${n}`;
  const ref = (): ClangNode =>
    ({
      kind: "DeclRefExpr",
      type: INT,
      valueCategory: "lvalue",
      referencedDecl: { id: varId, kind: "VarDecl", name: `__entry${n}`, type: INT },
    }) as unknown as ClangNode;
  const read = (): ClangNode =>
    ({
      kind: "ImplicitCastExpr",
      type: INT,
      valueCategory: "prvalue",
      castKind: "LValueToRValue",
      inner: [ref()],
    }) as unknown as ClangNode;
  const lit = (v: number): ClangNode =>
    ({
      kind: "IntegerLiteral",
      type: INT,
      valueCategory: "prvalue",
      value: String(v),
    }) as unknown as ClangNode;
  const bin = (opcode: string, a: ClangNode, b: ClangNode): ClangNode =>
    ({
      kind: "BinaryOperator",
      type: INT,
      valueCategory: "prvalue",
      opcode,
      inner: [a, b],
    }) as unknown as ClangNode;
  const set = (v: number): ClangNode => bin("=", ref(), lit(v));
  const zero = (): ClangNode => bin("==", read(), lit(0));
  const has = (x: ClangNode): boolean =>
    (x.kind === "LabelStmt" && labels.has((x as { declId?: string }).declId ?? "")) ||
    (!["ForStmt", "WhileStmt", "DoStmt", "SwitchStmt"].includes(x.kind) &&
      (x.inner ?? []).some(has));
  const nums = (x: ClangNode): number[] => {
    const out: number[] = [];
    const walk = (y: ClangNode): void => {
      const k = labels.get((y as { declId?: string }).declId ?? "");
      if (y.kind === "LabelStmt" && k !== undefined) out.push(k);
      if (!["ForStmt", "WhileStmt", "DoStmt", "SwitchStmt"].includes(y.kind))
        for (const z of y.inner ?? []) walk(z);
    };
    walk(x);
    return out;
  };
  // A statement on the way to an entry, rewritten; another, run only when e is 0.
  const guard = (x: ClangNode): ClangNode =>
    ({ kind: "IfStmt", inner: [zero(), x] }) as unknown as ClangNode;
  let ok = true;
  const way = (x: ClangNode): ClangNode => {
    if (!has(x)) return guard(x);
    if (x.kind === "LabelStmt") {
      const sub = (x.inner ?? [])[0] as ClangNode;
      const k = labels.get((x as { declId?: string }).declId ?? "");
      if (k === undefined) return { ...x, inner: [way(sub)] } as ClangNode;
      // Reached: e is 0 from here, the rest of the statement runs as it is.
      return {
        kind: "CompoundStmt",
        inner: [set(0), has(sub) ? way(sub) : sub],
      } as unknown as ClangNode;
    }
    if (x.kind === "CompoundStmt") {
      const items = x.inner ?? [];
      let last = -1;
      items.forEach((y, j) => {
        if (has(y)) last = j;
      });
      // (A declaration with no initializer runs nothing: kept; one with, before a label, is not.)
      const runs = (y: ClangNode): boolean =>
        y.kind === "DeclStmt" &&
        (y.inner ?? []).some((d) => (d as { init?: string }).init !== undefined);
      if (items.slice(0, last).some(runs)) ok = false;
      return { ...x, inner: items.map((y) => (y.kind === "DeclStmt" ? y : way(y))) } as ClangNode;
    }
    if (x.kind === "IfStmt") {
      const [cond, then, otherwise] = (x.inner ?? []) as [ClangNode, ClangNode, ClangNode?];
      if ((x.inner ?? []).length > 3 || has(cond)) {
        ok = false;
        return x;
      }
      const inThen = nums(then);
      const pick =
        inThen.length === 0
          ? lit(0)
          : inThen.map((k) => bin("==", read(), lit(k))).reduce((a, b) => bin("||", a, b));
      const test = bin("||", bin("&&", zero(), cond), bin("&&", bin("!=", read(), lit(0)), pick));
      return {
        ...x,
        inner: [
          test,
          has(then) ? way(then) : then,
          ...(otherwise === undefined ? [] : [has(otherwise) ? way(otherwise) : otherwise]),
        ],
      } as ClangNode;
    }
    ok = false;
    return x;
  };
  const newBody = way(
    body.kind === "CompoundStmt"
      ? body
      : ({ kind: "CompoundStmt", inner: [body] } as unknown as ClangNode),
  );
  if (!ok) return undefined;
  // (A then branch taken while e is set must not run its statements before the label: way guards
  // them; an else branch is not on the way and is not taken.)
  const enter = `yk-entry-${n}`;
  const retarget = (x: ClangNode): ClangNode => {
    if (x.kind === "GotoStmt") {
      const k = labels.get((x as { targetLabelDeclId?: string }).targetLabelDeclId ?? "");
      if (k === undefined) return x;
      return {
        kind: "CompoundStmt",
        inner: [set(k), { kind: "GotoStmt", targetLabelDeclId: enter }],
      } as unknown as ClangNode;
    }
    if (x.inner === undefined) return x;
    let changed = false;
    const inner = x.inner.map((y) => {
      const z = retarget(y);
      if (z !== y) changed = true;
      return z;
    });
    return changed ? ({ ...x, inner } as ClangNode) : x;
  };
  const decl = {
    kind: "DeclStmt",
    inner: [
      { kind: "VarDecl", id: varId, name: `__entry${n}`, type: INT, init: "c", inner: [lit(0)] },
    ],
  } as unknown as ClangNode;
  const newLoop = {
    kind: "LabelStmt",
    name: `__enter${n}`,
    declId: enter,
    inner: [{ ...loop, inner: [bin("||", bin("!=", read(), lit(0)), c), newBody] }],
  } as unknown as ClangNode;
  return {
    kids: [decl, ...before.map(retarget), newLoop, ...kids.slice(at + 1)],
    at: at + 1,
  };
}
function flattenSwitch(sw: ClangNode, siblings: readonly ClangNode[]): ClangNode[] | undefined {
  const [c, body, ...rest] = sw.inner ?? [];
  if (c === undefined || body?.kind !== "CompoundStmt" || rest.length > 0) return undefined;
  const labels = new Set<string>();
  const walkLabels = (x: ClangNode): void => {
    if (x.kind === "LabelStmt") labels.add((x as { declId?: string }).declId ?? "");
    for (const k of x.inner ?? []) walkLabels(k);
  };
  walkLabels(body);
  const entered = (x: ClangNode): boolean =>
    (x.kind === "GotoStmt" &&
      labels.has((x as { targetLabelDeclId?: string }).targetLabelDeclId ?? "")) ||
    (x.inner ?? []).some(entered);
  if (!siblings.some(entered)) return undefined;
  const id = flattened++;
  const after = `yk-switch-after-${id}`;
  const goto = (target: string): ClangNode =>
    ({ kind: "GotoStmt", targetLabelDeclId: target }) as ClangNode;
  // (A break of the switch, not of a loop or switch inside it: to the label after.)
  const breaks = (x: ClangNode): ClangNode => {
    if (x.kind === "BreakStmt") return goto(after);
    if (["ForStmt", "WhileStmt", "DoStmt", "SwitchStmt"].includes(x.kind) || x.inner === undefined)
      return x;
    let changed = false;
    const inner = x.inner.map((k) => {
      const l = breaks(k);
      if (l !== k) changed = true;
      return l;
    });
    return changed ? ({ ...x, inner } as ClangNode) : x;
  };
  const cases: ClangNode[] = [];
  const flat: ClangNode[] = [];
  let hasDefault = false;
  let named = 0;
  for (const item of body.inner ?? []) {
    const chain: ClangNode[] = [];
    let sub: ClangNode = item;
    while (sub.kind === "CaseStmt" || sub.kind === "DefaultStmt") {
      if (sub.kind === "CaseStmt" && (sub.inner ?? []).length !== 2) return undefined;
      chain.push(sub);
      sub = (sub.inner ?? [])[sub.kind === "CaseStmt" ? 1 : 0] as ClangNode;
    }
    if (chain.length === 0) {
      flat.push(breaks(item));
      continue;
    }
    const labelled: ClangNode =
      sub.kind === "LabelStmt"
        ? breaks(sub)
        : ({
            kind: "LabelStmt",
            name: `__case${id}_${named}`,
            declId: `yk-switch-case-${id}-${named++}`,
            inner: [breaks(sub)],
          } as ClangNode);
    const target = (labelled as { declId?: string }).declId ?? "";
    for (const k of chain)
      if (k.kind === "CaseStmt")
        cases.push({ ...k, inner: [(k.inner ?? [])[0] as ClangNode, goto(target)] } as ClangNode);
      else {
        hasDefault = true;
        cases.push({ ...k, inner: [goto(target)] } as ClangNode);
      }
    flat.push(labelled);
  }
  if (!hasDefault) cases.push({ kind: "DefaultStmt", inner: [goto(after)] } as ClangNode);
  return [
    { ...sw, inner: [c, { ...body, inner: cases }] } as ClangNode,
    ...flat,
    {
      kind: "LabelStmt",
      name: `__after${id}`,
      declId: after,
      inner: [{ kind: "NullStmt" }],
    } as ClangNode,
  ];
}

/**
 * A range-based for (C++) as clang spells it: its range, begin and end variables, then a for loop
 * of its condition and increment over the loop variable and the body. Other nodes are kept, and
 * a subtree with no range-based for is the same object.
 */
/**
 * A label's address as GNU C's `&&label` takes it (labels as values, QuickJS's dispatch table):
 * a number from its name, unique among its function's labels, in a range no memory region or
 * function address uses, so a jump to an address that is no label's traps where it is read.
 */
export function labelValue(name: string): number {
  let h = 0x811c9dc5;
  for (const c of name) h = Math.imul(h ^ (c.codePointAt(0) as number), 0x01000193) >>> 0;
  return 0x7e0000000000 + h * 16;
}

/**
 * GNU C's computed goto (`goto *p`, with `&&label` its values: QuickJS's `goto
 * *dispatch_table[opcode]`) as plain gotos: the address kept in a variable, then a goto to one
 * dispatch at the function's end (in an `if (0)`, never fallen into) that compares it with each
 * label whose address is taken and goes there. An address that is none of them is read, and traps
 * (labelValue). The labels' gotos are then raised as any goto is.
 */
function lowerIndirectGotos(fn: ClangNode): ClangNode {
  let found = false;
  const taken = new Map<string, string>(); // label decl id -> its name
  const scan = (n: ClangNode): void => {
    if (n.kind === "IndirectGotoStmt") found = true;
    if (n.kind === "AddrLabelExpr")
      taken.set((n as { labelDeclId?: string }).labelDeclId ?? "", n.name ?? "");
    for (const k of n.inner ?? []) scan(k);
  };
  scan(fn);
  if (!found) return fn;
  const values = new Map<number, string>();
  for (const name of taken.values()) {
    const v = labelValue(name);
    const other = values.get(v);
    if (other !== undefined && other !== name)
      throw new RaiseCError(`the labels ${other} and ${name} have one address`);
    values.set(v, name);
  }
  const ptr = { qualType: "const void *" };
  const int = { qualType: "int" };
  const ulong = { qualType: "unsigned long" };
  const decl = { id: "yk:indirect-goto", kind: "VarDecl", name: "__yk_goto", type: ptr };
  const ref = (): ClangNode =>
    ({
      kind: "DeclRefExpr",
      type: ptr,
      valueCategory: "lvalue",
      referencedDecl: decl,
    }) as ClangNode;
  const read = (): ClangNode =>
    ({
      kind: "ImplicitCastExpr",
      castKind: "LValueToRValue",
      type: ptr,
      valueCategory: "prvalue",
      inner: [ref()],
    }) as ClangNode;
  const DISPATCH = "yk:indirect-goto-dispatch";
  const rewrite = (n: ClangNode): ClangNode => {
    if (n.kind === "IndirectGotoStmt") {
      const target = (n.inner ?? [])[0] as ClangNode;
      return {
        kind: "CompoundStmt",
        inner: [
          {
            kind: "BinaryOperator",
            opcode: "=",
            type: ptr,
            valueCategory: "prvalue",
            inner: [ref(), rewrite(target)],
          },
          { kind: "GotoStmt", targetLabelDeclId: DISPATCH },
        ],
      } as ClangNode;
    }
    const kids = n.inner;
    if (kids === undefined) return n;
    let changed = false;
    const out = kids.map((k) => {
      const r = rewrite(k);
      if (r !== k) changed = true;
      return r;
    });
    return changed ? ({ ...n, inner: out } as ClangNode) : n;
  };
  const lowered = rewrite(fn);
  const kids = lowered.inner ?? [];
  const at = kids.findIndex((k) => k.kind === "CompoundStmt");
  const body = kids[at] as ClangNode;
  const jumps: ClangNode[] = [...taken].map(
    ([id, name]) =>
      ({
        kind: "IfStmt",
        inner: [
          {
            kind: "BinaryOperator",
            opcode: "==",
            type: int,
            valueCategory: "prvalue",
            inner: [
              read(),
              {
                kind: "CStyleCastExpr",
                castKind: "IntegralToPointer",
                type: ptr,
                valueCategory: "prvalue",
                inner: [
                  {
                    kind: "IntegerLiteral",
                    type: ulong,
                    valueCategory: "prvalue",
                    value: String(labelValue(name)),
                  },
                ],
              },
            ],
          },
          { kind: "GotoStmt", targetLabelDeclId: id },
        ],
      }) as ClangNode,
  );
  // (None of them: the address read, a trap.)
  const trap = {
    kind: "UnaryOperator",
    opcode: "*",
    type: { qualType: "const volatile char" },
    valueCategory: "lvalue",
    inner: [
      {
        kind: "CStyleCastExpr",
        castKind: "BitCast",
        type: { qualType: "const volatile char *" },
        valueCategory: "prvalue",
        inner: [read()],
      },
    ],
  } as ClangNode;
  const dispatch = {
    kind: "IfStmt",
    inner: [
      { kind: "IntegerLiteral", type: int, valueCategory: "prvalue", value: "0" },
      {
        kind: "CompoundStmt",
        inner: [
          {
            kind: "LabelStmt",
            name: "__yk_goto_dispatch",
            declId: DISPATCH,
            inner: [jumps[0] ?? { kind: "NullStmt" }],
          },
          ...jumps.slice(1),
          {
            kind: "ImplicitCastExpr",
            castKind: "LValueToRValue",
            type: { qualType: "const volatile char" },
            valueCategory: "prvalue",
            inner: [trap],
          },
        ],
      },
    ],
  } as ClangNode;
  const newBody = {
    ...body,
    inner: [{ kind: "DeclStmt", inner: [decl] }, ...(body.inner ?? []), dispatch],
  } as ClangNode;
  return { ...lowered, inner: [...kids.slice(0, at), newBody, ...kids.slice(at + 1)] } as ClangNode;
}

function lowerRangeFor(n: ClangNode, bindings = new Map<string, ClangNode>()): ClangNode {
  // A structured binding's name (C++17): the expression it binds; the object decomposed, a
  // variable.
  if (n.kind === "DeclRefExpr") {
    const d = n.referencedDecl;
    if (d?.kind === "BindingDecl") {
      const b = bindings.get(d.id ?? "");
      if (b === undefined) throw new RaiseCError(`the binding ${d.name}`);
      return b;
    }
    if (d?.kind === "DecompositionDecl")
      return { ...n, referencedDecl: { ...d, kind: "VarDecl", name: "__decomposed" } };
    return n;
  }
  const all = n.inner;
  if (all === undefined) return n;
  // (A documentation comment clang attaches to a declaration is not code.)
  const kids = all.some((k) => k.kind === "FullComment")
    ? all.filter((k) => k.kind !== "FullComment")
    : all;
  if (n.kind === "DeclStmt" && kids.some((k) => k.kind === "DecompositionDecl")) {
    const decls: ClangNode[] = [];
    for (const k of kids) {
      if (k.kind !== "DecompositionDecl") {
        decls.push(lowerRangeFor(k, bindings));
        continue;
      }
      const inner = k.inner ?? [];
      const init = inner.filter((x) => x.kind !== "BindingDecl");
      decls.push({
        ...k,
        kind: "VarDecl",
        name: "__decomposed",
        inner: init.map((x) => lowerRangeFor(x, bindings)),
      } as ClangNode);
      for (const b of inner.filter((x) => x.kind === "BindingDecl")) {
        const parts = b.inner ?? [];
        // (Tuple-like: a reference variable holding get<i>'s result, then the name of it.)
        for (const h of parts.slice(0, -1))
          if (h.kind === "VarDecl") decls.push(lowerRangeFor(h, bindings));
        const bound = parts[parts.length - 1];
        if (bound === undefined) throw new RaiseCError(`the binding ${b.name} binds nothing`);
        bindings.set(b.id ?? "", lowerRangeFor(bound, bindings));
      }
    }
    return { ...n, inner: decls };
  }
  let changed = kids !== all;
  const next = kids.map((k) => {
    const l = lowerRangeFor(k, bindings);
    if (l !== k) changed = true;
    return l;
  });
  if (n.kind === "CXXForRangeStmt") {
    const [init, range, begin, end, cond, inc, loopVar, body] = next as ClangNode[];
    const loop: ClangNode = {
      kind: "ForStmt",
      inner: [
        {} as ClangNode,
        {} as ClangNode,
        cond as ClangNode,
        inc as ClangNode,
        {
          kind: "CompoundStmt",
          inner: [loopVar as ClangNode, body as ClangNode],
        } as ClangNode,
      ],
    } as ClangNode;
    return {
      kind: "CompoundStmt",
      inner: [
        ...(init?.kind !== undefined ? [init] : []),
        range as ClangNode,
        begin as ClangNode,
        end as ClangNode,
        loop,
      ],
    } as ClangNode;
  }
  // An if or a switch with an init statement or a condition variable (C++17,
  // `if (auto r = f(); r.ok)`): those first, in a block of their own.
  const flags = n as { hasInit?: boolean; hasVar?: boolean };
  if ((n.kind === "IfStmt" || n.kind === "SwitchStmt") && (flags.hasInit || flags.hasVar)) {
    const lead = next.slice(0, (flags.hasInit ? 1 : 0) + (flags.hasVar ? 1 : 0));
    const rest = next.slice(lead.length);
    const {
      hasInit: _i,
      hasVar: _v,
      ...plain
    } = n as ClangNode & {
      hasInit?: boolean;
      hasVar?: boolean;
    };
    return {
      kind: "CompoundStmt",
      inner: [...lead, { ...plain, inner: rest } as ClangNode],
    } as ClangNode;
  }
  return changed ? { ...n, inner: next } : n;
}

/** A call's return slot (C++, see claimRet): whether it has one, and its address argument. */
type Ret = { readonly applies: boolean; readonly slot: () => string[] };
const noRet: Ret = { applies: false, slot: () => [] };

/** A record's class name alone: no tag, scope or arguments (`basic_string<char>::_Alloc_hider`
 * is `_Alloc_hider`). */
function className(record: string): string {
  const bare = record.replace(/^(struct|class|union) /, "");
  let depth = 0;
  let last = 0;
  for (let i = 0; i < bare.length; i++) {
    if (bare[i] === "<") depth++;
    else if (bare[i] === ">") depth--;
    else if (depth === 0 && bare[i] === ":" && bare[i + 1] === ":") last = i + 2;
  }
  return bare.slice(last).replace(/<.*$/, "");
}

/**
 * The bytes a copy of an object of this type copies: none for an empty class (C++: it shares
 * its address with what follows it, as a base, `std::string`'s allocator and its pointer).
 */
/**
 * The bytes a trivial assignment of a record copies: its data size, as clang's code does (the
 * object may be a base whose tail padding holds a derived class's members).
 */
function assignedSize(t: CType): number {
  const n = copiedSize(t);
  if (n === 0 || t.k !== "rec") return n;
  return layoutOf(t).dsize ?? n;
}

/**
 * The bytes a defaulted trivial assignment's own body copies (`= default`, not implicit): clang
 * writes it member by member, each base and field to the end of its own data, so the copy ends at
 * the last one's (`_Optional_base<int>`'s, its payload's five bytes of eight). An implicit one
 * copies the record's data size (assignedSize).
 */
function assignedByMembers(t: CType): number {
  const n = assignedSize(t);
  if (n === 0 || t.k !== "rec") return n;
  const l = layoutOf(t);
  if (l.union === true) return n;
  let end = l.vptr !== undefined ? l.vptr + 8 : 0;
  for (const [base, off] of l.bases ?? [])
    end = Math.max(end, off + assignedSize({ k: "rec", name: base }));
  for (const f of [...l.fields.values(), ...(l.unnamed ?? [])]) {
    const bit = (f as { bit?: { start: number; width: number } }).bit;
    if (bit !== undefined) {
      end = Math.max(end, Math.ceil((bit.start + bit.width) / 8));
      continue;
    }
    const ft: CType = isReferenceType(f.type) ? { k: "ptr", to: { k: "void" } } : parseType(f.type);
    end = Math.max(end, f.offset + (ft.k === "rec" ? assignedSize(ft) : sizeOf(ft)));
  }
  return Math.min(end, n);
}

function copiedSize(t: CType): number {
  if (t.k !== "rec") return sizeOf(t);
  const l = layoutOf(t);
  const empty =
    l.fields.size === 0 &&
    l.vptr === undefined &&
    l.size <= 1 &&
    [...(l.bases ?? [])].every(([b]) => copiedSize({ k: "rec", name: b }) === 0);
  return empty ? 0 : l.size;
}

/** Whether a C++ type is a reference (`T &`, `T &&`, `int (&)[5]`). */
const isReferenceType = (qualType: string): boolean =>
  /&$|\(&&?\)\s*(\[\d*\])+$|&\s*(\[\d*\])+$/.test(qualType.trim()) ||
  // (std::add_lvalue_reference<T>::type, unique_ptr's operator* and operator[]: T &.)
  /^(?:typename )?(?:std::)?add_lvalue_reference(?:_t<.*>|<.*>::type)$/.test(qualType.trim());

/** An enumerator's value as clang computed it: its initializer's ConstantExpr, under its casts. */
function enumInitValue(c: ClangNode): string | undefined {
  let n = (c.inner ?? [])[0];
  for (let guard = 0; n !== undefined && guard < 8; guard++) {
    // (A bool's value is spelled `true` or `false`.)
    if (n.kind === "ConstantExpr" && n.value !== undefined)
      return n.value === "true" ? "1" : n.value === "false" ? "0" : n.value;
    if (n.kind !== "ImplicitCastExpr" && n.kind !== "ParenExpr") return undefined;
    n = (n.inner ?? [])[0];
  }
  return undefined;
}

/** A spelling split at its first template argument list: before, the arguments, after. */
function templateParts(t: string): { head: string; args: string[]; tail: string } | undefined {
  const lt = t.indexOf("<");
  if (lt < 0) return undefined;
  for (let i = lt, depth = 0; i < t.length; i++) {
    if (t[i] === "<") depth++;
    else if (t[i] === ">" && --depth === 0)
      return {
        head: t.slice(0, lt),
        args: splitTemplateArgs(t.slice(lt + 1, i)).map((a) => a.trim()),
        tail: t.slice(i + 1),
      };
  }
  return undefined;
}

/**
 * Whether `short` is `long` with trailing template arguments left out, at any depth (clang's
 * layout dump omits default arguments: `basic_string<char>` for `basic_string<char,
 * char_traits<char>, allocator<char>>`).
 */
function argsPrefix(short: string, long: string, depth = 0): boolean {
  if (short === long) return true;
  if (depth > 16) return false;
  const a = templateParts(short);
  const b = templateParts(long);
  if (a === undefined || b === undefined) return false;
  if (a.head !== b.head || a.args.length > b.args.length) return false;
  if (!a.args.every((x, i) => argsPrefix(x, b.args[i] as string, depth + 1))) return false;
  return a.tail === b.tail || argsPrefix(a.tail, b.tail, depth + 1);
}

/** A record's name as a key: C++ scopes dropped (`union P::(unnamed at f.c:1:40)` and the C spelling meet). */
const FIXED_WIDTH: Readonly<Record<string, string>> = {
  int8_t: "signed char",
  uint8_t: "unsigned char",
  int16_t: "short",
  uint16_t: "unsigned short",
  int32_t: "int",
  uint32_t: "unsigned int",
  int64_t: "long",
  uint64_t: "unsigned long",
  size_t: "unsigned long",
  uintptr_t: "unsigned long",
  intptr_t: "long",
  ptrdiff_t: "long",
};
/** A member of an anonymous member (C++: `union { T m_val; E m_unexpect; };`): at its offset. */
function throughAnonymous(
  l: RecordLayout,
  name: string,
): { offset: number; type: string } | undefined {
  for (const [key, f] of l.fields) {
    if (!key.startsWith("(anonymous) ")) continue;
    const inner = unitLayout(f.type);
    const g =
      inner?.fields.get(name) ?? (inner === undefined ? undefined : throughAnonymous(inner, name));
    if (g !== undefined) return { offset: f.offset + g.offset, type: g.type };
  }
  return undefined;
}

/** An anonymous member's key in its record's fields: its record's key. */
const anonymousField = (type: string): string =>
  `(anonymous) ${recordKey(type.replace(/\b(const|volatile)\s+/g, "")).replace(/^(struct|union|class) /, "")}`;
/**
 * The member a union's initializer list initializes, as its record's fields key it (an anonymous
 * member by its type): clang's `field` of the list, or undefined when it names none.
 */
const unionMember = (list: ClangNode | undefined): string | undefined => {
  const f = (list as { field?: { name?: string; type?: ClangNode["type"] } } | undefined)?.field;
  if (f === undefined) return undefined;
  if (f.name !== undefined && f.name !== "") return f.name;
  const t = f.type?.desugaredQualType ?? f.type?.qualType;
  return t === undefined ? undefined : anonymousField(t);
};
/** A member expression's key in its record's fields (an anonymous member's, by its type). */
const memberName = (e: ClangNode): string =>
  e.name === "" || e.name === undefined
    ? anonymousField(e.type?.desugaredQualType ?? e.type?.qualType ?? "")
    : e.name;
// An unnamed record is named by where it is: the layout dump writes `(unnamed at rel/f.h:17:2)`,
// a type `(unnamed struct at /abs/f.h:17:2)`; both are keyed `(unnamed at f.h:17:2)`.
const recordKey = (name: string): string =>
  normType(
    name
      .replace(/\b[A-Za-z_]\w*::|\(anonymous namespace\)::/g, "")
      // A template argument's tag (`<struct ada::url, enum ada::errors>` is `<url, errors>`), a
      // qualified one's too (`<const class simdjson::implementation>`).
      // (Or a function type's parameter's, `_Iter_comp_iter<bool (*)(const struct KS &)>`.)
      .replace(/([<,(]\s*)(?:struct|class|union|enum) /g, "$1")
      .replace(/([<,(]\s*(?:const |volatile )+)(?:struct|class|union|enum) /g, "$1")
      // An enumeration's argument as clang spells it in a type, a cast (`<(_Lock_policy)2U>`):
      // its number.
      .replace(/([<,]\s*)\([A-Za-z_][\w:]*\)(?=-?\d)/g, "$1")
      // An integer argument without its suffix (`_Tuple_impl<0UL, ..>` is `<0, ..>`).
      .replace(/([<,]\s*)(-?\d+)(?:ULL|ull|LL|ll|UL|ul|U|u|L|l)(?=\s*[,>])/g, "$1$2")
      .replace(
        /\((?:unnamed|anonymous)(?: struct| union| class)? at (?:[^)]*\/)?([^/)]+:\d+:\d+)\)/g,
        "(unnamed at $1)",
      )
      .replace(
        /^(?:class |struct )?\(lambda at (?:[^)]*\/)?([^/)]+:\d+:\d+)\)/,
        "class (lambda at $1)",
      )
      // A template's arguments as their types (`<uint32_t>` is `<unsigned int>`).
      .replace(
        /\b(u?int(?:8|16|32|64)_t|size_t|uintptr_t|intptr_t|ptrdiff_t)\b/g,
        (t) => FIXED_WIDTH[t] ?? t,
      )
      // (The dump's spellings: `_Bool`, `noexcept` in a function type, a function type of no
      // parameters as C's, `function<void (void)>`, `> >`; a bool template argument as its
      // number.)
      .replace(/ \(void\)/g, " ()")
      .replace(/([<,]\s*)true(?=\s*[,>])/g, "$11")
      .replace(/([<,]\s*)false(?=\s*[,>])/g, "$10")
      .replace(/\b_Bool\b/g, "bool")
      .replace(/\s*\bnoexcept\b/g, "")
      .replace(/\s+>/g, ">")
      .replace(/<\s+/g, "<"),
  );

/**
 * A record's key with its namespaces (recordKey drops them): `class simdjson::dom::parser` and
 * `class simdjson::fallback::ondemand::parser` are two records.
 */
/** A unit's namespaces (their extents), once per unit. */
const NAMESPACES = new WeakMap<object, IndexedDecl[]>();
/** The namespaces a declaration is in, outermost first (`simdjson::fallback::ondemand`). */
function namespacesOf(indexed: UnitIndex, d: IndexedDecl): string {
  let namespaces = NAMESPACES.get(indexed);
  if (namespaces === undefined) {
    namespaces = [...indexed.byId.values()].filter((x) => x.kind === "NamespaceDecl");
    NAMESPACES.set(indexed, namespaces);
  }
  let top = d;
  for (let k = 0; k < 8 && top.parent !== undefined && top.owner === undefined; k++) {
    const up = indexed.byId.get(top.parent);
    if (up === undefined || !RECORD_KINDS.has(up.kind)) break;
    top = up;
  }
  if (top.owner !== undefined) return "";
  return (
    namespaces
      .filter((ns) => ns.start < top.start && top.end <= ns.end)
      .sort((a, b) => a.start - b.start)
      // (An unnamed namespace as clang spells it in a type.)
      .map((ns) => (ns.name === "" ? "(anonymous namespace)" : ns.name))
      .join("::")
  );
}
const fullRecordKey = (name: string): string => {
  const lt = name.indexOf("<");
  const head = lt < 0 ? name : name.slice(0, lt);
  const short = recordKey(name);
  const space = /^((?:struct|class|union) )?((?:(?:[A-Za-z_]\w*|\(anonymous namespace\))::)+)/.exec(
    head.trim().replace(/^::/, ""),
  );
  if (space === null) return short;
  const tag = /^(struct|class|union) /.exec(short)?.[0] ?? "";
  return `${tag}${space[2]}${short.slice(tag.length)}`;
};

/**
 * The record layouts clang computed for a unit (`-fdump-record-layouts`): each record's size,
 * alignment, and its own fields' offsets (nested records' fields are theirs, not the parent's).
 * A bit-field is refused when it is used: its layout is not a byte offset.
 */
export function recordLayouts(dump: string): Map<string, RecordLayout> {
  const out = new Map<string, RecordLayout>();
  const nested: { lines: string[]; size: number }[] = [];
  for (const block of dump.split("*** Dumping AST Record Layout").slice(1)) {
    const lines = block.split("\n").filter((l) => l.includes("|"));
    const head = /^\s*\d+ \| (.*?)(?: \(empty\))?$/.exec(lines[0] ?? "");
    const tail = /\[sizeof=(\d+),.*?align=(\d+)/.exec(block);
    const dsize = /\bdsize=(\d+)/.exec(block);
    if (head === null || tail === null) continue;
    const fields = new Map<
      string,
      { offset: number; type: string; bit?: { start: number; width: number } }
    >();
    const bases = new Map<string, number>();
    const unnamed: { offset: number; type: string }[] = [];
    let vptr: number | undefined;
    for (const l of lines.slice(1)) {
      // `8 |   int x`, or a bit-field `32:0-4 |   uintptr_t last_idx` (byte, then its first and
      // last bit counted from that byte).
      const m = /^\s*(\d+)(?::(\d+)-(\d+))? \| {3}(\S.*)$/.exec(l);
      if (m === null) continue; // nested deeper, or the size line
      const text = (m[4] as string).trim().replace(/ \(empty\)$/, "");
      const baseOf = /^(.*?) \((?:primary )?(?:virtual )?base\)$/.exec(text);
      if (baseOf !== null) {
        bases.set(fullRecordKey(baseOf[1] as string), Number(m[1]));
        continue;
      }
      if (/vtable pointer\)$/.test(text)) {
        vptr ??= Number(m[1]);
        continue;
      }
      // An anonymous member record: keyed by its type (a member expression names it by that).
      if (/\((?:unnamed|anonymous)(?: struct| union| class)? at [^()]*\)$/.test(text)) {
        fields.set(anonymousField(text), { offset: Number(m[1]), type: text });
        continue;
      }
      // (Its name after its type, `int x`; a name, none when the line ends with the space after
      // its type, `typename FunctionWithArgs<void *>::type `, whose last word is no name.)
      const nameless = / $/.test((m[4] as string).replace(/ \(empty\)$/, ""));
      const name = nameless ? undefined : /([A-Za-z_]\w*)$/.exec(text)?.[1];
      const offset = Number(m[1]);
      const type = name === undefined ? "" : text.slice(0, -name.length).trim();
      // An unnamed field (a lambda's capture prints as its type alone, `[*this]`'s `struct Acc`):
      // not a named member; kept apart, by its offset and type.
      if (
        name === undefined ||
        type === "" ||
        /^(?:struct|class|union|enum)$/.test(type) ||
        /[&*]$/.test(text)
      ) {
        if (m[2] === undefined) unnamed.push({ offset, type: text });
        continue;
      }
      if (m[2] === undefined) fields.set(name, { offset, type });
      else {
        const first = Number(m[2]);
        const width = Number(m[3]) - first + 1;
        fields.set(name, { offset, type, bit: { start: offset * 8 + first, width } });
      }
    }
    const record = {
      size: Number(tail[1]),
      align: Number(tail[2]),
      fields,
      ...(dsize !== null && Number(dsize[1]) !== Number(tail[1])
        ? { dsize: Number(dsize[1]) }
        : {}),
      ...(unnamed.length > 0 ? { unnamed } : {}),
      ...(bases.size > 0 ? { bases } : {}),
      ...(vptr !== undefined ? { vptr } : {}),
      ...(/^union /.test((head[1] as string).trim()) ? { union: true as const } : {}),
    };
    // (Local classes the dump names alike, `struct AdaptedField` of each `OptionsParser<X>::
    // Convert<..>`, libstdc++'s `_Guard` of basic_string's _M_construct and of vector's
    // _M_realloc_append: each kept, the others as `name#2`.., for the layout resolver to choose
    // by the function being raised.)
    const own = recordKey((head[1] as string).trim());
    const prior = out.get(own);
    // (Alike in bases and fields, the same class dumped again: one.)
    const shape = (r: RecordLayout): string =>
      JSON.stringify([[...(r.bases ?? [])], [...r.fields.keys()]]);
    if (prior !== undefined && shape(prior) !== shape(record)) {
      let n = 2;
      let kept = false;
      for (; out.has(`${own}#${n}`); n++)
        if (shape(out.get(`${own}#${n}`) as RecordLayout) === shape(prior)) kept = true;
      if (!kept) out.set(`${own}#${n}`, prior);
    }
    out.set(own, record);
    // (And by its namespaces, `::class simdjson::dom::parser`, for a name that has them.)
    out.set(`::${fullRecordKey((head[1] as string).trim())}`, record);
    nested.push({ lines: lines.slice(1), size: Number(tail[1]) });
  }
  // A base clang lays out only inside the classes that derive from it (libstdc++'s _Tuple_impl
  // and _Head_base, inside std::tuple): its direct members and bases, at offsets from it; its
  // size, to the next member of the class it is in. (A record dumped on its own is as dumped.)
  for (const { lines, size } of nested) {
    const rows = lines.flatMap((l) => {
      const m = /^\s*(\d+)(?::\d+-\d+)? \|( +)(\S.*)$/.exec(l);
      return m === null
        ? []
        : [
            {
              offset: Number(m[1]),
              indent: (m[2] as string).length,
              text: (m[3] as string).trim().replace(/ \(empty\)$/, ""),
            },
          ];
    });
    rows.forEach((r, i) => {
      const baseOf = /^(.*?) \((?:primary )?(?:virtual )?base\)$/.exec(r.text);
      if (baseOf === null) return;
      const key = recordKey(baseOf[1] as string);
      if (out.has(key)) return;
      let end = i + 1;
      while (end < rows.length && (rows[end]?.indent ?? 0) > r.indent) end++;
      const next = rows.slice(end).find((x) => x.indent <= r.indent);
      const fields = new Map<string, { offset: number; type: string }>();
      const subBases = new Map<string, number>();
      for (const c of rows.slice(i + 1, end)) {
        if (c.indent !== r.indent + 2) continue;
        const b = /^(.*?) \((?:primary )?(?:virtual )?base\)$/.exec(c.text);
        if (b !== null) {
          subBases.set(fullRecordKey(b[1] as string), c.offset - r.offset);
          continue;
        }
        const name = /([A-Za-z_]\w*)$/.exec(c.text)?.[1];
        const type = name === undefined ? "" : c.text.slice(0, -name.length).trim();
        if (name === undefined || type === "" || /[&*]$/.test(c.text)) continue;
        fields.set(name, { offset: c.offset - r.offset, type });
      }
      out.set(key, {
        size: Math.max(1, (next?.offset ?? size) - r.offset),
        align: 1,
        fields,
        ...(subBases.size > 0 ? { bases: subBases } : {}),
      });
    });
  }
  return out;
}

/** The fixed-width leaves the raised code uses, as JavaScript (DEC-DUC-OPERATIONS-AS-ATOMS-001). */
export const C_LEAVES_JS = {
  __ykI32Mul: (a: number, b: number): number => Math.imul(a, b),
  __ykU64: (x: bigint): bigint => BigInt.asUintN(64, x),
  __ykI64: (x: bigint): bigint => BigInt.asIntN(64, x),
  __ykNumToBig: (x: number): bigint => BigInt(x),
  __ykBigToI32: (x: bigint): number => Number(BigInt.asIntN(32, x)),
  __ykBigToU32: (x: bigint): number => Number(BigInt.asUintN(32, x)),
  __ykBigToF64: (x: bigint): number => Number(x),
  __ykF64ToI64: (x: number): bigint => BigInt.asIntN(64, BigInt(Math.trunc(x))),
  /** A number rounded to IEEE 754 binary32 (C's float), round to nearest even. */
  __ykF32: (x: number): number => Math.fround(x),
  __ykF64Bits: (x: number): bigint => {
    const v = new DataView(new ArrayBuffer(8));
    v.setFloat64(0, x);
    return v.getBigUint64(0);
  },
  __ykF64FromBits: (x: bigint): number => {
    const v = new DataView(new ArrayBuffer(8));
    v.setBigUint64(0, BigInt.asUintN(64, x));
    return v.getFloat64(0);
  },
} as const;

/** A trap of the memory leaves: an access outside every live region, or a write to constant data. */
export class CMemoryTrap extends Error {}

/**
 * The memory leaves as JavaScript (DEC-DUC-OPERATIONS-AS-ATOMS-001, #1363): one flat, byte-addressed
 * memory. An address is an integer; a region is allocated aligned, its size rounded up to 16 bytes
 * (as malloc's granularity, so an aligned word read of a region's last bytes stays inside it) and
 * zeroed. Loads and stores are little-endian, exact and total, and trap outside a live region; a
 * freed region's addresses are never reused, so a stale pointer traps too. `__ykData` is constant
 * memory: a kind's values laid out once per distinct content, read-only.
 */
/** One item of a static's initializer: a value of a kind at an offset, or an address. */
/**
 * An item of a static's initializer: a value of a kind, or an address (of a static, a function or
 * constant data), 8 bytes, or 4 where `width` says so (an ILP32 target's).
 */
export type StaticItem =
  | { readonly offset: number; readonly kind: string; readonly value: number | bigint }
  | {
      readonly offset: number;
      readonly static: string;
      readonly addend: number;
      readonly width?: 4;
    }
  | { readonly offset: number; readonly fn: string; readonly width?: 4 }
  | {
      readonly offset: number;
      readonly data: { readonly kind: string; readonly values: readonly (number | bigint)[] };
      readonly width?: 4;
    };

/** A variable with static storage (module state): its size, alignment and initializer. */
export interface StaticDef {
  readonly size: number;
  readonly align: number;
  readonly init: readonly StaticItem[];
  /**
   * Where it is, when a link puts it there rather than in memory of its own: a weak symbol no
   * object defines is at 0 (musl's `__fini_array_start` and `_end` in a program without
   * destructors in `.fini_array`).
   */
  readonly at?: number;
}

export function createCMemory() {
  interface Region {
    readonly base: number;
    bytes: Uint8Array;
    view: DataView;
    readonly constant: boolean;
    live: boolean;
    /** Bytes of its own (not the host's, `map`): kept to be used again once it is freed. */
    readonly owned?: boolean;
  }
  const EMPTY_BYTES = new Uint8Array(0);
  const EMPTY_VIEW = new DataView(EMPTY_BYTES.buffer);
  const regions: Region[] = []; // by base, ascending (addresses only grow)
  let dead = 0;
  // Functions as addresses, for function pointers (stored in memory, compared, called through):
  // a range no region uses, 16 apart.
  const FN_BASE = 0x7f0000000000;
  const fnAddrs = new Map<unknown, number>();
  const fnsAt: unknown[] = [];
  const statics = new Map<string, StaticDef>();
  const staticAddrs = new Map<string, number>();
  // (The regions of statics and constant data: the program's image, as a native process's.)
  const imageBases = new Set<number>();
  let fnByName: (name: string) => unknown = () => undefined;
  let next = 0x10000;
  const data = new Map<string, number>();
  // (YK_MEMORY_TRACE: where each region was freed, for a trap's message.)
  const freedAt = process.env.YK_MEMORY_TRACE ? new Map<number, string>() : undefined;
  // (Once `snapshot` is taken: each static's bytes then, or when it was made after, and the
  // statics written since, which `restore` puts back.)
  let baseline: Map<Region, Uint8Array> | undefined;
  /** Where the memory ended at `snapshot`: the regions below are the program's startup's. */
  let startupEnd = Number.POSITIVE_INFINITY;
  const written = new Set<Region>();
  // (The region last found: most accesses are to the one before's, a frame's or an object's. It
  // is the region the search finds, if it holds the address; every check is made of it the same.)
  let lastFound: Region | undefined;
  const regionOf = (a: number, n: number, write: boolean): Region => {
    const last = lastFound;
    if (
      last !== undefined &&
      a >= last.base &&
      a + n <= last.base + last.bytes.length &&
      last.live &&
      !(write && last.constant)
    ) {
      if (write && baseline !== undefined && imageBases.has(last.base)) written.add(last);
      return last;
    }
    let lo = 0;
    let hi = regions.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const r = regions[mid] as Region;
      if (a < r.base) hi = mid - 1;
      else if (a >= r.base + r.bytes.length) lo = mid + 1;
      else {
        if (!r.live || a + n > r.base + r.bytes.length || (write && r.constant)) break;
        if (write && baseline !== undefined && imageBases.has(r.base)) written.add(r);
        lastFound = r;
        return r;
      }
    }
    // Which region is nearest below (for debugging; the message is the native runtime's).
    let near = "";
    for (let i = regions.length - 1; i >= 0; i--) {
      const r = regions[i] as Region;
      if (r.base <= a) {
        near = ` (nearest region 0x${r.base.toString(16)}+${r.bytes.length}${r.live ? "" : ", freed"}${r.constant ? ", constant" : ""})${freedAt?.has(r.base) ? ` freed at ${freedAt.get(r.base)} ALLOCATED at ${freedAt.get(-r.base)}` : ""}`;
        break;
      }
    }
    throw Object.assign(
      new CMemoryTrap(`memory trap: ${write ? "store" : "load"} of ${n} at 0x${a.toString(16)}`),
      { nearest: near.trim() },
    );
  };
  // Freed regions' bytes, by size, to be zeroed and used again: a run allocates and frees a frame
  // for each call that takes a local's address, millions in ICU's, and a new buffer each time was
  // most of its run (#1897). A few of each small size are kept.
  const POOLED_MAX = 4096;
  const POOLED_PER_SIZE = 256;
  const pool = new Map<number, { bytes: Uint8Array; view: DataView }[]>();
  const alloc = (size: number, align: number, constant = false): number => {
    const a = Math.max(16, align);
    const base = Math.ceil(next / a) * a;
    const length = Math.max(16, Math.ceil(size / 16) * 16);
    const kept = pool.get(length)?.pop();
    let bytes: Uint8Array;
    let view: DataView;
    if (kept !== undefined) {
      kept.bytes.fill(0);
      ({ bytes, view } = kept);
    } else {
      bytes = new Uint8Array(length);
      view = new DataView(bytes.buffer);
    }
    regions.push({ base, bytes, view, constant, live: true, owned: true });
    next = base + bytes.length + 16; // a gap: one past the end of a region is in no other
    return base;
  };
  const at = (a: number, n: number, write = false): [DataView, number] => {
    if (!Number.isInteger(a)) throw new CMemoryTrap(`memory trap: address ${a}`);
    const r = regionOf(a, n, write);
    return [r.view, a - r.base];
  };
  const KINDS: Record<string, [number, (v: DataView, o: number, x: number & bigint) => void]> = {
    i8: [1, (v, o, x) => v.setInt8(o, x)],
    u8: [1, (v, o, x) => v.setUint8(o, x)],
    i16: [2, (v, o, x) => v.setInt16(o, x, true)],
    u16: [2, (v, o, x) => v.setUint16(o, x, true)],
    i32: [4, (v, o, x) => v.setInt32(o, x, true)],
    u32: [4, (v, o, x) => v.setUint32(o, x, true)],
    i64: [8, (v, o, x) => v.setBigInt64(o, BigInt(x), true)],
    u64: [8, (v, o, x) => v.setBigUint64(o, BigInt(x), true)],
    f64: [8, (v, o, x) => v.setFloat64(o, x, true)],
    f32: [4, (v, o, x) => v.setFloat32(o, x, true)],
  };
  const fnAddr = (f: unknown): number => {
    if (typeof f !== "function") throw new CMemoryTrap(`memory trap: the address of ${String(f)}`);
    let a = fnAddrs.get(f);
    if (a === undefined) {
      a = FN_BASE + 16 * fnsAt.length;
      fnsAt.push(f);
      fnAddrs.set(f, a);
    }
    return a;
  };
  const staticAt = (key: string): number => {
    const known = staticAddrs.get(key);
    if (known !== undefined) return known;
    const def = statics.get(key);
    if (def === undefined) throw new CMemoryTrap(`memory trap: no definition of the static ${key}`);
    if (def.at !== undefined) {
      staticAddrs.set(key, def.at);
      return def.at;
    }
    const a = alloc(def.size, def.align);
    imageBases.add(a);
    staticAddrs.set(key, a); // before its initializer, which may point at itself
    const r = regions[regions.length - 1] as Region;
    for (const item of def.init) {
      if ("value" in item) {
        const spec = KINDS[item.kind];
        if (spec === undefined) throw new CMemoryTrap(`a static item of kind ${item.kind}`);
        spec[1](r.view, item.offset, item.value as number & bigint);
        continue;
      }
      const target =
        "static" in item
          ? staticAt(item.static) + item.addend
          : "fn" in item
            ? fnAddr(fnByName(item.fn))
            : leaves.__ykData(item.data.kind, item.data.values);
      if (item.width === 4) r.view.setUint32(item.offset, target, true);
      else r.view.setBigUint64(item.offset, BigInt(target), true);
    }
    baseline?.set(r, r.bytes.slice());
    return a;
  };
  const leaves = {
    __ykAlloc: (size: number, align: number): number => {
      const a = alloc(size, align);
      if (freedAt !== undefined) freedAt.set(-a, new Error().stack ?? "");
      return a;
    },
    /** A function's address (a function pointer's value). */
    __ykFnAddr: fnAddr,
    /** The function at an address (a call through a function pointer). */
    __ykFnAt: (a: number): unknown => {
      const i = (a - FN_BASE) / 16;
      const f = Number.isInteger(i) ? fnsAt[i] : undefined;
      if (f === undefined) throw new CMemoryTrap(`memory trap: a call of 0x${a.toString(16)}`);
      return f;
    },
    /** A static variable's address: allocated and initialized when first used. */
    __ykStatic: staticAt,
    /**
     * C++'s dynamic_cast: the object at `p` (a polymorphic one) as the class whose type_info is at
     * `ti`, its complete object's (its vtable's offset-to-top and RTTI) bases searched depth
     * first; 0 if it is not one. With `ti` 0, the complete object.
     */
    __ykDynCast: (p: number, ti: number): number => {
      if (p === 0) return 0;
      const ld = (a: number): number => Number(BigInt.asIntN(64, leaves.__ykLoad64(a)));
      const vptr = ld(p);
      const obj = p + ld(vptr - 16);
      if (ti === 0) return obj;
      const search = (t: number, at: number, depth: number): number => {
        if (t === ti) return at;
        if (depth > 64) return 0;
        const n = ld(t + 16);
        for (let i = 0; i < n; i++) {
          const r = search(ld(t + 24 + 16 * i), at + ld(t + 32 + 16 * i), depth + 1);
          if (r !== 0) return r;
        }
        return 0;
      };
      return search(ld(vptr - 8), obj, 0);
    },
    __ykFree: (a: number): void => {
      if (a === 0) return;
      const r = regionOf(a, 1, false);
      if (r.base !== a || r.constant)
        throw new CMemoryTrap(`memory trap: free of 0x${a.toString(16)}`);
      r.live = false;
      if (freedAt !== undefined) freedAt.set(r.base, new Error().stack ?? "");
      // Its bytes released (a long run frees millions of frames: ICU's); a later access traps
      // as one in no region does. The dead regions dropped from the list once they are most of it.
      else {
        // (Bytes of its own: kept for a region of its size. The host's, `map`'s, are not.)
        if (r.owned === true && r.bytes.length <= POOLED_MAX) {
          const list = pool.get(r.bytes.length);
          if (list === undefined) pool.set(r.bytes.length, [{ bytes: r.bytes, view: r.view }]);
          else if (list.length < POOLED_PER_SIZE) list.push({ bytes: r.bytes, view: r.view });
        }
        r.bytes = EMPTY_BYTES;
        r.view = EMPTY_VIEW;
        dead++;
        if (dead > 4096 && dead * 2 > regions.length) {
          let w = 0;
          for (const x of regions) if (x.live) regions[w++] = x;
          regions.length = w;
          dead = 0;
        }
      }
    },
    __ykData: (kind: string, values: readonly (number | bigint)[]): number => {
      const key = `${kind}:${values.map(String).join(",")}`;
      const known = data.get(key);
      if (known !== undefined) return known;
      const spec = KINDS[kind];
      if (spec === undefined) throw new CMemoryTrap(`constant data of kind ${kind}`);
      const [size, set] = spec;
      const a = alloc(size * values.length, size, true);
      imageBases.add(a);
      const r = regions[regions.length - 1] as Region;
      values.forEach((x, i) => set(r.view, i * size, x as number & bigint));
      data.set(key, a);
      return a;
    },
    __ykLoad8: (a: number): number => {
      const [v, o] = at(a, 1);
      return v.getUint8(o);
    },
    __ykLoad16: (a: number): number => {
      const [v, o] = at(a, 2);
      return v.getUint16(o, true);
    },
    __ykLoad32: (a: number): number => {
      const [v, o] = at(a, 4);
      return v.getUint32(o, true);
    },
    __ykLoad64: (a: number): bigint => {
      const [v, o] = at(a, 8);
      return v.getBigUint64(o, true);
    },
    __ykLoadF64: (a: number): number => {
      const [v, o] = at(a, 8);
      return v.getFloat64(o, true);
    },
    __ykLoadF32: (a: number): number => {
      const [v, o] = at(a, 4);
      return v.getFloat32(o, true);
    },
    __ykStore8: (a: number, x: number): number => {
      const [v, o] = at(a, 1, true);
      v.setUint8(o, x & 255);
      return x;
    },
    __ykStore16: (a: number, x: number): number => {
      const [v, o] = at(a, 2, true);
      v.setUint16(o, x & 65535, true);
      return x;
    },
    __ykStore32: (a: number, x: number): number => {
      const [v, o] = at(a, 4, true);
      v.setUint32(o, x >>> 0, true);
      return x;
    },
    __ykStore64: (a: number, x: bigint): bigint => {
      const [v, o] = at(a, 8, true);
      v.setBigUint64(o, BigInt.asUintN(64, x), true);
      return x;
    },
    __ykStoreF64: (a: number, x: number): number => {
      const [v, o] = at(a, 8, true);
      v.setFloat64(o, x, true);
      return x;
    },
    __ykStoreF32: (a: number, x: number): number => {
      const [v, o] = at(a, 4, true);
      v.setFloat32(o, x, true);
      return x;
    },
  };
  return {
    leaves,
    /** Define a static (module state) by its key, from its unit's shave. */
    defineStatic(key: string, def: StaticDef): void {
      statics.set(key, def);
    },
    /** How a static's initializer finds a function it points to, by name. */
    resolveFunctions(by: (name: string) => unknown): void {
      fnByName = by;
    },
    /**
     * Whether an address is in the program's image: a function's, or in a static's or constant
     * data's region (where a native process has its code and data, not its stack or heap).
     */
    inImage(a: number): boolean {
      if (a >= FN_BASE && a < FN_BASE + 16 * fnsAt.length) return true;
      let lo = 0;
      let hi = regions.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const r = regions[mid] as Region;
        if (r.base > a) hi = mid - 1;
        else if (a >= r.base + r.bytes.length) lo = mid + 1;
        else return imageBases.has(r.base);
      }
      return false;
    },
    /**
     * Whether an address is in the heap: in a region that is not the image's (one `__ykAlloc` or a
     * C library's allocator made, or a test's input). With `since` (a `mark`), only a region the
     * program's startup made or one made since.
     */
    inHeap(a: number, since?: number): boolean {
      let lo = 0;
      let hi = regions.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const r = regions[mid] as Region;
        if (r.base > a) hi = mid - 1;
        else if (a >= r.base + r.bytes.length) lo = mid + 1;
        else
          return (
            !imageBases.has(r.base) &&
            (since === undefined || r.base < startupEnd || r.base >= since)
          );
      }
      return false;
    },
    /**
     * Where the memory ends now: for `inHeap`'s `since`, the heap of what is made from here on
     * (and the program's startup's), as a native process's heap is its startup's and its call's.
     */
    mark(): number {
      return next;
    },
    /**
     * The statics as they are now (after a program's initializers): what `restore` puts back. A
     * static made later is put back as it was made.
     */
    snapshot(): void {
      baseline = new Map();
      startupEnd = next;
      written.clear();
      for (const r of regions) if (imageBases.has(r.base)) baseline.set(r, r.bytes.slice());
    },
    /**
     * Each static written since `snapshot` as it was then: a call starts from the state the next
     * one does, as each of a native original's calls starts its process afresh (see c-evidence).
     */
    restore(): void {
      for (const r of written) {
        const was = baseline?.get(r);
        if (was !== undefined && was.length === r.bytes.length) r.bytes.set(was);
      }
      written.clear();
    },
    /** Bytes into a fresh region (for a test's inputs): its address. */
    put(bytes: Uint8Array | readonly number[], align = 16): number {
      const a = alloc(bytes.length, align);
      const r = regions[regions.length - 1] as Region;
      r.bytes.set(bytes);
      return a;
    },
    /**
     * Bytes the host owns, as a region of their own (not copied): what the C code stores there,
     * the host reads, and the other way (a JavaScript ArrayBuffer's backing store, V8's API's
     * `Data()`). Its address; the region is never freed.
     */
    map(bytes: Uint8Array): number {
      const base = Math.ceil(next / 16) * 16;
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      regions.push({ base, bytes, view, constant: false, live: true });
      next = base + Math.max(16, bytes.length) + 16;
      return base;
    },
    /** `n` bytes at `a` (for a test's outputs). */
    get(a: number, n: number): Uint8Array {
      const r = regionOf(a, n, false);
      return r.bytes.slice(a - r.base, a - r.base + n);
    },
  };
}

/** The names of the memory leaves (DEC-DUC-OPERATIONS-AS-ATOMS-001, #1363). */
export const C_MEMORY_LEAVES = Object.keys(createCMemory().leaves);

/** A program's exit through the system-call leaf (exit, exit_group): its status. */
export class CExit extends Error {
  constructor(readonly status: number) {
    super(`exit ${status}`);
  }
}

/**
 * The system-call leaf and the thread pointer as JavaScript (#1365, layer 0), over a memory from
 * createCMemory: x86-64 Linux's numbers, for the calls musl makes on behalf of malloc, stdio,
 * time and exit. Anonymous mmap/munmap are regions of the memory (brk always fails, as musl
 * allows, so malloc maps); write and writev go to `io.write`; anything else is -ENOSYS. A target
 * implements the same leaf with its system-call instruction.
 */
/**
 * The host's `cpuid`, as far as the operating system reports it (Linux's /proc/cpuinfo): leaf 0's
 * highest leaf and vendor, leaf 1's and leaf 7's feature bits for the flags it names, zero
 * elsewhere. (A native build runs the instruction itself.)
 */
let cpuFlags: { vendor: string; flags: Set<string> } | undefined;
export function hostCpuid(leaf: number, sub: number): readonly number[] {
  if (cpuFlags === undefined) {
    let text = "";
    try {
      text = readFileSync("/proc/cpuinfo", "utf8");
    } catch {}
    const field = (k: string): string =>
      new RegExp(`^${k}\\s*:\\s*(.*)$`, "m").exec(text)?.[1]?.trim() ?? "";
    cpuFlags = { vendor: field("vendor_id"), flags: new Set(field("flags").split(/\s+/)) };
  }
  const { vendor, flags } = cpuFlags;
  const bits = (map: Record<string, number>): number =>
    Object.entries(map).reduce((v, [f, b]) => (flags.has(f) ? v | (1 << b) : v), 0) >>> 0;
  const word = (i: number): number =>
    [0, 1, 2, 3].reduce((v, j) => v | ((vendor.charCodeAt(4 * i + j) & 255) << (8 * j)), 0) >>> 0;
  if (leaf === 0) return [7, word(0), word(2), word(1)];
  if (leaf === 1)
    return [
      0,
      0,
      bits({
        pni: 0,
        pclmulqdq: 1,
        ssse3: 9,
        fma: 12,
        cx16: 13,
        sse4_1: 19,
        sse4_2: 20,
        movbe: 22,
        popcnt: 23,
        aes: 25,
        xsave: 26,
        avx: 28,
        f16c: 29,
        rdrand: 30,
      }),
      bits({ fpu: 0, tsc: 4, cx8: 8, cmov: 15, mmx: 23, fxsr: 24, sse: 25, sse2: 26 }),
    ];
  if (leaf === 7 && sub === 0)
    return [
      0,
      bits({
        bmi1: 3,
        avx2: 5,
        bmi2: 8,
        erms: 9,
        avx512f: 16,
        avx512dq: 17,
        adx: 19,
        avx512bw: 30,
        avx512vl: 31,
      }),
      bits({ avx512vbmi: 1, vpclmulqdq: 10, avx512_vbmi2: 6 }),
      0,
    ];
  return [0, 0, 0, 0];
}

export function createCSystem(
  memory: ReturnType<typeof createCMemory>,
  io: {
    readonly write?: (fd: number, bytes: Uint8Array) => void;
    /** The clock, in nanoseconds since the epoch (default: the host's). */
    readonly now?: () => bigint;
    /** `cpuid`'s registers for a leaf and subleaf (default: the host's, see hostCpuid). */
    readonly cpuid?: (leaf: number, sub: number) => readonly number[];
  } = {},
) {
  const { leaves } = memory;
  const ENOSYS = -38n;
  let tp: number | undefined;
  const write = (fd: number, a: number, n: number): bigint => {
    if (n > 0) io.write?.(fd, memory.get(a, n));
    return BigInt(n);
  };
  const call = (nr: bigint, a: bigint, b: bigint, c: bigint, _d: bigint, e: bigint): bigint => {
    const n = (x: bigint): number => Number(BigInt.asIntN(64, x));
    switch (n(nr)) {
      case 1: // write(fd, buf, count)
        return write(n(a), n(b), n(c));
      case 20: {
        // writev(fd, iov, iovcnt): each iovec is { base, len }
        let total = 0n;
        for (let i = 0; i < n(c); i++) {
          const base = Number(leaves.__ykLoad64(n(b) + 16 * i));
          const len = Number(leaves.__ykLoad64(n(b) + 16 * i + 8));
          total += write(n(a), base, len);
        }
        return total;
      }
      case 9: // mmap(addr, length, prot, flags, fd, offset): anonymous only
        if (n(e) !== -1) return ENOSYS;
        // Whole pages, as the kernel maps them: mallocng uses a mapping's last page to its end.
        // One larger than the host can give is ENOMEM, as the kernel answers: yk.c's collector
        // asks for 64 GiB first and takes the first size that is mapped.
        try {
          return BigInt(leaves.__ykAlloc(Math.ceil(n(b) / 4096) * 4096, 4096));
        } catch (err) {
          if (err instanceof RangeError) return -12n;
          throw err;
        }
      case 11: // munmap: a whole region is freed; a part of one stays (nothing reads it again)
        return 0n;
      case 12: // brk: no break; malloc then maps
        return 0n;
      case 25: // mremap: not offered; realloc copies instead
        return -12n;
      case 28: // madvise
      case 3: // close
      case 14: // rt_sigprocmask
        return 0n;
      case 16: // ioctl: no terminal
        return -25n;
      case 8: // lseek: not seekable
        return -29n;
      case 39: // getpid
      case 186: // gettid
        return 1n;
      case 228: {
        // clock_gettime(clock, timespec)
        const t = io.now?.() ?? BigInt(Date.now()) * 1000000n;
        leaves.__ykStore64(n(b), t / 1000000000n);
        leaves.__ykStore64(n(b) + 8, t % 1000000000n);
        return 0n;
      }
      case 60: // exit
      case 231: // exit_group
        throw new CExit(n(a));
      default:
        return ENOSYS;
    }
  };
  return {
    leaves: {
      __yk_syscall: (
        nr: bigint,
        a: bigint,
        b: bigint,
        c: bigint,
        d: bigint,
        e: bigint,
        _f: bigint,
      ) => call(nr, a, b, c, d, e),
      /** `cpuid`: register `reg` (eax, ebx, ecx, edx) of leaf `leaf` (and subleaf), the host's. */
      __yk_cpuid: (leaf: number, sub: number, reg: number): number =>
        (io.cpuid ?? hostCpuid)(leaf >>> 0, sub >>> 0)[reg & 3] ?? 0,
      /** The thread's control block: zeroed, its first word its own address. */
      __yk_tp: (): bigint => {
        if (tp === undefined) {
          tp = leaves.__ykAlloc(4096, 64);
          leaves.__ykStore64(tp, BigInt(tp));
        }
        return BigInt(tp);
      },
    },
  };
}
