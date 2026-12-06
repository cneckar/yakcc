// SPDX-License-Identifier: Apache-2.0
// The round trip (#1651): a library shaved into a registry, its exports emitted from their root with
// `collectClosure` and a backend, and the emitted code run against the library itself. semver's
// internal/identifiers.js (a whole module, one atom of its statements) is shaved as the package
// shave stores it; compareIdentifiers and rcompareIdentifiers are emitted to TypeScript and to a
// native object, and each gives what the original module gives, on every pair of a set of
// identifiers. WasmGC and JVM refuse it, naming the construct they do not lower (its regular
// expression: #1312).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { ClosureEmitError, type GraphClosure, emitClosure } from "@yakcc/duc";
import { type Registry, openRegistry } from "@yakcc/registry";
import {
  STATIC_MODEL_TAG,
  STATIC_PROMPT_VERSION,
  collectForestSlicePlans,
  forestGateContext,
  maybePersistNovelGlueAtom,
  planDeclarations,
  shavePackage,
  slice,
  sourceHash,
} from "@yakcc/shave";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collectClosure } from "./emit-root.js";

const SEMVER = fileURLToPath(
  new URL("../../shave/src/__fixtures__/module-graph/semver-7.8.0", import.meta.url),
);
const ENTRY = join(SEMVER, "internal", "identifiers.js");
const original = createRequire(import.meta.url)(ENTRY) as Record<
  string,
  (a: unknown, b: unknown) => number
>;
const EXPORTS = ["compareIdentifiers", "rcompareIdentifiers"];
const IDS = ["0", "1", "2", "10", "01", "a", "b", "alpha", "beta", "rc", "1a", "", "999", "1000"];
const PAIRS = IDS.flatMap((a) => IDS.map((b) => [a, b] as const));

const work = mkdtempSync(join(tmpdir(), "yakcc-emit-roundtrip-"));
let registry: Registry;
let closure: GraphClosure;

beforeAll(async () => {
  registry = await openRegistry(":memory:", { embeddings: createOfflineEmbeddingProvider() });
  // The package shave: each module's slice plan, its atoms persisted and linked.
  const forest = await shavePackage(SEMVER, { registry, entryPath: ENTRY });
  const plans = await collectForestSlicePlans(
    forest,
    slice as Parameters<typeof collectForestSlicePlans>[1],
    registry,
    "glue-aware",
  );
  for (const { filePath, slicePlan } of plans) {
    const gate = forestGateContext(plans, filePath);
    const entries = slicePlan.entries.flatMap((entry) =>
      entry.kind === "novel-glue"
        ? [
            {
              ...entry,
              intentCard: {
                schemaVersion: 1 as const,
                behavior: `identifiers:${entry.canonicalAstHash.slice(0, 16)}`,
                inputs: [],
                outputs: [],
                preconditions: [],
                postconditions: [],
                notes: [],
                modelVersion: STATIC_MODEL_TAG,
                promptVersion: STATIC_PROMPT_VERSION,
                sourceHash: sourceHash(entry.source),
                extractedAt: "2026-12-03T00:00:00.000Z",
              },
            },
          ]
        : [],
    );
    // Each atom's references to the names the plan's atoms declare, linked as it is stored.
    const declared = planDeclarations(entries);
    for (const entry of entries)
      await maybePersistNovelGlueAtom(entry, registry, { ...gate, declared });
  }
  // The module's root: the one implementation the shave stored.
  const specs = await registry.enumerateDucSpecs();
  const roots = [];
  for (const specHash of specs)
    for (const graphRoot of await registry.listDucImplementations(specHash))
      roots.push({ specHash, graphRoot });
  expect(roots).toHaveLength(1);
  closure = await collectClosure(registry, roots, {
    exports: EXPORTS,
    signatures: Object.fromEntries(
      EXPORTS.map((e) => [e, { inputs: ["string", "string"], output: "number" }]),
    ),
  });
}, 300_000);
afterAll(async () => {
  await registry.close();
  rmSync(work, { recursive: true, force: true });
});

/** Each export's result on every pair, from the original module. */
const want = (f: string): number[] => PAIRS.map(([a, b]) => original[f]?.(a, b) as number);

describe("shave semver, emit its exports from the registry, run them (#1651)", () => {
  it("the closure is the module's atom, exporting the chosen names", () => {
    expect(closure.atoms).toHaveLength(1);
    expect(closure.exports).toEqual(EXPORTS);
  });

  it("TypeScript: the emitted module gives what semver gives", async () => {
    const [file] = emitClosure(closure, "ts");
    const path = join(work, "identifiers.mjs");
    writeFileSync(path, String(file?.contents));
    const m = (await import(pathToFileURL(path).href)) as Record<
      string,
      (a: unknown, b: unknown) => number
    >;
    for (const f of EXPORTS) expect(PAIRS.map(([a, b]) => m[f]?.(a, b))).toEqual(want(f));
  });

  const native =
    ["llc", "clang", "cc"].every((t) => spawnSync(t, ["--version"]).status === 0) &&
    process.platform === "linux" &&
    process.arch === "x64";
  it.skipIf(!native)(
    "native: the emitted object, called from C, gives what semver gives",
    () => {
      const files = emitClosure(closure, "native");
      const dir = join(work, "native");
      for (const f of files) {
        mkdirSync(dirname(join(dir, f.path)), { recursive: true });
        writeFileSync(join(dir, f.path), f.contents);
      }
      const symbol = String(files.find((f) => f.path.endsWith(".symbol"))?.contents).trim();
      writeFileSync(join(dir, "h.c"), HARNESS);
      const cc = spawnSync("cc", [`-DENTRY=${symbol}`, "h.c", "closure.o", "-lm", "-o", "run"], {
        cwd: dir,
        encoding: "utf8",
      });
      expect(cc.stderr).toBe("");
      const calls = EXPORTS.flatMap((f) => PAIRS.map(([a, b]) => `${f} 2 ${str(a)} ${str(b)}`));
      const run = spawnSync(join(dir, "run"), [], {
        input: `${calls.join("\n")}\n`,
        encoding: "utf8",
      });
      const got = run.stdout
        .split("\n")
        .filter((l) => l !== "")
        .map(num);
      expect(got).toEqual(EXPORTS.flatMap(want));
    },
    900_000,
  );

  it("WasmGC and JVM refuse it, naming what they do not lower", () => {
    for (const target of ["wasm-gc", "jvm"] as const) {
      expect(() => emitClosure(closure, target)).toThrow(ClosureEmitError);
      expect(() => emitClosure(closure, target)).toThrow(/\/\^\[0-9\]\+\$\/ is not in the subset/);
    }
  });
});

/** A string in the runtime's text form (its UTF-16 units). */
const str = (s: string): string =>
  `s${s.length}:${[...s].map((c) => c.charCodeAt(0).toString(16).padStart(4, "0")).join("")}`;

/** A number read back from the runtime's text form. */
function num(text: string): number {
  if (!text.startsWith("n")) throw new Error(`not a number: ${text}`);
  const d = new DataView(new ArrayBuffer(8));
  d.setBigUint64(0, BigInt(`0x${text.slice(1, 17)}`));
  return d.getFloat64(0);
}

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
