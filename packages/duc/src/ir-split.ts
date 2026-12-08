// SPDX-License-Identifier: Apache-2.0
/**
 * A whole program's LLVM module split into modules of a size `opt` and `llc` take at once (#1361
 * P2): yakcc's own CLI lowers to about a gigabyte of IR, which `opt` alone needs more than seven
 * gigabytes to optimize, and `llvm-split` more than eight to split. Here the text is split as it is
 * read, a part at a time held, so each part is optimized and compiled by itself (and the parts at
 * once).
 *
 * The functions go to parts in their order, a part closed at its size. A global goes to the part of
 * the first function that names it. A definition named from another part than its own is made
 * `hidden` (a symbol of the program's object, as before not of any other) and declared in each part
 * that names it; an `alwaysinline` function (an atom's specialization) is instead copied, `internal`,
 * into each part that names it, so it still inlines. `linkonce_odr` definitions, declarations, types
 * and external globals are in every part; `llvm.global_ctors` in the first.
 *
 * The module's text is the lowering's (emit-llvm-boxed.ts): each global one line, each function
 * from its `define` line to the `}` line ending it.
 */
import { closeSync, openSync, readSync, writeSync } from "node:fs";
import { join } from "node:path";

type Kind = "global" | "function";

interface Entity {
  readonly name: string;
  readonly kind: Kind;
  readonly offset: number;
  readonly length: number;
  /** `internal`/`private` (made hidden when shared), or `external` (a defined symbol, as is). */
  readonly local: boolean;
  /** Copied into each part that names it (an `alwaysinline` internal function). */
  readonly copied: boolean;
  /** Its declaration in a part that names it but does not define it. */
  readonly declaration: string;
  /** The names it refers to (a global's initializer, a copied function's body); else empty. */
  readonly refs: readonly string[];
  part: number;
}

const NAME = /@(?:"(?:[^"\\]|\\.)*"|[-a-zA-Z$._][-a-zA-Z$._0-9]*|[0-9]+)/g;

function namesIn(text: string, into: Set<string>): void {
  for (const m of text.matchAll(NAME)) into.add(m[0].slice(1));
}

/** Each line of a file, with its byte offset, read in chunks (a file larger than a string holds). */
function* linesOf(file: string): Generator<{ text: string; offset: number; bytes: number }> {
  const fd = openSync(file, "r");
  try {
    const chunk = Buffer.allocUnsafe(1 << 24);
    let carry = Buffer.alloc(0);
    let base = 0;
    for (;;) {
      const n = readSync(fd, chunk, 0, chunk.length, null);
      const buf = n === 0 ? carry : Buffer.concat([carry, chunk.subarray(0, n)]);
      let start = 0;
      for (;;) {
        const nl = buf.indexOf(10, start);
        if (nl < 0) break;
        yield {
          text: buf.toString("utf8", start, nl),
          offset: base + start,
          bytes: nl + 1 - start,
        };
        start = nl + 1;
      }
      if (n === 0) {
        if (start < buf.length)
          yield {
            text: buf.toString("utf8", start),
            offset: base + start,
            bytes: buf.length - start,
          };
        return;
      }
      base += start;
      carry = Buffer.from(buf.subarray(start));
    }
  } finally {
    closeSync(fd);
  }
}

/** A type at the start of `s` (`i64`, `[21 x i8]`, `{ i32, ptr }`, `<2 x i64>`), and the rest. */
function typeAt(s: string): string {
  const open = s[0];
  if (open !== "[" && open !== "{" && open !== "<") return s.split(" ")[0] as string;
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "[" || c === "{" || c === "<") depth++;
    else if (c === "]" || c === "}" || c === ">") {
      depth--;
      if (depth === 0) return s.slice(0, i + 1);
    }
  }
  return s;
}

/** `@n = <linkage…> global|constant <type> <init>`'s declaration elsewhere, or undefined. */
function globalDeclaration(name: string, line: string, local: boolean): string | undefined {
  const m = /^@\S+ = ((?:[a-z_]+ )*?)(global|constant) (.*)$/.exec(line);
  if (m === null) return undefined;
  return `@${name} = external ${local ? "hidden " : ""}${m[2]} ${typeAt(m[3] as string)}`;
}

/** `define <linkage…> <ret> @n(<params>) <attrs> {`'s declaration elsewhere. */
function functionDeclaration(name: string, line: string, local: boolean): string | undefined {
  const at = line.indexOf(` @${name}(`);
  if (at < 0) return undefined;
  const words = line.slice("define ".length, at).split(" ");
  const ret = words[words.length - 1] as string;
  const close = line.indexOf(")", at);
  const params = line
    .slice(at + name.length + 3, close)
    .split(",")
    .map((p) =>
      p
        .trim()
        .split(" ")
        .filter((w) => w !== "" && !w.startsWith("%"))
        .join(" "),
    )
    .filter((p) => p !== "");
  return `declare ${local ? "hidden " : ""}${ret} @${name}(${params.join(", ")})`;
}

/** The linkage made `hidden`: a definition named from another part. */
function hiddenHeader(line: string): string {
  return line.replace(/^(@\S+ = |define )(?:internal|private) /, "$1hidden ");
}

export interface IrSplit {
  /** Each part's file, the first holding `llvm.global_ctors`. */
  readonly files: readonly string[];
}

/**
 * The module in `file` split into parts of about `partBytes` (at most `maxParts`), written as
 * `part<k>.ll` in `dir`. With `group`, a function it gives a group (by its name, unquoted) is in that
 * group's part (`part<group>`), whatever its size, and the others in the parts after the `groups`
 * groups' (#1681: each of the runtime's libraries optimized as a whole, apart from the isolate's
 * atoms).
 */
export function splitIrFile(
  file: string,
  dir: string,
  partBytes: number,
  maxParts = 30,
  group?: { readonly of: (name: string) => number | undefined; readonly groups: number },
): IrSplit {
  const groups = group?.groups ?? 0;
  if (groups >= maxParts) throw new Error(`ir-split: ${groups} groups, at most ${maxParts - 1}`);
  const common: string[] = [];
  const first: string[] = [];
  const entities: Entity[] = [];
  const byName = new Map<string, Entity>();
  /** Each name's referring parts, a bit per part. */
  const refParts = new Map<string, number>();
  const refer = (name: string, part: number): void => {
    refParts.set(name, (refParts.get(name) ?? 0) | (1 << part));
  };
  // Pass 1: the entities, their parts, and which parts name each.
  let part = groups;
  let partSize = 0;
  /** The part of the function being read. */
  let fnPart = part;
  let fn:
    | { name: string; header: string; offset: number; bytes: number; names: Set<string> }
    | undefined;
  let fnCopied = false;
  let fnLocal = false;
  let commonFn: string[] | undefined;
  for (const { text, offset, bytes } of linesOf(file)) {
    if (commonFn !== undefined) {
      commonFn.push(text);
      if (text.startsWith("}")) {
        common.push(...commonFn);
        commonFn = undefined;
      }
      continue;
    }
    if (fn !== undefined) {
      fn.bytes += bytes;
      if (fnCopied) namesIn(text, fn.names);
      else for (const m of text.matchAll(NAME)) refer(m[0].slice(1), fnPart);
      if (text.startsWith("}")) {
        const e: Entity = {
          name: fn.name,
          kind: "function",
          offset: fn.offset,
          length: fn.bytes,
          local: fnLocal,
          copied: fnCopied,
          declaration: functionDeclaration(fn.name, fn.header, fnLocal) ?? "",
          refs: fnCopied ? [...fn.names].filter((n) => n !== fn?.name) : [],
          part: fnCopied ? -1 : fnPart,
        };
        entities.push(e);
        byName.set(e.name, e);
        if (!fnCopied && fnPart === part) {
          partSize += fn.bytes;
          if (partSize >= partBytes && part < maxParts - 1) {
            part++;
            partSize = 0;
          }
        }
        fn = undefined;
      }
      continue;
    }
    if (text.startsWith("define ")) {
      const m = /@("(?:[^"\\]|\\.)*"|[-a-zA-Z$._0-9]+)\(/.exec(text);
      if (m === null) throw new Error(`ir-split: a define with no name: ${text.slice(0, 200)}`);
      const linkage = text.slice("define ".length).split(" ")[0];
      if (linkage === "linkonce_odr") {
        commonFn = [text];
        if (text.trimEnd().endsWith("}")) {
          common.push(text);
          commonFn = undefined;
        }
        continue;
      }
      fnLocal = linkage === "internal" || linkage === "private";
      fnCopied = fnLocal && /\)[^)]*\balwaysinline\b[^)]*\{\s*$/.test(text);
      fn = { name: m[1] as string, header: text, offset, bytes, names: new Set() };
      const g = group?.of(fn.name.replace(/^"(.*)"$/, "$1"));
      if (g !== undefined && !(Number.isInteger(g) && g >= 0 && g < groups))
        throw new Error(`ir-split: @${fn.name}'s group ${g} is not one of ${groups}`);
      fnPart = g ?? part;
      if (fnCopied) namesIn(text, fn.names);
      else for (const r of text.matchAll(NAME)) refer(r[0].slice(1), fnPart);
      continue;
    }
    if (text.startsWith("@")) {
      const m = /^@("(?:[^"\\]|\\.)*"|[-a-zA-Z$._0-9]+) = (\S+)/.exec(text);
      if (m === null) throw new Error(`ir-split: a global with no name: ${text.slice(0, 200)}`);
      const name = m[1] as string;
      const linkage = m[2] as string;
      if (linkage === "external" || linkage === "linkonce_odr") {
        common.push(text);
        continue;
      }
      if (linkage === "appending") {
        first.push(text);
        for (const r of text.matchAll(NAME)) if (r[0].slice(1) !== name) refer(r[0].slice(1), 0);
        continue;
      }
      const local = linkage === "internal" || linkage === "private";
      const names = new Set<string>();
      namesIn(text.slice(m[0].length), names);
      const e: Entity = {
        name,
        kind: "global",
        offset,
        length: bytes,
        local,
        copied: false,
        declaration: globalDeclaration(name, text, local) ?? "",
        refs: [...names].filter((n) => n !== name),
        part: -1,
      };
      entities.push(e);
      byName.set(name, e);
      continue;
    }
    common.push(text);
  }
  const parts = part + (partSize > 0 || part === 0 ? 1 : 0);
  // A global's part: its first referrer's. Its initializer's names, and a copied function's, are
  // named from each part it is in, until nothing changes.
  const lowest = (mask: number): number => (mask === 0 ? 0 : 31 - Math.clz32(mask & -mask));
  for (let changed = true; changed; ) {
    changed = false;
    for (const e of entities) {
      if (e.kind === "global" && e.part < 0) e.part = lowest(refParts.get(e.name) ?? 0);
      if (e.refs.length === 0) continue;
      const mask = e.copied ? (refParts.get(e.name) ?? 0) : 1 << e.part;
      for (const r of e.refs) {
        const before = refParts.get(r) ?? 0;
        if ((before | mask) !== before) {
          refParts.set(r, before | mask);
          changed = true;
        }
      }
    }
  }
  // Pass 2: each part's text.
  const src = openSync(file, "r");
  const files: string[] = [];
  try {
    for (let k = 0; k < parts; k++) {
      const out = join(dir, `part${k}.ll`);
      files.push(out);
      const fd = openSync(out, "w");
      const write = (s: string): void => {
        writeSync(fd, s);
      };
      try {
        write(`${common.join("\n")}\n`);
        if (k === 0) write(`${first.join("\n")}\n`);
        const bit = 1 << k;
        for (const e of entities) {
          const named = ((refParts.get(e.name) ?? 0) & bit) !== 0;
          const own = e.copied ? named : e.part === k;
          if (own) {
            const buf = Buffer.allocUnsafe(e.length);
            readSync(src, buf, 0, e.length, e.offset);
            const shared = !e.copied && e.local && ((refParts.get(e.name) ?? 0) & ~bit) !== 0;
            if (!shared) writeSync(fd, buf);
            else {
              const nl = buf.indexOf(10);
              const head = buf.toString("utf8", 0, nl < 0 ? buf.length : nl);
              write(hiddenHeader(head));
              if (nl >= 0) writeSync(fd, buf, nl);
            }
          } else if (named) {
            if (e.declaration === "")
              throw new Error(`ir-split: no declaration for @${e.name}, named from another part`);
            write(`${e.declaration}\n`);
          }
        }
      } finally {
        closeSync(fd);
      }
    }
  } finally {
    closeSync(src);
  }
  return { files };
}
