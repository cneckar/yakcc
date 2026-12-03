// SPDX-License-Identifier: Apache-2.0
/**
 * Textual LLVM IR, written as C (DEC-DUC-COMPILED-IR-001, #1517): rustc's `--emit=llvm-ir`, which
 * lane:c's C front end (`shaveCUnit`) raises to atoms, as raise-turbofan.ts writes V8's graphs.
 *
 * The C is a plain subset, the one `shaveCUnit` raises:
 * - **Values:** an `iN` is the unsigned C type of its width (`i1` is `uint8_t`, 0 or 1; `i128` is
 *   `unsigned __int128`); a pointer is a `uint64_t`; `float` and `double` are themselves.
 * - **Aggregates:** a struct or array is a C struct of the same layout (`S<n>`: fields `f0`..,
 *   or `e[N]`), so clang's layout gives `getelementptr`'s offsets. A global's are the same with
 *   `void*` pointers (`M<n>`), so a vtable's function addresses are a constant initializer.
 * - **Memory:** an `alloca` is an aligned local; loads and stores are through casts.
 * - **Control:** each block is a label; a branch is a `goto`, with the phis of its target assigned on
 *   the edge.
 * - **Intrinsics:** clang's builtins, or a few lines of C each.
 *
 * A function this does not write (vector types, inline assembly, `invoke`) is refused with a reason,
 * and declared, so its callers still compile. Nothing is guessed.
 */

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

type Tok =
  | { k: "local" | "global" | "word" | "num" | "str" | "cstr" | "meta" | "attr"; v: string }
  | { k: "p"; v: string };

function unquote(s: string): string {
  return s.replace(/\\([0-9A-Fa-f]{2})/g, (_, h: string) =>
    String.fromCharCode(Number.parseInt(h, 16)),
  );
}

function tokenize(line: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const n = line.length;
  while (i < n) {
    const c = line[i] as string;
    if (c === " " || c === "\t" || c === "\r") {
      i++;
      continue;
    }
    if (c === ";") break;
    if (c === "%" || c === "@" || c === "!" || c === "#") {
      const k = c === "%" ? "local" : c === "@" ? "global" : c === "!" ? "meta" : "attr";
      if (line[i + 1] === '"') {
        const end = line.indexOf('"', i + 2);
        out.push({ k, v: unquote(line.slice(i + 2, end)) });
        i = end + 1;
        continue;
      }
      let j = i + 1;
      while (j < n && /[-A-Za-z0-9_.$]/.test(line[j] as string)) j++;
      out.push({ k, v: line.slice(i + 1, j) });
      i = j;
      continue;
    }
    if (c === "c" && line[i + 1] === '"') {
      const end = line.indexOf('"', i + 2);
      out.push({ k: "cstr", v: line.slice(i + 2, end) });
      i = end + 1;
      continue;
    }
    if (c === '"') {
      const end = line.indexOf('"', i + 1);
      out.push({ k: "str", v: line.slice(i + 1, end) });
      i = end + 1;
      continue;
    }
    if (/[-0-9]/.test(c)) {
      const m = /^-?(0x[KLMHR]?[0-9A-Fa-f]+|[0-9]+(\.[0-9]+([eE][-+]?[0-9]+)?)?)/.exec(
        line.slice(i),
      );
      if (m !== null) {
        out.push({ k: "num", v: m[0] });
        i += m[0].length;
        continue;
      }
    }
    if (/[A-Za-z_$.]/.test(c)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_$.]/.test(line[j] as string)) j++;
      out.push({ k: "word", v: line.slice(i, j) });
      i = j;
      continue;
    }
    if (line.startsWith("...", i)) {
      out.push({ k: "p", v: "..." });
      i += 3;
      continue;
    }
    out.push({ k: "p", v: c });
    i++;
  }
  return out;
}

class Toks {
  i = 0;
  constructor(readonly t: Tok[]) {}
  peek(o = 0): Tok | undefined {
    return this.t[this.i + o];
  }
  next(): Tok {
    const t = this.t[this.i++];
    if (t === undefined) throw new LlvmError("unexpected end of line");
    return t;
  }
  is(v: string, o = 0): boolean {
    const t = this.t[this.i + o];
    return t !== undefined && (t.k === "p" || t.k === "word") && t.v === v;
  }
  eat(v: string): boolean {
    if (this.is(v)) {
      this.i++;
      return true;
    }
    return false;
  }
  expect(v: string): void {
    if (!this.eat(v)) throw new LlvmError(`expected ${v}, got ${this.peek()?.v ?? "end"}`);
  }
  done(): boolean {
    return this.i >= this.t.length;
  }
}

export class LlvmError extends Error {}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type LType =
  | { k: "void" }
  | { k: "int"; bits: number }
  | { k: "ptr" }
  | { k: "float"; name: "float" | "double" | "half" | "fp128" | "x86_fp80" }
  | { k: "struct"; fields: LType[]; packed: boolean }
  | { k: "array"; n: number; of: LType }
  | { k: "vector"; n: number; of: LType }
  | { k: "fn"; ret: LType; params: LType[]; varargs: boolean }
  | { k: "named"; name: string }
  | { k: "label" }
  | { k: "metadata" }
  | { k: "token" };

const I1: LType = { k: "int", bits: 1 };
const PTR: LType = { k: "ptr" };

function parseType(ts: Toks): LType {
  let t = parseBaseType(ts);
  // A function type: `ret (params)`.
  while (ts.is("(")) {
    ts.next();
    const params: LType[] = [];
    let varargs = false;
    while (!ts.eat(")")) {
      if (ts.eat("...")) {
        varargs = true;
        continue;
      }
      params.push(parseType(ts));
      ts.eat(",");
    }
    t = { k: "fn", ret: t, params, varargs };
  }
  while (ts.eat("*")) t = PTR;
  return t;
}

function parseBaseType(ts: Toks): LType {
  const t = ts.next();
  if (t.k === "local") return { k: "named", name: t.v };
  if (t.k === "word") {
    if (t.v === "void") return { k: "void" };
    if (t.v === "ptr") {
      if (ts.is("addrspace")) {
        ts.next();
        ts.expect("(");
        ts.next();
        ts.expect(")");
      }
      return PTR;
    }
    if (/^i[0-9]+$/.test(t.v)) return { k: "int", bits: Number(t.v.slice(1)) };
    if (
      t.v === "float" ||
      t.v === "double" ||
      t.v === "half" ||
      t.v === "fp128" ||
      t.v === "x86_fp80"
    )
      return { k: "float", name: t.v };
    if (t.v === "label") return { k: "label" };
    if (t.v === "metadata") return { k: "metadata" };
    if (t.v === "token") return { k: "token" };
  }
  if (t.k === "p" && t.v === "{") {
    const fields: LType[] = [];
    while (!ts.eat("}")) {
      fields.push(parseType(ts));
      ts.eat(",");
    }
    return { k: "struct", fields, packed: false };
  }
  if (t.k === "p" && t.v === "<") {
    if (ts.eat("{")) {
      const fields: LType[] = [];
      while (!ts.eat("}")) {
        fields.push(parseType(ts));
        ts.eat(",");
      }
      ts.expect(">");
      return { k: "struct", fields, packed: true };
    }
    const n = Number(ts.next().v);
    ts.expect("x");
    const of = parseType(ts);
    ts.expect(">");
    return { k: "vector", n, of };
  }
  if (t.k === "p" && t.v === "[") {
    const n = Number(ts.next().v);
    ts.expect("x");
    const of = parseType(ts);
    ts.expect("]");
    return { k: "array", n, of };
  }
  throw new LlvmError(`not a type: ${t.v}`);
}

/** Whether the next tokens start a type (and not a value). */
function startsType(ts: Toks): boolean {
  const t = ts.peek();
  if (t === undefined) return false;
  if (t.k === "local") return false;
  if (t.k === "p") return t.v === "{" || t.v === "[" || t.v === "<";
  return (
    t.k === "word" &&
    /^(void|ptr|i[0-9]+|float|double|half|fp128|x86_fp80|label|metadata|token)$/.test(t.v)
  );
}

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

export type LValue =
  | { k: "local"; name: string }
  | { k: "global"; name: string }
  | { k: "int"; v: bigint }
  | { k: "float"; v: string }
  | { k: "null" }
  | { k: "undef" }
  | { k: "zero" }
  | { k: "bool"; v: boolean }
  | { k: "agg"; ty: LType; elems: { ty: LType; v: LValue }[] }
  | { k: "cstr"; bytes: number[] }
  | {
      k: "cexpr";
      op: string;
      ty: LType;
      args: { ty: LType; v: LValue }[];
      to?: LType;
      srcTy?: LType;
    }
  | { k: "splat"; v: LValue }
  | { k: "asm" }
  | { k: "meta" }
  | { k: "none" };

const VALUE_WORDS = new Set([
  "true",
  "false",
  "null",
  "undef",
  "poison",
  "zeroinitializer",
  "none",
]);

function cstrBytes(s: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && s[i + 1] === "\\") {
      out.push(92);
      i++;
    } else if (s[i] === "\\" && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) {
      out.push(Number.parseInt(s.slice(i + 1, i + 3), 16));
      i += 2;
    } else out.push(s.charCodeAt(i));
  }
  return out;
}

/** A value of type `ty` (the type is already read). */
function parseValue(ts: Toks, ty: LType): LValue {
  const t = ts.next();
  if (t.k === "local") return { k: "local", name: t.v };
  if (t.k === "global") return { k: "global", name: t.v };
  if (t.k === "num") {
    if (ty.k === "float") return { k: "float", v: t.v };
    return { k: "int", v: BigInt(t.v) };
  }
  if (t.k === "cstr") return { k: "cstr", bytes: cstrBytes(t.v) };
  if (t.k === "meta") return { k: "meta" };
  if (t.k === "word") {
    if (t.v === "true" || t.v === "false") return { k: "bool", v: t.v === "true" };
    if (t.v === "null") return { k: "null" };
    if (t.v === "undef" || t.v === "poison") return { k: "undef" };
    if (t.v === "zeroinitializer") return { k: "zero" };
    if (t.v === "none") return { k: "none" };
    if (t.v === "asm") return { k: "asm" };
    if (t.v === "splat") {
      ts.expect("(");
      const ety = parseType(ts);
      const x = parseValue(ts, ety);
      ts.expect(")");
      return { k: "splat", v: x };
    }
    // Constant expressions.
    if (t.v === "getelementptr") {
      while (ts.peek()?.k === "word" && /^(inbounds|nuw|nusw|inrange)$/.test(ts.peek()?.v ?? ""))
        ts.next();
      ts.expect("(");
      const src = parseType(ts);
      const args: { ty: LType; v: LValue }[] = [];
      while (ts.eat(",")) {
        while (ts.peek()?.k === "word" && ts.peek()?.v === "inrange") {
          ts.next();
          skipParens(ts);
        }
        const aty = parseType(ts);
        args.push({ ty: aty, v: parseValue(ts, aty) });
      }
      ts.expect(")");
      return { k: "cexpr", op: "getelementptr", ty, srcTy: src, args };
    }
    if (/^(ptrtoint|inttoptr|bitcast|trunc|zext|sext)$/.test(t.v)) {
      ts.expect("(");
      const aty = parseType(ts);
      const v = parseValue(ts, aty);
      ts.expect("to");
      const to = parseType(ts);
      ts.expect(")");
      return { k: "cexpr", op: t.v, ty, args: [{ ty: aty, v }], to };
    }
    if (/^(add|sub|mul|and|or|xor|shl|lshr)$/.test(t.v)) {
      while (ts.peek()?.k === "word" && /^(nuw|nsw|exact)$/.test(ts.peek()?.v ?? "")) ts.next();
      ts.expect("(");
      const a = parseType(ts);
      const av = parseValue(ts, a);
      ts.expect(",");
      const b = parseType(ts);
      const bv = parseValue(ts, b);
      ts.expect(")");
      return {
        k: "cexpr",
        op: t.v,
        ty,
        args: [
          { ty: a, v: av },
          { ty: b, v: bv },
        ],
      };
    }
  }
  if (t.k === "p" && (t.v === "{" || t.v === "[" || t.v === "<")) {
    const packed = t.v === "<" && ts.eat("{");
    const close = t.v === "{" || packed ? "}" : t.v === "[" ? "]" : ">";
    const elems: { ty: LType; v: LValue }[] = [];
    while (!ts.eat(close)) {
      const ety = parseType(ts);
      elems.push({ ty: ety, v: parseValue(ts, ety) });
      ts.eat(",");
    }
    if (packed) ts.expect(">");
    return { k: "agg", ty, elems };
  }
  throw new LlvmError(`not a value: ${t.v}`);
}

function skipParens(ts: Toks): void {
  if (!ts.eat("(")) return;
  let depth = 1;
  while (depth > 0) {
    const t = ts.next();
    if (t.k === "p" && t.v === "(") depth++;
    if (t.k === "p" && t.v === ")") depth--;
  }
}

/** Parameter or argument attributes before the value or name: `noundef`, `align 8`, `range(i8 0, 2)`. */
function skipAttrs(ts: Toks): void {
  for (;;) {
    const t = ts.peek();
    if (t === undefined) return;
    if (t.k === "attr") {
      ts.next();
      continue;
    }
    if (
      t.k !== "word" ||
      VALUE_WORDS.has(t.v) ||
      t.v === "asm" ||
      startsType(ts) ||
      /^(getelementptr|ptrtoint|inttoptr|bitcast)$/.test(t.v)
    )
      return;
    ts.next();
    if (t.v === "align" || t.v === "addrspace") {
      if (ts.peek()?.k === "num") ts.next();
      else skipParens(ts);
    } else skipParens(ts);
  }
}

// ---------------------------------------------------------------------------
// The module
// ---------------------------------------------------------------------------

export type LInst = { res?: string | undefined; op: string; toks: Tok[]; text: string };
export type LBlock = { label: string; insts: LInst[] };
export type LFunction = {
  name: string;
  ret: LType;
  params: { ty: LType; name: string }[];
  varargs: boolean;
  linkage: string;
  blocks: LBlock[];
  header: string;
  body: string[];
};
export type LGlobal = {
  name: string;
  ty: LType;
  init?: LValue | undefined;
  constant: boolean;
  align: number;
  linkage: string;
  text: string;
};
export type LDecl = {
  name: string;
  ret: LType;
  params: LType[];
  varargs: boolean;
  text: string;
  weak: boolean;
};
export type LModule = {
  types: Map<string, LType>;
  typeText: Map<string, string>;
  functions: LFunction[];
  globals: LGlobal[];
  decls: LDecl[];
};

/** Strips trailing metadata attachments (`, !noundef !3`) and comments from an instruction. */
function stripLine(line: string): string {
  let s = line;
  const semi = commentStart(s);
  if (semi >= 0) s = s.slice(0, semi);
  return s.replace(/,\s*!\w[\w.]*\s+!(\d+|\{[^}]*\})/g, "").replace(/\s+$/, "");
}

/** Where a line's comment starts, outside strings. */
function commentStart(s: string): number {
  let q = false;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '"') q = !q;
    else if (s[i] === ";" && !q) return i;
  }
  return -1;
}

const LINKAGE =
  /^(private|internal|available_externally|linkonce|weak|common|appending|extern_weak|linkonce_odr|weak_odr|external|dso_local|dso_preemptable|hidden|protected|default|unnamed_addr|local_unnamed_addr|thread_local|internal_global|dllimport|dllexport)$/;

export function parseModule(text: string): LModule {
  try {
    return parseModuleLines(text);
  } catch (e) {
    if (e instanceof LlvmError && lastLine !== "")
      throw new LlvmError(`${e.message}, in: ${lastLine.slice(0, 200)}`);
    throw e;
  }
}

let lastLine = "";

function parseModuleLines(text: string): LModule {
  const types = new Map<string, LType>();
  const typeText = new Map<string, string>();
  const functions: LFunction[] = [];
  const globals: LGlobal[] = [];
  const decls: LDecl[] = [];
  const lines = text.split("\n");
  for (let li = 0; li < lines.length; li++) {
    const raw = lines[li] as string;
    lastLine = raw;
    if (raw.startsWith("%") && / = type /.test(raw)) {
      const ts = new Toks(tokenize(raw));
      const name = (ts.next() as { v: string }).v;
      ts.expect("=");
      ts.expect("type");
      if (ts.is("opaque")) types.set(name, { k: "struct", fields: [], packed: false });
      else types.set(name, parseType(ts));
      typeText.set(name, raw);
      continue;
    }
    if (raw.startsWith("@")) {
      const ts = new Toks(tokenize(stripLine(raw)));
      const name = (ts.next() as { v: string }).v;
      ts.expect("=");
      let linkage = "";
      while (ts.peek()?.k === "word" && LINKAGE.test(ts.peek()?.v ?? "")) {
        const w = ts.next().v;
        if (w === "thread_local" && ts.is("(")) skipParens(ts);
        if (
          /^(private|internal|external|linkonce_odr|weak_odr|linkonce|weak|extern_weak|common)$/.test(
            w,
          )
        )
          linkage = w;
      }
      if (ts.is("alias")) continue;
      const kind = ts.next().v;
      if (kind !== "constant" && kind !== "global") continue;
      const ty = parseType(ts);
      let init: LValue | undefined;
      if (linkage !== "external" && linkage !== "extern_weak" && !ts.is(",") && !ts.done())
        init = parseValue(ts, ty);
      let align = 1;
      while (ts.eat(",")) {
        if (ts.eat("align")) align = Number(ts.next().v);
        else ts.next();
      }
      globals.push({ name, ty, init, constant: kind === "constant", align, linkage, text: raw });
      continue;
    }
    if (raw.startsWith("declare ")) {
      const ts = new Toks(tokenize(stripLine(raw)));
      ts.next();
      skipAttrs(ts);
      const ret = parseType(ts);
      const name = (ts.next() as { v: string }).v;
      ts.expect("(");
      const params: LType[] = [];
      let varargs = false;
      while (!ts.eat(")")) {
        if (ts.eat("...")) {
          varargs = true;
          continue;
        }
        params.push(parseType(ts));
        skipAttrs(ts);
        if (ts.peek()?.k === "local") ts.next();
        ts.eat(",");
      }
      decls.push({
        name,
        ret,
        params,
        varargs,
        text: raw,
        weak: /^declare\s+extern_weak\b/.test(raw),
      });
      continue;
    }
    if (raw.startsWith("define ")) {
      const header = raw;
      const ts = new Toks(tokenize(stripLine(raw)));
      ts.next();
      let linkage = "";
      while (ts.peek()?.k === "word" && !startsType(ts)) {
        const w = ts.next().v;
        if (LINKAGE.test(w) && /^(private|internal|linkonce_odr|weak_odr|linkonce|weak)$/.test(w))
          linkage = w;
        if ((w === "align" || w === "addrspace") && ts.peek()?.k === "num") ts.next();
        if (ts.is("(")) skipParens(ts);
      }
      skipAttrs(ts);
      const ret = parseType(ts);
      const name = (ts.next() as { v: string }).v;
      ts.expect("(");
      const params: { ty: LType; name: string }[] = [];
      let varargs = false;
      while (!ts.eat(")")) {
        if (ts.eat("...")) {
          varargs = true;
          continue;
        }
        const pty = parseType(ts);
        skipAttrs(ts);
        const pn = ts.peek()?.k === "local" ? ts.next().v : `${params.length}`;
        params.push({ ty: pty, name: pn });
        ts.eat(",");
      }
      const body: string[] = [];
      const blocks: LBlock[] = [];
      let cur: LBlock | undefined;
      for (li++; li < lines.length && lines[li] !== "}"; li++) {
        const line = lines[li] as string;
        body.push(line);
        const s = stripLine(line);
        if (s.trim() === "") continue;
        const label = /^("?)([-A-Za-z0-9_.$]+)\1:/.exec(s);
        if (label !== null && !/^\s/.test(s)) {
          cur = { label: label[2] as string, insts: [] };
          blocks.push(cur);
          continue;
        }
        if (cur === undefined) {
          // The entry block, unnamed: its number is the next one after the parameters.
          cur = { label: `${params.filter((p) => /^[0-9]+$/.test(p.name)).length}`, insts: [] };
          blocks.push(cur);
        }
        let stext = s.trim();
        // Debug records (`#dbg_declare(..)`, `#dbg_value(..)`) compute nothing.
        if (stext.startsWith("#dbg_")) continue;
        // A switch's cases continue on the next lines, to `]`.
        if (/^switch /.test(stext) && !stext.includes("]")) {
          while (!stext.includes("]")) {
            li++;
            body.push(lines[li] as string);
            stext += ` ${stripLine(lines[li] as string).trim()}`;
          }
        }
        const toks = tokenize(stext);
        let res: string | undefined;
        let k = 0;
        if (toks[0]?.k === "local" && toks[1]?.v === "=") {
          res = toks[0].v;
          k = 2;
        }
        let op = toks[k]?.v ?? "";
        if (op === "tail" || op === "musttail" || op === "notail") op = toks[k + 1]?.v ?? "";
        cur.insts.push({ res, op, toks: toks.slice(k), text: stext });
      }
      functions.push({ name, ret, params, varargs, linkage, blocks, header, body });
    }
  }
  return { types, typeText, functions, globals, decls };
}

// ---------------------------------------------------------------------------
// The closure: what a set of entries reaches, for vendoring a fixture
// ---------------------------------------------------------------------------

/**
 * A module's top level as llvmClosure needs it, read line by line without reading the
 * instructions (#1517: rolldown's IR is a gigabyte): named types, globals (a declaration has no
 * initializer), declared functions, and defined functions with their body lines.
 */
function scanModule(text: string): {
  typeText: Map<string, string>;
  globals: { name: string; linkage: string; init: boolean | undefined; text: string }[];
  functions: { name: string; linkage: string; header: string; body: string[] }[];
  decls: { name: string; text: string }[];
} {
  const typeText = new Map<string, string>();
  const globals: { name: string; linkage: string; init: boolean | undefined; text: string }[] = [];
  const functions: { name: string; linkage: string; header: string; body: string[] }[] = [];
  const decls: { name: string; text: string }[] = [];
  const lines = text.split("\n");
  const nameOf = (s: string): string | undefined => {
    const m = /^@("((?:[^"\\]|\\.)*)"|([-A-Za-z0-9_.$]+))/.exec(s);
    return m === null ? undefined : unquote((m[2] ?? m[3]) as string);
  };
  const linkageOf = (words: string): string =>
    /\b(private|internal|linkonce_odr|weak_odr|linkonce|weak|extern_weak|external|common)\b/.exec(
      words,
    )?.[1] ?? "";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    if (line.startsWith("%")) {
      const m = /^%("([^"]+)"|([-A-Za-z0-9_.$]+)) = type /.exec(line);
      if (m !== null) typeText.set((m[2] ?? m[3]) as string, line);
    } else if (line.startsWith("@")) {
      const name = nameOf(line);
      const eq = line.indexOf(" = ");
      if (name === undefined || eq < 0) continue;
      const rest = line.slice(eq + 3);
      const kind = /\b(global|constant|alias|ifunc)\b/.exec(rest);
      if (kind === null || kind[1] === "alias" || kind[1] === "ifunc") continue;
      const words = rest.slice(0, kind.index);
      const linkage = linkageOf(words);
      globals.push({
        name,
        linkage,
        init: linkage === "external" || linkage === "extern_weak" ? undefined : true,
        text: line,
      });
    } else if (line.startsWith("declare ")) {
      const at = line.indexOf("@");
      const name = at < 0 ? undefined : nameOf(line.slice(at));
      if (name !== undefined) decls.push({ name, text: line });
    } else if (line.startsWith("define ")) {
      const at = line.indexOf("@");
      const name = at < 0 ? undefined : nameOf(line.slice(at));
      const body: string[] = [];
      for (i++; i < lines.length && lines[i] !== "}"; i++) body.push(lines[i] as string);
      if (name !== undefined)
        functions.push({ name, linkage: linkageOf(line.slice(0, at)), header: line, body });
    }
  }
  return { typeText, globals, functions, decls };
}

/**
 * The IR of several modules, cut to what `entries` reach through calls and address references,
 * functions and globals alike, as one module. A name defined in more than one module (a generic's
 * instance, `linkonce_odr`) is taken once; a private name two modules define alike is renamed.
 */
export function llvmClosure(texts: readonly string[], entries: readonly string[]): string {
  const fns = new Map<string, string[]>();
  const globs = new Map<string, string>();
  const decls = new Map<string, string>();
  const types = new Map<string, string>();
  /** The globals kept as declarations only, so far. */
  const declared = new Set<string>();
  texts.forEach((text, mi) => {
    const m = scanModule(text);
    // Private names, made unique per module.
    const priv = new Set<string>([
      ...m.globals
        .filter((g) => g.linkage === "private" || g.linkage === "internal")
        .map((g) => g.name),
      ...m.functions
        .filter((f) => f.linkage === "private" || f.linkage === "internal")
        .map((f) => f.name),
    ]);
    const rename = (s: string): string =>
      priv.size === 0
        ? s
        : s.replace(/@("?)([-A-Za-z0-9_.$]+)\1/g, (all, q: string, n: string) =>
            priv.has(n) ? `@${q}${n}.m${mi}${q}` : all,
          );
    for (const [name, t] of m.typeText) if (!types.has(name)) types.set(name, t);
    for (const g of m.globals) {
      const n = priv.has(g.name) ? `${g.name}.m${mi}` : g.name;
      // A definition is kept over a declaration (`external [thread_local] global`) of the same name.
      if (!globs.has(n) || (declared.has(n) && g.init !== undefined)) {
        globs.set(n, rename(g.text));
        if (g.init === undefined) declared.add(n);
        else declared.delete(n);
      }
    }
    for (const f of m.functions) {
      const n = priv.has(f.name) ? `${f.name}.m${mi}` : f.name;
      if (!fns.has(n)) fns.set(n, [rename(f.header), ...f.body.map(rename), "}"]);
    }
    for (const d of m.decls) if (!decls.has(d.name)) decls.set(d.name, d.text);
  });
  const refs = (lines: readonly string[]): string[] =>
    lines.flatMap((l) =>
      [...stripLine(l).matchAll(/@("?)([-A-Za-z0-9_.$]+)\1/g)].map((x) => x[2] as string),
    );
  const keep = new Set<string>();
  const work = [...entries];
  while (work.length > 0) {
    const n = work.pop() as string;
    if (keep.has(n)) continue;
    keep.add(n);
    const body = fns.get(n) ?? (globs.has(n) ? [globs.get(n) as string] : undefined);
    if (body !== undefined) for (const r of refs(body)) if (!keep.has(r)) work.push(r);
  }
  const usedTypes = new Set<string>();
  const out: string[] = [];
  const body: string[] = [];
  for (const [n, g] of globs) if (keep.has(n)) body.push(g);
  for (const [n, f] of fns) if (keep.has(n)) body.push(...f, "");
  for (const [n, d] of decls) if (keep.has(n) && !fns.has(n)) body.push(d);
  // The named types the kept text uses, and those they use.
  const typeRefs = (s: string): string[] =>
    [...s.matchAll(/%("[^"]+"|[-A-Za-z0-9_.$]+)/g)]
      .map((x) => (x[1] as string).replace(/^"|"$/g, ""))
      .filter((t) => types.has(t));
  const twork: string[] = [];
  for (const line of body) for (const t of typeRefs(line)) twork.push(t);
  while (twork.length > 0) {
    const t = twork.pop() as string;
    if (usedTypes.has(t)) continue;
    usedTypes.add(t);
    twork.push(...typeRefs((types.get(t) as string).replace(/^[^=]*=/, "")));
  }
  for (const [n, t] of types) if (usedTypes.has(n)) out.push(t);
  // Joined, not spread: a large closure's lines are more than a call's arguments can be.
  return `${out.join("\n")}\n\n${body.join("\n")}\n`;
}

/**
 * rustc's allocator shim for the default global allocator, as IR: `__rust_alloc` and the rest
 * forward to std's `__rdl_*` (rustc writes the shim at the final link, with no IR of its own).
 * Empty when no module defines `__rdl_alloc` (a `no_std` crate, or one with its own allocator).
 */
export function rustAllocatorShim(texts: readonly string[]): string {
  let prefix: string | undefined;
  for (const t of texts) {
    const m = /^define [^@]*@(_RNvC[A-Za-z0-9_]*_7___rustc)11___rdl_alloc\(/m.exec(t);
    if (m !== null) {
      prefix = m[1];
      break;
    }
  }
  if (prefix === undefined) return "";
  const P = prefix;
  return [
    `define ptr @${P}12___rust_alloc(i64 %size, i64 %align) {`,
    "start:",
    `  %r = call ptr @${P}11___rdl_alloc(i64 %size, i64 %align)`,
    "  ret ptr %r",
    "}",
    `define ptr @${P}19___rust_alloc_zeroed(i64 %size, i64 %align) {`,
    "start:",
    `  %r = call ptr @${P}18___rdl_alloc_zeroed(i64 %size, i64 %align)`,
    "  ret ptr %r",
    "}",
    `define void @${P}14___rust_dealloc(ptr %ptr, i64 %size, i64 %align) {`,
    "start:",
    `  call void @${P}13___rdl_dealloc(ptr %ptr, i64 %size, i64 %align)`,
    "  ret void",
    "}",
    `define ptr @${P}14___rust_realloc(ptr %ptr, i64 %old, i64 %align, i64 %new) {`,
    "start:",
    `  %r = call ptr @${P}13___rdl_realloc(ptr %ptr, i64 %old, i64 %align, i64 %new)`,
    "  ret ptr %r",
    "}",
    `define void @${P}26___rust_alloc_error_handler(i64 %size, i64 %align) {`,
    "start:",
    `  call void @${P}25___rdl_alloc_error_handler(i64 %size, i64 %align)`,
    "  ret void",
    "}",
    `define void @${P}35___rust_no_alloc_shim_is_unstable_v2() {`,
    "start:",
    "  ret void",
    "}",
    "",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// C
// ---------------------------------------------------------------------------

export type RaisedLlvm = {
  /** The C++ (a C subset, `extern "C"`), one unit. */
  source: string;
  /** The functions written, by their C names. */
  defined: string[];
  /** The functions refused, with the reason. */
  refused: Map<string, string>;
  /** The unit without the functions' bodies: types, helpers, prototypes and globals. */
  prelude: string;
  /** Each written function's body, in `defined`'s order. */
  bodies: string[];
};

/**
 * The unit in shards of `per` functions, each the prelude and its functions' bodies: a unit too
 * large for one AST dump (#1517: rolldown's transform is 4.35M lines, a dump past 18 GB) is raised
 * shard by shard. Each shard's functions are its `defined` slice.
 */
export function llvmShards(r: RaisedLlvm, per: number): { source: string; defined: string[] }[] {
  const out: { source: string; defined: string[] }[] = [];
  for (let i = 0; i < r.bodies.length; i += per)
    out.push({
      source: `${r.prelude}\n${r.bodies.slice(i, i + per).join("\n")}\n`,
      defined: r.defined.slice(i, i + per),
    });
  return out;
}

/** A C identifier for an LLVM name. */
export function cName(name: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return name;
  return `ll_${name.replace(/[^A-Za-z0-9_]/g, (c) => `_${c.charCodeAt(0).toString(16).padStart(2, "0")}`)}`;
}

class CWriter {
  readonly typedefs: string[] = [];
  /** Helper functions some intrinsics are written as, by name. */
  readonly helpers = new Map<string, string>();
  /** Headers a helper needs (the system-call leaf's). */
  readonly needs = new Set<string>();
  helper(name: string, def: string): string {
    if (!this.helpers.has(name))
      this.helpers.set(name, `static inline ${def.replace("$NAME", name)}`);
    return name;
  }
  private readonly keys = new Map<string, string>();
  constructor(readonly mod: LModule) {}

  resolve(t: LType): LType {
    let r = t;
    for (let i = 0; r.k === "named" && i < 64; i++) {
      const u = this.mod.types.get(r.name);
      if (u === undefined) throw new LlvmError(`unknown type %${r.name}`);
      r = u;
    }
    return r;
  }

  /** The C type of an LLVM type: `memory` for a global's (pointers are `void*`). */
  c(t0: LType, memory = false): string {
    const t = this.resolve(t0);
    switch (t.k) {
      case "void":
        return "void";
      case "ptr":
        return memory ? "void*" : "uint64_t";
      case "int":
        if (t.bits === 1 || t.bits === 8) return "uint8_t";
        if (t.bits === 16) return "uint16_t";
        if (t.bits === 32) return "uint32_t";
        if (t.bits === 64) return "uint64_t";
        if (t.bits === 128) return "unsigned __int128";
        // Another width is held in the next wider type, masked after arithmetic (see mask()).
        if (t.bits < 8) return "uint8_t";
        if (t.bits < 16) return "uint16_t";
        if (t.bits < 32) return "uint32_t";
        if (t.bits < 64) return "uint64_t";
        if (t.bits < 128) return "unsigned __int128";
        throw new LlvmError(`an i${t.bits}`);
      case "float":
        if (t.name === "float" || t.name === "double") return t.name;
        throw new LlvmError(`a ${t.name}`);
      case "struct":
      case "array": {
        const key = `${memory ? "M" : "S"}:${this.key(t)}`;
        const known = this.keys.get(key);
        if (known !== undefined) return known;
        const name = `${memory ? "M" : "S"}${this.keys.size}`;
        this.keys.set(key, name);
        const body =
          t.k === "array"
            ? `${this.c(t.of, memory)} e[${t.n}];`
            : t.fields.length === 0
              ? // Zero bytes, as LLVM's `{}` (Rust's zero-sized types): a C++ empty struct takes one.
                "uint8_t z_[0];"
              : t.fields.map((f, i) => `${this.c(f, memory)} f${i};`).join(" ");
        this.typedefs.push(
          `typedef struct ${t.k === "struct" && t.packed ? "__attribute__((packed)) " : ""}{ ${body} } ${name};`,
        );
        return name;
      }
      case "vector": {
        // Element by element: a struct of its elements (an i1's a byte; never in memory as bits).
        const key = `V:${memory ? "M" : "S"}:${this.key(t)}`;
        const known = this.keys.get(key);
        if (known !== undefined) return known;
        const name = `V${this.keys.size}`;
        this.keys.set(key, name);
        this.typedefs.push(`typedef struct { ${this.c(t.of, memory)} e[${t.n}]; } ${name};`);
        return name;
      }
      default:
        throw new LlvmError(`a ${t.k} value`);
    }
  }

  key(t0: LType): string {
    const t = this.resolve(t0);
    switch (t.k) {
      case "struct":
        return `${t.packed ? "<" : ""}{${t.fields.map((f) => this.key(f)).join(",")}}`;
      case "array":
        return `[${t.n}x${this.key(t.of)}]`;
      case "vector":
        return `<${t.n}x${this.key(t.of)}>`;
      case "int":
        return `i${t.bits}`;
      case "float":
        return t.name;
      default:
        return t.k;
    }
  }
}

const FN_SIGS = (w: CWriter, ret: LType, params: LType[]): string =>
  `${w.c(ret)} (*)(${params.map((p) => w.c(p)).join(", ")})`;

/** An integer of `bits` bits held in a wider C type: its value cut to its width. */
function mask(bits: number, e: string): string {
  if (bits === 8 || bits === 16 || bits === 32 || bits === 64 || bits === 128) return e;
  if (bits > 64) return `(${e}) & ((((unsigned __int128)1) << ${bits}) - 1)`;
  return `(${e}) & ${((1n << BigInt(bits)) - 1n).toString()}ull`;
}

function intLit(v: bigint, bits: number): string {
  const mask = bits >= 128 ? (1n << 128n) - 1n : (1n << BigInt(bits)) - 1n;
  const u = v & mask;
  if (bits <= 64) return `${u}ull`;
  const hi = u >> 64n;
  const lo = u & ((1n << 64n) - 1n);
  return hi === 0n
    ? `((unsigned __int128)${lo}ull)`
    : `(((unsigned __int128)${hi}ull << 64) | ${lo}ull)`;
}

function floatLit(v: string, name: string): string {
  let d: number;
  if (/^-?0x/.test(v)) {
    const hex = v.replace(/^-?0x/, "");
    if (/^[KLMHR]/.test(hex)) throw new LlvmError(`a float constant ${v}`);
    const buf = new DataView(new ArrayBuffer(8));
    buf.setBigUint64(0, BigInt(`0x${hex}`));
    d = buf.getFloat64(0);
  } else d = Number(v);
  const s = Number.isNaN(d)
    ? '__builtin_nan("")'
    : d === Number.POSITIVE_INFINITY
      ? "__builtin_inf()"
      : d === Number.NEGATIVE_INFINITY
        ? "(-__builtin_inf())"
        : Object.is(d, -0)
          ? "(-0.0)"
          : d.toPrecision(17);
  return name === "float" ? `((float)${s})` : s;
}

/**
 * Writes a module as C. `only`, if given, limits the functions written (the rest are declared).
 */
export function llvmToC(text: string, only?: ReadonlySet<string>): RaisedLlvm {
  const mod = parseModule(text);
  const w = new CWriter(mod);
  const refused = new Map<string, string>();
  const defined: string[] = [];
  const protos = new Map<string, string>();
  const bodies: string[] = [];
  const fnTypes = new Map<string, { ret: LType; params: LType[]; varargs: boolean }>();
  for (const f of mod.functions)
    fnTypes.set(f.name, { ret: f.ret, params: f.params.map((p) => p.ty), varargs: f.varargs });
  for (const d of mod.decls) if (!fnTypes.has(d.name)) fnTypes.set(d.name, d);
  const globalNames = new Map(mod.globals.map((g) => [g.name, g]));
  const proto = (name: string): string => {
    const f = fnTypes.get(name);
    if (f === undefined) throw new LlvmError(`no function @${name}`);
    return `extern "C" ${w.c(f.ret)} ${cName(name)}(${f.params.map((p, i) => `${w.c(p)} p${i}`).join(", ")}${f.varargs ? `${f.params.length > 0 ? ", " : ""}...` : ""})`;
  };

  // Globals: declared first (any may name any other), then defined.
  const gdecls: string[] = [];
  const gdefs: string[] = [];
  const badGlobals = new Map<string, string>();
  for (const g of mod.globals) {
    try {
      const ct = w.c(g.ty, true);
      gdecls.push(`extern "C" ${g.constant ? "" : ""}${ct} ${cName(g.name)};`);
      if (g.init !== undefined)
        gdefs.push(
          `extern "C" ${ct} ${cName(g.name)} __attribute__((aligned(${g.align}))) = ${constInit(w, g.ty, g.init, globalNames, fnTypes)};`,
        );
    } catch (e) {
      badGlobals.set(g.name, String((e as Error).message));
    }
  }

  for (const f of mod.functions) {
    if (only !== undefined && !only.has(f.name)) continue;
    try {
      bodies.push(writeFunction(w, f, fnTypes, globalNames, badGlobals, protos));
      defined.push(cName(f.name));
    } catch (e) {
      if (!(e instanceof LlvmError)) throw e;
      refused.set(cName(f.name), e.message);
    }
  }
  // Prototypes of every function, defined or declared (a global's initializer may name one).
  const named = new Set<string>([
    ...mod.functions.map((f) => f.name),
    ...mod.decls.map((d) => d.name),
    ...protos.keys(),
  ]);
  const weak = new Set(mod.decls.filter((d) => d.weak).map((d) => d.name));
  const protoLines: string[] = [];
  for (const n of named) {
    if (/^llvm\./.test(n)) continue;
    try {
      // An extern_weak function's address is null when nothing defines it.
      protoLines.push(`${proto(n)}${weak.has(n) ? " __attribute__((weak))" : ""};`);
    } catch (e) {
      if (!(e instanceof LlvmError)) throw e;
    }
  }
  const preludeLines = [
    "#include <stdint.h>",
    // The system-call leaf's libc functions, declared as the converter declares a module's own.
    ...(w.needs.has("syscall")
      ? ['extern "C" uint64_t syscall(uint64_t, ...);', 'extern "C" uint64_t __errno_location();']
      : []),
    // The float64-bits leaf, as the C front end knows it (raise-c.ts).
    "template <class To, class From> static inline To bit_cast(From from) { return __builtin_bit_cast(To, from); }",
    ...w.typedefs,
    ...w.helpers.values(),
    ...protoLines,
    ...gdecls,
    ...gdefs,
  ];
  const prelude = preludeLines.join("\n");
  const source = `${prelude}\n${bodies.join("\n")}\n`;
  return { source, defined, refused, prelude, bodies };
}

/** A constant initializer of a global (memory types: pointers are `void*`). */
function constInit(
  w: CWriter,
  ty0: LType,
  v: LValue,
  globals: Map<string, LGlobal>,
  fnTypes: Map<string, unknown>,
): string {
  const ty = w.resolve(ty0);
  if (v.k === "zero" || v.k === "undef") return ty.k === "struct" || ty.k === "array" ? "{}" : "0";
  if (ty.k === "int") {
    if (v.k === "int") return intLit(v.v, ty.bits);
    if (v.k === "bool") return v.v ? "1" : "0";
    if (v.k === "cexpr" && v.op === "ptrtoint")
      return `(uint64_t)${constInit(w, PTR, v.args[0]?.v as LValue, globals, fnTypes)}`;
    throw new LlvmError(`a constant ${v.k} of an integer`);
  }
  if (ty.k === "float") {
    if (v.k === "float") return floatLit(v.v, ty.name);
    throw new LlvmError("a float constant");
  }
  if (ty.k === "ptr") {
    if (v.k === "null") return "(void*)0";
    if (v.k === "global") {
      if (!globals.has(v.name) && !fnTypes.has(v.name)) throw new LlvmError(`no global @${v.name}`);
      return `(void*)&${cName(v.name)}`;
    }
    if (v.k === "cexpr" && v.op === "getelementptr") {
      const [base, ...idx] = v.args;
      if (base === undefined) throw new LlvmError("a getelementptr with no base");
      const src = w.resolve(v.srcTy as LType);
      if (src.k === "int" && src.bits === 8 && idx.length === 1 && idx[0]?.v.k === "int")
        return `(void*)((char*)${constInit(w, PTR, base.v, globals, fnTypes)} + ${idx[0].v.v})`;
      throw new LlvmError("a constant getelementptr other than bytes");
    }
    if (v.k === "cexpr" && v.op === "inttoptr" && v.args[0]?.v.k === "int")
      return `(void*)${v.args[0].v.v}ull`;
    throw new LlvmError(`a constant ${v.k} of a pointer`);
  }
  if (ty.k === "array") {
    if (v.k === "cstr") return `{ { ${v.bytes.join(", ")} } }`;
    if (v.k === "agg")
      return `{ { ${v.elems.map((e) => constInit(w, ty.of, e.v, globals, fnTypes)).join(", ")} } }`;
  }
  if (ty.k === "struct" && v.k === "agg")
    return `{ ${v.elems.map((e, i) => constInit(w, ty.fields[i] as LType, e.v, globals, fnTypes)).join(", ")} }`;
  throw new LlvmError(`a constant ${v.k} of a ${ty.k}`);
}

/** One function as C. */
function writeFunction(
  w: CWriter,
  f: LFunction,
  fnTypes: Map<string, { ret: LType; params: LType[]; varargs: boolean }>,
  globals: Map<string, LGlobal>,
  badGlobals: Map<string, string>,
  protos: Map<string, string>,
): string {
  const decls = new Map<string, string>();
  const types = new Map<string, LType>();
  const lines: string[] = [];
  /** An overflow intrinsic's result, held as its two scalars (`[value, flag]`), read by extractvalue. */
  const split = new Map<string, [string, string]>();
  const v = (name: string): string => `v_${cName(name).replace(/^ll_/, "")}`;
  for (const p of f.params) types.set(p.name, p.ty);
  const declare = (name: string, ty: LType): void => {
    types.set(name, ty);
    if (!decls.has(name)) decls.set(name, `${w.c(ty)} ${v(name)}`);
  };
  // The phis of each block, to assign on each edge into it.
  const phis = new Map<
    string,
    { res: string; ty: LType; incoming: Map<string, { ty: LType; v: LValue }> }[]
  >();
  for (const b of f.blocks)
    for (const ins of b.insts) {
      if (ins.op !== "phi") continue;
      const ts = new Toks(ins.toks);
      ts.next();
      while (
        ts.peek()?.k === "word" &&
        /^(fast|nnan|ninf|nsz|arcp|contract|afn|reassoc)$/.test(ts.peek()?.v ?? "")
      )
        ts.next();
      const ty = parseType(ts);
      const incoming = new Map<string, { ty: LType; v: LValue }>();
      while (ts.eat("[")) {
        const val = parseValue(ts, ty);
        ts.expect(",");
        const from = ts.next().v;
        ts.expect("]");
        incoming.set(from, { ty, v: val });
        ts.eat(",");
      }
      const list = phis.get(b.label) ?? [];
      list.push({ res: ins.res as string, ty, incoming });
      phis.set(b.label, list);
      declare(ins.res as string, ty);
    }

  const val = (ty: LType, x: LValue): string => {
    const t = w.resolve(ty);
    switch (x.k) {
      case "local":
        if (split.has(x.name)) throw new LlvmError("an overflow pair used whole");
        return v(x.name);
      case "global": {
        if (badGlobals.has(x.name))
          throw new LlvmError(`a global it does not write: ${badGlobals.get(x.name)}`);
        if (!globals.has(x.name)) {
          if (!fnTypes.has(x.name)) throw new LlvmError(`no global @${x.name}`);
          protos.set(x.name, "");
        }
        return `((uint64_t)&${cName(x.name)})`;
      }
      case "int":
        if (t.k !== "int") throw new LlvmError("an integer constant of another type");
        return `((${w.c(t)})${intLit(x.v, t.bits)})`;
      case "bool":
        return x.v ? "((uint8_t)1)" : "((uint8_t)0)";
      case "float":
        if (t.k !== "float") throw new LlvmError("a float constant of another type");
        return floatLit(x.v, t.name);
      case "null":
        return "((uint64_t)0)";
      case "undef":
      case "zero":
        return t.k === "struct" || t.k === "array" || t.k === "vector"
          ? `${w.c(t)}{}`
          : `((${w.c(t)})0)`;
      case "splat": {
        if (t.k !== "vector") throw new LlvmError("a splat of a scalar");
        const e = val(t.of, x.v);
        return `${w.c(t)}{{${Array.from({ length: t.n }, () => e).join(", ")}}}`;
      }
      case "agg": {
        if (t.k === "struct")
          return `${w.c(t)}{${x.elems.map((e, i) => val(t.fields[i] as LType, e.v)).join(", ")}}`;
        if (t.k === "array" || t.k === "vector")
          return `${w.c(t)}{{${x.elems.map((e) => val(t.of, e.v)).join(", ")}}}`;
        throw new LlvmError("an aggregate constant of a scalar");
      }
      case "cstr":
        return `${w.c(t)}{{${x.bytes.join(", ")}}}`;
      case "cexpr": {
        if (x.op === "getelementptr") {
          const [base, ...idx] = x.args;
          return gep(
            x.srcTy as LType,
            val(PTR, (base as { v: LValue }).v),
            idx.map((i) => ({ ty: i.ty, c: val(i.ty, i.v) })),
          );
        }
        if (x.op === "ptrtoint" || x.op === "inttoptr" || x.op === "bitcast")
          return `((${w.c(x.to as LType)})${val(x.args[0]?.ty as LType, x.args[0]?.v as LValue)})`;
        throw new LlvmError(`a constant ${x.op}`);
      }
      default:
        throw new LlvmError(`a ${x.k} operand`);
    }
  };

  /** `getelementptr`: the base pointer, then each index into the type it steps through. */
  const gep = (src0: LType, base: string, idx: { ty: LType; c: string }[]): string => {
    if (idx.length === 0) return base;
    const src = w.resolve(src0);
    // One index: the base plus the index times the element's size (no access, even of a u128).
    if (idx.length === 1)
      return `((uint64_t)(${base}) + (uint64_t)((int64_t)(${idx[0]?.c}) * (int64_t)sizeof(${w.c(src)})))`;
    let expr = `((${src.k === "struct" || src.k === "array" ? w.c(src) : w.c(src)}*)${base})[(int64_t)(${idx[0]?.c})]`;
    let t: LType = src;
    for (const i of idx.slice(1)) {
      const r = w.resolve(t);
      if (r.k === "struct") {
        const n = Number(/\)([0-9]+)ull\)$/.exec(i.c)?.[1] ?? Number.NaN);
        if (Number.isNaN(n)) throw new LlvmError("a struct index that is not a constant");
        expr = `${expr}.f${n}`;
        t = r.fields[n] as LType;
      } else if (r.k === "array") {
        expr = `${expr}.e[(int64_t)(${i.c})]`;
        t = r.of;
      } else throw new LlvmError(`a getelementptr into a ${r.k}`);
    }
    return `((uint64_t)&${expr})`;
  };

  const assign = (res: string | undefined, ty: LType, expr: string): void => {
    if (res === undefined) {
      lines.push(`  ${expr};`);
      return;
    }
    declare(res, ty);
    lines.push(`  ${v(res)} = (${w.c(ty)})(${expr});`);
  };

  /** A vector's element k of an operand, `(x).e[k]`. */
  const vecOf = (t0: LType): { n: number; of: LType } | undefined => {
    const t = w.resolve(t0);
    return t.k === "vector" ? { n: t.n, of: t.of } : undefined;
  };
  /** A vector result computed element by element: `elem` is element k's expression of `k`. */
  const vecLoop = (res: string | undefined, ty: LType, elem: string): void => {
    const vt = vecOf(ty);
    if (vt === undefined || res === undefined)
      throw new LlvmError("a vector operation without a vector result");
    declare(res, ty);
    lines.push(`  for (int k = 0; k < ${vt.n}; k++) ${v(res)}.e[k] = (${w.c(vt.of)})(${elem});`);
  };

  /** A bitcast with a vector side: i1 vectors as bits; others as the same bytes. */
  const vectorBitcast = (res: string, from: LType, x: string, to: LType): void => {
    const fv = vecOf(from);
    const tv = vecOf(to);
    const fi =
      fv !== undefined &&
      w.resolve(fv.of).k === "int" &&
      (w.resolve(fv.of) as { bits: number }).bits === 1;
    const ti =
      tv !== undefined &&
      w.resolve(tv.of).k === "int" &&
      (w.resolve(tv.of) as { bits: number }).bits === 1;
    declare(res, to);
    const r = v(res);
    if (fi && tv === undefined) {
      lines.push(
        `  ${r} = 0;`,
        `  for (int k = 0; k < ${fv?.n}; k++) ${r} |= (${w.c(to)})((${x}).e[k] & 1) << k;`,
      );
      return;
    }
    if (ti && fv === undefined) {
      lines.push(`  for (int k = 0; k < ${tv?.n}; k++) ${r}.e[k] = (uint8_t)((${x}) >> k) & 1;`);
      return;
    }
    if (fi || ti) throw new LlvmError("a bitcast of an i1 vector to a vector");
    const tmp = `${r}_src`;
    decls.set(`${res}#src`, `${w.c(from)} ${tmp}`);
    lines.push(`  ${tmp} = ${x};`, `  __builtin_memcpy(&${r}, &${tmp}, sizeof ${r});`);
  };

  /** The phis of `to`, assigned on the edge from `from`, then the jump. */
  const edge = (from: string, to: string): string => {
    const ps = phis.get(to) ?? [];
    const tmp = ps.map((p) => {
      const inc = p.incoming.get(from);
      if (inc === undefined) throw new LlvmError(`a phi with no value from %${from}`);
      return `${v(p.res)}_in = ${val(inc.ty, inc.v)};`;
    });
    for (const p of ps) decls.set(`${p.res}_in`, `${w.c(p.ty)} ${v(p.res)}_in`);
    return `{ ${tmp.join(" ")} goto L_${cName(to)}; }`;
  };

  const signed = (bits: number): string =>
    bits > 64
      ? "__int128"
      : bits <= 8
        ? "int8_t"
        : bits <= 16
          ? "int16_t"
          : bits <= 32
            ? "int32_t"
            : "int64_t";
  const sval = (ty: LType, x: string): string => {
    const t = w.resolve(ty);
    if (t.k !== "int") throw new LlvmError("a signed operation on a non-integer");
    if (t.bits === 1) return `((int8_t)-(int8_t)(${x}))`;
    const box = t.bits <= 8 ? 8 : t.bits <= 16 ? 16 : t.bits <= 32 ? 32 : t.bits <= 64 ? 64 : 128;
    // An odd width: its sign bit moved to the container's, and back.
    if (box !== t.bits)
      return `((${signed(t.bits)})((${signed(t.bits)})((${w.c(t)})(${x}) << ${box - t.bits}) >> ${box - t.bits}))`;
    return `((${signed(t.bits)})(${x}))`;
  };
  /** Arithmetic on narrow integers in a type that does not overflow (C promotes them to int). */
  const wide = (ty: LType, x: string): string => {
    const t = w.resolve(ty);
    return t.k === "int" && t.bits < 64 ? `((uint64_t)(${x}))` : x;
  };

  for (const b of f.blocks) {
    lines.push(`L_${cName(b.label)}:;`);
    for (const p of phis.get(b.label) ?? []) lines.push(`  ${v(p.res)} = ${v(p.res)}_in;`);
    for (const ins of b.insts) {
      const ts = new Toks(ins.toks);
      const op = ins.op;
      ts.next();
      if (ins.toks[0]?.v !== op) ts.next();
      switch (op) {
        case "phi":
          break;
        case "alloca": {
          const ty = parseType(ts);
          let align = 1;
          while (ts.eat(",")) {
            if (ts.eat("align")) align = Number(ts.next().v);
            else throw new LlvmError("an alloca of a dynamic count");
          }
          const slot = `a_${cName(ins.res as string).replace(/^ll_/, "")}`;
          decls.set(`${ins.res}#slot`, `${w.c(ty)} ${slot} __attribute__((aligned(${align})))`);
          assign(ins.res, PTR, `(uint64_t)&${slot}`);
          break;
        }
        case "load": {
          ts.eat("atomic");
          ts.eat("volatile");
          const ty = parseType(ts);
          ts.expect(",");
          const pty = parseType(ts);
          const p = val(pty, parseValue(ts, pty));
          if (isBoolVector(w, ty)) throw new LlvmError("a load of an i1 vector (bits in memory)");
          // A u128 as its two halves, low first (the C front end loads 64 bits at most).
          if (isWide(w, ty)) {
            // An i65..i127: its bytes only (a u128 in memory is not raised; the rest is another's).
            const bytes = Math.ceil(((w.resolve(ty) as { bits: number }).bits - 64) / 8);
            const h = w.helper(
              `yk_load_hi${bytes}`,
              `uint64_t $NAME(uint64_t p) { uint64_t x = 0; __builtin_memcpy(&x, (const void*)p, ${bytes}); return x; }`,
            );
            assign(ins.res, ty, `((unsigned __int128)${h}((${p}) + 8) << 64) | *(uint64_t*)(${p})`);
          } else if (isI128(w, ty))
            assign(
              ins.res,
              ty,
              `((unsigned __int128)*(uint64_t*)((${p}) + 8) << 64) | *(uint64_t*)(${p})`,
            );
          else assign(ins.res, ty, `*(${w.c(ty)}*)(${p})`);
          break;
        }
        case "store": {
          ts.eat("atomic");
          ts.eat("volatile");
          const ty = parseType(ts);
          const x = val(ty, parseValue(ts, ty));
          ts.expect(",");
          const pty = parseType(ts);
          const p = val(pty, parseValue(ts, pty));
          if (isBoolVector(w, ty)) throw new LlvmError("a store of an i1 vector (bits in memory)");
          if (isWide(w, ty)) {
            const bytes = Math.ceil(((w.resolve(ty) as { bits: number }).bits - 64) / 8);
            const h = w.helper(
              `yk_store_hi${bytes}`,
              `void $NAME(uint64_t p, uint64_t x) { __builtin_memcpy((void*)p, &x, ${bytes}); }`,
            );
            lines.push(
              `  *(uint64_t*)(${p}) = (uint64_t)(${x});`,
              `  ${h}((${p}) + 8, (uint64_t)((${x}) >> 64));`,
            );
          } else if (isI128(w, ty))
            lines.push(
              `  *(uint64_t*)(${p}) = (uint64_t)(${x});`,
              `  *(uint64_t*)((${p}) + 8) = (uint64_t)((${x}) >> 64);`,
            );
          else lines.push(`  *(${w.c(ty)}*)(${p}) = ${x};`);
          break;
        }
        case "getelementptr": {
          while (ts.peek()?.k === "word" && /^(inbounds|nuw|nusw)$/.test(ts.peek()?.v ?? ""))
            ts.next();
          const src = parseType(ts);
          ts.expect(",");
          const bty = parseType(ts);
          if (w.resolve(bty).k === "vector") throw new LlvmError("a getelementptr of vectors");
          const base = val(bty, parseValue(ts, bty));
          const idx: { ty: LType; c: string }[] = [];
          while (ts.eat(",")) {
            const ity = parseType(ts);
            idx.push({ ty: ity, c: val(ity, parseValue(ts, ity)) });
          }
          assign(ins.res, PTR, gep(src, base, idx));
          break;
        }
        case "add":
        case "sub":
        case "mul":
        case "and":
        case "or":
        case "xor":
        case "shl":
        case "lshr":
        case "ashr":
        case "udiv":
        case "sdiv":
        case "urem":
        case "srem": {
          while (ts.peek()?.k === "word" && /^(nuw|nsw|exact|disjoint)$/.test(ts.peek()?.v ?? ""))
            ts.next();
          const ty0 = parseType(ts);
          const av = parseValue(ts, ty0);
          ts.expect(",");
          const bv = parseValue(ts, ty0);
          const vt = vecOf(ty0);
          const ty = vt?.of ?? ty0;
          const a = vt !== undefined ? `(${val(ty0, av)}).e[k]` : val(ty0, av);
          const bb = vt !== undefined ? `(${val(ty0, bv)}).e[k]` : val(ty0, bv);
          const C: Record<string, string> = {
            add: "+",
            sub: "-",
            mul: "*",
            and: "&",
            or: "|",
            xor: "^",
            shl: "<<",
            lshr: ">>",
            udiv: "/",
            urem: "%",
          };
          const t = w.resolve(ty);
          if (t.k !== "int") throw new LlvmError(`${op} of a ${t.k}`);
          let e: string;
          if (op === "ashr") e = `${sval(ty, a)} >> (${bb})`;
          else if (op === "sdiv") e = `${sval(ty, a)} / ${sval(ty, bb)}`;
          else if (op === "srem") e = `${sval(ty, a)} % ${sval(ty, bb)}`;
          else
            e = `${wide(ty, a)} ${C[op]} ${op === "shl" || op === "lshr" ? `(${bb})` : wide(ty, bb)}`;
          if (vt !== undefined) vecLoop(ins.res, ty0, mask(t.bits, e));
          else assign(ins.res, ty, mask(t.bits, e));
          break;
        }
        case "fadd":
        case "fsub":
        case "fmul":
        case "fdiv":
        case "frem": {
          while (
            ts.peek()?.k === "word" &&
            /^(fast|nnan|ninf|nsz|arcp|contract|afn|reassoc)$/.test(ts.peek()?.v ?? "")
          )
            ts.next();
          const ty = parseType(ts);
          const a = val(ty, parseValue(ts, ty));
          ts.expect(",");
          const bb = val(ty, parseValue(ts, ty));
          const t = w.resolve(ty);
          if (op === "frem")
            assign(
              ins.res,
              ty,
              `${t.k === "float" && t.name === "float" ? "__builtin_fmodf" : "__builtin_fmod"}(${a}, ${bb})`,
            );
          else
            assign(ins.res, ty, `${a} ${{ fadd: "+", fsub: "-", fmul: "*", fdiv: "/" }[op]} ${bb}`);
          break;
        }
        case "fneg": {
          while (
            ts.peek()?.k === "word" &&
            /^(fast|nnan|ninf|nsz|arcp|contract|afn|reassoc)$/.test(ts.peek()?.v ?? "")
          )
            ts.next();
          const ty = parseType(ts);
          assign(ins.res, ty, `-(${val(ty, parseValue(ts, ty))})`);
          break;
        }
        case "icmp": {
          ts.eat("samesign");
          const pred = ts.next().v;
          const ty0 = parseType(ts);
          const av = parseValue(ts, ty0);
          ts.expect(",");
          const bv = parseValue(ts, ty0);
          const vt = vecOf(ty0);
          const ty = vt?.of ?? ty0;
          const a = vt !== undefined ? `(${val(ty0, av)}).e[k]` : val(ty0, av);
          const bb = vt !== undefined ? `(${val(ty0, bv)}).e[k]` : val(ty0, bv);
          const S: Record<string, string> = { sgt: ">", sge: ">=", slt: "<", sle: "<=" };
          const U: Record<string, string> = {
            eq: "==",
            ne: "!=",
            ugt: ">",
            uge: ">=",
            ult: "<",
            ule: "<=",
          };
          const e =
            S[pred] !== undefined
              ? `${sval(ty, a)} ${S[pred]} ${sval(ty, bb)}`
              : `${a} ${U[pred]} ${bb}`;
          if (S[pred] === undefined && U[pred] === undefined) throw new LlvmError(`icmp ${pred}`);
          if (vt !== undefined) vecLoop(ins.res, { k: "vector", n: vt.n, of: I1 }, e);
          else assign(ins.res, I1, e);
          break;
        }
        case "fcmp": {
          while (
            ts.peek()?.k === "word" &&
            /^(fast|nnan|ninf|nsz|arcp|contract|afn|reassoc)$/.test(ts.peek()?.v ?? "")
          )
            ts.next();
          const pred = ts.next().v;
          const ty = parseType(ts);
          const a = val(ty, parseValue(ts, ty));
          ts.expect(",");
          const bb = val(ty, parseValue(ts, ty));
          const F: Record<string, string> = {
            false: "0",
            true: "1",
            oeq: `${a} == ${bb}`,
            ogt: `${a} > ${bb}`,
            oge: `${a} >= ${bb}`,
            olt: `${a} < ${bb}`,
            ole: `${a} <= ${bb}`,
            one: `(${a} < ${bb}) || (${a} > ${bb})`,
            ord: `(${a} == ${a}) && (${bb} == ${bb})`,
            uno: `(${a} != ${a}) || (${bb} != ${bb})`,
            ueq: `!((${a} < ${bb}) || (${a} > ${bb}))`,
            ugt: `!(${a} <= ${bb})`,
            uge: `!(${a} < ${bb})`,
            ult: `!(${a} >= ${bb})`,
            ule: `!(${a} > ${bb})`,
            une: `${a} != ${bb}`,
          };
          if (F[pred] === undefined) throw new LlvmError(`fcmp ${pred}`);
          assign(ins.res, I1, F[pred] as string);
          break;
        }
        case "trunc":
        case "zext":
        case "sext":
        case "ptrtoint":
        case "inttoptr":
        case "bitcast":
        case "fptosi":
        case "fptoui":
        case "sitofp":
        case "uitofp":
        case "fpext":
        case "fptrunc": {
          while (ts.peek()?.k === "word" && /^(nuw|nsw|nneg)$/.test(ts.peek()?.v ?? "")) ts.next();
          const from0 = parseType(ts);
          const xv0 = val(from0, parseValue(ts, from0));
          ts.expect("to");
          const to0 = parseType(ts);
          const fv = vecOf(from0);
          const tv = vecOf(to0);
          if (op === "bitcast" && (fv !== undefined || tv !== undefined)) {
            vectorBitcast(ins.res as string, from0, xv0, to0);
            break;
          }
          if ((fv === undefined) !== (tv === undefined))
            throw new LlvmError(`a ${op} between a vector and a scalar`);
          const from = fv?.of ?? from0;
          const to = tv?.of ?? to0;
          const x = fv !== undefined ? `(${xv0}).e[k]` : xv0;
          const ft = w.resolve(from);
          const tt = w.resolve(to);
          let e: string;
          if (op === "trunc")
            e = tt.k === "int" ? mask(tt.bits, `(${w.c(tt)})(${x})`) : `(${w.c(tt)})(${x})`;
          else if (op === "sext") {
            if (tt.k !== "int") throw new LlvmError("sext to a non-integer");
            e = mask(tt.bits, `(${w.c(tt)})(${signed(tt.bits)})${sval(from, x)}`);
          } else if (op === "bitcast" && ft.k !== tt.k) e = `bit_cast<${w.c(tt)}>(${x})`;
          else if (op === "sitofp") e = `(${w.c(tt)})${sval(from, x)}`;
          else if (op === "fptosi") {
            if (tt.k !== "int") throw new LlvmError("fptosi to a non-integer");
            e = `(${w.c(tt)})(${signed(tt.bits)})(${x})`;
          } else e = `(${w.c(tt)})(${x})`;
          if (tv !== undefined) vecLoop(ins.res, to0, e);
          else assign(ins.res, to, e);
          break;
        }
        case "select": {
          const cty = parseType(ts);
          const c = val(cty, parseValue(ts, cty));
          ts.expect(",");
          const ty = parseType(ts);
          const a = val(ty, parseValue(ts, ty));
          ts.expect(",");
          parseType(ts);
          const bb = val(ty, parseValue(ts, ty));
          if (vecOf(cty) !== undefined)
            vecLoop(ins.res, ty, `(${c}).e[k] ? (${a}).e[k] : (${bb}).e[k]`);
          else assign(ins.res, ty, `(${c}) ? ${a} : ${bb}`);
          break;
        }
        case "freeze": {
          const ty = parseType(ts);
          assign(ins.res, ty, val(ty, parseValue(ts, ty)));
          break;
        }
        case "extractvalue": {
          const ty = parseType(ts);
          const xv = parseValue(ts, ty);
          const pair = xv.k === "local" ? split.get(xv.name) : undefined;
          if (pair !== undefined) {
            ts.expect(",");
            const n = Number(ts.next().v);
            const r = w.resolve(ty);
            if (r.k !== "struct" || ts.is(",")) throw new LlvmError("an overflow pair read deeper");
            assign(ins.res, r.fields[n] as LType, pair[n] as string);
            break;
          }
          const x = val(ty, xv);
          let e = x;
          let t: LType = ty;
          while (ts.eat(",")) {
            const n = Number(ts.next().v);
            const r = w.resolve(t);
            if (r.k === "struct") {
              e = `${e}.f${n}`;
              t = r.fields[n] as LType;
            } else if (r.k === "array") {
              e = `${e}.e[${n}]`;
              t = r.of;
            } else throw new LlvmError("extractvalue of a scalar");
          }
          assign(ins.res, t, e);
          break;
        }
        case "insertvalue": {
          const ty = parseType(ts);
          const x = val(ty, parseValue(ts, ty));
          ts.expect(",");
          const ety = parseType(ts);
          const y = val(ety, parseValue(ts, ety));
          let path = "";
          let t: LType = ty;
          while (ts.eat(",")) {
            const n = Number(ts.next().v);
            const r = w.resolve(t);
            if (r.k === "struct") {
              path += `.f${n}`;
              t = r.fields[n] as LType;
            } else if (r.k === "array") {
              path += `.e[${n}]`;
              t = r.of;
            } else throw new LlvmError("insertvalue into a scalar");
          }
          declare(ins.res as string, ty);
          lines.push(`  ${v(ins.res as string)} = ${x};`);
          lines.push(`  ${v(ins.res as string)}${path} = ${y};`);
          break;
        }
        case "call": {
          ts.eat("tail");
          while (
            ts.peek()?.k === "word" &&
            /^(fast|nnan|ninf|nsz|arcp|contract|afn|reassoc|fastcc|ccc|coldcc)$/.test(
              ts.peek()?.v ?? "",
            )
          )
            ts.next();
          skipAttrs(ts);
          let ret = parseType(ts);
          let fnty: LType | undefined;
          if (ret.k === "fn") {
            fnty = ret;
            ret = ret.ret;
          }
          const callee = ts.peek();
          if (callee?.k === "word" && callee.v === "asm") {
            // `asm sideeffect "", "~{memory}"()`: a compiler barrier, nothing to compute.
            ts.next();
            while (ts.peek()?.k === "word") ts.next();
            const text = ts.next();
            if (text.k === "str" && text.v === "") break;
            ts.expect(",");
            const cons = ts.next();
            const consText = cons.k === "str" ? cons.v : "";
            const asmArgs = (): string[] => {
              const ops: string[] = [];
              ts.expect("(");
              while (!ts.eat(")")) {
                const aty = parseType(ts);
                skipAttrs(ts);
                ops.push(val(aty, parseValue(ts, aty)));
                ts.eat(",");
              }
              return ops;
            };
            const asmText = text.k === "str" ? text.v.replace(/\\0A/g, "\n") : "";
            // black_box: an empty template over a value, its input (no output) or the same value.
            if (/^\/\*\s*\$\{0:q\}\s*\*\/$/.test(asmText)) {
              const ops = asmArgs();
              if (consText.startsWith("=")) assign(ins.res, ret, ops[0] as string);
              break;
            }
            // The system-call leaf: rustix's raw `syscall`, {rax, rcx, r11} of nr and up to 5 args.
            if (asmText === "syscall" && /^=\{ax\},=\{cx\},=\{r11\},\{ax\}/.test(consText)) {
              const ops = asmArgs();
              const rt = w.c(ret);
              const h = w.helper(
                `yk_syscall${ops.length - 1}`,
                `${rt} $NAME(${ops.map((_, i) => `uint64_t a${i}`).join(", ")}) { int64_t r = (int64_t)syscall(${ops.map((_, i) => `a${i}`).join(", ")}); if (r == -1) r = -(int64_t)*(int*)__errno_location(); ${rt} x = {}; x.f0 = (uint64_t)r; return x; }`,
              );
              w.needs.add("syscall");
              assign(ins.res, ret, `${h}(${ops.join(", ")})`);
              break;
            }
            // cpuid: a CPU with x86-64's baseline only (no leaf reports an extension), so feature
            // detection takes the portable paths, and the result does not depend on the CPU.
            if (/^mov \$\{0:q\}, rbx\ncpuid\nxchg \$\{0:q\}, rbx$/.test(asmText)) {
              asmArgs();
              assign(ins.res, ret, `${w.c(ret)}{}`);
              break;
            }
            // x86's 128-by-64 `div` (compiler_builtins' u128 division): {rdx, rax} = {remainder,
            // quotient} of hi:lo / divisor. The only inline assembly written: its meaning is fixed.
            if (text.k === "str" && text.v === "div ${2:q}") {
              if (!consText.startsWith("=&{dx},=&{ax},r,0,1"))
                throw new LlvmError("inline assembly");
              const ops = asmArgs();
              const h = w.helper(
                "yk_div128by64",
                `${w.c(ret)} $NAME(uint64_t d, uint64_t hi, uint64_t lo) { unsigned __int128 n = ((unsigned __int128)hi << 64) | lo; ${w.c(ret)} x; x.f0 = (uint64_t)(n % d); x.f1 = (uint64_t)(n / d); return x; }`,
              );
              assign(ins.res, ret, `${h}(${ops[0]}, ${ops[1]}, ${ops[2]})`);
              break;
            }
            throw new LlvmError("inline assembly");
          }
          const target = parseValue(ts, PTR);
          ts.expect("(");
          const args: { ty: LType; c: string; v: LValue }[] = [];
          while (!ts.eat(")")) {
            const aty = parseType(ts);
            skipAttrs(ts);
            const av = parseValue(ts, aty);
            if (aty.k === "metadata") {
              args.push({ ty: aty, c: "", v: av });
            } else args.push({ ty: aty, c: val(aty, av), v: av });
            ts.eat(",");
          }
          if (
            target.k === "global" &&
            /^llvm\.[su](add|sub|mul)\.with\.overflow\./.test(target.name)
          ) {
            // Two scalars, not a struct (a struct of a u128 is memory to the C front end).
            const [vh, oh] = overflowHelpers(w, target.name, args[0]?.ty as LType);
            const res = ins.res as string;
            const r = w.resolve(ret);
            if (r.k !== "struct") throw new LlvmError("an overflow intrinsic without a pair");
            declare(`${res}.v`, r.fields[0] as LType);
            declare(`${res}.o`, I1);
            lines.push(
              `  ${v(`${res}.v`)} = ${vh}(${args[0]?.c}, ${args[1]?.c});`,
              `  ${v(`${res}.o`)} = ${oh}(${args[0]?.c}, ${args[1]?.c});`,
            );
            split.set(res, [v(`${res}.v`), v(`${res}.o`)]);
            break;
          }
          if (target.k === "global" && target.name.startsWith("llvm.")) {
            const e = intrinsic(w, target.name, ret, args, (t, x) => val(t, x));
            if (e === null) break;
            if (w.resolve(ret).k === "void") lines.push(`  ${e};`);
            else assign(ins.res, ret, e);
            break;
          }
          let fn: string;
          if (target.k === "global") {
            if (globals.has(target.name)) throw new LlvmError("a call of a global variable");
            if (!fnTypes.has(target.name))
              throw new LlvmError(`a call of an unknown @${target.name}`);
            protos.set(target.name, "");
            fn = cName(target.name);
          } else {
            const params = args.map((a) => a.ty);
            if (fnty?.k === "fn" && fnty.varargs) throw new LlvmError("an indirect variadic call");
            fn = `((${FN_SIGS(w, ret, params)})(${val(PTR, target)}))`;
          }
          const call = `${fn}(${args.map((a) => a.c).join(", ")})`;
          if (w.resolve(ret).k === "void" || ins.res === undefined) lines.push(`  ${call};`);
          else assign(ins.res, ret, call);
          break;
        }
        case "ret": {
          if (ts.eat("void")) {
            lines.push("  return;");
            break;
          }
          const ty = parseType(ts);
          lines.push(`  return ${val(ty, parseValue(ts, ty))};`);
          break;
        }
        case "br": {
          if (ts.eat("label")) {
            lines.push(`  ${edge(b.label, ts.next().v)}`);
            break;
          }
          const cty = parseType(ts);
          const c = val(cty, parseValue(ts, cty));
          ts.expect(",");
          ts.expect("label");
          const t1 = ts.next().v;
          ts.expect(",");
          ts.expect("label");
          const t2 = ts.next().v;
          lines.push(`  if (${c}) ${edge(b.label, t1)} else ${edge(b.label, t2)}`);
          break;
        }
        case "switch": {
          const ty = parseType(ts);
          const x = val(ty, parseValue(ts, ty));
          ts.expect(",");
          ts.expect("label");
          const def = ts.next().v;
          ts.expect("[");
          const cases: string[] = [];
          while (!ts.eat("]")) {
            const cty = parseType(ts);
            const cv = parseValue(ts, cty);
            ts.expect(",");
            ts.expect("label");
            const to = ts.next().v;
            if (cv.k !== "int") throw new LlvmError("a switch case that is not an integer");
            const t = w.resolve(cty);
            cases.push(
              `    case ${intLit(cv.v, t.k === "int" ? t.bits : 64)}: ${edge(b.label, to)}`,
            );
          }
          lines.push(`  switch (${x}) {`, ...cases, `    default: ${edge(b.label, def)}`, "  }");
          break;
        }
        case "unreachable":
          lines.push("  __builtin_unreachable();");
          break;
        case "fence":
          break;
        case "cmpxchg": {
          ts.eat("weak");
          ts.eat("volatile");
          const pty = parseType(ts);
          const p = val(pty, parseValue(ts, pty));
          ts.expect(",");
          const ty = parseType(ts);
          const cmp = val(ty, parseValue(ts, ty));
          ts.expect(",");
          parseType(ts);
          const nv = val(ty, parseValue(ts, ty));
          const pair: LType = { k: "struct", fields: [ty, I1], packed: false };
          declare(ins.res as string, pair);
          const r = v(ins.res as string);
          // One thread: the exchange as plain loads and stores.
          lines.push(
            `  ${r}.f0 = *(${w.c(ty)}*)(${p});`,
            `  ${r}.f1 = ${r}.f0 == ${cmp};`,
            `  if (${r}.f1) *(${w.c(ty)}*)(${p}) = ${nv};`,
          );
          break;
        }
        case "atomicrmw": {
          ts.eat("volatile");
          const rop = ts.next().v;
          const pty = parseType(ts);
          const p = val(pty, parseValue(ts, pty));
          ts.expect(",");
          const ty = parseType(ts);
          const x = val(ty, parseValue(ts, ty));
          const t = w.resolve(ty);
          declare(ins.res as string, ty);
          const r = v(ins.res as string);
          const ct = w.c(ty);
          const old = `*(${ct}*)(${p})`;
          const R: Record<string, string> = {
            xchg: x,
            add: `${r} + ${x}`,
            sub: `${r} - ${x}`,
            and: `${r} & ${x}`,
            nand: `~(${r} & ${x})`,
            or: `${r} | ${x}`,
            xor: `${r} ^ ${x}`,
            umax: `${r} > ${x} ? ${r} : ${x}`,
            umin: `${r} < ${x} ? ${r} : ${x}`,
            max: t.k === "int" ? `${sval(ty, r)} > ${sval(ty, x)} ? ${r} : ${x}` : "",
            min: t.k === "int" ? `${sval(ty, r)} < ${sval(ty, x)} ? ${r} : ${x}` : "",
          };
          if (R[rop] === undefined || R[rop] === "") throw new LlvmError(`atomicrmw ${rop}`);
          lines.push(`  ${r} = ${old};`, `  ${old} = (${ct})(${R[rop]});`);
          break;
        }
        case "extractelement": {
          const ty = parseType(ts);
          const x = val(ty, parseValue(ts, ty));
          ts.expect(",");
          const ity = parseType(ts);
          const i = val(ity, parseValue(ts, ity));
          const vt = vecOf(ty);
          if (vt === undefined) throw new LlvmError("extractelement of a scalar");
          assign(ins.res, vt.of, `(${x}).e[${i}]`);
          break;
        }
        case "insertelement": {
          const ty = parseType(ts);
          const x = val(ty, parseValue(ts, ty));
          ts.expect(",");
          const ety = parseType(ts);
          const y = val(ety, parseValue(ts, ety));
          ts.expect(",");
          const ity = parseType(ts);
          const i = val(ity, parseValue(ts, ity));
          declare(ins.res as string, ty);
          lines.push(
            `  ${v(ins.res as string)} = ${x};`,
            `  ${v(ins.res as string)}.e[${i}] = ${y};`,
          );
          break;
        }
        case "shufflevector": {
          const ty = parseType(ts);
          const x = val(ty, parseValue(ts, ty));
          ts.expect(",");
          parseType(ts);
          const y = val(ty, parseValue(ts, ty));
          ts.expect(",");
          const mty = parseType(ts);
          const m = parseValue(ts, mty);
          const vt = vecOf(ty);
          const mt = vecOf(mty);
          if (vt === undefined || mt === undefined)
            throw new LlvmError("a shufflevector of scalars");
          const idx: (number | undefined)[] =
            m.k === "agg"
              ? m.elems.map((e) => (e.v.k === "int" ? Number(e.v.v) : undefined))
              : m.k === "zero"
                ? Array.from({ length: mt.n }, () => 0)
                : Array.from({ length: mt.n }, () => undefined);
          const rty: LType = { k: "vector", n: mt.n, of: vt.of };
          declare(ins.res as string, rty);
          const r = v(ins.res as string);
          lines.push(`  ${r} = ${w.c(rty)}{};`);
          idx.forEach((j, k) => {
            if (j === undefined) return;
            lines.push(
              `  ${r}.e[${k}] = ${j < vt.n ? `(${x}).e[${j}]` : `(${y}).e[${j - vt.n}]`};`,
            );
          });
          break;
        }
        default:
          throw new LlvmError(`the instruction ${op}`);
      }
    }
  }
  const sig = `extern "C" ${w.c(f.ret)} ${cName(f.name)}(${f.params.map((p) => `${w.c(p.ty)} ${v(p.name)}`).join(", ")})`;
  if (f.varargs) throw new LlvmError("a variadic function");
  return [
    `${sig} {`,
    ...[...decls.entries()]
      .filter(([k]) => !f.params.some((p) => p.name === k))
      .map(([, d]) => `  ${d};`),
    `  goto L_${cName(f.blocks[0]?.label ?? "0")};`,
    ...lines,
    "}",
    "",
  ].join("\n");
}

/** The helpers of `llvm.[su](add|sub|mul).with.overflow.iN`: its value, and whether it overflowed. */
function overflowHelpers(w: CWriter, name: string, ty: LType): [string, string] {
  const base = name.replace(/\.i[0-9]+$/, "");
  const op = base.slice(6, 9);
  const s = base[5] === "s";
  const r = w.resolve(ty);
  if (r.k !== "int") throw new LlvmError("an overflow intrinsic of a non-integer");
  const n = r.bits;
  const ct = w.c(ty);
  const T = s
    ? n === 128
      ? "__int128"
      : n <= 8
        ? "int8_t"
        : n <= 16
          ? "int16_t"
          : n <= 32
            ? "int32_t"
            : "int64_t"
    : ct;
  const key = `yk_${base.slice(5, 9)}_ov_i${n}`;
  if (n === 128) {
    // No builtin: its result goes through memory, a u128 store to the C front end.
    const U = "unsigned __int128";
    const flag: Record<string, string> = {
      uadd: "(a + b) < a",
      usub: "a < b",
      umul: "a != 0 && (a * b) / a != b",
      sadd: "(__int128)((a ^ (a + b)) & (b ^ (a + b))) < 0",
      ssub: "(__int128)((a ^ b) & (a ^ (a - b))) < 0",
    };
    const f = flag[base.slice(5, 9)];
    if (f === undefined) throw new LlvmError(`${name}, a signed 128-bit multiply`);
    const ops: Record<string, string> = { add: "+", sub: "-", mul: "*" };
    return [
      w.helper(`${key}_v`, `${U} $NAME(${U} a, ${U} b) { return a ${ops[op]} b; }`),
      w.helper(`${key}_o`, `uint8_t $NAME(${U} a, ${U} b) { return (uint8_t)(${f}); }`),
    ];
  }
  return [
    w.helper(
      `${key}_v`,
      `${ct} $NAME(${ct} a, ${ct} b) { ${T} r; __builtin_${op}_overflow((${T})a, (${T})b, &r); return (${ct})r; }`,
    ),
    w.helper(
      `${key}_o`,
      `uint8_t $NAME(${ct} a, ${ct} b) { ${T} r; return (uint8_t)__builtin_${op}_overflow((${T})a, (${T})b, &r); }`,
    ),
  ];
}

function isBoolVector(w: CWriter, t: LType): boolean {
  const r = w.resolve(t);
  if (r.k !== "vector") return false;
  const e = w.resolve(r.of);
  return e.k === "int" && e.bits === 1;
}

/** Intrinsics written element by element on vectors. */
const VECTOR_ELEMENTWISE = new Set([
  "llvm.uadd.sat",
  "llvm.usub.sat",
  "llvm.umax",
  "llvm.umin",
  "llvm.smax",
  "llvm.smin",
]);

/** x86 SIMD intrinsics as C over their vectors' elements (`a0`, `a1`, `a2` in, `r` out). */
const X86_SIMD: Record<string, string> = {
  "llvm.x86.ssse3.pshuf.b.128":
    "for (int i = 0; i < 16; i++) r.e[i] = (a1.e[i] & 0x80) ? 0 : a0.e[a1.e[i] & 15];",
  "llvm.x86.avx2.pshuf.b":
    "for (int i = 0; i < 32; i++) r.e[i] = (a1.e[i] & 0x80) ? 0 : a0.e[(i & 16) + (a1.e[i] & 15)];",
  "llvm.x86.sse2.psad.bw":
    "for (int j = 0; j < 2; j++) { uint64_t s = 0; for (int k = 0; k < 8; k++) { int d = (int)a0.e[8 * j + k] - (int)a1.e[8 * j + k]; s += d < 0 ? -d : d; } r.e[j] = s; }",
  "llvm.x86.avx2.psad.bw":
    "for (int j = 0; j < 4; j++) { uint64_t s = 0; for (int k = 0; k < 8; k++) { int d = (int)a0.e[8 * j + k] - (int)a1.e[8 * j + k]; s += d < 0 ? -d : d; } r.e[j] = s; }",
  "llvm.x86.avx2.pmadd.wd":
    "for (int j = 0; j < 8; j++) r.e[j] = (uint32_t)((int32_t)(int16_t)a0.e[2 * j] * (int16_t)a1.e[2 * j] + (int32_t)(int16_t)a0.e[2 * j + 1] * (int16_t)a1.e[2 * j + 1]);",
  "llvm.x86.avx2.pmadd.ub.sw":
    "for (int j = 0; j < 16; j++) { int32_t s = (int32_t)a0.e[2 * j] * (int8_t)a1.e[2 * j] + (int32_t)a0.e[2 * j + 1] * (int8_t)a1.e[2 * j + 1]; r.e[j] = (uint16_t)(int16_t)(s > 32767 ? 32767 : s < -32768 ? -32768 : s); }",
  "llvm.x86.avx2.permd": "for (int i = 0; i < 8; i++) r.e[i] = a0.e[a1.e[i] & 7];",
  "llvm.x86.pclmulqdq":
    "uint64_t x = a0.e[a2 & 1], y = a1.e[(a2 >> 4) & 1], lo = 0, hi = 0; for (int i = 0; i < 64; i++) if ((y >> i) & 1) { lo ^= x << i; if (i) hi ^= x >> (64 - i); } r.e[0] = lo; r.e[1] = hi;",
  // SHA-1 (Intel SDM): element 3 is bits 127:96 (A, or W0), element 0 bits 31:0.
  "llvm.x86.sha1rnds4":
    "uint32_t A = a0.e[3], B = a0.e[2], C = a0.e[1], D = a0.e[0], E = 0; const uint32_t W[4] = {a1.e[3], a1.e[2], a1.e[1], a1.e[0]}; const uint32_t K[4] = {0x5A827999u, 0x6ED9EBA1u, 0x8F1BBCDCu, 0xCA62C1D6u}; int fn = a2 & 3; for (int i = 0; i < 4; i++) { uint32_t f = fn == 0 ? ((B & C) | (~B & D)) : fn == 2 ? ((B & C) ^ (B & D) ^ (C & D)) : (B ^ C ^ D); uint32_t t = f + ((A << 5) | (A >> 27)) + W[i] + E + K[fn]; E = D; D = C; C = (B << 30) | (B >> 2); B = A; A = t; } r.e[3] = A; r.e[2] = B; r.e[1] = C; r.e[0] = D;",
  "llvm.x86.sha1msg1":
    "r.e[3] = a0.e[1] ^ a0.e[3]; r.e[2] = a0.e[0] ^ a0.e[2]; r.e[1] = a1.e[3] ^ a0.e[1]; r.e[0] = a1.e[2] ^ a0.e[0];",
  "llvm.x86.sha1msg2":
    "uint32_t w16 = a0.e[3] ^ a1.e[2]; w16 = (w16 << 1) | (w16 >> 31); uint32_t w17 = a0.e[2] ^ a1.e[1]; w17 = (w17 << 1) | (w17 >> 31); uint32_t w18 = a0.e[1] ^ a1.e[0]; w18 = (w18 << 1) | (w18 >> 31); uint32_t w19 = a0.e[0] ^ w16; w19 = (w19 << 1) | (w19 >> 31); r.e[3] = w16; r.e[2] = w17; r.e[1] = w18; r.e[0] = w19;",
  "llvm.x86.sha1nexte":
    "uint32_t t = (a0.e[3] << 30) | (a0.e[3] >> 2); r.e[3] = a1.e[3] + t; r.e[2] = a1.e[2]; r.e[1] = a1.e[1]; r.e[0] = a1.e[0];",
};

function isWide(w: CWriter, t: LType): boolean {
  const r = w.resolve(t);
  return r.k === "int" && r.bits > 64 && r.bits < 128;
}

function isI128(w: CWriter, t: LType): boolean {
  const r = w.resolve(t);
  return r.k === "int" && r.bits === 128;
}

/** An intrinsic's call as C; null for one that computes nothing (lifetime, assume). */
function intrinsic(
  w: CWriter,
  name: string,
  ret: LType,
  args: { ty: LType; c: string; v: LValue }[],
  _val: (t: LType, x: LValue) => string,
): string | null {
  const a = args.map((x) => x.c);
  const base = name.replace(
    /\.(p0|i[0-9]+|f32|f64|v[0-9]+(i[0-9]+|f32|f64|p0))(\.(p0|i[0-9]+|f32|f64|v[0-9]+(i[0-9]+|f32|f64|p0)))*$/,
    "",
  );
  const bits = (t: LType): number => {
    const r = w.resolve(t);
    return r.k === "int" ? r.bits : 0;
  };
  const t0 = args[0]?.ty ?? ret;
  const n = bits(t0);
  const ct = n > 0 ? w.c(t0) : "";
  const sfx = n === 128 ? "" : n === 64 ? "ll" : "";
  // An elementwise intrinsic on vectors: the scalar one over each element.
  const vt = w.resolve(t0);
  if (vt.k === "vector" && VECTOR_ELEMENTWISE.has(base)) {
    const et = w.resolve(vt.of);
    if (et.k !== "int") throw new LlvmError(`${name} of a non-integer vector`);
    const ec = w.c(et);
    const S =
      et.bits > 64
        ? "__int128"
        : et.bits <= 8
          ? "int8_t"
          : et.bits <= 16
            ? "int16_t"
            : et.bits <= 32
              ? "int32_t"
              : "int64_t";
    const f: Record<string, string> = {
      "llvm.uadd.sat": `(${ec})(x + y) < x ? (${ec})~(${ec})0 : (${ec})(x + y)`,
      "llvm.usub.sat": `x > y ? (${ec})(x - y) : (${ec})0`,
      "llvm.umax": "x > y ? x : y",
      "llvm.umin": "x < y ? x : y",
      "llvm.smax": `(${S})x > (${S})y ? x : y`,
      "llvm.smin": `(${S})x < (${S})y ? x : y`,
    };
    const vc = w.c(t0);
    const h = w.helper(
      `yk_${base.slice(5).replace(/\./g, "_")}_${vc}`,
      `${vc} $NAME(${vc} a, ${vc} b) { ${vc} r = {}; for (int k = 0; k < ${vt.n}; k++) { ${ec} x = a.e[k], y = b.e[k]; r.e[k] = (${ec})(${f[base]}); } return r; }`,
    );
    return `${h}(${a[0]}, ${a[1]})`;
  }
  switch (base) {
    case "llvm.lifetime.start":
    case "llvm.lifetime.end":
    case "llvm.assume":
    case "llvm.dbg.declare":
    case "llvm.dbg.value":
    case "llvm.dbg.assign":
    case "llvm.experimental.noalias.scope.decl":
    case "llvm.sideeffect":
    case "llvm.x86.sse2.pause":
      return null;
    case "llvm.vector.reduce.and":
    case "llvm.vector.reduce.or":
    case "llvm.vector.reduce.xor":
    case "llvm.vector.reduce.add":
    case "llvm.vector.reduce.umax":
    case "llvm.vector.reduce.umin": {
      const vt = w.resolve(t0);
      if (vt.k !== "vector") throw new LlvmError(`${name} of a scalar`);
      const et = w.c(vt.of);
      const op = base.slice("llvm.vector.reduce.".length);
      const step: Record<string, string> = {
        and: "r & x.e[k]",
        or: "r | x.e[k]",
        xor: "r ^ x.e[k]",
        add: "r + x.e[k]",
        umax: "r > x.e[k] ? r : x.e[k]",
        umin: "r < x.e[k] ? r : x.e[k]",
      };
      const h = w.helper(
        `yk_reduce_${op}_${w.c(t0)}`,
        `${et} $NAME(${w.c(t0)} x) { ${et} r = x.e[0]; for (int k = 1; k < ${vt.n}; k++) r = (${et})(${step[op]}); return r; }`,
      );
      return `${h}(${a[0]})`;
    }
    case "llvm.memcpy":
    case "llvm.memcpy.inline":
      return `__builtin_memcpy((void*)(${a[0]}), (const void*)(${a[1]}), (unsigned long)(${a[2]}))`;
    case "llvm.memmove":
      return `__builtin_memmove((void*)(${a[0]}), (const void*)(${a[1]}), (unsigned long)(${a[2]}))`;
    case "llvm.memset":
    case "llvm.memset.inline":
      return `__builtin_memset((void*)(${a[0]}), (int)(${a[1]}), (unsigned long)(${a[2]}))`;
    case "llvm.trap":
    case "llvm.ubsantrap":
      return "__builtin_trap()";
    case "llvm.expect":
    case "llvm.expect.with.probability":
      return a[0] as string;
    case "llvm.is.constant":
      return "0";
    case "llvm.threadlocal.address":
      return a[0] as string;
    case "llvm.uadd.with.overflow":
    case "llvm.usub.with.overflow":
    case "llvm.umul.with.overflow":
    case "llvm.sadd.with.overflow":
    case "llvm.ssub.with.overflow":
    case "llvm.smul.with.overflow": {
      const op = base.slice(6, 9);
      const s = base[5] === "s";
      const rt = w.c(ret);
      const T = s ? (n === 128 ? "__int128" : n === 1 ? "int8_t" : `int${n}_t`) : ct;
      const h = w.helper(
        `yk_${base.slice(5, 9)}_ov_i${n}`,
        `${rt} $NAME(${ct} a, ${ct} b) { ${T} r; uint8_t o = __builtin_${op}_overflow((${T})a, (${T})b, &r); ${rt} x; x.f0 = (${ct})r; x.f1 = o; return x; }`,
      );
      return `${h}(${a[0]}, ${a[1]})`;
    }
    case "llvm.uadd.sat":
      return `${w.helper(`yk_uadd_sat_i${n}`, `${ct} $NAME(${ct} a, ${ct} b) { ${ct} r; return __builtin_add_overflow(a, b, &r) ? (${ct})~(${ct})0 : r; }`)}(${a[0]}, ${a[1]})`;
    case "llvm.usub.sat":
      return `((${a[0]}) > (${a[1]}) ? (${ct})((${a[0]}) - (${a[1]})) : (${ct})0)`;
    case "llvm.sadd.sat":
    case "llvm.ssub.sat": {
      if (![8, 16, 32, 64, 128].includes(n)) throw new LlvmError(`${name} of i${n}`);
      const S = n === 128 ? "__int128" : `int${n}_t`;
      const op = base === "llvm.sadd.sat" ? "add" : "sub";
      // (On overflow the result is the bound on the side the exact result went: past the maximum
      // when b is non-negative for add, negative for sub.)
      const up = op === "add" ? "b >= 0" : "b < 0";
      return `${w.helper(`yk_s${op}_sat_i${n}`, `${ct} $NAME(${ct} ua, ${ct} ub) { ${S} a = (${S})ua, b = (${S})ub, r; if (!__builtin_${op}_overflow(a, b, &r)) return (${ct})r; ${S} max = (${S})((${ct})~(${ct})0 >> 1); return (${ct})(${up} ? max : -max - 1); }`)}(${a[0]}, ${a[1]})`;
    }
    case "llvm.ctpop":
      return n === 128
        ? `(${ct})(__builtin_popcountll((uint64_t)(${a[0]})) + __builtin_popcountll((uint64_t)((${a[0]}) >> 64)))`
        : `(${ct})__builtin_popcount${sfx}(${a[0]})`;
    case "llvm.ctlz": {
      if (n === 128)
        return `${w.helper("yk_ctlz_i128", "unsigned __int128 $NAME(unsigned __int128 x) { uint64_t hi = (uint64_t)(x >> 64), lo = (uint64_t)x; return (unsigned __int128)(hi ? __builtin_clzll(hi) : lo ? 64 + __builtin_clzll(lo) : 128); }")}(${a[0]})`;
      const pad = (n <= 32 ? 32 : 64) - n;
      return `(${ct})((${a[0]}) == 0 ? ${n} : __builtin_clz${sfx}(${a[0]}) - ${pad})`;
    }
    case "llvm.cttz": {
      if (n === 128)
        return `${w.helper("yk_cttz_i128", "unsigned __int128 $NAME(unsigned __int128 x) { uint64_t hi = (uint64_t)(x >> 64), lo = (uint64_t)x; return (unsigned __int128)(lo ? __builtin_ctzll(lo) : hi ? 64 + __builtin_ctzll(hi) : 128); }")}(${a[0]})`;
      return `(${ct})((${a[0]}) == 0 ? ${n} : __builtin_ctz${sfx}(${a[0]}))`;
    }
    case "llvm.bswap":
      return n === 16
        ? `__builtin_bswap16(${a[0]})`
        : n === 32
          ? `__builtin_bswap32(${a[0]})`
          : n === 64
            ? `__builtin_bswap64(${a[0]})`
            : `((unsigned __int128)__builtin_bswap64((uint64_t)(${a[0]})) << 64 | __builtin_bswap64((uint64_t)((${a[0]}) >> 64)))`;
    case "llvm.bitreverse":
      return `${w.helper(`yk_bitreverse_i${n}`, `${ct} $NAME(${ct} x) { ${ct} r = 0; for (int i = 0; i < ${n}; i++) { r = (${ct})((r << 1) | (x & 1)); x = (${ct})(x >> 1); } return r; }`)}(${a[0]})`;
    case "llvm.fshl":
      return `${w.helper(`yk_fshl_i${n}`, `${ct} $NAME(${ct} a, ${ct} b, ${ct} c) { unsigned s = (unsigned)(c % ${n}); return s == 0 ? a : (${ct})((a << s) | (b >> (${n} - s))); }`)}(${a[0]}, ${a[1]}, ${a[2]})`;
    case "llvm.fshr":
      return `${w.helper(`yk_fshr_i${n}`, `${ct} $NAME(${ct} a, ${ct} b, ${ct} c) { unsigned s = (unsigned)(c % ${n}); return s == 0 ? b : (${ct})((b >> s) | (a << (${n} - s))); }`)}(${a[0]}, ${a[1]}, ${a[2]})`;
    case "llvm.ucmp":
    case "llvm.scmp": {
      const rt = w.c(ret);
      const S = base === "llvm.scmp" ? (n === 128 ? "__int128" : `int${n <= 8 ? 8 : n}_t`) : ct;
      return `(${rt})(((${S})(${a[0]}) > (${S})(${a[1]})) - ((${S})(${a[0]}) < (${S})(${a[1]})))`;
    }
    case "llvm.umax":
      return `((${a[0]}) > (${a[1]}) ? (${a[0]}) : (${a[1]}))`;
    case "llvm.umin":
      return `((${a[0]}) < (${a[1]}) ? (${a[0]}) : (${a[1]}))`;
    case "llvm.smax":
    case "llvm.smin": {
      const S = n === 128 ? "__int128" : `int${n <= 8 ? 8 : n}_t`;
      return `((${S})(${a[0]}) ${base === "llvm.smax" ? ">" : "<"} (${S})(${a[1]}) ? (${a[0]}) : (${a[1]}))`;
    }
    case "llvm.abs": {
      const S = n === 128 ? "__int128" : `int${n <= 8 ? 8 : n}_t`;
      return `(${ct})((${S})(${a[0]}) < 0 ? -(${S})(${a[0]}) : (${S})(${a[0]}))`;
    }
    case "llvm.fabs":
      return `__builtin_fabs(${a[0]})`;
    case "llvm.copysign":
      return `__builtin_copysign(${a[0]}, ${a[1]})`;
    case "llvm.fma":
      return `__builtin_fma(${a[0]}, ${a[1]}, ${a[2]})`;
    case "llvm.sqrt":
      return `__builtin_sqrt(${a[0]})`;
    case "llvm.log2":
    case "llvm.log10":
    case "llvm.log":
    case "llvm.exp":
    case "llvm.exp2":
    case "llvm.sin":
    case "llvm.cos":
      return `__builtin_${base.slice(5)}(${a[0]})`;
    case "llvm.pow":
      return `__builtin_pow(${a[0]}, ${a[1]})`;
    case "llvm.minnum":
      return `__builtin_fmin(${a[0]}, ${a[1]})`;
    case "llvm.maxnum":
      return `__builtin_fmax(${a[0]}, ${a[1]})`;
    case "llvm.maximumnum":
    case "llvm.minimumnum": {
      // IEEE 754-2019's maximumNumber/minimumNumber (Rust's f64::max/min): a NaN operand yields
      // the other, and -0 orders below +0 (told apart by the sign of 1/x).
      const t = w.c(ret);
      const max = base === "llvm.maximumnum";
      const h = w.helper(
        `yk_${max ? "maximum" : "minimum"}num_${t}`,
        `${t} $NAME(${t} x, ${t} y) { if (x != x) return y; if (y != y) return x; if (x == y && x == 0) return (1 / x < 0) == ${max ? "true" : "false"} ? y : x; return x ${max ? ">" : "<"} y ? x : y; }`,
      );
      return `${h}(${a[0]}, ${a[1]})`;
    }
    case "llvm.prefetch":
      return null;
    case "llvm.x86.xgetbv":
      // As cpuid: a CPU with the baseline only, no extended state enabled.
      return "(uint64_t)0";
    case "llvm.x86.ssse3.pshuf.b.128":
    case "llvm.x86.avx2.pshuf.b":
    case "llvm.x86.sse2.psad.bw":
    case "llvm.x86.avx2.psad.bw":
    case "llvm.x86.avx2.pmadd.wd":
    case "llvm.x86.avx2.pmadd.ub.sw":
    case "llvm.x86.avx2.permd":
    case "llvm.x86.pclmulqdq":
    case "llvm.x86.sha1rnds4":
    case "llvm.x86.sha1msg1":
    case "llvm.x86.sha1msg2":
    case "llvm.x86.sha1nexte": {
      // Intel's definitions, element by element (unreachable behind cpuid's baseline, but written).
      const rt = w.c(ret);
      const ps = args.map((x, i) => `${w.c(x.ty)} a${i}`).join(", ");
      const body = X86_SIMD[base];
      if (body === undefined) throw new LlvmError(`the intrinsic ${name}`);
      const h = w.helper(
        `yk_${base.slice(10).replace(/\./g, "_")}`,
        `${rt} $NAME(${ps}) { ${rt} r = {}; ${body} return r; }`,
      );
      return `${h}(${a.join(", ")})`;
    }
    case "llvm.x86.addcarry.64":
    case "llvm.x86.subborrow.64": {
      // {carry out, result} of a + b + carry in (or a - b - borrow), in 128-bit arithmetic.
      const rt = w.c(ret);
      const add = base === "llvm.x86.addcarry.64";
      const h = w.helper(
        `yk_${add ? "addcarry" : "subborrow"}_64`,
        `${rt} $NAME(uint8_t c, uint64_t a, uint64_t b) { unsigned __int128 r = (unsigned __int128)a ${add ? "+" : "-"} b ${add ? "+" : "-"} (c != 0); ${rt} x; x.f0 = (uint8_t)((r >> 64) != 0); x.f1 = (uint64_t)r; return x; }`,
      );
      return `${h}(${a[0]}, ${a[1]}, ${a[2]})`;
    }
    case "llvm.floor":
      return `__builtin_floor(${a[0]})`;
    case "llvm.ceil":
      return `__builtin_ceil(${a[0]})`;
    case "llvm.trunc":
      return `__builtin_trunc(${a[0]})`;
    case "llvm.round":
      return `__builtin_round(${a[0]})`;
    case "llvm.rint":
      return `__builtin_rint(${a[0]})`;
    case "llvm.fptosi.sat":
    case "llvm.fptoui.sat": {
      const r = w.resolve(ret);
      if (r.k !== "int") throw new LlvmError("a saturating conversion to a non-integer");
      const rt = w.c(r);
      const s = base === "llvm.fptosi.sat";
      const lo = s ? (r.bits === 128 ? "-0x1p127" : `-0x1p${r.bits - 1}`) : "0.0";
      const hi = s ? (r.bits === 128 ? "0x1p127" : `0x1p${r.bits - 1}`) : `0x1p${r.bits}`;
      const ST = s ? (r.bits === 128 ? "__int128" : `int${r.bits <= 8 ? 8 : r.bits}_t`) : rt;
      const max = s ? `(${rt})((${rt})~(${rt})0 >> 1)` : `(${rt})~(${rt})0`;
      const min = s ? `(${rt})(~((${rt})~(${rt})0 >> 1))` : `(${rt})0`;
      return `${w.helper(`yk_${s ? "fptosi" : "fptoui"}_sat_i${r.bits}`, `${rt} $NAME(double x) { return x != x ? (${rt})0 : x <= ${lo} ? ${min} : x >= ${hi} ? ${max} : (${rt})(${ST})x; }`)}((double)(${a[0]}))`;
    }
    default:
      throw new LlvmError(`the intrinsic ${name}`);
  }
}
