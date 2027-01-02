// SPDX-License-Identifier: Apache-2.0
// A finding on a root a re-shave replaced, carried to the new root (#2882): checked again as
// `yakcc finding submit` checks it, stored only where it reproduces; the old finding stays.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { carryFindings } from "@yakcc/compile";
import { canonicalize, specHash } from "@yakcc/contracts";
import { LIFTER_VERSION, liftAtom, packGraph } from "@yakcc/duc";
import { type DucImplementationRow, type Registry, openRegistry } from "@yakcc/registry";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { finding, findingSandbox } from "./finding.js";

const embeddings = {
  dimension: 384,
  modelId: "test/zero",
  embed: async () => new Float32Array(384),
};

const CONTRACT = {
  name: "clampPercent",
  inputs: [{ name: "x", type: "number" }],
  outputs: [{ name: "result", type: "number" }],
  preconditions: ["x >= -1000 && x <= 1000"],
  postconditions: ["result >= 0", "result <= 100"],
  invariants: [],
  effects: [],
  level: "L0" as const,
};

// Clamped from above only; the same written another way (another graph, the same fault); and
// clamped from below too (the fault gone).
const SOURCE =
  "export function clampPercent(x: number): number {\n  if (x > 100) return 100;\n  return x;\n}";
const AGAIN =
  "export function clampPercent(x: number): number {\n  if (x > 100) return 100;\n  return x + 0;\n}";
const FIXED =
  "export function clampPercent(x: number): number {\n  if (x > 100) return 100;\n  if (x < 0) return 0;\n  return x;\n}";

let dir: string;
let registry: string;
const roots = new Map<string, { specHash: string; graphRoot: string }>();

async function store(
  r: Registry,
  source: string,
): Promise<{ specHash: string; graphRoot: string }> {
  const packed = packGraph(liftAtom(source));
  const row: DucImplementationRow = {
    specHash: specHash(CONTRACT),
    specCanonicalBytes: canonicalize(CONTRACT as unknown as Parameters<typeof canonicalize>[0]),
    graphIdentity: packed.identity,
    graphRoot: packed.root,
    formatVersion: packed.formatVersion,
    lifterVersion: LIFTER_VERSION,
    structure: packed.structure,
    links: packed.links as unknown as DucImplementationRow["links"],
  };
  await r.storeDucImplementation(row);
  return { specHash: row.specHash, graphRoot: packed.root };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "yakcc-carry-"));
  registry = join(dir, "r.sqlite");
  const r = await openRegistry(registry, { embeddings });
  roots.set("old", await store(r, SOURCE));
  roots.set("again", await store(r, AGAIN));
  roots.set("fixed", await store(r, FIXED));
  if (new Set([...roots.values()].map((v) => v.graphRoot)).size !== 3)
    throw new Error("the three sources lift to fewer than three graphs");
  await r.close();
  const d = join(dir, "negative");
  mkdirSync(join(d, "evidence"), { recursive: true });
  writeFileSync(
    join(d, "finding.json"),
    JSON.stringify({
      subject: { implementation: roots.get("old") },
      claim: {
        kind: "violates-contract",
        statement: "clampPercent returns a negative number for a negative input",
      },
      trigger: { inputs: ["x"], by: "a negative number", params: [0] },
      class: { impact: "wrong-result" },
    }),
  );
  writeFileSync(
    join(d, "evidence", "manifest.json"),
    JSON.stringify({ form: "counterexample", postcondition: 0, args: [-5] }),
  );
  const logger = new CollectingLogger();
  const code = await finding(["submit", d, "--registry", registry], logger, { embeddings });
  if (code !== 0) throw new Error(logger.errLines.join("\n"));
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const root = (k: string): string => roots.get(k)?.graphRoot as string;
const about = async (r: Registry, k: string) => (await r.findingsAbout?.([root(k)])) ?? [];

describe("a finding carried over a re-shave (#2882)", () => {
  it("is checked again on the new root and stored there where it reproduces; the old one stays", async () => {
    const r = await openRegistry(registry, { embeddings });
    try {
      const [old] = await about(r, "old");
      expect(old).toBeDefined();
      const carried = await carryFindings(r, [{ oldRoot: root("old"), newRoot: root("again") }], {
        sandbox: findingSandbox,
      });
      expect(carried).toHaveLength(1);
      const c = carried[0];
      if (c === undefined || !("id" in c)) throw new Error(JSON.stringify(c));
      expect(c.from).toBe(old?.id);
      expect(c.id).not.toBe(old?.id);
      expect(c.status).toBe("reproduced");
      expect(c.checkedBy).toMatch(/returned -5/);
      const onNew = await about(r, "again");
      expect(onNew.map((f) => f.id)).toEqual([c.id]);
      expect(onNew[0]?.subjects[0]?.graphRoot).toBe(root("again"));
      // The finding on the old root is where it was.
      expect((await about(r, "old")).map((f) => f.id)).toEqual([old?.id]);
      // Carried again, it is the same finding, already stored.
      const again = await carryFindings(r, [{ oldRoot: root("old"), newRoot: root("again") }], {
        sandbox: findingSandbox,
      });
      expect(again[0] !== undefined && "kept" in again[0] && again[0].kept).toBe(true);
    } finally {
      await r.close();
    }
  });

  it("is not stored on a new root where it does not reproduce", async () => {
    const r = await openRegistry(registry, { embeddings });
    try {
      const carried = await carryFindings(r, [{ oldRoot: root("old"), newRoot: root("fixed") }], {
        sandbox: findingSandbox,
      });
      expect(carried).toHaveLength(1);
      const c = carried[0];
      if (c === undefined || !("refused" in c)) throw new Error(JSON.stringify(c));
      expect(c.refused).toMatch(/^does not reproduce on the new roots: .*postcondition 0 holds/);
      expect(await about(r, "fixed")).toEqual([]);
    } finally {
      await r.close();
    }
  });

  it("carries nothing where no finding names a replaced root", async () => {
    const r = await openRegistry(registry, { embeddings });
    try {
      expect(
        await carryFindings(r, [{ oldRoot: root("fixed"), newRoot: root("again") }], {
          sandbox: findingSandbox,
        }),
      ).toEqual([]);
    } finally {
      await r.close();
    }
  });
});
