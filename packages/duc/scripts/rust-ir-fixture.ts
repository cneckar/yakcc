// SPDX-License-Identifier: Apache-2.0
/**
 * Regenerates the Rust fixtures of raise-llvm (DEC-DUC-COMPILED-IR-001, #1517), a maintainer step
 * that CI never runs. It needs rustc with rust-src (`rustup component add rust-src`), cargo and clang.
 *
 *   npx tsx scripts/rust-ir-fixture.ts [rust-core1|rust-std1]
 *
 * For each fixture (src/__fixtures__/<name>):
 * 1. Builds the crate with its standard library from source, emitting each crate's LLVM IR
 *    (`-Zbuild-std`, on stable through RUSTC_BOOTSTRAP).
 * 2. Cuts the IR to what the exported functions reach (llvmClosure), with rustc's allocator shim
 *    for std: closure.ll, or closure.ll.gz for a large one.
 * 3. Runs rustc's own build on the generated inputs (gen-inputs.mjs) through driver.c:
 *    expected.txt, what the test compares the C with.
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { llvmClosure, rustAllocatorShim } from "../src/raise-llvm.js";

const FIXTURES: Record<
  string,
  { std: string; features?: string; entries: string[]; gzip: boolean }
> = {
  "rust-core1": {
    std: "core,compiler_builtins",
    features: "compiler-builtins-mem",
    entries: ["yk_count_words", "yk_sort_desc", "yk_mulmod", "yk_format"],
    gzip: false,
  },
  "rust-std1": {
    std: "core,alloc,std,panic_abort",
    entries: ["yk_std_words", "yk_std_counts"],
    gzip: true,
  },
};

for (const name of process.argv.length > 2 ? process.argv.slice(2) : Object.keys(FIXTURES)) {
  const f = FIXTURES[name];
  if (f === undefined) throw new Error(`no fixture ${name}`);
  const fixture = join(import.meta.dirname, "../src/__fixtures__", name);
  const work = mkdtempSync(join(tmpdir(), "yakcc-rust-ir-"));
  cpSync(join(fixture, "Cargo.toml"), join(work, "Cargo.toml"));
  cpSync(join(fixture, "src"), join(work, "src"), { recursive: true });
  const target = "x86_64-unknown-linux-gnu";
  execFileSync(
    "cargo",
    [
      "build",
      `-Zbuild-std=${f.std}`,
      ...(f.features !== undefined ? [`-Zbuild-std-features=${f.features}`] : []),
      "--target",
      target,
    ],
    {
      cwd: work,
      stdio: "inherit",
      env: { ...process.env, RUSTC_BOOTSTRAP: "1", RUSTFLAGS: "--emit=llvm-ir,link" },
    },
  );
  const deps = join(work, "target", target, "debug", "deps");
  const ir = readdirSync(deps)
    .filter((x) => x.endsWith(".ll"))
    .sort()
    .map((x) => readFileSync(join(deps, x), "utf8"));
  const closure = llvmClosure([...ir, rustAllocatorShim(ir)], f.entries);
  if (f.gzip) writeFileSync(join(fixture, "closure.ll.gz"), gzipSync(closure, { level: 9 }));
  else writeFileSync(join(fixture, "closure.ll"), closure);
  const inputs = execFileSync("node", [join(fixture, "gen-inputs.mjs")]);
  writeFileSync(join(fixture, "inputs.txt"), inputs);
  const ref = join(work, "ref");
  const lib = join(work, "target", target, "debug", `lib${name.replace("rust-", "")}.a`);
  execFileSync("clang", ["-O0", join(fixture, "driver.c"), lib, "-lpthread", "-ldl", "-o", ref]);
  writeFileSync(join(fixture, "expected.txt"), execFileSync(ref, { input: inputs }));
}
