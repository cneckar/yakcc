// SPDX-License-Identifier: Apache-2.0
// `yakcc finding fix` (#1694 phase 3): a root registered as a fix of a finding, checked by re-running
// the finding's evidence on it, stored as a `fix` improvement of the finding's subject; the finding is
// then resolved in `yakcc audit` and the fix listed by `yakcc improve`.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalize, specHash } from "@yakcc/contracts";
import { LIFTER_VERSION, liftAtom, packGraph } from "@yakcc/duc";
import { type DucImplementationRow, type Registry, openRegistry } from "@yakcc/registry";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { audit, finding } from "./finding.js";
import { improve } from "./improve.js";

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

const SOURCES = {
  // Clamps only from above: -5 gives -5.
  broken:
    "export function clampPercent(x: number): number {\n  if (x > 100) return 100;\n  return x;\n}",
  // Clamps from below too.
  fixed:
    "export function clampPercent(x: number): number {\n  if (x > 100) return 100;\n  if (x < 0) return 0;\n  return x;\n}",
  // Another graph (`x > 100 ? 100 : x` is the same graph as the first), clamping only far below:
  // -5 still gives -5.
  rewritten:
    "export function clampPercent(x: number): number {\n  if (x > 100) return 100;\n  if (x < -2000) return 0;\n  return x;\n}",
  // Clamps from below, and reads the clock: it reaches a capability the subject does not.
  clocked:
    "export function clampPercent(x: number): number {\n  if (x > 100) return 100;\n  if (x < 0) return Date.now() > 0 ? 0 : 1;\n  return x;\n}",
};

let dir: string;
let registry: string;
const roots = new Map<string, { specHash: string; graphRoot: string }>();

async function store(
  r: Registry,
  contract: Record<string, unknown>,
  source: string,
): Promise<{ specHash: string; graphRoot: string }> {
  const packed = packGraph(liftAtom(source));
  const row: DucImplementationRow = {
    specHash: specHash(contract as unknown as Parameters<typeof specHash>[0]),
    specCanonicalBytes: canonicalize(contract as unknown as Parameters<typeof canonicalize>[0]),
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

const run = async (argv: string[]): Promise<{ code: number; out: string; err: string }> => {
  const logger = new CollectingLogger();
  const code = await finding([...argv, "--registry", registry], logger, { embeddings });
  return { code, out: logger.logLines.join("\n"), err: logger.errLines.join("\n") };
};

let findingId: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "yakcc-fix-"));
  registry = join(dir, "r.sqlite");
  const r = await openRegistry(registry, { embeddings });
  roots.set("broken", await store(r, CONTRACT, SOURCES.broken));
  // A fix shaved from patched source names its contract after the new source: the same contract
  // under another name.
  roots.set("fixed", await store(r, { ...CONTRACT, name: "clampPercent-2f1a9c" }, SOURCES.fixed));
  roots.set("rewritten", await store(r, CONTRACT, SOURCES.rewritten));
  roots.set("clocked", await store(r, CONTRACT, SOURCES.clocked));
  // Another fixed graph, stored only under a contract that says less: no postcondition 0. (The same
  // source as `fixed` would be the same graph, which implements the full contract too.)
  roots.set(
    "weaker",
    await store(
      r,
      { ...CONTRACT, postconditions: ["result <= 100"] },
      "export function clampPercent(x: number): number {\n  if (x > 100) return 100;\n  if (x < 0) return 1;\n  return x;\n}",
    ),
  );
  await r.close();
  const d = join(dir, "negative");
  mkdirSync(join(d, "evidence"), { recursive: true });
  writeFileSync(
    join(d, "finding.json"),
    JSON.stringify({
      subject: { implementation: roots.get("broken") },
      claim: { kind: "violates-contract", statement: "clampPercent returns a negative number" },
      trigger: { inputs: ["x"], by: "a negative number", params: [0] },
    }),
  );
  writeFileSync(
    join(d, "evidence", "manifest.json"),
    JSON.stringify({ form: "counterexample", postcondition: 0, args: [-5] }),
  );
  const stored = await run(["submit", d]);
  expect(stored.code, stored.err).toBe(0);
  findingId = /[0-9a-f]{64}/.exec(stored.out)?.[0] as string;
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const root = (name: string): string => roots.get(name)?.graphRoot as string;

describe("yakcc finding fix (#1694 phase 3)", () => {
  it("refuses a root on which the finding still holds, the subject itself, another contract, and one that reaches more", async () => {
    const still = await run(["fix", findingId.slice(0, 12), root("rewritten")]);
    expect(still.code).toBe(1);
    expect(still.err).toMatch(/the finding still holds on [0-9a-f]{12}: .*returned -5/);
    const self = await run(["fix", findingId, root("broken")]);
    expect(self.code).toBe(1);
    expect(self.err).toMatch(/it is the finding's own subject/);
    const weaker = await run(["fix", findingId, root("weaker")]);
    expect(weaker.code).toBe(1);
    expect(weaker.err).toMatch(/implements no contract that says what the subject's/);
    const clocked = await run(["fix", findingId, root("clocked")]);
    expect(clocked.code).toBe(1);
    expect(clocked.err).toMatch(/it reaches more: /);
  });

  it("stores a fix under the same contract by another name; the audit shows the finding resolved and improve lists it", async () => {
    const before = new CollectingLogger();
    await audit([root("broken"), "--registry", registry, "--json"], before, { embeddings });
    const unresolved = JSON.parse(before.logLines.join("\n"));
    expect(unresolved.findings[0].status).toBe("reproduced");
    expect(unresolved.findings[0].fixes).toEqual([]);

    const fixed = await run(["fix", findingId.slice(0, 12), root("fixed")]);
    expect(fixed.code, fixed.err).toBe(0);
    expect(fixed.out).toMatch(
      /^stored fix [0-9a-f]{64}: [0-9a-f]{12} fixes finding [0-9a-f]{12} in [0-9a-f]{12} \(checked\): [0-9a-f]{12} returns 0, on which postcondition 0 holds/,
    );
    const improvement = /stored fix ([0-9a-f]{64})/.exec(fixed.out)?.[1];

    const after = new CollectingLogger();
    await audit([root("broken"), "--registry", registry, "--json"], after, { embeddings });
    const hit = JSON.parse(after.logLines.join("\n")).findings[0];
    expect(hit.status).toBe("resolved");
    expect(hit.checked).toBe("reproduced");
    expect(hit.fixes).toEqual([{ improvement, by: root("fixed"), status: "checked" }]);
    const text = new CollectingLogger();
    await audit([root("broken"), "--registry", registry], text, { embeddings });
    expect(text.logLines.join("\n")).toMatch(/resolved \(reproduced\) violates-contract/);
    expect(text.logLines.join("\n")).toContain(`fixed by: ${root("fixed").slice(0, 12)}`);

    const listed = new CollectingLogger();
    expect(await improve([root("broken"), "--registry", registry], listed, { embeddings })).toBe(0);
    expect(listed.logLines.join("\n")).toContain(
      `→ ${root("fixed").slice(0, 12)}  fix (finding ${findingId.slice(0, 12)}) [checked]`,
    );
    // The same fix again is the same record.
    expect((await run(["fix", findingId, root("fixed")])).code).toBe(0);
    const again = new CollectingLogger();
    await improve([root("broken"), "--registry", registry, "--json"], again, { embeddings });
    expect(JSON.parse(again.logLines.join("\n")).roots[0].improvements).toHaveLength(1);
  });
});
