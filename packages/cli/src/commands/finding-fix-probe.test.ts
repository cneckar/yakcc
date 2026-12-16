// SPDX-License-Identifier: Apache-2.0
// `yakcc finding fix` with probe evidence (#1694 phase 3): the finding's probe is run again with the
// fixing function in the subject's place (collectClosure's substitutions). A C function whose copy
// length underflows at n = 0 (as zlib's CVE-2022-37434), fixed by a patched unit.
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

const copy = (body: string) => `#include <string.h>
void yk_copy_name(char *dst, const char *src, unsigned n) { ${body} }
int yk_probe_overflow(void) {
  char src[32];
  char dst[16];
  memset(src, 'a', sizeof src);
  yk_copy_name(dst, src, 0);
  return dst[0];
}
`;
const BROKEN = copy("memcpy(dst, src, n - 1);");
// The patched copy: nothing to copy when n is 0.
const FIXED = copy("if (n > 0) memcpy(dst, src, n - 1);");
// Patched otherwise and still broken: it copies n - 1 bytes when n is 0 or 1.
const STILL = copy("if (n != 1) memcpy(dst, src, n - 1);");

const tools = spawnSync("clang", ["--version"]).status === 0;
const dir = mkdtempSync(join(tmpdir(), "yakcc-fix-probe-"));
const registry = join(dir, "registry.sqlite");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Each unit's yk_copy_name and yk_probe_overflow, by unit. */
const roots = new Map<string, { specHash: string; graphRoot: string }>();

beforeAll(async () => {
  if (!tools) return;
  for (const [unit, source] of [
    ["broken", BROKEN],
    ["fixed", FIXED],
    ["still", STILL],
  ] as const) {
    mkdirSync(join(dir, unit));
    writeFileSync(join(dir, unit, `${unit}.c`), source);
    const logger = new CollectingLogger();
    const code = await shave(
      [join(dir, unit, `${unit}.c`), "--offline", "--registry", registry],
      logger,
      { embeddings },
    );
    expect(code, [...logger.logLines, ...logger.errLines].join("\n")).toBe(0);
  }
  const r = await openRegistry(registry, { embeddings });
  const specOf = new Map<string, string>();
  for (const spec of await r.enumerateDucSpecs())
    for (const root of await r.listDucImplementations(spec)) specOf.set(root, spec);
  for (const row of (await r.listRootNames?.()) ?? [])
    if (row.graphRoot !== null && specOf.has(row.graphRoot) && row.name === "yk_probe_overflow") {
      const unit = row.pkg.replace(/@.*$/, "").replace(/\.c$/, "");
      const probe = { specHash: specOf.get(row.graphRoot) as string, graphRoot: row.graphRoot };
      roots.set(`${unit}:probe`, probe);
      // (The function the probe calls, from its closure.)
      for (const a of (await collectClosure(r, [probe])).atoms)
        if (a.name === "yk_copy_name" && a.specHash !== undefined && a.graphRoot !== undefined)
          roots.set(`${unit}:copy`, { specHash: a.specHash, graphRoot: a.graphRoot });
    }
  await r.close();
}, 900_000);

const run = async (
  f: typeof finding,
  argv: string[],
): Promise<{ code: number; out: string; err: string }> => {
  const logger = new CollectingLogger();
  const code = await f([...argv, "--registry", registry], logger, { embeddings });
  return { code, out: logger.logLines.join("\n"), err: logger.errLines.join("\n") };
};

describe.skipIf(!tools)("yakcc finding fix with probe evidence (#1694)", () => {
  it("re-runs the probe with the fix in the subject's place: a patch that still traps is refused, one that does not is stored", async () => {
    for (const k of [
      "broken:probe",
      "broken:copy",
      "fixed:copy",
      "still:copy",
      "fixed:probe",
      "still:probe",
    ])
      expect(roots.get(k), `${k}: ${[...roots.keys()].join(", ")}`).toBeDefined();
    const d = join(dir, "finding");
    mkdirSync(join(d, "evidence"), { recursive: true });
    writeFileSync(
      join(d, "finding.json"),
      JSON.stringify({
        subject: { implementation: roots.get("broken:copy") },
        claim: {
          kind: "undefined-corner",
          statement: "yk_copy_name stores past dst when n is 0: n - 1 underflows",
        },
        trigger: { inputs: ["n"], by: "a length of 0", params: [2] },
      }),
    );
    writeFileSync(
      join(d, "evidence", "manifest.json"),
      JSON.stringify({
        form: "probe",
        probe: roots.get("broken:probe"),
        entry: "yk_probe_overflow",
        args: [],
        verdict: { trap: "store" },
      }),
    );
    const stored = await run(finding, ["submit", d]);
    expect(stored.code, stored.err).toBe(0);
    const id = /[0-9a-f]{64}/.exec(stored.out)?.[0] as string;

    const still = await run(finding, ["fix", id, roots.get("still:copy")?.graphRoot as string]);
    expect(still.code).toBe(1);
    expect(still.err).toMatch(
      /the finding still holds on [0-9a-f]{12}: the probe trapped: memory trap: store/,
    );

    // `--in <root>`: the function of the subject's name in that root's closure (the patched unit's
    // probe holds the patched copy): the root that still traps is found and refused the same way.
    const viaIn = await run(finding, [
      "fix",
      id,
      "--in",
      roots.get("still:probe")?.graphRoot as string,
    ]);
    expect(viaIn.code).toBe(1);
    expect(viaIn.err).toMatch(/the finding still holds on/);
    const noName = await run(finding, [
      "fix",
      id,
      "--in",
      roots.get("broken:probe")?.graphRoot as string,
    ]);
    expect(noName.err).toMatch(
      /no functions named yk_copy_name in [0-9a-f]{12}'s closure, other than the subject/,
    );
    const fixed = await run(finding, [
      "fix",
      id,
      "--in",
      roots.get("fixed:probe")?.graphRoot as string,
    ]);
    expect(fixed.code, fixed.err).toBe(0);
    expect(fixed.out).toMatch(
      /^stored fix [0-9a-f]{64}: .*the probe, [0-9a-f]{12} in the subject's place, returned 0, not its verdict/,
    );

    // The probe audited --improved takes the fix: no finding is present.
    const l = new CollectingLogger();
    await audit(
      [
        roots.get("broken:probe")?.graphRoot as string,
        "--registry",
        registry,
        "--json",
        "--improved",
      ],
      l,
      { embeddings },
    );
    expect(JSON.parse(l.logLines.join("\n")).findings).toEqual([]);
  });
});
