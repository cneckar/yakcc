// SPDX-License-Identifier: Apache-2.0
/**
 * rolldown's `transformSync` (oxc's TS → JS, what vitest runs on every module), raised from its Rust
 * through LLVM IR, against rolldown's own addon (#1517, DEC-DUC-COMPILED-IR-001): a maintainer
 * check that CI never runs. It needs git, rustup's stable toolchain with rust-src, cargo, clang,
 * about 20 GB of disk and network for rolldown's source and its crates.
 *
 *   npx tsx scripts/rolldown-transform-check.ts [files...]
 *
 * 1. Checks out rolldown's `crates/` at the version of the installed `rolldown`.
 * 2. Builds `enhanced_transform_sync` behind a C entry (`yk_transform`, crate `yk_transform` in
 *    rolldown's workspace) with `{ tsconfig: false, sourcemap: false }` and std from source.
 * 3. Cuts the IR to what the entry reaches (with rustc's allocator shim) and writes it as C.
 * 4. Compiles the C with a small driver, links mimalloc (rolldown's global allocator, which is C),
 *    and runs both it and `rolldown/utils`' `transformSync` on the files (by default yakcc's
 *    `packages/` TypeScript, without fixtures, vendored code and `.d.ts`): each output's length
 *    and hash must agree.
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { llvmClosure, llvmToC, rustAllocatorShim } from "../src/raise-llvm.js";

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const require = createRequire(join(root, "package.json"));
const pkg = dirname(
  require.resolve("rolldown/package.json", {
    paths: [join(root, "node_modules/.pnpm/node_modules")],
  }),
);
const version = (JSON.parse(readFileSync(join(pkg, "package.json"), "utf8")) as { version: string })
  .version;
const work = mkdtempSync(join(tmpdir(), "yakcc-rolldown-"));
const run = (
  cmd: string,
  args: string[],
  cwd = work,
  env: NodeJS.ProcessEnv = process.env,
): void => {
  execFileSync(cmd, args, { cwd, stdio: "inherit", env });
};

run("git", [
  "clone",
  "-q",
  "--depth",
  "1",
  "--branch",
  `v${version}`,
  "--filter=blob:none",
  "--sparse",
  "https://github.com/rolldown/rolldown.git",
  "rolldown",
]);
const src = join(work, "rolldown");
run("git", ["sparse-checkout", "set", "crates", "tasks"], src);
// The workspace's dev profile, as the IR wants it: no debug info, panics abort.
const manifest = readFileSync(join(src, "Cargo.toml"), "utf8");
writeFileSync(
  join(src, "Cargo.toml"),
  manifest.replace(
    /\[profile\.dev\]\n(?:#.*\n)*debug = .*\n/,
    '[profile.dev]\ndebug = false\npanic = "abort"\nopt-level = 0\n',
  ),
);
const crate = join(src, "crates/yk_transform");
mkdirSync(join(crate, "src"), { recursive: true });
writeFileSync(
  join(crate, "Cargo.toml"),
  `[package]
name = "yk_transform"
version = "0.1.0"
publish = false
edition.workspace = true
[lib]
crate-type = ["staticlib"]
[dependencies]
rolldown_binding = { path = "../rolldown_binding" }
napi = { workspace = true }
`,
);
writeFileSync(
  join(crate, "src/lib.rs"),
  `//! rolldown's \`transformSync\` (oxc's transform), behind a C entry, for yakcc's check (#1517).
use napi::Either;
use rolldown_binding::options::binding_transform_options::BindingEnhancedTransformOptions;

/// The transformed code's length (written to out if it fits), or usize::MAX on an error.
#[unsafe(no_mangle)]
pub extern "C" fn yk_transform(name: *const u8, name_len: usize, p: *const u8, n: usize, out: *mut u8, cap: usize) -> usize {
  let filename = String::from_utf8_lossy(unsafe { std::slice::from_raw_parts(name, name_len) }).into_owned();
  let code = String::from_utf8_lossy(unsafe { std::slice::from_raw_parts(p, n) }).into_owned();
  let options = BindingEnhancedTransformOptions { tsconfig: Some(Either::A(false)), sourcemap: Some(false), ..Default::default() };
  match rolldown_binding::transform::enhanced_transform_sync(filename, code, Some(options), None, false) {
    Ok(r) if r.errors.is_empty() => {
      let s = r.code;
      if s.len() <= cap { unsafe { std::ptr::copy_nonoverlapping(s.as_ptr(), out, s.len()) }; }
      s.len()
    }
    _ => usize::MAX,
  }
}
`,
);
const target = "x86_64-unknown-linux-gnu";
run(
  "cargo",
  ["build", "-p", "yk_transform", "-Zbuild-std=core,alloc,std,panic_abort", "--target", target],
  src,
  {
    ...process.env,
    RUSTUP_TOOLCHAIN: "stable",
    RUSTC_BOOTSTRAP: "1",
    RUSTFLAGS: "--emit=llvm-ir,link",
  },
);
const debug = join(src, "target", target, "debug");
const deps = join(debug, "deps");
const ir = readdirSync(deps)
  .filter((f) => f.endsWith(".ll"))
  .sort()
  .map((f) => readFileSync(join(deps, f), "utf8"));
const raised = llvmToC(llvmClosure([...ir, rustAllocatorShim(ir)], ["yk_transform"]));
console.log(`${raised.defined.length} functions written as C, ${raised.refused.size} refused`);
for (const [n, why] of raised.refused) console.log(`  refused ${n}: ${why}`);
writeFileSync(join(work, "transform.cc"), raised.source);
writeFileSync(
  join(work, "driver.c"),
  `#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
size_t yk_transform(const uint8_t* name, size_t name_len, const uint8_t* p, size_t n, uint8_t* out, size_t cap);
/* Paths on stdin; for each, the output's length and FNV-1a hash, or ERR. */
int main(void) {
  char path[4096];
  while (fgets(path, sizeof path, stdin)) {
    path[strcspn(path, "\\n")] = 0;
    FILE* f = fopen(path, "rb");
    if (!f) { printf("? %s\\n", path); continue; }
    fseek(f, 0, SEEK_END); long n = ftell(f); fseek(f, 0, SEEK_SET);
    uint8_t* code = malloc(n + 1);
    if (fread(code, 1, n, f) != (size_t)n) n = 0;
    fclose(f);
    size_t len = yk_transform((const uint8_t*)path, strlen(path), code, n, 0, 0);
    if (len == (size_t)-1) { printf("ERR %s\\n", path); free(code); continue; }
    uint8_t* out = malloc(len + 1);
    yk_transform((const uint8_t*)path, strlen(path), code, n, out, len);
    uint64_t h = 1469598103934665603ull;
    for (size_t i = 0; i < len; i++) { h ^= out[i]; h *= 1099511628211ull; }
    printf("%zu %016llx %s\\n", len, (unsigned long long)h, path);
    free(code); free(out);
  }
  return 0;
}
`,
);
const mimalloc = readdirSync(join(debug, "build"))
  .filter((d) => d.startsWith("libmimalloc-sys"))
  .map((d) => join(debug, "build", d, "out/build/libmimalloc-debug.a"))
  .find((a) => existsSync(a));
if (mimalloc === undefined) throw new Error("mimalloc's archive was not built");
run("clang++", ["-std=c++20", "-O0", "-w", "-c", "transform.cc", "-o", "transform.o"]);
run("clang", ["-O0", "-c", "driver.c", "-o", "driver.o"]);
run("clang++", [
  "driver.o",
  "transform.o",
  mimalloc,
  "-lpthread",
  "-ldl",
  "-lm",
  "-o",
  "transform",
]);

const files =
  process.argv.length > 2
    ? process.argv.slice(2)
    : execFileSync("git", ["ls-files", "packages/**.ts"], { cwd: root, encoding: "utf8" })
        .split("\n")
        .filter((f) => f !== "" && !/__fixtures__|\/vendor\/|\.d\.ts$/.test(f))
        .sort();
const { transformSync } = (await import(
  pathToFileURL(require.resolve("rolldown/utils", { paths: [pkg] })).href
)) as {
  transformSync: (
    name: string,
    code: string,
    options: { tsconfig: false; sourcemap: false },
  ) => { code: string; errors: unknown[] };
};
const fnv = (b: Uint8Array): string => {
  let h = 1469598103934665603n;
  for (const x of b) h = ((h ^ BigInt(x)) * 1099511628211n) & 0xffffffffffffffffn;
  return h.toString(16).padStart(16, "0");
};
const want = files.map((f) => {
  const r = transformSync(f, readFileSync(join(root, f), "utf8"), {
    tsconfig: false,
    sourcemap: false,
  });
  if (r.errors.length > 0) return `ERR ${f}`;
  const b = Buffer.from(r.code, "utf8");
  return `${b.length} ${fnv(b)} ${f}`;
});
const got = execFileSync("sh", ["-c", `ulimit -s unlimited; ${join(work, "transform")}`], {
  cwd: root,
  input: `${files.join("\n")}\n`,
  encoding: "utf8",
  maxBuffer: 1 << 26,
})
  .split("\n")
  .filter(Boolean);
const differ = want.filter((w, i) => got[i] !== w);
console.log(
  `${files.length - differ.length} of ${files.length} files: the same output as rolldown's transformSync`,
);
for (const d of differ.slice(0, 10)) console.log(`  differs: ${d}`);
process.exitCode = differ.length === 0 ? 0 : 1;
