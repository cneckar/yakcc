// SPDX-License-Identifier: Apache-2.0
// `yakcc finding` with counterexample evidence (#1693 phase 2): arguments on which a stored
// implementation's contract's preconditions hold and its result breaks a postcondition. The
// implementation is run as `yakcc emit --target ts` emits it, in the sandbox; the conditions are
// lifted and emitted as atoms are.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalize, specHash } from "@yakcc/contracts";
import { LIFTER_VERSION, liftAtom, packGraph } from "@yakcc/duc";
import { type DucImplementationRow, type Registry, openRegistry } from "@yakcc/registry";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { finding } from "./finding.js";
import { shave } from "./shave.js";

const embeddings = {
  dimension: 384,
  modelId: "test/zero",
  embed: async () => new Float32Array(384),
};

// The contract says the result is between 0 and 100; the implementation clamps only from above.
const SOURCE = `export function clampPercent(x: number): number {
  if (x > 100) return 100;
  return x;
}`;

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

const FULL = `export function clampPercent(x: number): number {
  if (x > 100) return 100;
  if (x < 0) return 0;
  return x;
}`;

/** The same implementation under a contract whose precondition is prose. */
const PROSE = { ...CONTRACT, preconditions: ["x is a finite number"] };

let dir: string;
let registry: string;
const subjects = new Map<string, { specHash: string; graphRoot: string }>();

async function store(
  r: Registry,
  contract: typeof CONTRACT,
  source = SOURCE,
): Promise<{ specHash: string; graphRoot: string }> {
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
  await r.storeDucImplementation(row);
  return { specHash: row.specHash, graphRoot: packed.root };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "yakcc-counterexample-"));
  registry = join(dir, "r.sqlite");
  const r = await openRegistry(registry, { embeddings });
  subjects.set("expr", await store(r, CONTRACT));
  subjects.set("prose", await store(r, PROSE));
  // (The same contract, clamped from below too.)
  subjects.set("full", await store(r, CONTRACT, FULL));
  await r.close();
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

function findingDir(
  name: string,
  evidence: Record<string, unknown>,
  { subject = "expr", kind = "violates-contract" } = {},
): string {
  const d = join(dir, name);
  mkdirSync(join(d, "evidence"), { recursive: true });
  writeFileSync(
    join(d, "finding.json"),
    JSON.stringify({
      subject: { implementation: subjects.get(subject) },
      claim: { kind, statement: "clampPercent returns a negative number for a negative input" },
      trigger: { inputs: ["x"], by: "a negative number", params: [0] },
      class: { impact: "wrong-result" },
    }),
  );
  writeFileSync(
    join(d, "evidence", "manifest.json"),
    JSON.stringify({ form: "counterexample", ...evidence }),
  );
  return d;
}

const run = async (argv: string[]): Promise<{ code: number; out: string; err: string }> => {
  const logger = new CollectingLogger();
  const code = await finding([...argv, "--registry", registry], logger, { embeddings });
  return { code, out: logger.logLines.join("\n"), err: logger.errLines.join("\n") };
};

describe("counterexample evidence (#1693 phase 2)", () => {
  it("a result that breaks the postcondition named is stored, reproduced, and checks again", async () => {
    const first = await run(["submit", findingDir("negative", { postcondition: 0, args: [-5] })]);
    expect(first.code, first.err).toBe(0);
    expect(first.out).toMatch(
      /^stored finding [0-9a-f]{64} \(reproduced\): .*returned -5; postcondition 0 \(result >= 0\) is false/,
    );
    const id = /[0-9a-f]{64}/.exec(first.out)?.[0] as string;
    const shown = await run(["show", id.slice(0, 10)]);
    expect(shown.code, shown.err).toBe(0);
    expect(shown.out).toContain(`subject: ${subjects.get("expr")?.specHash}:`);
    expect(shown.out).not.toContain("probe:");
    expect(shown.out).toContain('"form": "counterexample"');
    const checked = await run(["check", id]);
    expect(checked.code, checked.err).toBe(0);
    expect(checked.out).toMatch(/^reproduces: .*returned -5/);
  });

  it("is refused when the postcondition holds, the preconditions do not, or there is no such postcondition", async () => {
    const holds = await run(["submit", findingDir("holds", { postcondition: 0, args: [50] })]);
    expect(holds.code).toBe(1);
    expect(holds.err).toMatch(/returns 50, on which postcondition 0 holds/);
    // (The other postcondition: the result of 500 is clamped to 100.)
    const clamped = await run(["submit", findingDir("clamped", { postcondition: 1, args: [500] })]);
    expect(clamped.code).toBe(1);
    expect(clamped.err).toMatch(/returns 100, on which postcondition 1 holds/);
    const outside = await run([
      "submit",
      findingDir("outside", { postcondition: 0, args: [-5000] }),
    ]);
    expect(outside.code).toBe(1);
    expect(outside.err).toMatch(/do not meet its subject's contract's preconditions/);
    const none = await run(["submit", findingDir("none", { postcondition: 2, args: [-5] })]);
    expect(none.code).toBe(1);
    expect(none.err).toMatch(/has no postcondition 2 \(it has 2\)/);
    const arity = await run(["submit", findingDir("arity", { postcondition: 0, args: [-5, 1] })]);
    expect(arity.code).toBe(1);
    expect(arity.err).toMatch(/gives 2 arguments; the contract takes 1 \(x\)/);
  });

  it("a contract whose condition is prose cannot be checked: refused, not guessed", async () => {
    const r = await run([
      "submit",
      findingDir("prose", { postcondition: 0, args: [-5] }, { subject: "prose" }),
    ]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/a condition of its subject's contract does not lift/);
  });

  it("counterexample evidence is only for the claim violates-contract", async () => {
    const r = await run([
      "submit",
      findingDir("claim", { postcondition: 0, args: [-5] }, { kind: "misbehaves" }),
    ]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/counterexample evidence is for the claim violates-contract/);
  });
});

describe("findings filed from verify-l2 at shave (#1693 phase 2)", () => {
  it("a postcondition verify-l2 disproves is filed once, reproduced, against the shaved implementation", async () => {
    const file = join(dir, "clamp.ts");
    writeFileSync(
      file,
      `/**
 * Clamp a percentage.
 * @requires x >= -1000 && x <= 1000
 * @ensures result >= 0
 * @ensures result <= 100
 */
${SOURCE}
`,
    );
    const filing = join(dir, "filing.sqlite");
    const shaveOnce = async (): Promise<string> => {
      const logger = new CollectingLogger();
      const code = await shave([file, "--offline", "--registry", filing], logger, { embeddings });
      const out = [...logger.logLines, ...logger.errLines].join("\n");
      expect(code, out).toBe(0);
      return out;
    };
    const first = await shaveOnce();
    expect(first).toMatch(/findings: 1 filed from verify-l2/);
    expect(first).toMatch(/postcondition 0 \(result >= 0\) is false/);
    const r = await openRegistry(filing, { embeddings });
    try {
      const [d] = (await r.listL2Disproven?.()) ?? [];
      expect(d).toBeDefined();
      const id = /findings: 1 filed[^\n]*\n\s+([0-9a-f]{12})/.exec(first)?.[1] as string;
      const row = await r.getFinding?.(id);
      expect(row?.status).toBe("reproduced");
      expect(row?.subjects).toEqual([
        { specHash: d?.specHash, graphRoot: d?.graphRoot, role: "subject" },
      ]);
    } finally {
      await r.close();
    }
    // (Shaved again, the verdict is the one kept before: nothing is filed twice.)
    expect(await shaveOnce()).not.toMatch(/filed from verify-l2/);
  }, 120_000);
});

describe("a contract subject with disagreement evidence (#1693 phase 2)", () => {
  const contractDir = (name: string, args: unknown[]): string => {
    const d = join(dir, name);
    mkdirSync(join(d, "evidence"), { recursive: true });
    const spec = subjects.get("expr")?.specHash as string;
    writeFileSync(
      join(d, "finding.json"),
      JSON.stringify({
        subject: { contract: spec },
        claim: { kind: "undefined-corner", statement: "the contract leaves negative inputs open" },
        trigger: { inputs: ["x"], by: "a negative number", params: [0] },
      }),
    );
    writeFileSync(
      join(d, "evidence", "manifest.json"),
      JSON.stringify({
        form: "disagreement",
        implementations: [subjects.get("expr"), subjects.get("full")],
        args,
      }),
    );
    return d;
  };

  it("two implementations of the contract that differ on an allowed input: stored, reproduced", async () => {
    const r = await run(["submit", contractDir("open", [-5])]);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/\(reproduced\): .*returned -5, .*returned 0; both meet/);
    const id = /[0-9a-f]{64}/.exec(r.out)?.[0] as string;
    const shown = await run(["show", id]);
    expect(shown.out).toContain(
      `subject: ${subjects.get("full")?.specHash}:${subjects.get("full")?.graphRoot}`,
    );
  });

  it("is refused where they agree, or outside the preconditions", async () => {
    const agree = await run(["submit", contractDir("agree", [50])]);
    expect(agree.code).toBe(1);
    expect(agree.err).toMatch(/both implementations return 50/);
    const outside = await run(["submit", contractDir("outside-contract", [-5000])]);
    expect(outside.code).toBe(1);
    expect(outside.err).toMatch(/do not meet the contract's preconditions/);
  });
});
