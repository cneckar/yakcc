// SPDX-License-Identifier: Apache-2.0
// `yakcc finding` and `yakcc audit` (#1693): a finding against a shaved C function, its probe
// re-run before it is stored; a finding whose probe does not give its verdict refused; the audit of
// a root whose closure contains the subject, and of one whose closure does not.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectClosure } from "@yakcc/compile";
import type { EmbeddingProvider } from "@yakcc/contracts";
import { openRegistry } from "@yakcc/registry";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { audit, finding } from "./finding.js";
import { shave } from "./shave.js";

const embeddings: EmbeddingProvider = {
  dimension: 384,
  modelId: "test/zero",
  embed: async () => new Float32Array(384),
};

// The subject copies n - 1 bytes, so n = 0 copies about 4 GiB (an unsigned underflow, as zlib's
// CVE-2022-37434); one probe gives it 0, the other the buffer's size (it fits). (A probe whose
// native run returns, its overflow unnoticed, while the memory model traps is refused by the shave:
// its evidence differs from the native original. Natively this one crashes, which is no vector.)
const SOURCE = `#include <string.h>
#include <unistd.h>
void yk_copy_name(char *dst, const char *src, unsigned n) { memcpy(dst, src, n - 1); }
int yk_probe_overflow(void) {
  char src[32];
  char dst[16];
  memset(src, 'a', sizeof src);
  yk_copy_name(dst, src, 0);
  return dst[0];
}
int yk_probe_inside(void) {
  char src[32];
  char dst[16];
  memset(src, 'a', sizeof src);
  yk_copy_name(dst, src, sizeof dst);
  return dst[0];
}
int yk_unrelated(int x) { return x * 2 + 1; }
int yk_copy_user(const char *src, unsigned n) {
  char dst[16];
  yk_copy_name(dst, src, n > sizeof dst ? sizeof dst : n);
  return dst[0];
}
int yk_copy_read(void) {
  char src[32];
  char dst[16];
  unsigned n = 1;
  memset(src, 'a', sizeof src);
  if (read(0, &n, sizeof n) < 0) return -1;
  yk_copy_name(dst, src, n);
  return dst[0];
}
`;

const tools = spawnSync("clang", ["--version"]).status === 0;
const dir = mkdtempSync(join(tmpdir(), "yakcc-finding-"));
const registry = join(dir, "registry.sqlite");
const roots = new Map<string, { specHash: string; graphRoot: string }>();
afterAll(() => rmSync(dir, { recursive: true, force: true }));

beforeAll(async () => {
  if (!tools) return;
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "copy.c"), SOURCE);
  const logger = new CollectingLogger();
  const code = await shave(
    [join(dir, "src", "copy.c"), "--offline", "--registry", registry],
    logger,
    { embeddings },
  );
  expect(code, [...logger.logLines, ...logger.errLines].join("\n")).toBe(0);
  const r = await openRegistry(registry, { embeddings });
  // (Each function by its name in the root catalog, with the contract its root is stored under.)
  const specOf = new Map<string, string>();
  for (const spec of await r.enumerateDucSpecs())
    for (const root of await r.listDucImplementations(spec)) specOf.set(root, spec);
  for (const row of (await r.listRootNames?.()) ?? [])
    if (row.graphRoot !== null && specOf.has(row.graphRoot))
      roots.set(row.name, {
        specHash: specOf.get(row.graphRoot) as string,
        graphRoot: row.graphRoot,
      });
  // (A function the unit calls is not an entry of the catalog: the subject, from a probe's closure.)
  const probe = roots.get("yk_probe_inside");
  if (probe !== undefined)
    for (const a of (await collectClosure(r, [probe])).atoms)
      if (a.name === "yk_copy_name" && a.specHash !== undefined && a.graphRoot !== undefined)
        roots.set(a.name, { specHash: a.specHash, graphRoot: a.graphRoot });
  await r.close();
}, 900_000);

/** A finding directory against yk_copy_name, its probe and verdict given. */
function findingDir(name: string, probe: string, verdict: unknown): string {
  const d = join(dir, name);
  mkdirSync(join(d, "evidence"), { recursive: true });
  writeFileSync(
    join(d, "finding.json"),
    JSON.stringify({
      subject: { implementation: roots.get("yk_copy_name") },
      claim: {
        kind: "undefined-corner",
        statement: "yk_copy_name stores past dst when n is 0: n - 1 underflows",
      },
      trigger: { inputs: ["n"], by: "a length of 0", params: [2] },
      class: { cwe: "CWE-191", impact: "write-out-of-bounds" },
      summary: "An unsigned underflow in a copy's length.",
    }),
  );
  writeFileSync(
    join(d, "evidence", "manifest.json"),
    JSON.stringify({ form: "probe", probe: roots.get(probe), entry: probe, args: [], verdict }),
  );
  return d;
}

const run = async (
  f: typeof finding,
  argv: string[],
): Promise<{ code: number; out: string; err: string }> => {
  const logger = new CollectingLogger();
  const code = await f([...argv, "--registry", registry], logger, { embeddings });
  return { code, out: logger.logLines.join("\n"), err: logger.errLines.join("\n") };
};

describe.skipIf(!tools)("yakcc finding and yakcc audit (#1693)", () => {
  it("each function is stored", () => {
    for (const n of [
      "yk_copy_name",
      "yk_probe_overflow",
      "yk_probe_inside",
      "yk_unrelated",
      "yk_copy_user",
      "yk_copy_read",
    ])
      expect(roots.get(n), n).toBeDefined();
  });

  it("a finding whose probe traps as it states is stored, reproduced; a second submit keeps it", async () => {
    const d = findingDir("overflow", "yk_probe_overflow", { trap: "store" });
    const first = await run(finding, ["submit", d]);
    expect(first.code, first.err).toBe(0);
    expect(first.out).toMatch(
      /^stored finding [0-9a-f]{64} \(reproduced\): .*trapped: memory trap: store/,
    );
    const again = await run(finding, ["submit", d]);
    expect(again.code, again.err).toBe(0);
    expect(again.out).toMatch(/already stored \(reproduced\)/);
    const id = /[0-9a-f]{64}/.exec(first.out)?.[0] as string;
    const shown = await run(finding, ["show", id.slice(0, 10)]);
    expect(shown.code, shown.err).toBe(0);
    expect(shown.out).toContain(`subject: ${roots.get("yk_copy_name")?.specHash}:`);
    expect(shown.out).toContain(`probe: ${roots.get("yk_probe_overflow")?.specHash}:`);
    const checked = await run(finding, ["check", id]);
    expect(checked.code, checked.err).toBe(0);
    expect(checked.out).toMatch(/^reproduces: /);
  });

  it("a finding whose probe does not give its verdict is refused and not stored", async () => {
    const d = findingDir("inside", "yk_probe_inside", { trap: "store" });
    const r = await run(finding, ["submit", d]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/refused: .*does not give its verdict .*returned 97/);
    // (And one whose probe's closure does not contain the subject.)
    const far = await run(finding, [
      "submit",
      findingDir("unrelated", "yk_unrelated", { returns: "1" }),
    ]);
    expect(far.code).toBe(1);
    expect(far.err).toMatch(/closure does not contain its subject/);
  });

  it("the audit of a root reaching the subject reports the finding and its chain; of one not, none", async () => {
    const hit = await run(audit, [
      `${roots.get("yk_probe_overflow")?.specHash}:${roots.get("yk_probe_overflow")?.graphRoot}`,
      "--json",
    ]);
    expect(hit.code, hit.err).toBe(0);
    const json = JSON.parse(hit.out) as {
      findings: { status: string; present: boolean; chain: { name: string }[] }[];
    };
    expect(json.findings).toHaveLength(1);
    expect(json.findings[0]?.status).toBe("reproduced");
    expect(json.findings[0]?.chain.map((c) => c.name)).toEqual([
      "yk_probe_overflow",
      "yk_copy_name",
    ]);
    // (The other probe reaches the subject too: presence is the closure's, not the probe's run.)
    const inside = await run(audit, [roots.get("yk_probe_inside")?.graphRoot as string]);
    expect(inside.out).toMatch(/1 finding\(s\)/);
    const none = await run(audit, [roots.get("yk_unrelated")?.graphRoot as string]);
    expect(none.code, none.err).toBe(0);
    expect(none.out).toMatch(/, 0 finding\(s\)$/);
  });

  it("a directory that is not a finding is refused with the reason", async () => {
    const d = join(dir, "bad");
    mkdirSync(join(d, "evidence"), { recursive: true });
    writeFileSync(join(d, "finding.json"), JSON.stringify({ subject: {}, claim: {} }));
    writeFileSync(join(d, "evidence", "manifest.json"), "{}");
    const r = await run(finding, ["submit", d]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/is not a finding: subject names no implementation/);
  });

  it("triggerable: not from a probe's constants; from a caller's parameter, or what read() hands in", async () => {
    const verdict = async (name: string) => {
      const r = await run(audit, [roots.get(name)?.graphRoot as string, "--json"]);
      expect(r.code, r.err).toBe(0);
      return (JSON.parse(r.out) as { findings: { triggerable: unknown }[] }).findings[0]
        ?.triggerable;
    };
    expect(await verdict("yk_probe_overflow")).toEqual({ verdict: "no" });
    expect(await verdict("yk_probe_inside")).toEqual({ verdict: "no" });
    expect(await verdict("yk_copy_user")).toEqual({
      verdict: "yes",
      by: { kind: "parameter", index: 1 },
    });
    expect(await verdict("yk_copy_read")).toMatchObject({
      verdict: "yes",
      by: { kind: "source" },
    });
  });

  it("shown: a chain of value edges from the root's parameter; none for what read() writes to memory", async () => {
    const shown = async (name: string) => {
      const r = await run(audit, [roots.get(name)?.graphRoot as string, "--json"]);
      expect(r.code, r.err).toBe(0);
      return (JSON.parse(r.out) as { findings: { shown?: { source: unknown; param: number } }[] })
        .findings[0]?.shown;
    };
    expect(await shown("yk_copy_user")).toMatchObject({
      source: { kind: "parameter", index: 1 },
      param: 2,
    });
    // read() hands n in through memory, which a witness does not claim: `yes` stays an upper bound.
    expect(await shown("yk_copy_read")).toBeUndefined();
    // The witness, as graph_flow evidence: re-derived by the receiver; a forged one is refused.
    const witness = await shown("yk_copy_user");
    const flowDir = (name: string, w: unknown): string => {
      const d = join(dir, name);
      mkdirSync(join(d, "evidence"), { recursive: true });
      writeFileSync(
        join(d, "finding.json"),
        JSON.stringify({
          subject: { implementation: roots.get("yk_copy_name") },
          claim: {
            kind: "violates-property",
            statement: "a length its caller does not control reaches yk_copy_name's n",
          },
          trigger: { inputs: ["n"], by: "yk_copy_user's caller", params: [2] },
        }),
      );
      writeFileSync(
        join(d, "evidence", "manifest.json"),
        JSON.stringify({
          form: "graph_flow",
          policy: "uncontrolled-reaches-parameter",
          root: roots.get("yk_copy_user"),
          witness: w,
        }),
      );
      return d;
    };
    const flowed = await run(finding, ["submit", flowDir("flow", witness)]);
    expect(flowed.code, flowed.err).toBe(0);
    expect(flowed.out).toMatch(
      /\(reproduced\): yk_copy_user's parameter 1 reaches parameter 2 of yk_copy_name: \d+ value edges re-derived, none through memory/,
    );
    const forged = await run(finding, [
      "submit",
      flowDir("forged", { ...(witness as object), source: { kind: "parameter", index: 0 } }),
    ]);
    expect(forged.code).toBe(1);
    expect(forged.err).toMatch(/its witness does not hold/);
    const text = await run(audit, [roots.get("yk_copy_user")?.graphRoot as string]);
    expect(text.out).toMatch(
      /shown: the root's parameter 1 reaches parameter 2, through yk_copy_user( → [\w]+)* \(\d+ value edges, none through memory\)/,
    );
  });
});
