// SPDX-License-Identifier: Apache-2.0
// #2022 (DEC-SPECIALIZE-001): `yakcc specialize` binds parameters of a stored root to literals,
// reduces, checks the result against the general root on probe inputs, and stores it as a root of
// its own, with its derivation.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectClosure } from "@yakcc/compile";
import { canonicalize, specHash } from "@yakcc/contracts";
import { LIFTER_VERSION, liftAtom, packGraph } from "@yakcc/duc";
import { type DucImplementationRow, type Registry, openRegistry } from "@yakcc/registry";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import {
  DERIVED_BY,
  derivedSpec,
  projectSpecializer,
  specialize,
  specializeRoot,
} from "./specialize.js";

const SOURCE = `export function digitsOrNumber(str: string, options: any): boolean {
  if (options && options.no_symbols) {
    return /^[0-9]+$/.test(str);
  }
  const mark = options && options.comma ? "," : ".";
  if (options && options.strict && str.length === 0) {
    throw new TypeError("empty");
  }
  return new RegExp("^[+-]?([0-9]*[" + mark + "])?[0-9]+$").test(str);
}`;

const CONTRACT = {
  name: "digitsOrNumber",
  inputs: [
    { name: "str", type: "string" },
    { name: "options", type: "unknown" },
  ],
  outputs: [{ name: "result", type: "boolean" }],
  preconditions: ["options is an object or undefined"],
  postconditions: ["result is true only for digits when options.no_symbols"],
  invariants: [],
  effects: [],
  level: "L0" as const,
};

const embeddings = {
  dimension: 384,
  modelId: "test/zero",
  embed: async () => new Float32Array(384),
};

/** Store a general root and return its graph root. */
async function storeGeneral(
  registry: Registry,
  source = SOURCE,
  contract: typeof CONTRACT = CONTRACT,
): Promise<string> {
  const packed = packGraph(liftAtom(source));
  const row: DucImplementationRow = {
    specHash: specHash(contract),
    specCanonicalBytes: canonicalize(contract as unknown as Parameters<typeof canonicalize>[0]),
    graphIdentity: packed.identity,
    graphRoot: packed.root,
    formatVersion: packed.formatVersion,
    lifterVersion: LIFTER_VERSION,
    structure: packed.structure,
    links: packed.links as unknown as DucImplementationRow["links"],
  };
  await registry.storeDucImplementation(row);
  return packed.root;
}

describe("yakcc specialize (#2022)", () => {
  let dir: string;
  let registry: Registry;
  let general: string;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "yakcc-specialize-"));
    registry = await openRegistry(join(dir, "r.sqlite"), { embeddings });
    general = await storeGeneral(registry);
  });
  afterEach(async () => {
    await registry.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("stores a smaller root that agrees with the general one, with its derivation", async () => {
    const r = await specializeRoot(registry, general, { options: { no_symbols: true } });
    expect(r.stored).toBe(true);
    expect(r.fromRoot).toBe(general);
    expect(r.bindings).toBe('{"1":{"no_symbols":true}}');
    expect(r.nodes.specialized).toBeLessThan(r.nodes.general / 2);
    expect(r.bytes.specialized).toBeLessThan(r.bytes.general);
    expect(r.checked).toBeGreaterThan(0);
    expect(await registry.getSpecialization?.(r.root)).toMatchObject({
      root: r.root,
      fromRoot: general,
      bindings: r.bindings,
      derivedBy: DERIVED_BY,
    });
    // An ordinary root: its contract is derived, and its closure is collected as any other.
    const [impl] = await registry.findDucImplementationsByRoot(r.root);
    const contract = JSON.parse(
      new TextDecoder().decode((await registry.getDucContract(impl?.specHash ?? "")) ?? undefined),
    );
    expect(contract.inputs).toEqual([{ name: "str", type: "string" }]);
    expect(contract.name).toBe('digitsOrNumber{options:{"no_symbols":true}}');
    expect(contract.preconditions).toEqual([]);
    expect(JSON.parse(impl?.evidence ?? "{}").vectors.length).toBe(r.checked);
    await expect(
      collectClosure(registry, [{ specHash: impl?.specHash ?? "", graphRoot: r.root }]),
    ).resolves.toBeDefined();
  });

  it("binds by position as by name, and a dry run stores nothing", async () => {
    const r = await specializeRoot(registry, general, { "1": { comma: true } }, { dryRun: true });
    expect(r.stored).toBe(false);
    expect(r.bindings).toBe('{"1":{"comma":true}}');
    expect(await registry.findDucImplementationsByRoot(r.root)).toEqual([]);
    expect(await registry.getSpecialization?.(r.root)).toBeNull();
  });

  it("refuses a parameter the root does not have, and a call with no root", async () => {
    await expect(specializeRoot(registry, general, { nope: 1 })).rejects.toThrow(
      /no parameter nope/,
    );
    await expect(specializeRoot(registry, "f".repeat(64), { str: "1" })).rejects.toThrow();
  });

  it("is what find_modules calls for a decided fixed argument, by position (#2022 step 3)", async () => {
    await registry.close();
    const derive = projectSpecializer(join(dir, "r.sqlite"), { embeddings });
    const r = await derive(general, 1, { no_symbols: true });
    expect("root" in r && r.bytes.specialized < r.bytes.general).toBe(true);
    expect(await derive(general, 5, 1)).toEqual({
      refused: expect.stringMatching(/no parameter 5/),
    });
    expect(await projectSpecializer(join(dir, "none.sqlite"))(general, 1, {})).toEqual({
      refused: "no project registry",
    });
    registry = await openRegistry(join(dir, "r.sqlite"), { embeddings });
    if ("root" in r)
      expect(await registry.getSpecialization?.(r.root)).toMatchObject({ fromRoot: general });
  });

  it("refuses a binding that folds nothing: the root would not be smaller", async () => {
    // The options go straight into a call (isURL's `merge`): nothing to fold or decide.
    const through = await storeGeneral(
      registry,
      "export function viaCall(str: string, options: any): boolean { return check(str, options); }",
      { ...CONTRACT, name: "viaCall" },
    );
    await expect(specializeRoot(registry, through, { options: { a: 1 } })).rejects.toThrow(
      /nothing folds/,
    );
  });

  it("refuses a binding whose folds do not pay for its literal: the root would not be smaller", async () => {
    // `1 + 2` folds, but the bound object's fields are more nodes than the fold saves.
    const grows = await storeGeneral(
      registry,
      "export function grows(str: string, options: any): boolean { return check(str, options, 1 + 2); }",
      { ...CONTRACT, name: "grows" },
    );
    await expect(
      specializeRoot(registry, grows, { options: { a: 1, b: 2, c: 3 } }),
    ).rejects.toThrow(/would not be smaller/);
  });

  it("the command prints the numbers and exits 2 on a refusal", async () => {
    const path = join(dir, "r.sqlite");
    await registry.close();
    const ok = new CollectingLogger();
    expect(
      await specialize(
        [general, "--bind", '{"options":{"no_symbols":true}}', "--registry", path],
        ok,
        { embeddings },
      ),
    ).toBe(0);
    expect(ok.logLines.join("\n")).toMatch(/nodes \d+ → \d+/);
    const refused = new CollectingLogger();
    expect(
      await specialize([general, "--bind", '{"nope":1}', "--registry", path], refused, {
        embeddings,
      }),
    ).toBe(2);
    registry = await openRegistry(path, { embeddings });
  });
});

describe("the derived contract (#2022)", () => {
  it("drops the bound parameters and the conditions that mention them", () => {
    const c = derivedSpec(CONTRACT, new Map([[1, { strict: true }]]), '{options:{"strict":true}}');
    expect(c.inputs.map((p) => p.name)).toEqual(["str"]);
    expect(c.preconditions).toEqual([]);
    expect(c.postconditions).toEqual([]);
    expect(c.name).toBe('digitsOrNumber{options:{"strict":true}}');
    const unbound = derivedSpec(CONTRACT, new Map([[0, "12"]]), '{str:"12"}');
    expect(unbound.preconditions).toEqual(CONTRACT.preconditions);
  });
});
