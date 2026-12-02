// SPDX-License-Identifier: Apache-2.0
/**
 * es-module-lexer from its C source, against the wasm vite bundles (#1517): a maintainer check that
 * CI never runs. vite's import analysis lexes every module vitest loads with es-module-lexer, whose
 * wasm is built from one C file. It needs git, npm, clang and network.
 *
 *   npx tsx scripts/es-module-lexer-check.ts [files...]
 *
 * 1. Reads the es-module-lexer version vite's bundle names, and checks out its `src/lexer.c`.
 * 2. Shaves `lexer.c` with the C front end (`shaveCUnit`): every function must be an atom.
 * 3. Compiles `lexer.c` natively with a driver that prints each module's records (imports: type,
 *    start, end, statement start and end, dynamic, assertion; exports: start, end, local start and
 *    end; facade; module syntax), and compares them with that version's npm build (its wasm).
 *
 * The modules are what vite's import analysis sees: vite's transform (`transformSync` as vite calls
 * it) of the files, by default yakcc's `packages/` TypeScript without fixtures, vendored code and
 * `.d.ts`.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { shaveCUnit } from "../src/raise-c.js";

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const require = createRequire(join(root, "package.json"));
// The vite vitest runs on (another vite may be hoisted, as astro's).
const vitest = dirname(
  require.resolve("vitest/package.json", { paths: [join(root, "packages/duc")] }),
);
const vite = dirname(require.resolve("vite/package.json", { paths: [vitest] }));
const bundle = readFileSync(join(vite, "dist/node/chunks/node.js"), "utf8");
const version = /es-module-lexer@([0-9.]+)\/node_modules\/es-module-lexer\/dist\/lexer\.js/.exec(
  bundle,
)?.[1];
if (version === undefined) throw new Error("vite's bundle names no es-module-lexer");
const work = mkdtempSync(join(tmpdir(), "yakcc-esml-"));
const run = (cmd: string, args: string[], cwd = work): void => {
  execFileSync(cmd, args, { cwd, stdio: "inherit" });
};
run("git", [
  "clone",
  "-q",
  "--depth",
  "1",
  "--branch",
  version,
  "https://github.com/guybedford/es-module-lexer.git",
  "src",
]);
run("npm", ["pack", "-q", `es-module-lexer@${version}`]);
run("tar", ["xzf", `es-module-lexer-${version}.tgz`]);
const lexerC = join(work, "src/src/lexer.c");
const flags = ["-Wno-logical-op-parentheses", "-Wno-parentheses"];

run("clang", ["-std=c11", "-O0", "-w", "-c", lexerC, "-o", "lexer.o"]);
const names = execFileSync("nm", ["--defined-only", "lexer.o"], { cwd: work, encoding: "utf8" })
  .split("\n")
  .map((l) => l.split(" "))
  .filter((p) => p[1] === "T")
  .map((p) => p[2] as string);
const unit = shaveCUnit(lexerC, names, ["-std=c11", ...flags], "clang", "lexer.c");
const atoms = names.filter((n) => unit.atoms.has(n)).length;
console.log(`lexer.c: ${atoms} of ${names.length} functions atoms`);
for (const [n, why] of unit.refused) console.log(`  refused ${n}: ${why}`);

writeFileSync(
  join(work, "driver.c"),
  `#include <stdint.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
typedef unsigned short char16_t;
unsigned char __heap_base;
void setSource(void* ptr);
const char16_t* sa(uint32_t utf16Len);
bool parse(void);
uint32_t e(void), is(void), ie(void), ss(void), se(void), it(void), ai(void), id(void), ip(void), es(void), ee(void);
int32_t els(void), ele(void);
bool ri(void), re(void), f(void), ms(void);
/* Paths on stdin; per file, the lexer's records over its UTF-16 code units (as a JS string). */
int main(void) {
  static char path[4096];
  uint16_t* mem = malloc((size_t)1 << 28);
  while (fgets(path, sizeof path, stdin)) {
    path[strcspn(path, "\\n")] = 0;
    FILE* fp = fopen(path, "rb");
    if (!fp) { printf("? %s\\n", path); continue; }
    fseek(fp, 0, SEEK_END); long n = ftell(fp); fseek(fp, 0, SEEK_SET);
    unsigned char* u = malloc(n + 1);
    if (fread(u, 1, n, fp) != (size_t)n) n = 0;
    fclose(fp);
    uint16_t* w = malloc((n + 1) * 4);
    size_t len = 0;
    for (long i = 0; i < n;) {
      uint32_t c = u[i];
      int k = c < 0x80 ? 0 : c < 0xe0 ? 1 : c < 0xf0 ? 2 : 3;
      c &= k == 0 ? 0x7f : k == 1 ? 0x1f : k == 2 ? 0x0f : 0x07;
      for (int j = 1; j <= k; j++) c = (c << 6) | (u[i + j] & 0x3f);
      i += k + 1;
      if (c >= 0x10000) { c -= 0x10000; w[len++] = 0xd800 | (c >> 10); w[len++] = 0xdc00 | (c & 0x3ff); }
      else w[len++] = c;
    }
    setSource(mem);
    char16_t* src = (char16_t*)sa(len);
    memcpy(src, w, len * 2);
    if (!parse()) printf("ERR %u %s\\n", e(), path);
    else {
      printf("%s", path);
      while (ri()) printf(" I%u,%d,%d,%d,%d,%d,%d", it(), (int)is(), (int)ie(), (int)ss(), (int)se(), (int)id(), (int)ai());
      while (re()) printf(" E%d,%d,%d,%d", (int)es(), (int)ee(), els(), ele());
      printf(" F%d M%d\\n", f(), ms());
    }
    free(u); free(w);
  }
  return 0;
}
`,
);
run("clang", ["-O0", "-w", "-c", "driver.c", "-o", "driver.o"]);
run("clang", ["driver.o", "lexer.o", "-o", "lexer"]);

const files =
  process.argv.length > 2
    ? process.argv.slice(2).map((f) => resolve(f))
    : execFileSync("git", ["ls-files", "packages/**.ts"], { cwd: root, encoding: "utf8" })
        .split("\n")
        .filter((f) => f !== "" && !/__fixtures__|\/vendor\/|\.d\.ts$/.test(f))
        .sort()
        .map((f) => join(root, f));
const rolldown = dirname(require.resolve("rolldown/package.json", { paths: [vite] }));
const { transformSync, TsconfigCache } = (await import(
  pathToFileURL(require.resolve("rolldown/utils", { paths: [rolldown] })).href
)) as {
  transformSync: (name: string, code: string, options: object, cache?: unknown) => { code: string };
  TsconfigCache: new () => unknown;
};
const cache = new TsconfigCache();
const jsDir = join(work, "js");
mkdirSync(jsDir);
const inputs = files.map((f, i) => {
  const ext = extname(f).slice(1);
  const lang = ext === "cjs" || ext === "mjs" ? "js" : ext === "cts" || ext === "mts" ? "ts" : ext;
  const js = join(jsDir, `${String(i).padStart(5, "0")}.js`);
  const options = { target: "node18", jsx: { development: true }, sourcemap: true, lang };
  writeFileSync(js, transformSync(f, readFileSync(f, "utf8"), options, cache).code);
  return js;
});

type Lexed = [
  { t: number; s: number; e: number; ss: number; se: number; d: number; a: number }[],
  { s: number; e: number; ls: number; le: number }[],
  boolean,
  boolean,
];
const npm = (await import(pathToFileURL(join(work, "package/dist/lexer.js")).href)) as {
  init: Promise<void>;
  parse: (source: string) => Lexed;
};
await npm.init;
const want = inputs.map((p) => {
  let r: Lexed;
  try {
    r = npm.parse(readFileSync(p, "utf8"));
  } catch (err) {
    return `ERR ${(err as { idx: number }).idx} ${p}`;
  }
  const [imports, exports, facade, moduleSyntax] = r;
  let s = p;
  for (const i of imports) s += ` I${i.t},${i.s},${i.e},${i.ss},${i.se},${i.d},${i.a}`;
  for (const x of exports) s += ` E${x.s},${x.e},${x.ls},${x.le}`;
  return `${s} F${facade ? 1 : 0} M${moduleSyntax ? 1 : 0}`;
});
const got = execFileSync(join(work, "lexer"), {
  input: `${inputs.join("\n")}\n`,
  encoding: "utf8",
  maxBuffer: 1 << 26,
})
  .split("\n")
  .filter(Boolean);
const differ = want.filter((w, i) => got[i] !== w);
console.log(
  `${inputs.length - differ.length} of ${inputs.length} modules: the same records as es-module-lexer ${version}'s wasm`,
);
for (const d of differ.slice(0, 10)) console.log(`  differs: ${d.slice(0, 200)}`);
process.exitCode = differ.length === 0 && atoms === names.length ? 0 : 1;
