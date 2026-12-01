// SPDX-License-Identifier: Apache-2.0
// #1366's acceptance for V8's Torque and CSA built-ins (DEC-DUC-V8-BUILTIN-GRAPHS-001): V8's own
// Array.prototype.lastIndexOf (Torque) and Array.prototype.indexOf (CSA), raised from the graphs
// V8's compiler builds and written as C++ by raise-turbofan.ts, run inside Node on Node's own heap
// (its arrays, strings and numbers, its roots and its runtime functions), equal Node's on generated
// arrays, search values and start indices.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { type TfGraph, turbofanToCpp } from "./raise-turbofan.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
// The graphs are V8 12.4.254.21's, as Node 22 builds it: no pointer compression, no sandbox.
const config = (process.config as { variables?: Record<string, unknown> }).variables ?? {};
const sameV8 =
  process.versions.v8.startsWith("12.4.254.21") &&
  config.v8_enable_pointer_compression === 0 &&
  config.v8_enable_sandbox === 0 &&
  process.platform === "linux" &&
  process.arch === "x64";

const VENDOR = fileURLToPath(new URL("../vendor/", import.meta.url));
const GRAPHS = join(VENDOR, "v8/torque/graphs");
const ADDON = fileURLToPath(new URL("./__fixtures__/turbofan-node-addon.cc", import.meta.url));

/** The leaves the raised built-ins name, over Node's own isolate (see the addon's comment). */
function leaves(r: ReturnType<typeof turbofanToCpp>): string {
  const proto = (fn: string): string => {
    const m = new RegExp(`^extern "C" uint64_t ${fn}\\(([^)]*)\\);$`, "m").exec(r.source);
    if (m === null) throw new Error(`no prototype for ${fn}`);
    return (m[1] as string)
      .split(",")
      .map((p) => p.trim().split(" ")[0])
      .join(", ");
  };
  const lines = [
    ...r.roots.map((x) => `extern "C" uint64_t yk_v8_root_${x} = 0;`),
    `static const char* const ROOT_NAMES[] = {${r.roots.map((x) => JSON.stringify(x)).join(", ")}};`,
    `static uint64_t* const ROOT_SLOTS[] = {${r.roots.map((x) => `&yk_v8_root_${x}`).join(", ")}};`,
    ...r.externals.map((x) => `extern "C" uint64_t yk_v8_ext_${x} = (uint64_t)&dummy_slot;`),
    ...r.heap.map((x) => `extern "C" uint64_t yk_v8_heap_${x} = 0;`),
    ...r.runtime.map((f) => {
      const symbol = `_ZN2v88internal${`Runtime_${f}`.length}Runtime_${f}EiPmPNS0_7IsolateE`;
      return `namespace v8 { namespace internal { uint64_t Runtime_${f}(int n, uint64_t* a, void* i) { static auto fn = (uint64_t (*)(int, uint64_t*, void*))sym("${symbol}"); return fn(n, a, i); } } }`;
    }),
    ...r.calls.map(
      (c) =>
        `extern "C" uint64_t V8B_${c}(${proto(`V8B_${c}`)}) { fprintf(stderr, "not raised: ${c}\\n"); abort(); }`,
    ),
    ...r.cfunctions.map(
      (c) =>
        `extern "C" uint64_t yk_v8_cfn_${c}(${proto(`yk_v8_cfn_${c}`)}) { fprintf(stderr, "C function: ${c}\\n"); abort(); }`,
    ),
  ];
  return `${lines.join("\n")}\n`;
}

// A full collection before each call, so none is due while the C code holds raw pointers.
setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

const scratch = mkdtempSync(join(tmpdir(), "yakcc-turbofan-node-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe.skipIf(!hasClang || !sameV8)("V8's built-ins, raised, run on Node's own heap", () => {
  let call: (name: string, target: unknown, receiver: unknown, ...args: unknown[]) => unknown;

  it("builds the raised built-ins as an addon over Node's isolate", () => {
    const graphs = readdirSync(GRAPHS)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .map((f) => JSON.parse(readFileSync(join(GRAPHS, f), "utf8")) as TfGraph);
    const r = turbofanToCpp(graphs);
    writeFileSync(join(scratch, "builtins.cc"), r.source);
    writeFileSync(join(scratch, "leaves.inc"), leaves(r));
    copyFileSync(ADDON, join(scratch, "addon.cc"));
    const out = join(scratch, "addon.node");
    execFileSync("clang++", [
      "-std=c++20",
      "-O1",
      "-w",
      "-shared",
      "-fPIC",
      `-I${join(VENDOR, "node/src")}`,
      `-I${join(VENDOR, "v8/include")}`,
      "-DNAPI_VERSION=8",
      "-o",
      out,
      join(scratch, "addon.cc"),
    ]);
    call = (createRequire(import.meta.url)(out) as { call: typeof call }).call;
  }, 120_000);

  /** Elements: Smis, doubles (NaN and -0 among them), strings, holes, objects, undefined, null. */
  const element = fc.oneof(
    fc.integer({ min: -5, max: 5 }),
    fc.constantFrom(0.5, -0, Number.NaN, 2 ** 40, 1e300),
    fc.constantFrom("a", "b", "ab", ""),
    fc.constantFrom(undefined, null, true),
  );
  const array = fc.oneof(
    fc.array(fc.integer({ min: -5, max: 5 }), { maxLength: 12 }),
    fc.array(
      fc.double({ noDefaultInfinity: true }).map((x) => (x === 0 ? x : x)),
      {
        maxLength: 8,
      },
    ),
    fc.array(element, { maxLength: 12 }),
    // Holey arrays.
    fc
      .array(element, { maxLength: 8 })
      .map((xs) => {
        // Index 1 a hole, and two more at the end.
        const a: unknown[] = new Array(xs.length + 2);
        xs.forEach((x, k) => {
          if (k !== 1) a[k] = x;
        });
        return a;
      }),
  );
  const start = fc.oneof(
    fc.integer({ min: -15, max: 15 }),
    fc.constantFrom(Number.NaN, 2.7, -0.5, 2 ** 40, Number.NEGATIVE_INFINITY, "1", "x"),
  );

  for (const [name, fn] of [
    ["lastIndexOf", Array.prototype.lastIndexOf],
    ["indexOf", Array.prototype.indexOf],
  ] as const)
    it(`Array.prototype.${name} equals Node's: search values and start indices, generated`, () => {
      fc.assert(
        fc.property(
          array,
          fc.oneof(element, fc.integer({ min: -5, max: 5 })),
          fc.option(start, { nil: undefined }),
          (arr, x, from) => {
            const args = from === undefined ? [x] : [x, from];
            const expected = (fn as (...a: unknown[]) => number).apply(arr, args);
            gc();
            const got = call(name, fn, arr, ...args);
            expect(got).toBe(expected);
          },
        ),
        { numRuns: 400 },
      );
    });
});
