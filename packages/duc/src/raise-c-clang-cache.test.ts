// SPDX-License-Identifier: Apache-2.0
/**
 * YAKCC_CLANG_CACHE (#1664): clang's output for a unit, kept by what it is computed from (the
 * toolchain, the command, the unit's preprocessed text) and read back from there. A raise with
 * the cache, empty or filled, is the raise without it; an entry is read, not recomputed; and a
 * change to a header the unit includes is a different entry. A unit dumped whole and indexed (C++)
 * is read back as its index and the slices of the dump the raise read, without the dump.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { clangCached, shaveCUnit } from "./raise-c.js";

const hasClang = (() => {
  try {
    execFileSync("clang", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const FIXTURE = fileURLToPath(new URL("./__fixtures__/c/ilp32.c", import.meta.url));
const CPP = fileURLToPath(new URL("./__fixtures__/c/classes.cpp", import.meta.url));
const CPP_NAMES = ["yk_point", "yk_shapes", "yk_refs", "yk_box", "yk_multi", "yk_held"];
const NAMES = ["t1", "t2", "t3", "t4", "t5", "t6", "t7"];

const entries = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".gz"));

describe.skipIf(!hasClang)("YAKCC_CLANG_CACHE", () => {
  const saved = process.env.YAKCC_CLANG_CACHE;
  const savedTmp = process.env.TMPDIR;
  const dirs: string[] = [];
  const fresh = (): string => {
    const d = mkdtempSync(join(tmpdir(), "yakcc-clang-cache-test-"));
    dirs.push(d);
    return d;
  };
  afterEach(() => {
    if (saved === undefined) Reflect.deleteProperty(process.env, "YAKCC_CLANG_CACHE");
    else process.env.YAKCC_CLANG_CACHE = saved;
    if (savedTmp === undefined) Reflect.deleteProperty(process.env, "TMPDIR");
    else process.env.TMPDIR = savedTmp;
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("a raise with the cache, empty then filled, is the raise without it", () => {
    const shave = () => shaveCUnit(FIXTURE, NAMES, ["-ffreestanding"], "clang", "ilp32.c");
    Reflect.deleteProperty(process.env, "YAKCC_CLANG_CACHE");
    const plain = shave();
    const dir = fresh();
    process.env.YAKCC_CLANG_CACHE = dir;
    const first = shave();
    expect(entries(dir).length).toBeGreaterThan(0);
    const second = shave();
    for (const u of [first, second]) {
      expect([...u.atoms.entries()]).toEqual([...plain.atoms.entries()]);
      expect([...u.refused]).toEqual([...plain.refused]);
    }
  }, 120_000);

  it("reads a kept entry back instead of running clang, and keys it by the unit's headers", () => {
    const src = fresh();
    const header = join(src, "k.h");
    const file = join(src, "u.c");
    writeFileSync(header, "#define K 1\n");
    writeFileSync(file, '#include "k.h"\nint f(void) { return K; }\n');
    const args = [`-I${src}`];
    const argv = [...args, "-fsyntax-only", "-Xclang", "-ast-print", file];
    Reflect.deleteProperty(process.env, "YAKCC_CLANG_CACHE");
    const plain = clangCached("clang", args, file, argv);
    expect(plain).toContain("return 1;");
    const dir = fresh();
    process.env.YAKCC_CLANG_CACHE = dir;
    expect(clangCached("clang", args, file, argv)).toBe(plain);
    const kept = entries(dir);
    expect(kept).toHaveLength(1);
    // (An entry changed in place is what comes back: it is read, not recomputed.)
    writeFileSync(join(dir, kept[0] as string), gzipSync("kept"));
    expect(clangCached("clang", args, file, argv)).toBe("kept");
    // A header's change is a different unit text, so a different entry. (Within a process the
    // key of a unit's text is remembered by its command and its file; another file is read anew.)
    writeFileSync(header, "#define K 2\n");
    const file2 = join(src, "u2.c");
    writeFileSync(file2, '#include "k.h"\nint f(void) { return K; }\n');
    const argv2 = [...args, "-fsyntax-only", "-Xclang", "-ast-print", file2];
    expect(clangCached("clang", args, file2, argv2)).toContain("return 2;");
    expect(entries(dir)).toHaveLength(2);
  }, 60_000);

  it("reads an indexed unit back as its index and the slices read, of the dump kept only", () => {
    const shave = () => shaveCUnit(CPP, CPP_NAMES, ["-std=c++17"], "clang++", "classes.cpp");
    const pick = (u: ReturnType<typeof shave>) => [[...u.atoms.entries()], [...u.refused]];
    // (Each shave with a temporary directory of its own: no local dump of the unit.)
    const tmp = (): void => {
      process.env.TMPDIR = fresh();
    };
    const dumped = (): boolean =>
      readdirSync(process.env.TMPDIR as string, { recursive: true }).some((f) =>
        String(f).endsWith(".json"),
      );
    Reflect.deleteProperty(process.env, "YAKCC_CLANG_CACHE");
    tmp();
    const plain = pick(shave());
    const dir = fresh();
    process.env.YAKCC_CLANG_CACHE = dir;
    tmp();
    expect(pick(shave())).toEqual(plain);
    const kept = entries(dir);
    const index = kept.filter((f) => /\.index-[0-9a-f]+\.gz$/.test(f));
    expect(index).toHaveLength(1);
    expect(kept.some((f) => /\.slices-[0-9a-f]+\.gz$/.test(f))).toBe(true);
    // Read back from the index and the slices alone: no dump made.
    tmp();
    expect(pick(shave())).toEqual(plain);
    expect(dumped()).toBe(false);
    // A read outside the slices (none kept): the kept dump, decompressed, is read.
    for (const f of entries(dir)) if (/\.slices-/.test(f)) rmSync(join(dir, f));
    tmp();
    expect(pick(shave())).toEqual(plain);
    expect(dumped()).toBe(true);
    // The dump gone from the cache: clang's next dump of the unit is another (its declarations'
    // ids are addresses), so the index and slices of the old one are not read; the raise is the same.
    const dump = (index[0] as string).replace(/\.index-[0-9a-f]+\.gz$/, ".gz");
    rmSync(join(dir, dump));
    tmp();
    expect(pick(shave())).toEqual(plain);
    expect(entries(dir).filter((f) => /\.index-[0-9a-f]+\.gz$/.test(f))).toHaveLength(2);
  }, 240_000);
});
