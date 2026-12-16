// SPDX-License-Identifier: Apache-2.0
// `yakcc emit` of a shaved C root whose statics name functions (#2130): a table of function
// pointers, as zlib's `configuration_table` names `deflate_fast` and `deflate_slow`. Nothing calls
// those functions by name, so the closure takes them from the static's initializer; without them
// the TypeScript backend refuses the root and the native object leaves them unresolved.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { EmbeddingProvider } from "@yakcc/contracts";
import { loadStored } from "@yakcc/mcp-registry/behavior";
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

const SOURCE = `typedef int (*op)(int);
static int twice(int x) { return 2 * x; }
static int thrice(int x) { return 3 * x + 1; }
static const struct { int bias; op f; } ops[2] = { { 7, twice }, { 9, thrice } };
int apply_op(int i, int x) { return ops[i & 1].f(x) + ops[i & 1].bias; }
`;

const tools = spawnSync("clang", ["--version"]).status === 0 && process.platform === "linux";

const dir = mkdtempSync(join(tmpdir(), "yakcc-emit-c-static-fns-"));
const registry = join(dir, "registry.sqlite");
let root: string | undefined;
afterAll(() => rmSync(dir, { recursive: true, force: true }));

beforeAll(async () => {
  if (!tools) return;
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "ops.c"), SOURCE);
  const logger = new CollectingLogger();
  const code = await shave(
    [join(dir, "src", "ops.c"), "--offline", "--registry", registry],
    logger,
    { embeddings },
  );
  expect(code, logger.logLines.join("\n")).toBe(0);
  const r = await openRegistry(registry, { embeddings });
  for (const spec of await r.enumerateDucSpecs())
    for (const g of await r.listDucImplementations(spec)) {
      const row = await r.getDucImplementation(spec, g);
      const block =
        row?.blockMerkleRoot !== undefined && row.blockMerkleRoot !== null
          ? await r.getBlock(row.blockMerkleRoot as never)
          : null;
      if (/export function apply_op\(/.test(block?.implSource ?? "")) root = `${spec}:${g}`;
    }
  await r.close();
}, 900_000);

describe.skipIf(!tools)("yakcc emit of a C root whose statics name functions (#2130)", () => {
  it("takes the functions a static's initializer names into the closure, and the root runs", async () => {
    expect(root, "apply_op was not stored").toBeDefined();
    const out = join(dir, "out-ts");
    const logger = new CollectingLogger();
    const code = await emit(
      [root as string, "--target", "ts", "-o", out, "--registry", registry],
      logger,
      { embeddings },
    );
    expect(code, [...logger.logLines, ...logger.errLines].join("\n")).toBe(0);
    const text = readFileSync(join(out, "closure.ts"), "utf8");
    expect(text).toMatch(/function twice\w*\(/);
    expect(text).toMatch(/function thrice\w*\(/);
    const m = (await import(pathToFileURL(join(out, "closure.ts")).href)) as {
      apply_op: (i: number, x: number) => number;
    };
    // twice(5) + 7, thrice(5) + 9, as the C gives.
    expect([m.apply_op(0, 5), m.apply_op(1, 5), m.apply_op(2, -4)]).toEqual([17, 25, -1]);
  });

  it("stores the unit's roots as one module file the module tools run (#2130 ask 5)", async () => {
    const r = await openRegistry(registry, { embeddings });
    const fragment = (await r.listBehavior?.("ops.c"))?.[0];
    await r.close();
    expect(fragment, "no module file stored").toBeDefined();
    const files = JSON.parse(fragment?.files ?? "{}");
    expect(Object.keys(files)).toEqual(["ops.c/ops.c"]);
    const loaded = loadStored({ version: 1, entries: [], files }, "ops.c/ops.c", "apply_op");
    expect(loaded).not.toBeNull();
    const run = loaded?.fn as (i: number, x: number) => number;
    expect([run(0, 5), run(1, 5)]).toEqual([17, 25]);
    // Its memory helpers, for the C adapter.
    expect(typeof (loaded?.context as { __ykC?: { put?: unknown } }).__ykC?.put).toBe("function");
  });
});
