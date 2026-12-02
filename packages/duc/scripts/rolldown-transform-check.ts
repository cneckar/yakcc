// SPDX-License-Identifier: Apache-2.0
/**
 * rolldown's `transformSync` and `parseAst` (oxc's TS → JS and its parser, which vitest runs on every
 * module), raised from their Rust through LLVM IR, against rolldown's own addon (#1517,
 * DEC-DUC-COMPILED-IR-001): a maintainer check that CI never runs. It needs git, rustup's stable
 * toolchain with rust-src, cargo, clang, about 20 GB of disk and network for rolldown's source and
 * its crates.
 *
 *   npx tsx scripts/rolldown-transform-check.ts [files...]
 *
 * 1. Checks out rolldown's `crates/` at the version of the installed `rolldown`.
 * 2. Builds three C entries (crate `yk_transform` in rolldown's workspace), with std from source:
 *    - `yk_transform`: `{ tsconfig: false, sourcemap: false }`, the code alone;
 *    - `yk_transform_vite`: the call vitest makes through vite's `transformWithOxc` (tsconfig found
 *      from disk through a `TsconfigCache`, a source map, `target: "node18"`, development JSX,
 *      `lang` from the extension), the code and the map;
 *    - `yk_parse`: `parseAst` (oxc's parser, the program as JSON) as vite's `ssrTransformScript`
 *      calls it on each module it transformed.
 * 3. Cuts the IR to what the entries reach (with rustc's allocator shim) and writes it as C.
 * 4. Compiles the C with a small driver, links mimalloc (rolldown's global allocator, which is C),
 *    and runs both it and rolldown's addon on the files (by default yakcc's `packages/` TypeScript,
 *    without fixtures, vendored code and `.d.ts`, by absolute path as vite names them; the parse
 *    runs on vite's transform of each): for each entry, each output's length and hash must agree.
 * 5. Links a second driver, `transform-one`, one call per process, which
 *    `rolldown-binding-shim.cjs` calls in place of the addon's transform and parser under vitest.
 * 6. Raises `yk_builtin_plugin` (rolldown-builtin-plugins.rs: vite 8's built-in plugins, which
 *    resolve, load and transform each module natively, and the transform with other options) and
 *    links its driver, `plugins-lines`, which the shim answers those calls from.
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
import { dirname, extname, join, resolve } from "node:path";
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
oxc_transform_napi = { workspace = true }
rolldown_plugin = { path = "../rolldown_plugin" }
rolldown_common = { path = "../rolldown_common" }
rolldown_utils = { path = "../rolldown_utils" }
rolldown_plugin_vite_resolve = { path = "../rolldown_plugin_vite_resolve" }
rolldown_plugin_vite_json = { path = "../rolldown_plugin_vite_json" }
rolldown_plugin_vite_wasm_fallback = { path = "../rolldown_plugin_vite_wasm_fallback" }
rolldown_plugin_oxc_runtime = { path = "../rolldown_plugin_oxc_runtime" }
arcstr = { workspace = true }
futures = { workspace = true }
serde_json = { workspace = true }
anyhow = { workspace = true }
`,
);
// vite's built-in plugins and the general transform (rolldown-builtin-plugins.rs): `yk_builtin_plugin`.
writeFileSync(
  join(crate, "src/builtin_plugins.rs"),
  readFileSync(join(root, "packages/duc/scripts/rolldown-builtin-plugins.rs"), "utf8"),
);
writeFileSync(
  join(crate, "src/lib.rs"),
  `//! rolldown's \`transformSync\` (oxc's transform), behind a C entry, for yakcc's check (#1517).
use napi::Either;
use rolldown_binding::options::binding_transform_options::BindingEnhancedTransformOptions;

mod builtin_plugins;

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

thread_local! {
  /// vite keeps one tsconfig cache for the process.
  static TSCONFIGS: rolldown_binding::transform_cache::TsconfigCache =
    rolldown_binding::transform_cache::TsconfigCache::new(false);
}

/// The call vitest makes (vite's \`transformWithOxc\`): tsconfig found from disk through a cache,
/// a source map, \`target: "node18"\`, development JSX, \`lang\` from the extension. The output is
/// the code, then the map's mappings, names, sources and file, each after a NUL.
#[unsafe(no_mangle)]
pub extern "C" fn yk_transform_vite(
  name: *const u8,
  name_len: usize,
  p: *const u8,
  n: usize,
  out: *mut u8,
  cap: usize,
) -> usize {
  let filename = String::from_utf8_lossy(unsafe { std::slice::from_raw_parts(name, name_len) }).into_owned();
  let code = String::from_utf8_lossy(unsafe { std::slice::from_raw_parts(p, n) }).into_owned();
  let ext = std::path::Path::new(&filename).extension().and_then(|e| e.to_str()).unwrap_or("").to_string();
  let lang = match ext.as_str() {
    "cjs" | "mjs" => "js".to_string(),
    "cts" | "mts" => "ts".to_string(),
    e => e.to_string(),
  };
  let options = BindingEnhancedTransformOptions {
    lang: Some(lang),
    sourcemap: Some(true),
    target: Some(Either::A("node18".to_string())),
    jsx: Some(Either::B(oxc_transform_napi::JsxOptions {
      runtime: None,
      development: Some(true),
      throw_if_namespace: None,
      pure: None,
      import_source: None,
      pragma: None,
      pragma_frag: None,
      refresh: None,
    })),
    ..Default::default()
  };
  let r = TSCONFIGS.with(|cache| {
    rolldown_binding::transform::enhanced_transform_sync(filename, code, Some(options), Some(cache), false)
  });
  match r {
    Ok(r) if r.errors.is_empty() => {
      let mut s = r.code;
      if let Some(m) = r.map {
        s.push('\0');
        s.push_str(&m.mappings);
        s.push('\0');
        s.push_str(&m.names.join(","));
        s.push('\0');
        s.push_str(&m.sources.join(","));
        s.push('\0');
        s.push_str(m.file.as_deref().unwrap_or(""));
      }
      if s.len() <= cap {
        unsafe { std::ptr::copy_nonoverlapping(s.as_ptr(), out, s.len()) };
      }
      s.len()
    }
    _ => usize::MAX,
  }
}

/// rolldown's \`parseAst\` (oxc's parser, ESTree as JSON), as vite's \`ssrTransformScript\` calls it on
/// each transformed module: \`{ lang: "js", preserveParens: false }\`, file \`file.js\`. The output is
/// the program's JSON (with its fixes), or usize::MAX on an error.
#[unsafe(no_mangle)]
pub extern "C" fn yk_parse(p: *const u8, n: usize, out: *mut u8, cap: usize) -> usize {
  let code = String::from_utf8_lossy(unsafe { std::slice::from_raw_parts(p, n) }).into_owned();
  let options = rolldown_binding::oxc_parser_napi::ParserOptions {
    lang: Some("js".to_string()),
    preserve_parens: Some(false),
    ..Default::default()
  };
  let mut r = rolldown_binding::oxc_parser_napi::parse_sync("file.js".to_string(), code, Some(options));
  if !r.errors().is_empty() {
    return usize::MAX;
  }
  let s = r.get_program();
  if s.len() <= cap {
    unsafe { std::ptr::copy_nonoverlapping(s.as_ptr(), out, s.len()) };
  }
  s.len()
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
const raised = llvmToC(
  llvmClosure([...ir, rustAllocatorShim(ir)], ["yk_transform", "yk_transform_vite", "yk_parse"]),
);
console.log(`${raised.defined.length} functions written as C, ${raised.refused.size} refused`);
for (const [n, why] of raised.refused) console.log(`  refused ${n}: ${why}`);
writeFileSync(join(work, "transform.cc"), raised.source);
writeFileSync(
  join(work, "driver.c"),
  `#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
typedef size_t (*entry)(const uint8_t* name, size_t name_len, const uint8_t* p, size_t n, uint8_t* out, size_t cap);
size_t yk_transform(const uint8_t*, size_t, const uint8_t*, size_t, uint8_t*, size_t);
size_t yk_transform_vite(const uint8_t*, size_t, const uint8_t*, size_t, uint8_t*, size_t);
size_t yk_parse(const uint8_t*, size_t, uint8_t*, size_t);
static size_t parse(const uint8_t* name, size_t name_len, const uint8_t* p, size_t n, uint8_t* out, size_t cap) {
  return yk_parse(p, n, out, cap);
}
/* Paths on stdin; for each, the output's length and FNV-1a hash, or ERR. "vite" or "parse" picks that entry. */
int main(int argc, char** argv) {
  const char* mode = argc > 1 ? argv[1] : "";
  entry yk = strcmp(mode, "vite") == 0 ? yk_transform_vite : strcmp(mode, "parse") == 0 ? parse : yk_transform;
  char path[4096];
  while (fgets(path, sizeof path, stdin)) {
    path[strcspn(path, "\\n")] = 0;
    FILE* f = fopen(path, "rb");
    if (!f) { printf("? %s\\n", path); continue; }
    fseek(f, 0, SEEK_END); long n = ftell(f); fseek(f, 0, SEEK_SET);
    uint8_t* code = malloc(n + 1);
    if (fread(code, 1, n, f) != (size_t)n) n = 0;
    fclose(f);
    size_t len = yk((const uint8_t*)path, strlen(path), code, n, 0, 0);
    if (len == (size_t)-1) { printf("ERR %s\\n", path); free(code); continue; }
    uint8_t* out = malloc(len + 1);
    yk((const uint8_t*)path, strlen(path), code, n, out, len);
    uint64_t h = 1469598103934665603ull;
    for (size_t i = 0; i < len; i++) { h ^= out[i]; h *= 1099511628211ull; }
    printf("%zu %016llx %s\\n", len, (unsigned long long)h, path);
    free(code); free(out);
  }
  return 0;
}
`,
);
// One call per process, for rolldown-binding-shim.cjs: `transform-one vite <filename>` or
// `transform-one parse`, the code on stdin, the entry's output on stdout, exit 2 on an error. The
// call runs on a thread with a large stack, as the comparison runs under `ulimit -s unlimited`.
writeFileSync(
  join(work, "one.c"),
  `#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
size_t yk_transform_vite(const uint8_t*, size_t, const uint8_t*, size_t, uint8_t*, size_t);
size_t yk_parse(const uint8_t*, size_t, uint8_t*, size_t);
static int argc_; static char** argv_; static int status;
static void* run(void* unused) {
  size_t cap = 1 << 16, n = 0, r;
  uint8_t* code = malloc(cap);
  while ((r = fread(code + n, 1, cap - n, stdin)) > 0) { n += r; if (n == cap) { cap *= 2; code = realloc(code, cap); } }
  int vite = strcmp(argv_[1], "vite") == 0;
  const char* name = argc_ > 2 ? argv_[2] : "";
  size_t len = vite ? yk_transform_vite((const uint8_t*)name, strlen(name), code, n, 0, 0) : yk_parse(code, n, 0, 0);
  if (len == (size_t)-1) { status = 2; return 0; }
  uint8_t* out = malloc(len + 1);
  if (vite) yk_transform_vite((const uint8_t*)name, strlen(name), code, n, out, len); else yk_parse(code, n, out, len);
  fwrite(out, 1, len, stdout);
  return 0;
}
int main(int argc, char** argv) {
  if (argc < 2) return 3;
  argc_ = argc; argv_ = argv;
  pthread_attr_t a; pthread_attr_init(&a); pthread_attr_setstacksize(&a, (size_t)1 << 30);
  pthread_t t; pthread_create(&t, &a, run, 0); pthread_join(t, 0);
  return status;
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
run("clang", ["-O0", "-c", "one.c", "-o", "one.o"]);
run("clang++", [
  "one.o",
  "transform.o",
  mimalloc,
  "-lpthread",
  "-ldl",
  "-lm",
  "-o",
  "transform-one",
]);

// vite's built-in plugins and the general transform, `yk_builtin_plugin`'s closure raised on its own:
// `plugins-lines` reads its JSON lines on stdin and writes one answer per line (ERR on an error).
const plugins = llvmToC(llvmClosure([...ir, rustAllocatorShim(ir)], ["yk_builtin_plugin"]));
console.log(
  `built-in plugins: ${plugins.defined.length} functions written as C, ${plugins.refused.size} refused`,
);
for (const [n, why] of plugins.refused) console.log(`  refused ${n}: ${why}`);
writeFileSync(join(work, "plugins.cc"), plugins.source);
writeFileSync(
  join(work, "lines.c"),
  `#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
size_t yk_builtin_plugin(const uint8_t*, size_t, uint8_t*, size_t);
static void* run(void* unused) {
  size_t cap = 1 << 26; char* line = malloc(cap); size_t n;
  size_t ocap = 1 << 20; uint8_t* out = malloc(ocap);
  while (fgets(line, cap, stdin)) {
    n = strcspn(line, "\\n"); line[n] = 0;
    size_t len = yk_builtin_plugin((const uint8_t*)line, n, out, ocap);
    if (len == (size_t)-1) { puts("ERR"); fflush(stdout); continue; }
    if (len > ocap) { ocap = len; out = realloc(out, ocap); yk_builtin_plugin((const uint8_t*)line, n, out, ocap); }
    fwrite(out, 1, len, stdout); putchar('\\n'); fflush(stdout);
  }
  return 0;
}
int main(void) {
  pthread_attr_t a; pthread_attr_init(&a); pthread_attr_setstacksize(&a, (size_t)1 << 30);
  pthread_t t; pthread_create(&t, &a, run, 0); pthread_join(t, 0);
  return 0;
}
`,
);
run("clang++", ["-std=c++20", "-O0", "-w", "-c", "plugins.cc", "-o", "plugins.o"]);
run("clang", ["-O0", "-c", "lines.c", "-o", "lines.o"]);
run("clang++", [
  "lines.o",
  "plugins.o",
  mimalloc,
  "-lpthread",
  "-ldl",
  "-lm",
  "-o",
  "plugins-lines",
]);

const files =
  process.argv.length > 2
    ? process.argv.slice(2).map((f) => resolve(f))
    : execFileSync("git", ["ls-files", "packages/**.ts"], { cwd: root, encoding: "utf8" })
        .split("\n")
        .filter((f) => f !== "" && !/__fixtures__|\/vendor\/|\.d\.ts$/.test(f))
        .sort()
        .map((f) => join(root, f));
type Result = {
  code: string;
  errors: unknown[];
  map?: { mappings: string; names: string[]; sources: string[]; file?: string };
};
const { transformSync, TsconfigCache } = (await import(
  pathToFileURL(require.resolve("rolldown/utils", { paths: [pkg] })).href
)) as {
  transformSync: (name: string, code: string, options: object, cache?: unknown) => Result;
  TsconfigCache: new () => unknown;
};
// parseAst's program as the addon returns it, JSON before rolldown's JS reads it.
const addon = createRequire(join(pkg, "package.json"))("@rolldown/binding-linux-x64-gnu") as {
  parseSync: (
    name: string,
    code: string,
    options: object,
  ) => { program: string; errors: unknown[] };
};
const fnv = (b: Uint8Array): string => {
  let h = 1469598103934665603n;
  for (const x of b) h = ((h ^ BigInt(x)) * 1099511628211n) & 0xffffffffffffffffn;
  return h.toString(16).padStart(16, "0");
};
const line = (f: string, errors: unknown[], s: string): string => {
  if (errors.length > 0) return `ERR ${f}`;
  const b = Buffer.from(s, "utf8");
  return `${b.length} ${fnv(b)} ${f}`;
};
const withMap = (r: Result): string =>
  r.map
    ? `${r.code}\0${r.map.mappings}\0${r.map.names.join(",")}\0${r.map.sources.join(",")}\0${r.map.file ?? ""}`
    : r.code;
const cache = new TsconfigCache();
const lang = (f: string): string => {
  const ext = extname(f).slice(1);
  return ext === "cjs" || ext === "mjs" ? "js" : ext === "cts" || ext === "mts" ? "ts" : ext;
};
const vite = (f: string): Result =>
  transformSync(
    f,
    readFileSync(f, "utf8"),
    { target: "node18", jsx: { development: true }, sourcemap: true, lang: lang(f) },
    cache,
  );
// vite's ssrTransformScript parses each module vite transformed: the parse runs on those outputs.
const jsDir = join(work, "js");
mkdirSync(jsDir);
const jsFiles = files.map((f, i) => {
  const js = join(jsDir, `${String(i).padStart(5, "0")}.js`);
  writeFileSync(js, vite(f).code);
  return js;
});
const calls: [string, string, string[], (f: string) => string][] = [
  [
    "",
    "transformSync { tsconfig: false, sourcemap: false }",
    files,
    (f) => {
      const r = transformSync(f, readFileSync(f, "utf8"), { tsconfig: false, sourcemap: false });
      return line(f, r.errors, r.code);
    },
  ],
  [
    "vite",
    "transformSync as vite calls it (tsconfig, source map, node18)",
    files,
    (f) => {
      const r = vite(f);
      return line(f, r.errors, withMap(r));
    },
  ],
  [
    "parse",
    "parseAst on vite's outputs",
    jsFiles,
    (f) => {
      const r = addon.parseSync("file.js", readFileSync(f, "utf8"), {
        lang: "js",
        preserveParens: false,
      });
      return line(f, r.errors, r.program);
    },
  ],
];
let failed = 0;
for (const [arg, what, inputs, call] of calls) {
  const want = inputs.map(call);
  const got = execFileSync("sh", ["-c", `ulimit -s unlimited; ${join(work, "transform")} ${arg}`], {
    cwd: root,
    input: `${inputs.join("\n")}\n`,
    encoding: "utf8",
    maxBuffer: 1 << 26,
  })
    .split("\n")
    .filter(Boolean);
  const differ = want.filter((w, i) => got[i] !== w);
  failed += differ.length;
  console.log(
    `${what}: ${inputs.length - differ.length} of ${inputs.length} the same as rolldown's addon`,
  );
  for (const d of differ.slice(0, 10)) console.log(`  differs: ${d}`);
}
console.log(
  `vitest with these entries in place of the addon's (rolldown-binding-shim.cjs):\n  YK_ROLLDOWN_ONE=${join(work, "transform-one")} YK_ROLLDOWN_PLUGINS=${join(work, "plugins-lines")} NODE_OPTIONS="--require ${join(root, "packages/duc/scripts/rolldown-binding-shim.cjs")}" npx vitest run --configLoader runner`,
);
process.exitCode = failed === 0 ? 0 : 1;
