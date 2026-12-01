// SPDX-License-Identifier: Apache-2.0
/**
 * Regenerates src/__fixtures__/rust-core1 (DEC-DUC-COMPILED-IR-001, #1517), a maintainer step that
 * CI never runs. It needs rustc with rust-src (`rustup component add rust-src`), cargo and clang.
 *
 *   npx tsx scripts/rust-ir-fixture.ts
 *
 * 1. Builds the crate with core from source, emitting each crate's LLVM IR (`-Zbuild-std`, on
 *    stable through RUSTC_BOOTSTRAP).
 * 2. Cuts the IR to what the four exported functions reach (llvmClosure): closure.ll.
 * 3. Runs rustc's own build on the generated inputs (gen-inputs.mjs) through driver.c:
 *    expected.txt, what raise-llvm.test.ts compares the C with.
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { llvmClosure } from "../src/raise-llvm.js";

const fixture = join(import.meta.dirname, "../src/__fixtures__/rust-core1");
const work = mkdtempSync(join(tmpdir(), "yakcc-rust-ir-"));
cpSync(join(fixture, "Cargo.toml"), join(work, "Cargo.toml"));
cpSync(join(fixture, "src"), join(work, "src"), { recursive: true });
const target = "x86_64-unknown-linux-gnu";
execFileSync(
  "cargo",
  [
    "build",
    "-Zbuild-std=core,compiler_builtins",
    "-Zbuild-std-features=compiler-builtins-mem",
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
  .filter((f) => f.endsWith(".ll"))
  .sort()
  .map((f) => readFileSync(join(deps, f), "utf8"));
writeFileSync(
  join(fixture, "closure.ll"),
  llvmClosure(ir, ["yk_count_words", "yk_sort_desc", "yk_mulmod", "yk_format"]),
);
const inputs = execFileSync("node", [join(fixture, "gen-inputs.mjs")]);
writeFileSync(join(fixture, "inputs.txt"), inputs);
const ref = join(work, "ref");
execFileSync("clang", [
  "-O0",
  join(fixture, "driver.c"),
  join(work, "target", target, "debug", "libcore1.a"),
  "-o",
  ref,
]);
writeFileSync(join(fixture, "expected.txt"), execFileSync(ref, { input: inputs }));
