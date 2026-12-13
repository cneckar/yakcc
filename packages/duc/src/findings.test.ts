// SPDX-License-Identifier: Apache-2.0
// The finding record (#1693, docs/FINDINGS.md): the committed zlib finding parses; what the format
// does not have is refused; the id is the hash of what is checked, not of the reader text.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FindingFormatError, findingId, libraryReaching, parseFinding } from "./findings.js";

const DIR = fileURLToPath(new URL("../vendor/zlib-1.2.12/finding/", import.meta.url));
const zlib = (): Record<string, unknown> => ({
  ...(JSON.parse(readFileSync(`${DIR}finding.json`, "utf8")) as Record<string, unknown>),
  evidence: JSON.parse(readFileSync(`${DIR}evidence/manifest.json`, "utf8")) as unknown,
});

describe("finding records (#1693)", () => {
  it("the committed CVE-2022-37434 finding parses, as read", () => {
    const f = parseFinding(zlib());
    expect(f.class?.aliases).toEqual(["CVE-2022-37434"]);
    expect(f.evidence).toMatchObject({
      form: "probe",
      entry: "yk_cve_2022_37434",
      args: [],
      verdict: { trap: "store" },
    });
    expect(findingId(f)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("the id ignores class and summary, and changes with what is checked", () => {
    const base = zlib();
    const id = findingId(parseFinding(base));
    const { class: _c, summary: _s, ...bare } = base;
    expect(findingId(parseFinding(bare))).toBe(id);
    expect(findingId(parseFinding({ ...base, summary: "reworded" }))).toBe(id);
    const claim = base.claim as Record<string, unknown>;
    expect(findingId(parseFinding({ ...base, claim: { ...claim, kind: "misbehaves" } }))).not.toBe(
      id,
    );
    const evidence = base.evidence as Record<string, unknown>;
    expect(
      findingId(parseFinding({ ...base, evidence: { ...evidence, verdict: { trap: "load" } } })),
    ).not.toBe(id);
  });

  it("refuses what the format does not have, with the reason", () => {
    const base = zlib();
    const refuses = (json: unknown, reason: RegExp): void => {
      expect(() => parseFinding(json)).toThrow(FindingFormatError);
      expect(() => parseFinding(json)).toThrow(reason);
    };
    refuses({ ...base, author: "someone" }, /member author/);
    refuses({ ...base, subject: { identity: "ab" } }, /names no implementation/);
    refuses(
      { ...base, subject: { implementation: { specHash: "AB", graphRoot: "cd" } } },
      /specHash is not 64 lowercase hex/,
    );
    refuses({ ...base, claim: { kind: "bad", statement: "x" } }, /claim.kind is not one of/);
    refuses({ ...base, evidence: { form: "lean_proof" } }, /lean_proof" is not built/);
    const evidence = base.evidence as Record<string, unknown>;
    refuses({ ...base, evidence: { ...evidence, args: [1] } }, /args is not a list of decimal/);
    refuses({ ...base, evidence: { ...evidence, verdict: { trap: "exec" } } }, /trap is not store/);
    refuses({ ...base, class: { cwe: "787" } }, /class.cwe is not CWE-<n>/);
  });

  it("a contract subject, shown by a disagreement of two of its implementations", () => {
    const base = zlib();
    const spec = "a".repeat(64);
    const impl = (c: string) => ({ specHash: spec, graphRoot: c.repeat(64) });
    const dx = {
      ...base,
      subject: { contract: spec },
      claim: { kind: "undefined-corner", statement: "the contract leaves -5 open" },
      evidence: { form: "disagreement", implementations: [impl("b"), impl("c")], args: [-5] },
    };
    expect(parseFinding(dx).subject).toEqual({ contract: spec });
    const refuses = (json: unknown, reason: RegExp): void =>
      expect(() => parseFinding(json)).toThrow(reason);
    refuses({ ...dx, claim: { ...dx.claim, kind: "misbehaves" } }, /claim undefined-corner/);
    refuses({ ...dx, subject: base.subject }, /is for a contract subject/);
    refuses({ ...dx, evidence: base.evidence }, /shown by disagreement evidence only/);
    refuses({ ...dx, subject: { contract: "AB" } }, /subject.contract is not 64/);
    refuses(
      { ...dx, evidence: { ...dx.evidence, implementations: [impl("b"), impl("b")] } },
      /the same implementation/,
    );
    refuses(
      {
        ...dx,
        evidence: {
          ...dx.evidence,
          implementations: [impl("b"), { specHash: "d".repeat(64), graphRoot: "c".repeat(64) }],
        },
      },
      /not both of the subject contract/,
    );
  });

  it("graph_flow evidence: a policy, the root, and a witness of value edges, for violates-property only", () => {
    const base = zlib();
    const root = { specHash: "a".repeat(64), graphRoot: "b".repeat(64) };
    const witness = {
      source: { kind: "parameter", index: 1 },
      steps: [
        { kind: "call", atom: "user", node: "n3", arg: 0 },
        {
          kind: "through",
          atom: "mid",
          node: "n4",
          arg: 0,
          inner: [{ kind: "op", atom: "id", node: "n1", from: "v0", to: "v1" }],
        },
      ],
      param: 2,
    };
    const flow = {
      ...base,
      claim: { kind: "violates-property", statement: "a caller's length reaches n" },
      evidence: { form: "graph_flow", policy: "uncontrolled-reaches-parameter", root, witness },
    };
    expect(parseFinding(flow).evidence).toEqual(flow.evidence);
    const refuses = (json: unknown, reason: RegExp): void =>
      expect(() => parseFinding(json)).toThrow(reason);
    refuses({ ...flow, claim: { ...flow.claim, kind: "undefined-corner" } }, /violates-property/);
    refuses({ ...flow, evidence: { ...flow.evidence, policy: "anything" } }, /evidence.policy/);
    refuses(
      { ...flow, evidence: { ...flow.evidence, witness: { ...witness, source: { kind: "env" } } } },
      /parameter or syscall/,
    );
    refuses(
      {
        ...flow,
        evidence: {
          ...flow.evidence,
          witness: { ...witness, steps: [{ kind: "jump", atom: "x", node: "n1" }] },
        },
      },
      /op, call, return or through/,
    );
    refuses(
      {
        ...flow,
        evidence: {
          ...flow.evidence,
          witness: { ...witness, steps: [{ kind: "call", atom: "x", node: "n 1", arg: 0 }] },
        },
      },
      /node is not an id/,
    );
  });

  it("smt_result evidence: a call obligation and the encoder, for undefined-corner only", () => {
    const base = zlib();
    const smt = {
      ...base,
      claim: { kind: "undefined-corner", statement: "shifted can call half outside x >= 0" },
      evidence: {
        form: "smt_result",
        obligation: "call_half_0_pre_0",
        encoder: "verify-l2/6",
        args: [-5],
      },
    };
    expect(parseFinding(smt).evidence).toEqual(smt.evidence);
    const refuses = (json: unknown, reason: RegExp): void =>
      expect(() => parseFinding(json)).toThrow(reason);
    refuses({ ...smt, claim: { ...smt.claim, kind: "violates-contract" } }, /undefined-corner/);
    refuses(
      { ...smt, evidence: { ...smt.evidence, obligation: "post_0" } },
      /call_<symbol>_<n>_pre_<k>/,
    );
    refuses({ ...smt, evidence: { ...smt.evidence, encoder: "z3" } }, /verify-l2\/<n>/);
    refuses({ ...smt, evidence: { ...smt.evidence, query: "(check-sat)" } }, /query/);
  });

  it("counterexample evidence: a postcondition index and arguments, for violates-contract only", () => {
    const base = zlib();
    const cx = {
      ...base,
      claim: { kind: "violates-contract", statement: "returns a negative number" },
      evidence: { form: "counterexample", postcondition: 1, args: [-5, { $type: "NaN" }] },
    };
    const f = parseFinding(cx);
    expect(f.evidence).toEqual({
      form: "counterexample",
      postcondition: 1,
      args: [-5, { $type: "NaN" }],
    });
    expect(findingId(f)).not.toBe(findingId(parseFinding(base)));
    const refuses = (json: unknown, reason: RegExp): void =>
      expect(() => parseFinding(json)).toThrow(reason);
    refuses({ ...cx, claim: base.claim }, /is for the claim violates-contract/);
    refuses({ ...cx, evidence: { ...cx.evidence, postcondition: -1 } }, /not an index from 0/);
    refuses({ ...cx, evidence: { ...cx.evidence, postcondition: "0" } }, /not an index from 0/);
    refuses({ ...cx, evidence: { ...cx.evidence, args: "x" } }, /args is not a list/);
    refuses({ ...cx, evidence: { ...cx.evidence, entry: "f" } }, /member entry/);
  });

  it("links musl's library as far as the sources reach", () => {
    const lib = libraryReaching(["memcpy(a, b, n);"]);
    expect(Object.keys(lib.atoms)).toContain("memcpy");
    expect(Object.keys(lib.atoms)).not.toContain("qsort");
  });
});
