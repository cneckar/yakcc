// SPDX-License-Identifier: Apache-2.0
// `import { x } from "pkg"` through a package's entry keeps what `x` reaches (#2128), not every
// export the entry gathers. An ES module requested only because the entry re-exports it runs, so
// it keeps every statement with an effect, and of the others only those an import reads. A
// CommonJS aggregator read through a default import keeps the keys its uses read, or all of them
// where the object is used whole or passed as `this` to a function that may read it. Refused, not
// guessed: a statement that may have an effect stays.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { CollectingLogger } from "../index.js";
import { shave } from "./shave.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-emit-entry-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

const SOURCES: Record<string, string> = {
  "h.mjs": ["export function helper(x) {", "  return x * 2;", "}", ""].join("\n"),
  "a.mjs": [
    'import { helper } from "./h.mjs";',
    "export function a(x) {",
    "  return helper(x) + 1;",
    "}",
    "export default a;",
    "",
  ].join("\n"),
  // Re-exported by the entry, read by nothing: left out.
  "b.mjs": [
    'import { helper } from "./h.mjs";',
    "export function b(x) {",
    "  return helper(x) - 1;",
    "}",
    "export const B = 7;",
    "",
  ].join("\n"),
  // Its second statement has an effect: it runs, whatever is read of the module.
  "fx.mjs": [
    "export function z() {",
    "  return 1;",
    "}",
    "globalThis.__yakccEntryRan = (globalThis.__yakccEntryRan ?? 0) + 1;",
    "",
  ].join("\n"),
  "index.mjs": [
    'export * from "./a.mjs";',
    'export * from "./b.mjs";',
    'export * from "./fx.mjs";',
    "",
  ].join("\n"),
  // jsonwebtoken's index: an object of `require` calls.
  "p.js": ['"use strict";', "module.exports = function p(x) {", "  return x + 100;", "};", ""].join(
    "\n",
  ),
  "q.js": ['"use strict";', "module.exports = function q(x) {", "  return x - 100;", "};", ""].join(
    "\n",
  ),
  // A function that reads `this`: called as a method, it may read any key of the object.
  "r.js": [
    '"use strict";',
    "module.exports = function r(x) {",
    "  return this.q(x);",
    "};",
    "",
  ].join("\n"),
  // A module with an effect, required for nothing it gives: it still runs.
  "side.js": [
    "globalThis.__yakccCjsRan = (globalThis.__yakccCjsRan ?? 0) + 1;",
    "module.exports = 0;",
    "",
  ].join("\n"),
  "agg.js": [
    '"use strict";',
    'var side = require("./side");',
    'module.exports = { p: require("./p"), q: require("./q"), r: require("./r") };',
    "",
  ].join("\n"),
  "task.mjs": [
    'import { a } from "./index.mjs";',
    'import agg from "./agg.js";',
    "export function task(x) {",
    "  const p = agg.p;",
    "  return a(x) + p(x);",
    "}",
    // A method call passes the object as `this`: `p` never reads it, so only `p` is kept.
    "export function method(x) {",
    "  return agg.p(x);",
    "}",
    // `r` reads `this`: every key kept.
    "export function methodThis(x) {",
    "  return agg.r(x);",
    "}",
    "",
  ].join("\n"),
  // The aggregator used whole: every key kept.
  "whole.mjs": [
    'import agg from "./agg.js";',
    "export function keys() {",
    '  return Object.keys(agg).join(",");',
    "}",
    "",
  ].join("\n"),
};

/** What each module of a closure keeps: the names its kept statements declare. */
function kept(c: {
  atoms: readonly {
    module?: { id: string };
    parts?: readonly { declares: readonly string[] }[];
  }[];
}): Record<string, string[] | "whole"> {
  return Object.fromEntries(
    c.atoms
      .filter((a) => a.module !== undefined)
      .map((a) => [
        a.module?.id.replace(/^.*\//, "") as string,
        a.parts === undefined ? "whole" : a.parts.flatMap((p) => p.declares),
      ]),
  );
}

describe("yakcc emit: an import through a package's entry (#2128)", () => {
  it("keeps what the imported name reaches, every effect, and a default import's keys", async () => {
    vi.stubEnv("YAKCC_SPLIT_MODULES", "1");
    const embeddings = createOfflineEmbeddingProvider();
    const proj = join(dir, "entry");
    mkdirSync(proj, { recursive: true });
    for (const [f, s] of Object.entries(SOURCES)) writeFileSync(join(proj, f), s);
    const registryPath = join(dir, "entry.sqlite");
    expect(
      await shave([proj, "--offline", "--registry", registryPath], new CollectingLogger(), {
        embeddings,
      }),
    ).toBe(0);
    const { openRegistry } = await import("@yakcc/registry");
    const { collectClosure, resolveGraphRoot } = await import("@yakcc/compile");
    const { emitClosure } = await import("@yakcc/duc");
    const registry = await openRegistry(registryPath, { embeddings });
    const of = async (root: string) =>
      collectClosure(registry, [await resolveGraphRoot(registry, root)]);
    const task = await of("entry/task.mjs#task");
    const method = await of("entry/task.mjs#method");
    const methodThis = await of("entry/task.mjs#methodThis");
    const keys = await of("entry/whole.mjs#keys");
    await registry.close();

    const k = kept(task);
    // The entry re-exports three modules; the task reads `a`, which reads `helper`.
    expect(k["a.mjs"]).toEqual(["a"]);
    expect(k["h.mjs"]).toEqual(["helper"]);
    // `b.mjs` runs (the entry requests it) but keeps nothing: nothing reads `b` or `B`.
    expect(k["b.mjs"]).toEqual([]);
    // `fx.mjs` keeps its effect, not `z`.
    expect(k["fx.mjs"]).not.toContain("z");
    expect(k["fx.mjs"]).not.toEqual("whole");
    // `agg.p` alone: nothing of `q.js` is kept.
    expect(k["q.js"] ?? []).toEqual([]);
    const statements = (c: typeof task, id: string) =>
      c.atoms.find((a) => a.module?.id.endsWith(`/${id}`))?.parts?.length ?? 0;
    expect(statements(task, "p.js")).toBeGreaterThan(0);
    expect(statements(task, "q.js")).toBe(0);
    // Used whole, the aggregator keeps every key; called as a method, only where the function
    // may read `this`.
    expect(statements(keys, "q.js")).toBeGreaterThan(0);
    expect(statements(method, "q.js")).toBe(0);
    expect(statements(method, "r.js")).toBe(0);
    expect(statements(methodThis, "q.js")).toBeGreaterThan(0);

    const run = async <T>(c: typeof task, file: string): Promise<T> => {
      const f = join(dir, file);
      writeFileSync(f, String(emitClosure(c, "ts")[0]?.contents));
      return (await import(pathToFileURL(f).href)) as T;
    };
    const g = globalThis as { __yakccEntryRan?: number; __yakccCjsRan?: number };
    g.__yakccEntryRan = 0;
    g.__yakccCjsRan = 0;
    const real = (await import(pathToFileURL(join(proj, "task.mjs")).href)) as {
      task: (x: number) => number;
    };
    expect(g.__yakccEntryRan).toBe(1);
    const emitted = await run<{ task: (x: number) => number }>(task, "task.ts");
    // The effects ran in the emitted program too.
    expect(g.__yakccEntryRan).toBe(2);
    expect(g.__yakccCjsRan).toBe(2);
    expect(emitted.task(3)).toBe(real.task(3));
    expect(emitted.task(3)).toBe(110);
    const whole = await run<{ keys: () => string }>(keys, "keys.ts");
    expect(whole.keys()).toBe("p,q,r");
    const m = await run<{ method: (x: number) => number }>(method, "method.ts");
    expect(m.method(1)).toBe(101);
    const mt = await run<{ methodThis: (x: number) => number }>(methodThis, "method-this.ts");
    expect(mt.methodThis(1)).toBe(-99);
  }, 900_000);
});
