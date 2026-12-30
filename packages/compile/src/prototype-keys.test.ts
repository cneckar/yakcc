// SPDX-License-Identifier: Apache-2.0
// Source names that are also `Object.prototype`'s members (`toString`, `constructor`, …) looked up
// on the plain objects that key a closure's facts by name (#1667): a module's `exports`, the roots'
// declarations records, the signatures given. Each lookup is of the object's own key only.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { type EmbeddingProvider, type SpecYak, canonicalize, specHash } from "@yakcc/contracts";
import {
  type GraphClosure,
  byMeaning,
  contractSignature,
  emitClosure,
  liftAtom,
  packGraph,
} from "@yakcc/duc";
import { type Registry, openRegistry } from "@yakcc/registry";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { collectClosure } from "./emit-root.js";

const embeddings: EmbeddingProvider = {
  dimension: 384,
  modelId: "test/zero",
  embed: async () => new Float32Array(384),
};

const work = mkdtempSync(join(tmpdir(), "yakcc-prototype-keys-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

function contract(name: string, inputs: string[], output: string): SpecYak {
  return {
    name,
    inputs: inputs.map((type, i) => ({ name: `a${i}`, type })),
    outputs: [{ name: "result", type: output }],
    preconditions: [],
    postconditions: [],
    invariants: [],
    effects: [],
    level: "L0",
    behavior: `the ${name} contract`,
    guarantees: [],
    errorConditions: [],
    nonFunctional: { purity: "pure", threadSafety: "safe" },
    propertyTests: [],
  } as unknown as SpecYak;
}

/** An implementation stored under its contract: its graph root. */
async function store(registry: Registry, spec: SpecYak, source: string): Promise<string> {
  const packed = packGraph(byMeaning(liftAtom(source), contractSignature(spec)));
  await registry.storeDucImplementation({
    specHash: specHash(spec),
    specCanonicalBytes: canonicalize(spec as unknown as Parameters<typeof canonicalize>[0]),
    graphIdentity: packed.identity,
    graphRoot: packed.root,
    formatVersion: packed.formatVersion,
    lifterVersion: packed.lifterVersion,
    structure: packed.structure,
    links: packed.links,
    annotations: packed.annotations ?? null,
  });
  return packed.root;
}

/** ES modules stored whole, each under a contract of its own, with its record: each one's root. */
async function storeModules(
  registry: Registry,
  sources: Record<string, string>,
  records: Record<string, object>,
): Promise<Record<string, { specHash: string; graphRoot: string }>> {
  const stored: Record<string, { specHash: string; graphRoot: string }> = {};
  for (const [file, source] of Object.entries(sources)) {
    const spec = contract(`p_${file.replace(".js", "")}`, [], "unknown");
    const graphRoot = await store(registry, spec, source);
    const identity = (await registry.getDucImplementation(specHash(spec), graphRoot))
      ?.graphIdentity as string;
    await registry.storeDucModule({
      moduleRoot: `pkg/${file}`,
      record: JSON.stringify({
        id: `pkg/${file}`,
        statements: [{ specHash: specHash(spec), identity, kind: "statement" }],
        requires: {},
        ...records[file],
      }),
    });
    stored[file] = { specHash: specHash(spec), graphRoot };
  }
  return stored;
}

let registry: Registry;
beforeEach(async () => {
  registry = await openRegistry(":memory:", { embeddings });
});
afterEach(async () => {
  await registry.close();
});

describe("source names that are Object.prototype's members (#1667)", () => {
  it("ES modules: an import of `toString` through `export *` reads the exporter's binding, not the prototype's", async () => {
    // `m.js` exports a name of its own, so its record has `exports`, and re-exports `u.js`'s
    // `toString`; `n.js` only re-exports it. `d.js` re-exports both: one binding, not ambiguous.
    const sources: Record<string, string> = {
      "u.js": 'const tag = "u"; export function toString() { return tag; }',
      "m.js": 'export const other = 1; export * from "./u.js";',
      "n.js": 'export * from "./u.js";',
      "d.js": 'export * from "./m.js"; export * from "./n.js";',
      "main.js": 'import { toString as ts, other } from "./m.js"; export const r = ts() + other;',
      "both.js": 'import { toString as ts } from "./d.js"; export const r = ts();',
    };
    const records: Record<string, object> = {
      "u.js": { exports: { toString: "toString" } },
      "m.js": { exports: { other: "other" }, exportStar: ["pkg/u.js"] },
      "n.js": { exportStar: ["pkg/u.js"] },
      "d.js": { exportStar: ["pkg/m.js", "pkg/n.js"] },
      "main.js": {
        imports: [
          { local: "ts", module: "pkg/m.js", name: "toString" },
          { local: "other", module: "pkg/m.js", name: "other" },
        ],
        requests: ["pkg/m.js"],
        exports: { r: "r" },
      },
      "both.js": {
        imports: [{ local: "ts", module: "pkg/d.js", name: "toString" }],
        requests: ["pkg/d.js"],
        exports: { r: "r" },
      },
    };
    const stored = await storeModules(registry, sources, records);

    // Read through `m.js`, whose own `exports` has no `toString`: no hole, and the binding is u's.
    const main = await collectClosure(registry, [stored["main.js"] as never]);
    const file = join(work, "proto-main.ts");
    writeFileSync(file, String(emitClosure(main, "ts")[0]?.contents));
    expect(((await import(pathToFileURL(file).href)) as { r: string }).r).toBe("u1");

    // Through `d.js`: both `export *`s give `u.js#toString`, so it is not an ambiguous export.
    const both = await collectClosure(registry, [stored["both.js"] as never]);
    const file2 = join(work, "proto-both.ts");
    writeFileSync(file2, String(emitClosure(both, "ts")[0]?.contents));
    expect(((await import(pathToFileURL(file2).href)) as { r: string }).r).toBe("u");
  });

  /** A root named `toString`, its contract with a declarations record. */
  async function toStringRoot() {
    const TS = contract("toString", ["number"], "number");
    const graphRoot = await store(
      registry,
      TS,
      "export function toString(x: number): number { return x + 1; }",
    );
    const refused = await registry.storeDucDeclarations(specHash(TS), {
      signature: ["(x: Count) => Count"],
      declarations: "type Count = number;",
    });
    expect(refused).toBeUndefined();
    return { specHash: specHash(TS), graphRoot };
  }

  /** The closure's own declarations record for a name: not a member its prototype has. */
  const ownRecord = (closure: GraphClosure, n: string) =>
    closure.declarations !== undefined && Object.hasOwn(closure.declarations, n)
      ? closure.declarations[n]
      : undefined;

  it("an exported root named `toString` has its contract's declarations record", async () => {
    const closure = await collectClosure(registry, [await toStringRoot()]);
    expect(closure.exports).toEqual(["toString"]);
    expect(ownRecord(closure, "toString")?.declarations).toBe("type Count = number;");
    const text = String(emitClosure(closure, "ts")[0]?.contents);
    expect(text).toMatch(/type Count = number;/);
    expect(text).toMatch(/Count\) => Count|: Count/);
  });

  it("a signature given for another name keeps the `toString` root's declarations record", async () => {
    const closure = await collectClosure(registry, [await toStringRoot()], {
      signatures: { other: { inputs: ["string"], output: "string" } },
    });
    expect(ownRecord(closure, "toString")?.declarations).toBe("type Count = number;");
    expect(String(emitClosure(closure, "ts")[0]?.contents)).toMatch(/type Count = number;/);
  });
});
