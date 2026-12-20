// SPDX-License-Identifier: Apache-2.0
// A C library of several files (zlib) shaved from roots, as a static link takes it: each
// function from the file that defines it (by the symbols each file's object defines), each
// file its own unit; the functions and statics they reach, in turn. What none of the files
// defines is left external (the C library's, shaved apart).
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deserialize, serialize } from "node:v8";
import {
  type CCalls,
  type CSignature,
  type ShavedUnit,
  hasHandler,
  isV8Api,
  shaveCUnit,
} from "./raise-c.js";

export interface ShavedFiles {
  readonly atoms: Map<
    string,
    {
      source: string;
      externals: readonly string[];
      signature?: CSignature;
      calls?: CCalls;
      pointerConversions?: readonly boolean[];
      inline?: "always" | "hint" | "never";
    }
  >;
  readonly units: ShavedUnit[];
  readonly refused: string[];
  /** The same refusals, each by its function (or the statics a unit failed on), file and reason. */
  readonly refusals: { name: string; file: string; reason: string }[];
  /** Functions no file defines (the C library's). */
  readonly externals: string[];
  /**
   * Statics a unit uses that no file defines, by their keys (another library's, the C++ library's
   * `std::nothrow`): what the caller defines, or another shave with those files (#1564). Its
   * atoms read them, and a run traps at the first read of one left undefined.
   */
  readonly externalStatics: string[];
}

/** The symbols each file defines, by its object's symbol table: name -> file (the first file's). */
/** A file's arguments: one list for all, or each file's own (Node's src/ and its ICU, for one). */
export type FileArgs = readonly string[] | ((file: string) => readonly string[]);
const argsFor = (args: FileArgs, file: string): readonly string[] =>
  typeof args === "function" ? args(file) : args;

/**
 * The functions each file itself defines, by its object's symbol table (`T`, and `t` for a C
 * file's static function): a project's own code, not what its headers define inline. In the
 * files' order, each name once (the first file's).
 */
export function definedFunctions(
  files: readonly string[],
  args: FileArgs,
  clang = "clang",
): { name: string; file: string; source?: { file: string; line: number } }[] {
  const lines = new Map<string, { file: string; line: number }>();
  return [...definitions(files, args, clang, /^[0-9a-f]+ [Tt] (\w+)$/, lines)].map(
    ([name, file]) => {
      const source = lines.get(`${name}\0${file}`);
      return { name, file, ...(source !== undefined ? { source } : {}) };
    },
  );
}

/**
 * The variables the files define with external linkage (C): each by name, with its file. A unit's
 * interface, read by the program it is linked into whether or not a function of its own uses it
 * (`FILE *stdin = &yk_stdin;`).
 */
export function definedVariables(
  files: readonly string[],
  args: FileArgs,
  clang = "clang",
): Map<string, string> {
  return definitions(files, args, clang, /^[0-9a-f]+ [DRBC] (\w+)$/);
}

function definitions(
  files: readonly string[],
  args: FileArgs,
  clang = "clang",
  // (Weak ones too, `W`/`V`: a template's instance, an inline function, a class's vtable.)
  symbol = /^[0-9a-f]+ [TDRBCWV] (\w+)$/,
  /**
   * Filled, when given, with where each symbol is defined (by `name\0file`): the objects are built
   * with debug information, and `nm -l` reads the line of each definition from it.
   */
  lines?: Map<string, { file: string; line: number }>,
  /** Filled, when given, with the names whose first file defines them as its own function (`T`). */
  strong?: Set<string>,
): Map<string, string> {
  const out = new Map<string, string>();
  const work = mkdtempSync(join(tmpdir(), "yakcc-c-files-"));
  try {
    // Compiled in parallel (one object per file, named by its index), then read in the files' order.
    const q = (x: string): string => `'${x.replaceAll("'", "'\\''")}'`;
    const script = join(work, "cc.sh");
    writeFileSync(
      script,
      files
        .map(
          (f, i) =>
            `clang ${argsFor(args, f).map(q).join(" ")}${lines !== undefined ? " -g" : ""} -c ${q(f)} -o ${q(join(work, `${i}.o`))} 2>${q(join(work, `${i}.err`))}`,
        )
        .join("\n"),
    );
    // (A file that does not compile is reported below, with clang's first error.)
    spawnSync("sh", ["-c", `xargs -d '\\n' -P "$(nproc)" -I{} sh -c {} < ${q(script)}`], {
      stdio: "ignore",
    });
    for (const [i] of files.entries()) {
      const obj = join(work, `${i}.o`);
      if (!existsSync(obj)) {
        const err = join(work, `${i}.err`);
        const first = existsSync(err)
          ? readFileSync(err, "utf8")
              .split("\n")
              .find((l) => /\berror:/.test(l))
          : undefined;
        throw new Error(
          `clang could not compile ${files[i]}${first !== undefined ? `: ${first.trim()}` : ""}`,
        );
      }
      const syms = execFileSync(
        "nm",
        ["--defined-only", ...(lines !== undefined ? ["-l"] : []), obj],
        { encoding: "utf8", maxBuffer: 1 << 28 },
      );
      for (const entry of syms.split("\n")) {
        // (`nm -l` adds a tab, then the definition's file and line.)
        const tab = entry.indexOf("\t");
        const line = (tab === -1 ? entry : entry.slice(0, tab)).trim();
        const m = symbol.exec(line);
        if (m !== null && lines !== undefined && tab !== -1) {
          const at = /^(.*):(\d+)$/.exec(entry.slice(tab + 1).trim());
          const key = `${m[1] as string}\0${files[i] as string}`;
          if (at !== null && !lines.has(key))
            lines.set(key, { file: at[1] as string, line: Number(at[2]) });
        }
        if (m !== null && !out.has(m[1] as string)) {
          out.set(m[1] as string, files[i] as string);
          if (strong !== undefined && /^[0-9a-f]+ T /.test(line)) strong.add(m[1] as string);
        }
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return out;
}

/** The functions and data libstdc++'s shared library exports, by symbol (read once; none if not found). */
let libstdcxx: Set<string> | undefined;
export function libstdcxxExports(): ReadonlySet<string> {
  if (libstdcxx !== undefined) return libstdcxx;
  libstdcxx = new Set();
  try {
    const so = execFileSync("clang++", ["-print-file-name=libstdc++.so.6"], {
      encoding: "utf8",
    }).trim();
    for (const line of execFileSync("nm", ["-D", "--defined-only", so], {
      encoding: "utf8",
      maxBuffer: 1 << 26,
    }).split("\n")) {
      // (Its functions, and its data: a vtable a unit's header references, `bad_alloc`'s.)
      const m = /^\S*\s+[TWiVDRBu]\s+(\S+?)(?:@@?\S+)?$/.exec(line);
      if (m !== null) libstdcxx.add(m[1] as string);
    }
  } catch {
    // (No libstdc++ to read.)
  }
  return libstdcxx;
}

/**
 * The class template instance a member function's symbol names (`std::__cxx11::basic_string<char,
 * std::char_traits<char>, std::allocator<char> >` of `_M_replace_cold`), demangled; undefined for
 * a function that is not a member of one (a function template, `std::__ostream_insert<..>`).
 */
export function instanceOfMember(demangled: string): string | undefined {
  // (The parameters' parenthesis at the top level, past the name's arguments.)
  let depth = 0;
  let open = -1;
  for (let i = 0; i < demangled.length && open < 0; i++) {
    const c = demangled[i];
    if (c === "<") depth++;
    else if (c === ">") depth--;
    else if (c === "(" && depth === 0) open = i;
  }
  if (open < 0) return undefined;
  const head = demangled.slice(0, open);
  // (A return type before the name, a template's: a space at the top level.)
  depth = 0;
  let sep = -1;
  for (let i = 0; i < head.length; i++) {
    const c = head[i];
    if (c === "<") depth++;
    else if (c === ">") depth--;
    else if (depth === 0 && c === " " && !/^operator\b/.test(head.slice(i + 1))) return undefined;
    else if (depth === 0 && c === ":" && head[i + 1] === ":") sep = i;
  }
  if (sep < 0) return undefined;
  const cls = head.slice(0, sep);
  if (!/^std::[\w:]*<.*>$/.test(cls)) return undefined;
  // (Not the I/O streams, `basic_ostream<char>::put`: what a program writes is the C library's,
  // which is external; their members stay the shared library's, as before.)
  return STREAM_CLASS.test(cls) ? undefined : cls;
}

/** libstdc++'s stream classes and their buffers and facets: I/O, kept external. */
const STREAM_CLASS =
  /^std::(?:basic_(?:ios|[io]?stream|[io]?fstream|[io]?stringstream|streambuf|filebuf|stringbuf)|__cxx11::basic_(?:[io]?stringstream|stringbuf)|num_put|num_get|ctype|codecvt|locale)\b/;

/** One unit of a wave, as the pool (`c-files-pool.ts`) is given it. */
export interface PoolUnit {
  readonly file: string;
  readonly names: readonly string[];
  readonly args: readonly string[];
  readonly clang: string;
  readonly statics: readonly string[];
  readonly cxx: boolean;
  readonly v8ApiLeaves: boolean;
  readonly singleThreaded: boolean;
  readonly unwound: boolean;
}

/**
 * `YAKCC_SHAVE_JOBS=<n>` over 1: a wave's units made `n` at a time into `YAKCC_UNIT_CACHE` by
 * the built pool (dist/c-files-pool.js), before the wave reads them back in its order (#1897).
 * The result is the shave's own; only the time changes. Under 2 units, or no build, nothing.
 */
function prefillUnits(units: readonly PoolUnit[]): void {
  const jobs = Math.floor(Number(process.env.YAKCC_SHAVE_JOBS ?? "1"));
  if (!(jobs > 1) || units.length < 2) return;
  const pool = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "c-files-pool.js");
  if (!existsSync(pool)) return;
  spawnSync(process.execPath, [pool], {
    input: JSON.stringify({ units, jobs }),
    stdio: ["pipe", "inherit", "inherit"],
    maxBuffer: 1 << 20,
  });
}

/**
 * A unit shaved, or read back from `YAKCC_UNIT_CACHE` (a directory) when that is set: a shave of
 * many hours, restarted, takes up where it stopped. A unit is keyed on its file's text and its
 * arguments only, not on the headers it includes or on the shaver: the cache is for resuming one
 * run, and is cleared before a shave whose inputs changed. Unset, every unit is shaved.
 */
export function resumableUnit(
  file: string,
  names: readonly string[],
  args: readonly string[],
  clang: string,
  statics: readonly string[],
  cxx: boolean,
  v8ApiLeaves: boolean,
  singleThreaded = false,
  /** Another unit of the program has a handler (see shaveCUnit). */
  unwound = false,
): ShavedUnit {
  const shave = (): ShavedUnit =>
    shaveCUnit(
      file,
      names,
      args,
      clang,
      basename(file),
      statics,
      cxx,
      v8ApiLeaves,
      singleThreaded,
      unwound,
    );
  const dir = process.env.YAKCC_UNIT_CACHE;
  if (dir === undefined || dir === "") return shave();
  const key = createHash("sha256")
    .update(
      JSON.stringify([
        file,
        readFileSync(file, "utf8"),
        names,
        args,
        clang,
        statics,
        cxx,
        v8ApiLeaves,
        // (Only when set: a cache made before the option keys the default as it did.)
        ...(singleThreaded || unwound ? [singleThreaded] : []),
        ...(unwound ? [true] : []),
      ]),
    )
    .digest("hex");
  const path = join(dir, `${key}.bin`);
  if (existsSync(path)) return deserialize(readFileSync(path)) as ShavedUnit;
  const unit = shave();
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${path}.tmp`, serialize(unit));
  renameSync(`${path}.tmp`, path);
  return unit;
}

/**
 * The C++ standard library's functions a unit calls that libstdc++ compiles as an explicit
 * instance of a class template (`extern template class basic_string<char>`, which keeps every
 * unit from instantiating it: `basic_string<char>::_M_replace_cold`): a unit of those explicit
 * instances, as libstdc++'s own `string-inst.cc` is, written to `dir`; shaved as a file of the
 * program's, it raises the same functions from the same headers. Undefined when none is called.
 */
function instancesUnit(names: readonly string[], dir: string, wave: number): string | undefined {
  const exported = libstdcxxExports();
  const wanted = names.filter((n) => exported.has(n));
  if (wanted.length === 0) return undefined;
  let demangled: string[];
  try {
    demangled = execFileSync("c++filt", [], { input: wanted.join("\n"), encoding: "utf8" }).split(
      "\n",
    );
  } catch {
    return undefined;
  }
  const classes = [
    ...new Set(
      demangled.map((d) => instanceOfMember(d)).filter((c): c is string => c !== undefined),
    ),
  ].sort();
  if (classes.length === 0) return undefined;
  const file = join(dir, `libstdcxx-instances-${wave}.cc`);
  writeFileSync(
    file,
    [
      "#include <bits/stdc++.h>",
      ...classes.map((c) => `template class ${c.replace(/\s+>/g, ">")};`),
      "",
    ].join("\n"),
  );
  return file;
}

export function shaveCFiles(
  files: readonly string[],
  roots: readonly string[],
  args: FileArgs,
  /** The compiler: clang (C), clang++ (C++, whose functions link by their mangled names). */
  clang = "clang",
  /** The files' symbols, already known (name -> file), for a library too large to compile here. */
  index?: ReadonlyMap<string, string>,
  /** Statics the caller's own units use, for these files to define (by their keys). */
  statics: readonly string[] = [],
  /** Called as each file is shaved (a long shave's progress, kept as it goes). */
  onUnit?: (file: string, names: readonly string[], unit: ShavedUnit | Error, ms: number) => void,
  /** V8's public API as the runtime's leaves (node/src's); a shave of V8 itself raises it. */
  v8ApiLeaves = true,
  /**
   * The program is single-threaded: a `thread_local` is one static. Otherwise an atom that uses
   * one is refused (see raise-c's `oneThread`).
   */
  singleThreaded = false,
): ShavedFiles {
  /** The functions a file defines as its own (not inline, not a template's instance). */
  const strong = new Set<string>();
  const defs = index ?? definitions(files, args, clang, undefined, undefined, strong);
  const cxx = /\+\+$/.test(clang);
  // (C++ whose any file has a handler: every unit's blocks destroy their objects as an exception
  // leaves them, the handler's unit or not.)
  const unwound = cxx && files.some(hasHandler);
  const atoms = new Map<
    string,
    {
      source: string;
      externals: readonly string[];
      signature?: CSignature;
      calls?: CCalls;
      pointerConversions?: readonly boolean[];
      inline?: "always" | "hint" | "never";
    }
  >();
  const units: ShavedUnit[] = [];
  const refused: string[] = [];
  const refusals: { name: string; file: string; reason: string }[] = [];
  const refuse = (name: string, file: string, reason: string): void => {
    refused.push(`${name} (${basename(file)}): ${reason}`);
    refusals.push({ name, file, reason });
  };
  const externals = new Set<string>();
  const seen = new Set<string>();
  const todo = [...roots];
  const definedStatics = new Set<string>();
  const take = (unit: ShavedUnit, file: string): void => {
    units.push(unit);
    for (const [k, r] of unit.refused) refuse(k, file, r);
    for (const [k, a] of unit.atoms) {
      if (atoms.has(k)) continue;
      // (A function another file defines as its own is that file's, though this one defines it
      // too: a bound point, `atoms/v8/heap-setup.cc`'s `ReadOnlySpace::SetPermissionsForPages`,
      // given first, over V8's in read-only-spaces.cc, which that file's own calls reach.)
      const owner = defs.get(k);
      if (strong.has(k) && owner !== undefined && owner !== file) {
        todo.push(k);
        continue;
      }
      atoms.set(k, a);
      for (const x of a.externals) if (!atoms.has(x)) todo.push(x);
    }
    for (const d of unit.statics.values())
      for (const item of d.init) if ("fn" in item && !atoms.has(item.fn)) todo.push(item.fn);
    // Statics this unit uses that another file defines (zlib's tables, OpenSSL's constants):
    // their definitions, in the next pass (a unit shaved for its statics uses others too).
    for (const key of unit.statics.keys()) definedStatics.add(key);
    for (const key of unit.staticRefs) {
      if (key.includes(":") || definedStatics.has(key)) continue;
      definedStatics.add(key);
      const f = defs.get(key);
      if (f !== undefined) pendingStatics.set(f, [...(pendingStatics.get(f) ?? []), key]);
    }
  };
  const pendingStatics = new Map<string, string[]>();
  const instanced = new Set<string>();
  const instanceArgs = new Map<string, readonly string[]>();
  for (const key of statics) {
    if (key.includes(":") || definedStatics.has(key)) continue;
    definedStatics.add(key);
    const f = defs.get(key);
    if (f !== undefined) pendingStatics.set(f, [...(pendingStatics.get(f) ?? []), key]);
  }
  // (The C++ standard library's explicit instances the files call: a unit of their own, made in
  // a wave for the names no file defines.)
  let instancesDir: string | undefined;
  let wave = 0;
  // (Units made in parallel are handed over through the unit cache: one of this shave's own when
  // none is set.)
  const ownCache =
    Number(process.env.YAKCC_SHAVE_JOBS ?? "1") > 1 && !process.env.YAKCC_UNIT_CACHE
      ? mkdtempSync(join(tmpdir(), "yakcc-units-"))
      : undefined;
  const cacheBefore = process.env.YAKCC_UNIT_CACHE;
  if (ownCache !== undefined) process.env.YAKCC_UNIT_CACHE = ownCache;
  // In waves: each file shaved once a wave, for every function of it the closure has reached (a
  // file's parse is most of a unit's cost).
  try {
    while (todo.length > 0 || pendingStatics.size > 0) {
      wave++;
      const byFile = new Map<string, string[]>();
      const undefinedHere: string[] = [];
      while (todo.length > 0) {
        const name = todo.pop() as string;
        if (seen.has(name) || atoms.has(name)) continue;
        seen.add(name);
        // (V8's API, which every C++ file of node/src defines inline: the runtime's leaves.)
        if (v8ApiLeaves && isV8Api(name)) {
          externals.add(name);
          continue;
        }
        // (A complete object's constructor or destructor, `C1`/`D1`, that code generation emits
        // only as the base object's, `C2`/`D2`: the file of that one.)
        const file = defs.get(name) ?? defs.get(name.replace(/([CD])1(E|I)/, "$12$2")) ?? undefined;
        if (file === undefined) {
          if (cxx && !instanced.has(name)) undefinedHere.push(name);
          else externals.add(name);
          continue;
        }
        byFile.set(file, [...(byFile.get(file) ?? []), name]);
      }
      if (undefinedHere.length > 0) {
        instancesDir ??= mkdtempSync(join(tmpdir(), "yakcc-libstdcxx-"));
        const unit = instancesUnit(undefinedHere, instancesDir, wave);
        const first = files[0];
        for (const name of undefinedHere) instanced.add(name);
        if (unit !== undefined && first !== undefined) {
          instanceArgs.set(unit, argsFor(args, first));
          byFile.set(unit, undefinedHere);
        } else for (const name of undefinedHere) externals.add(name);
      }
      if (process.env.YAKCC_PROGRESS !== undefined)
        console.error(
          `c-files: wave of ${byFile.size} files, ${[...byFile.values()].flat().length} names; ${atoms.size} atoms so far`,
        );
      prefillUnits(
        [...byFile]
          .filter(([file]) => !instanceArgs.has(file))
          .map(([file, names]) => ({
            file,
            names,
            args: argsFor(args, file),
            clang,
            statics: [],
            cxx,
            v8ApiLeaves,
            singleThreaded,
            unwound,
          })),
      );
      for (const [file, names] of byFile) {
        const t = Date.now();
        let unit: ShavedUnit;
        try {
          unit = instanceArgs.has(file)
            ? shaveCUnit(
                file,
                names,
                instanceArgs.get(file) ?? argsFor(args, file),
                clang,
                basename(file),
                [],
                cxx,
                v8ApiLeaves,
                singleThreaded,
                unwound,
              )
            : resumableUnit(
                file,
                names,
                argsFor(args, file),
                clang,
                [],
                cxx,
                v8ApiLeaves,
                singleThreaded,
                unwound,
              );
        } catch (e) {
          onUnit?.(file, names, e as Error, Date.now() - t);
          // (The library's instances, as a whole: the shared library's, as before.)
          if (instanceArgs.has(file)) for (const name of names) externals.add(name);
          // (A unit that fails as a whole, a static it cannot lay out: refused, and the rest on.)
          else refuse(names.join(", "), file, (e as Error).message);
          continue;
        }
        // (What the library's instances do not raise, `basic_ostream::flush`'s handler: the
        // shared library's compiled function, external, as before; not a refusal of its callers.)
        if (instanceArgs.has(file)) {
          const missed = [...names.filter((n) => !unit.atoms.has(n)), ...unit.refused.keys()];
          for (const name of missed) {
            externals.add(name);
            seen.add(name);
          }
          unit = { ...unit, refused: new Map() };
        }
        take(unit, file);
        onUnit?.(file, names, unit, Date.now() - t);
        if (
          process.env.YAKCC_PROGRESS !== undefined &&
          (Date.now() - t > 10_000 || process.memoryUsage().heapUsed > 3 * 2 ** 30)
        )
          console.error(
            `c-files: ${basename(file)} took ${Date.now() - t} ms, heap ${Math.round(process.memoryUsage().heapUsed / 2 ** 20)} MB`,
          );
      }
      const staticsByFile = new Map(pendingStatics);
      pendingStatics.clear();
      prefillUnits(
        [...staticsByFile].map(([file, keys]) => ({
          file,
          names: [],
          args: argsFor(args, file),
          clang,
          statics: keys,
          cxx,
          v8ApiLeaves,
          singleThreaded,
          unwound,
        })),
      );
      for (const [f, keys] of staticsByFile) {
        try {
          take(
            resumableUnit(
              f,
              [],
              argsFor(args, f),
              clang,
              keys,
              cxx,
              v8ApiLeaves,
              singleThreaded,
              unwound,
            ),
            f,
          );
        } catch (e) {
          refuse(keys.join(", "), f, (e as Error).message);
        }
      }
    }
  } finally {
    if (instancesDir !== undefined) rmSync(instancesDir, { recursive: true, force: true });
    if (ownCache !== undefined) {
      if (cacheBefore === undefined) Reflect.deleteProperty(process.env, "YAKCC_UNIT_CACHE");
      else process.env.YAKCC_UNIT_CACHE = cacheBefore;
      rmSync(ownCache, { recursive: true, force: true });
    }
  }
  // (Statics used that no unit defines: keyed by name, not a unit's own, `file.c:x`.)
  const defined = new Set(units.flatMap((u) => [...u.statics.keys()]));
  const externalStatics = [
    ...new Set(
      units.flatMap((u) => [...u.staticRefs].filter((k) => !k.includes(":") && !defined.has(k))),
    ),
  ].sort();
  return { atoms, units, refused, refusals, externals: [...externals], externalStatics };
}
