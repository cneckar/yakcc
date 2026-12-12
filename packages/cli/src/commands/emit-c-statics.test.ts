// SPDX-License-Identifier: Apache-2.0
// `yakcc emit` of a shaved C root that reads statics (#1652): its unit's, from the unit's record
// (DEC-DUC-C-UNIT-RECORD-001), and the C library's, whose functions a shave stores with the unit
// (DEC-CLI-SHAVE-RAISED-LIBC-001). The native object, called from C, gives what the same C compiled
// natively gives. A root that reads what the C library's startup sets (malloc, the page size; abort,
// through the thread pointer alone): the closure runs musl's startup (`yk_musl_init`) first, as a
// program does before main.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EmbeddingProvider } from "@yakcc/contracts";
import { openRegistry } from "@yakcc/registry";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { emit } from "./emit.js";
import { shave } from "./shave.js";

const embeddings: EmbeddingProvider = {
  dimension: 384,
  modelId: "test/zero",
  embed: async () => new Float32Array(384),
};

const SOURCE = `#include <stdlib.h>
#include <string.h>
static const unsigned char tab[8] = {3, 1, 4, 1, 5, 9, 2, 6};
static int counter = 10;
static const char *words[3] = {"alpha", "be", "gamma!"};
int yk_tab(int i) { counter += 1; return tab[i & 7] * 100 + counter; }
long yk_len(int n) {
  char b[16];
  memset(b, 'a', 15);
  b[15] = 0;
  b[n & 15] = 0;
  return (long)strlen(b) * 10 + (long)strlen(words[(n < 0 ? -n : n) % 3]);
}
long yk_box(int n) {
  char *p = malloc((size_t)(n & 255) + 1);
  p[0] = 7;
  long r = p[0] + n;
  free(p);
  return r;
}
long yk_big(int n) {
  size_t size = 200000 + (size_t)(n & 1023) * 4096;
  unsigned char *p = malloc(size);
  for (size_t i = 0; i < size; i += 4096) p[i] = (unsigned char)(i / 4096 + n);
  long r = 0;
  for (size_t i = 0; i < size; i += 4096) r += p[i];
  free(p);
  return r;
}
long yk_chk(int n) {
  if (n > 1000) abort();
  return (long)n * 3 + 1;
}
`;

/** The same calls, natively: each result on its own line. */
const DRIVER = `#include <stdio.h>
int yk_tab(int); long yk_len(int); long yk_box(int); long yk_big(int); long yk_chk(int);
int main(void) {
  int xs[] = {0, 1, 7, 8, -3, 15, 16, 100};
  for (int i = 0; i < 8; i++) printf("%d\\n", yk_tab(xs[i]));
  for (int i = 0; i < 8; i++) printf("%ld\\n", yk_len(xs[i]));
  for (int i = 0; i < 8; i++) printf("%ld\\n", yk_box(xs[i]));
  for (int i = 0; i < 8; i++) printf("%ld\\n", yk_big(xs[i]));
  for (int i = 0; i < 8; i++) printf("%ld\\n", yk_chk(xs[i]));
  return 0;
}
`;
const XS = [0, 1, 7, 8, -3, 15, 16, 100];

const HARNESS = `#include <stdio.h>
#include <stdint.h>
#include <string.h>
typedef uint64_t yk;
yk yk_read(FILE *); void yk_write(FILE *, yk);
yk yk_call_method(yk, const char *, uint64_t, uint64_t, const yk *);
extern yk ENTRY(void);
int main(void) {
  yk exports = ENTRY();
  char member[128]; unsigned argc;
  while (scanf("%127s %u", member, &argc) == 2) {
    yk argv[8];
    for (unsigned i = 0; i < argc; i++) argv[i] = yk_read(stdin);
    yk_write(stdout, yk_call_method(exports, member, strlen(member), argc, argv));
    fputc('\\n', stdout); fflush(stdout);
  }
  return 0;
}
`;

/** A number in the runtime's text form, and back; a bigint (a C `long`) is written `b<decimal>`. */
const numText = (x: number): string => {
  const d = new DataView(new ArrayBuffer(8));
  d.setFloat64(0, x);
  return `n${d.getBigUint64(0).toString(16).padStart(16, "0")}`;
};
const num = (text: string): number => {
  if (text.startsWith("b")) return Number(text.slice(1));
  const d = new DataView(new ArrayBuffer(8));
  d.setBigUint64(0, BigInt(`0x${text.slice(1, 17)}`));
  return d.getFloat64(0);
};

const tools =
  ["clang", "llc", "cc"].every((t) => spawnSync(t, ["--version"]).status === 0) &&
  process.platform === "linux" &&
  process.arch === "x64";

const dir = mkdtempSync(join(tmpdir(), "yakcc-emit-c-statics-"));
const registry = join(dir, "registry.sqlite");
const roots = new Map<string, string>();
afterAll(() => rmSync(dir, { recursive: true, force: true }));

beforeAll(async () => {
  if (!tools) return;
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "tab.c"), SOURCE);
  const logger = new CollectingLogger();
  const code = await shave(
    [join(dir, "src", "tab.c"), "--offline", "--registry", registry],
    logger,
    {
      embeddings,
    },
  );
  expect(code, logger.logLines.join("\n")).toBe(0);
  // Each root by the function its block exports.
  const r = await openRegistry(registry, { embeddings });
  for (const spec of await r.enumerateDucSpecs())
    for (const root of await r.listDucImplementations(spec)) {
      const row = await r.getDucImplementation(spec, root);
      const block =
        row?.blockMerkleRoot !== undefined && row.blockMerkleRoot !== null
          ? await r.getBlock(row.blockMerkleRoot as never)
          : null;
      const name = /export function (\w+)\(/.exec(block?.implSource ?? "")?.[1];
      if (name !== undefined) roots.set(name, `${spec}:${root}`);
    }
  await r.close();
}, 900_000);

describe.skipIf(!tools)("yakcc emit of a C root that reads statics (#1652)", () => {
  it("its unit's statics and the C library's, its startup run first: the object gives what the C gives", async () => {
    const native = join(dir, "native");
    mkdirSync(native);
    writeFileSync(join(native, "driver.c"), DRIVER);
    const cc = spawnSync("cc", ["driver.c", join(dir, "src", "tab.c"), "-o", "run"], {
      cwd: native,
      encoding: "utf8",
    });
    expect(cc.stderr).toBe("");
    const want = spawnSync(join(native, "run"), [], { encoding: "utf8" })
      .stdout.split("\n")
      .filter((l) => l !== "")
      .map(Number);

    const got: number[] = [];
    for (const name of ["yk_tab", "yk_len", "yk_box", "yk_big", "yk_chk"]) {
      const root = roots.get(name);
      expect(root, `${name} was not stored`).toBeDefined();
      const out = join(dir, `out-${name}`);
      const logger = new CollectingLogger();
      const code = await emit(
        [root as string, "--target", "native", "-o", out, "--registry", registry],
        logger,
        { embeddings },
      );
      expect(code, [...logger.logLines, ...logger.errLines].join("\n")).toBe(0);
      const symbol = readFileSync(join(out, "closure.symbol"), "utf8").trim();
      writeFileSync(join(out, "h.c"), HARNESS);
      const link = spawnSync("cc", [`-DENTRY=${symbol}`, "h.c", "closure.o", "-lm", "-o", "run"], {
        cwd: out,
        encoding: "utf8",
      });
      expect(link.stderr).toBe("");
      const run = spawnSync(join(out, "run"), [], {
        input: `${XS.map((x) => `${name} 1 ${numText(x)}`).join("\n")}\n`,
        encoding: "utf8",
      });
      got.push(
        ...run.stdout
          .split("\n")
          .filter((l) => l !== "")
          .map(num),
      );
    }
    expect(got).toEqual(want);
  }, 900_000);

  it("a C library function reading only the thread pointer emits, with the C library's statics", async () => {
    // abort's raise reads the thread through the pointer the startup sets, and no static of its
    // own: the closure's statics are the startup's, the C library's.
    const root = roots.get("__get_tp__raise");
    expect(root, "__get_tp__raise was not stored").toBeDefined();
    const logger = new CollectingLogger();
    const code = await emit(
      [root as string, "--target", "llvm", "-o", join(dir, "out-tp"), "--registry", registry],
      logger,
      { embeddings },
    );
    expect(code, [...logger.logLines, ...logger.errLines].join("\n")).toBe(0);
    expect(readFileSync(join(dir, "out-tp", "closure.ll"), "utf8")).toContain("yk_musl_init");
  }, 900_000);
});
