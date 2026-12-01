// SPDX-License-Identifier: Apache-2.0
/**
 * raise-llvm.ts on Rust's std (DEC-DUC-COMPILED-IR-001, #1517): a crate's two functions and the
 * 8,000 functions they reach in std, alloc and core, built from source. That includes Vec and
 * String, char case mapping, sort, BTreeMap and format!, the allocator, and std's panic and
 * backtrace machinery with its SIMD string search and thread-locals.
 *
 * The C computes what rustc's build computes, and lane:c's C front end raises every function.
 * The IR is vendored gzipped, cut to what the functions reach (scripts/rust-ir-fixture.ts).
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import { shaveCUnit } from "./raise-c.js";
import { llvmToC, parseModule } from "./raise-llvm.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const FIXTURE = fileURLToPath(new URL("./__fixtures__/rust-std1/", import.meta.url));
const IR = gunzipSync(readFileSync(join(FIXTURE, "closure.ll.gz"))).toString("utf8");
const scratch = mkdtempSync(join(tmpdir(), "yakcc-raise-llvm-std-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe.skipIf(!hasClang)("raise-llvm on std: the C computes what rustc's build computes", () => {
  const r = llvmToC(IR);
  const cc = join(scratch, "std1.cc");
  writeFileSync(cc, r.source);

  it("writes every function as C: vectors, thread-locals, weak symbols and rustc's allocator shim among them", () => {
    expect([...r.refused]).toEqual([]);
    expect(r.defined.length).toBe(parseModule(IR).functions.length);
    expect(r.defined.length).toBeGreaterThan(7000);
  });

  it("compiles and links with clang, and equals rustc's build on every generated input", () => {
    const obj = join(scratch, "std1.o");
    execFileSync("clang++", ["-std=c++20", "-O0", "-w", "-c", cc, "-o", obj], {
      maxBuffer: 1 << 26,
    });
    const drv = join(scratch, "driver.o");
    execFileSync("clang", ["-O0", "-c", join(FIXTURE, "driver.c"), "-o", drv]);
    const exe = join(scratch, "std1");
    execFileSync("clang++", ["-O0", drv, obj, "-lpthread", "-ldl", "-o", exe]);
    const got = execFileSync(exe, {
      input: readFileSync(join(FIXTURE, "inputs.txt")),
      timeout: 60_000,
    }).toString();
    const want = readFileSync(join(FIXTURE, "expected.txt"), "utf8");
    const g = got.split("\n");
    const w = want.split("\n");
    expect(g.length).toBe(w.length);
    for (let i = 0; i < w.length; i++) expect(g[i], `line ${i + 1}`).toBe(w[i]);
  }, 300_000);

  it("is raised to atoms by the C front end, every function", () => {
    const unit = shaveCUnit(cc, r.defined, ["-std=c++20"]);
    expect([...unit.refused].map(([n, why]) => `${n}: ${String(why)}`)).toEqual([]);
    for (const name of r.defined) expect(unit.atoms.has(name), name).toBe(true);
  }, 1_200_000);
});
