// SPDX-License-Identifier: Apache-2.0
// @yakcc/duc's raise() (#1652): the C, C++ and Rust front ends behind one interface. A directory of
// C (vendor/zlib), the same as a compilation database, a C++ file, rustc's LLVM IR and a Cargo
// crate each raise to atoms (TypeScript and the names each links), with refusals by function and a
// count of coverage; the atoms raised run and equal the original (zlib's crc32 and adler32 against
// Node's zlib, the crate's functions against the crate built natively).
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as zlib from "node:zlib";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { type Fn, link } from "./__fixtures__/c-link.js";
import { type RaiseResult, raise, raisePath } from "./index.js";
import { createCMemory } from "./raise-c.js";

const has = (cmd: string): boolean => {
  try {
    execFileSync(cmd, ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const hasClang = has("clang") && has("clang++");
const hasCargo = has("cargo");

const ZLIB = fileURLToPath(new URL("../vendor/zlib/", import.meta.url));
const RUST_IR = fileURLToPath(new URL("./__fixtures__/rust-core1/closure.ll", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "yakcc-raise-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** The atoms of a result, linked over one memory with its statics. */
const linked = (
  r: RaiseResult,
): { env: Record<string, Fn>; memory: ReturnType<typeof createCMemory> } => {
  const memory = createCMemory();
  const env = link(
    new Map(r.functions.map((f) => [f.name, { source: f.typescript }])),
    false,
    memory,
    [{ statics: r.statics }],
  );
  return { env, memory };
};

describe.skipIf(!hasClang)("raise(): C, C++ and Rust to atoms through one interface", () => {
  const zlibResult = raisePath(ZLIB);

  it("a directory of C (zlib): every function it defines, refusals counted, externals the C library's", () => {
    expect(zlibResult.language).toBe("c");
    expect(zlibResult.refused).toEqual([]);
    expect(zlibResult.counts.refused).toBe(0);
    expect(zlibResult.counts.seen).toBeGreaterThan(80);
    expect(zlibResult.counts.roots).toBe(zlibResult.counts.seen);
    const names = new Set(zlibResult.functions.map((f) => f.name));
    for (const n of ["crc32", "adler32", "deflate", "inflate", "compress2", "uncompress"])
      expect(names.has(n), n).toBe(true);
    for (const f of zlibResult.functions) {
      expect(f.typescript).toMatch(/export function f\(/);
      for (const l of f.links)
        expect(names.has(l) || zlibResult.externals.includes(l), l).toBe(true);
    }
    // What zlib calls and does not define: the C library's.
    expect(
      zlibResult.externals.every((x) =>
        /^(mem\w+|str\w+|malloc|calloc|free|\w*printf|\w+)$/.test(x),
      ),
    ).toBe(true);
    expect(zlibResult.externals).toContain("memcpy");
  }, 900_000);

  it("its atoms run: crc32 and adler32 equal Node's zlib", () => {
    const { env, memory } = linked(zlibResult);
    const buffers = fc.sample(fc.uint8Array({ maxLength: 300 }), { numRuns: 60, seed: 1652 });
    for (const b of buffers) {
      const p = memory.put([...b, 0]);
      const crc = Number(env.crc32?.(0n, p, b.length) as bigint);
      expect(crc, `crc32 of ${b.length} bytes`).toBe(zlib.crc32(b));
      const ad = Number(env.adler32?.(1n, p, b.length) as bigint);
      let a = 1;
      let s = 0;
      for (const x of b) {
        a = (a + x) % 65521;
        s = (s + a) % 65521;
      }
      expect(ad, `adler32 of ${b.length} bytes`).toBe(((s << 16) | a) >>> 0);
    }
  });

  it("a compilation database gives the same functions, with its own arguments and relative paths", () => {
    const db = join(work, "zlib-db");
    mkdirSync(db, { recursive: true });
    const files = ["adler32.c", "crc32.c", "zutil.c"];
    writeFileSync(
      join(db, "compile_commands.json"),
      JSON.stringify(
        files.map((f) => ({
          directory: ZLIB,
          file: f,
          command: `cc -std=c11 -I. -DZLIB_YAKCC_TEST=1 -c ${f} -o ${f}.o`,
        })),
      ),
    );
    const r = raisePath(db);
    expect(r.refused).toEqual([]);
    const names = new Set(r.functions.map((f) => f.name));
    for (const n of ["crc32", "adler32", "zlibVersion"]) expect(names.has(n), n).toBe(true);
    expect(names.has("deflate")).toBe(false);
    const fromDir = new Map(zlibResult.functions.map((f) => [f.name, f.typescript]));
    expect(r.functions.find((f) => f.name === "adler32")?.typescript).toBe(fromDir.get("adler32"));
  }, 900_000);

  it("a C++ file: its functions by symbol", () => {
    const file = join(work, "shapes.cc");
    writeFileSync(
      file,
      `struct Shape { virtual ~Shape() {} virtual long area() const = 0; };
struct Rect : Shape { long w, h; Rect(long a, long b) : w(a), h(b) {} long area() const override { return w * h; } };
long yk_area(long a, long b) { Rect r(a, b); const Shape &s = r; return s.area(); }
`,
    );
    const r = raisePath(file);
    expect(r.language).toBe("c++");
    expect(r.refused).toEqual([]);
    const area = r.functions.find((f) => f.name === "_Z7yk_areall");
    expect(area).toBeDefined();
    const { env } = linked(r);
    expect(env._Z7yk_areall?.(6n, 7n)).toBe(42n);
  }, 900_000);

  it("rustc's LLVM IR: every function it defines, through the C front end", () => {
    const r = raise({ kind: "llvm-ir", ir: [readFileSync(RUST_IR, "utf8")] });
    expect(r.language).toBe("rust");
    expect(r.refused).toEqual([]);
    expect(r.counts.seen).toBeGreaterThan(0);
    expect(r.counts.roots).toBe(r.counts.seen);
  }, 900_000);

  it.skipIf(!hasCargo)(
    "a Cargo crate: built to LLVM IR, raised, and its functions equal the crate's",
    () => {
      const crate = join(work, "ykcrate");
      mkdirSync(join(crate, "src"), { recursive: true });
      writeFileSync(
        join(crate, "Cargo.toml"),
        `[package]\nname = "ykcrate"\nversion = "0.1.0"\nedition = "2021"\n[lib]\ncrate-type = ["cdylib", "rlib"]\n[profile.release]\npanic = "abort"\n`,
      );
      writeFileSync(
        join(crate, "src/lib.rs"),
        `#[no_mangle]
pub extern "C" fn yk_mix(a: u64, b: u64) -> u64 { a.wrapping_mul(0x9E37_79B9_7F4A_7C15).rotate_left(13) ^ b }
#[no_mangle]
pub extern "C" fn yk_digits(mut n: u64) -> u32 { let mut d = 1; while n >= 10 { n /= 10; d += 1; } d }
`,
      );
      const r = raisePath(crate);
      expect(r.language).toBe("rust");
      expect(r.refused).toEqual([]);
      const { env } = linked(r);
      const mix = (a: bigint, b: bigint): bigint => {
        const m = (a * 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn;
        return (((m << 13n) | (m >> 51n)) & 0xffffffffffffffffn) ^ b;
      };
      for (const [a, b] of fc.sample(
        fc.tuple(
          fc.bigInt({ min: 0n, max: 2n ** 64n - 1n }),
          fc.bigInt({ min: 0n, max: 2n ** 64n - 1n }),
        ),
        {
          numRuns: 50,
          seed: 7,
        },
      )) {
        expect(BigInt.asUintN(64, env.yk_mix?.(a, b) as bigint)).toBe(mix(a, b));
        expect(Number(env.yk_digits?.(a))).toBe(String(a).length);
      }
    },
    900_000,
  );
});

describe.skipIf(!hasClang)("raise() given roots", () => {
  it("a root no file defines with external linkage is refused, not dropped", () => {
    const file = join(work, "roots.c");
    writeFileSync(
      file,
      "static int yk_inner(int x) { return x + 1; }\nint yk_outer(int x) { return yk_inner(x); }\n",
    );
    const r = raise({ kind: "c", files: [file], roots: ["yk_outer", "yk_inner", "yk_nowhere"] });
    expect(r.functions.map((f) => f.name)).toContain("yk_outer");
    expect(r.refused.map((x) => x.name).sort()).toEqual(["yk_inner", "yk_nowhere"]);
    expect(r.refused[0]?.reason).toMatch(/no file defines it with external linkage/);
  }, 900_000);

  it("a file that does not compile is named with clang's first error", () => {
    // (QuickJS without its -DCONFIG_VERSION: the error says what is missing.)
    const file = join(work, "broken.c");
    writeFileSync(
      file,
      "int yk_ok(int x) { return x; }\nconst char *yk_v(void) { return VERSION; }\n",
    );
    expect(() => raise({ kind: "c", files: [file] })).toThrow(
      /clang could not compile .*broken\.c: .*error: use of undeclared identifier 'VERSION'/,
    );
  }, 900_000);

  it("a path with no compilation database says how to give the project's flags", () => {
    // (llhttp's src/api.c includes "llhttp.h", which is in ../include: not guessed.)
    const dir = join(work, "noflags");
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "include"), { recursive: true });
    writeFileSync(join(dir, "include", "lib.h"), "int lib(int x);\n");
    writeFileSync(join(dir, "src", "lib.c"), '#include "lib.h"\nint lib(int x) { return x; }\n');
    for (const p of [dir, join(dir, "src", "lib.c")])
      expect(() => raisePath(p)).toThrow(
        /clang could not compile .*lib\.c: .*'lib\.h' file not found.*give a compile_commands\.json/,
      );
  }, 900_000);
});
