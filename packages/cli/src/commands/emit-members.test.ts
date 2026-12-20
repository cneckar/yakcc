// SPDX-License-Identifier: Apache-2.0
// A class keeps the members whose names the closure's reached code reads (#2128,
// DEC-EMIT-MEMBER-SLICE-001), and is kept whole wherever an instance may meet a computed read, an
// iteration, reflection or code outside the closure: refused, not guessed.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { afterAll, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { shave } from "./shave.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-emit-members-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const CLASS = [
  "class Counter {",
  "  constructor(n) {",
  "    this.n = n;",
  "  }",
  "  inc() {",
  "    return new Counter(this.n + 1);",
  "  }",
  "  double() {",
  "    return new Counter(this.n * 2);",
  "  }",
  "  get value() {",
  "    return this.n;",
  "  }",
  "}",
].join("\n");

const SOURCES: Record<string, string> = {
  // Reads `inc` and `value`: `double` is left out.
  "named.ts": `${CLASS}\nexport function named(x: number): number {\n  return new Counter(x).inc().value;\n}\n`,
  // A computed read whose key is not known: every member kept.
  "computed.ts": `${CLASS}\nexport function computed(x: number, k: string): number {\n  return (new Counter(x) as any)[k]().value;\n}\n`,
  // An instance returned: code outside may call anything on it.
  "escapes.ts": `${CLASS}\nexport function escapes(x: number): unknown {\n  return new Counter(x).inc();\n}\n`,
  // Reflection reaches members by no name.
  "reflect.ts": `${CLASS}\nexport function reflect(x: number): number {\n  return Object.getOwnPropertyNames(Counter.prototype).length + new Counter(x).inc().value;\n}\n`,
};

describe("yakcc emit: a class keeps the members the closure reads (#2128)", () => {
  it("leaves out an unread method, and keeps every member where it cannot show that", async () => {
    const embeddings = createOfflineEmbeddingProvider();
    const proj = join(dir, "members");
    mkdirSync(proj, { recursive: true });
    for (const [f, s] of Object.entries(SOURCES)) writeFileSync(join(proj, f), s);
    const registryPath = join(dir, "members.sqlite");
    expect(
      await shave([proj, "--offline", "--registry", registryPath], new CollectingLogger(), {
        embeddings,
      }),
    ).toBe(0);
    const { openRegistry } = await import("@yakcc/registry");
    const { collectClosure, resolveGraphRoot } = await import("@yakcc/compile");
    const { emitClosure } = await import("@yakcc/duc");
    const registry = await openRegistry(registryPath, { embeddings });
    const slices: Record<string, { dropped: string[]; refused?: string; kept: string[] }> = {};
    const of = async (name: string) => {
      const closure = await collectClosure(
        registry,
        [await resolveGraphRoot(registry, `members/${name}.ts#${name}`)],
        {
          sliceMembers: true,
          onMemberSlice: (s) => {
            slices[name] = {
              dropped: s.dropped.flatMap((d) => d.members),
              kept: s.kept.map((k) => k.why),
              ...(s.refused !== undefined ? { refused: s.refused } : {}),
            };
          },
        },
      );
      // Off by default (opt-in, the steward 2026-12-20): every member kept.
      const whole = await collectClosure(registry, [
        await resolveGraphRoot(registry, `members/${name}.ts#${name}`),
      ]);
      return { closure, whole };
    };
    const named = await of("named");
    await of("computed");
    await of("escapes");
    await of("reflect");
    await registry.close();

    expect(slices.named?.dropped).toEqual(["double"]);
    expect(slices.computed?.dropped ?? []).toEqual([]);
    expect(slices.computed?.refused).toMatch(/computed read/);
    expect(slices.escapes?.dropped ?? []).toEqual([]);
    expect(slices.escapes?.kept.join(" ")).toMatch(/outside the closure/);
    expect(slices.reflect?.dropped ?? []).toEqual([]);

    // The sliced program runs as the whole one does, and is smaller.
    const run = async (c: typeof named.closure, file: string) => {
      const f = join(dir, file);
      const text = String(emitClosure(c, "ts")[0]?.contents);
      writeFileSync(f, text);
      return { text, m: (await import(pathToFileURL(f).href)) as { named: (x: number) => number } };
    };
    const sliced = await run(named.closure, "named.ts");
    const whole = await run(named.whole, "named-whole.ts");
    expect(sliced.m.named(4)).toBe(5);
    expect(sliced.m.named(4)).toBe(whole.m.named(4));
    expect(sliced.text).not.toMatch(/double/);
    expect(whole.text).toMatch(/double/);
  }, 900_000);
});
