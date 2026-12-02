// SPDX-License-Identifier: Apache-2.0
/**
 * rollup's parser, raised from its Rust through LLVM IR, against rollup's own addon (#1517,
 * DEC-DUC-COMPILED-IR-001): a maintainer check that CI never runs. It needs git, rustc with rust-src,
 * cargo and clang, and network for rollup's source and its crates.
 *
 *   npx tsx scripts/rollup-parse-check.ts [files...]
 *
 * 1. Checks out rollup's `rust/` at the version of the installed `@rollup/rollup-linux-x64-gnu`.
 * 2. Builds `parse_ast` behind a C entry (`yk_parse_ast`) with std from source, emitting IR.
 * 3. Cuts the IR to what the entry reaches (with rustc's allocator shim) and writes it as C.
 * 4. Compiles the C with rollup-driver.c and runs both it and the addon on the files (by default
 *    yakcc's built `dist/*.js` and its `.mjs` scripts): each AST buffer's length and hash must agree.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { llvmClosure, llvmToC, rustAllocatorShim } from "../src/raise-llvm.js";

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const require = createRequire(join(root, "package.json"));
const addonPkg = dirname(
  require.resolve("@rollup/rollup-linux-x64-gnu/package.json", {
    paths: [join(root, "node_modules/.pnpm/node_modules")],
  }),
);
const version = (
  JSON.parse(readFileSync(join(addonPkg, "package.json"), "utf8")) as { version: string }
).version;
const work = mkdtempSync(join(tmpdir(), "yakcc-rollup-"));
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
  "https://github.com/rollup/rollup.git",
  "rollup",
]);
run("git", ["sparse-checkout", "set", "rust"], join(work, "rollup"));
const crate = join(work, "rparse");
mkdirSync(join(crate, "src"), { recursive: true });
writeFileSync(
  join(crate, "Cargo.toml"),
  `[package]
name = "rparse"
version = "0.1.0"
edition = "2021"
[lib]
crate-type = ["staticlib"]
[dependencies]
parse_ast = { path = "${join(work, "rollup/rust/parse_ast")}" }
[profile.dev]
panic = "abort"
opt-level = 0
debug = false
`,
);
writeFileSync(
  join(crate, "src/lib.rs"),
  `/// rollup's parse_ast on UTF-8 code: the AST buffer's length, written to out if it fits.
#[no_mangle]
pub extern "C" fn yk_parse_ast(p: *const u8, n: usize, flags: u32, out: *mut u8, cap: usize) -> usize {
    let code = String::from_utf8_lossy(unsafe { std::slice::from_raw_parts(p, n) }).into_owned();
    let buf = parse_ast::parse_ast(code, flags & 1 != 0, flags & 2 != 0);
    if buf.len() <= cap { unsafe { std::ptr::copy_nonoverlapping(buf.as_ptr(), out, buf.len()) }; }
    buf.len()
}
`,
);
writeFileSync(join(crate, "Cargo.lock"), readFileSync(join(work, "rollup/rust/Cargo.lock")));
const target = "x86_64-unknown-linux-gnu";
run("cargo", ["build", "-Zbuild-std=core,alloc,std,panic_abort", "--target", target], crate, {
  ...process.env,
  RUSTC_BOOTSTRAP: "1",
  RUSTFLAGS: "--emit=llvm-ir,link",
});
const deps = join(crate, "target", target, "debug", "deps");
const ir = readdirSync(deps)
  .filter((f) => f.endsWith(".ll"))
  .sort()
  .map((f) => readFileSync(join(deps, f), "utf8"));
const raised = llvmToC(llvmClosure([...ir, rustAllocatorShim(ir)], ["yk_parse_ast"]));
console.log(`${raised.defined.length} functions written as C, ${raised.refused.size} refused`);
for (const [n, why] of raised.refused) console.log(`  refused ${n}: ${why}`);
writeFileSync(join(work, "parse.cc"), raised.source);
run("clang++", ["-std=c++20", "-O0", "-w", "-c", "parse.cc", "-o", "parse.o"]);
run("clang", ["-O0", "-c", join(import.meta.dirname, "rollup-driver.c"), "-o", "driver.o"]);
run("clang++", ["driver.o", "parse.o", "-lpthread", "-ldl", "-lm", "-o", "parse"]);

const files =
  process.argv.length > 2
    ? process.argv.slice(2)
    : execFileSync(
        "sh",
        [
          "-c",
          "ls packages/*/dist/*.js; find packages scripts -path '*/node_modules' -prune -o -name '*.mjs' -print",
        ],
        { cwd: root, encoding: "utf8" },
      )
        .split("\n")
        .filter(Boolean)
        .sort();
const { parse } = require(join(addonPkg, "rollup.linux-x64-gnu.node")) as {
  parse: (code: string, ret: boolean, jsx: boolean) => Uint8Array;
};
const fnv = (b: Uint8Array): string => {
  let h = 1469598103934665603n;
  for (const x of b) h = ((h ^ BigInt(x)) * 1099511628211n) & 0xffffffffffffffffn;
  return h.toString(16).padStart(16, "0");
};
const want = files.map((f) => {
  const buf = parse(readFileSync(join(root, f), "utf8"), false, false);
  return `${buf.length} ${fnv(buf)} ${f}`;
});
const got = execFileSync("sh", ["-c", `ulimit -s unlimited; ${join(work, "parse")}`], {
  cwd: root,
  input: `${files.join("\n")}\n`,
  encoding: "utf8",
  maxBuffer: 1 << 26,
})
  .split("\n")
  .filter(Boolean);
const differ = want.filter((w, i) => got[i] !== w);
console.log(
  `${files.length - differ.length} of ${files.length} files: the same AST buffer as rollup's addon`,
);
for (const d of differ.slice(0, 10)) console.log(`  differs: ${d}`);
process.exitCode = differ.length === 0 ? 0 : 1;
