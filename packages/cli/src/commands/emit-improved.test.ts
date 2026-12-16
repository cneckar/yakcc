// SPDX-License-Identifier: Apache-2.0
// `yakcc emit --improved` and `yakcc audit --improved` (#1694 phase 2): the closure with the stored
// fixes the default policy takes in place of what they fix, for a caller of the fixed function and
// for the function itself.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SubstitutionError, collectClosure, resolveGraphRoot } from "@yakcc/compile";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { openRegistry } from "@yakcc/registry";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { emit } from "./emit.js";
import { audit, finding } from "./finding.js";
import { shave } from "./shave.js";

const root = mkdtempSync(join(tmpdir(), "yakcc-emit-improved-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const embeddings = createOfflineEmbeddingProvider();
const registry = join(root, "r.sqlite");

const clamp = (below: boolean) =>
  [
    "/**",
    " * Clamp a percentage.",
    " * @requires x >= -1000 && x <= 1000",
    " * @ensures result >= 0",
    " * @ensures result <= 100",
    " */",
    "export function clampPercent(x: number): number {",
    "  if (x > 100) return 100;",
    ...(below ? ["  if (x < 0) return 0;"] : []),
    "  return x;",
    "}",
    "",
  ].join("\n");

let clampRoot: string;
let scoreRoot: string;
let fixedRoot: string;

async function shaveDir(name: string, files: Record<string, string>): Promise<string> {
  // (Each a version of one package: a patched source is a new version, as the gate's step shaves it.)
  const dir = join(root, name);
  const src = join(dir, "src");
  mkdirSync(src, { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: "pct",
      version: name === "broken" ? "1.0.0" : "1.0.1",
      main: "src/index.ts",
    }),
  );
  writeFileSync(join(dir, ".yakccrc.json"), JSON.stringify({ mode: "local" }));
  for (const [f, text] of Object.entries(files)) writeFileSync(join(src, f), text);
  const l = new CollectingLogger();
  expect(await shave([dir, "--offline", "--registry", registry], l, { embeddings })).toBe(0);
  return l.logLines.join("\n");
}

beforeAll(async () => {
  const out = await shaveDir("broken", {
    "index.ts": clamp(false),
    "score.ts":
      'import { clampPercent } from "./index.js";\n/** A score as a percentage. */\nexport function score(hits: number, total: number): number {\n  return clampPercent((hits * 100) / total);\n}\n',
  });
  const id = /^ {4}([0-9a-f]{12}) Clamp-a-percentage/m.exec(out)?.[1] as string;
  let r = await openRegistry(registry, { embeddings });
  try {
    const names = await r.listRootNames();
    clampRoot = names.find((n) => n.name === "clampPercent")?.graphRoot as string;
    scoreRoot = names.find((n) => n.name === "score")?.graphRoot as string;
  } finally {
    await r.close();
  }
  await shaveDir("patched", { "index.ts": clamp(true) });
  r = await openRegistry(registry, { embeddings });
  try {
    fixedRoot = (await r.listRootNames()).find(
      (n) => n.name === "clampPercent" && n.graphRoot !== clampRoot,
    )?.graphRoot as string;
  } finally {
    await r.close();
  }
  const fixed = new CollectingLogger();
  expect(
    await finding(["fix", id, fixedRoot, "--registry", registry], fixed, { embeddings }),
    fixed.errLines.join("\n"),
  ).toBe(0);
}, 240000);

const emitted = async (rootText: string, improved: boolean, out: string) => {
  const l = new CollectingLogger();
  const code = await emit(
    [
      rootText,
      "--target",
      "ts",
      "--registry",
      registry,
      "--out",
      out,
      ...(improved ? ["--improved"] : []),
    ],
    l,
    { embeddings },
  );
  expect(code, l.errLines.join("\n")).toBe(0);
  const text = readdirSync(out)
    .map((f) => readFileSync(join(out, f), "utf8"))
    .join("\n");
  return { log: l.logLines.join("\n"), text };
};

const findingsOf = async (rootText: string, improved: boolean) => {
  const l = new CollectingLogger();
  await audit(
    [rootText, "--registry", registry, "--json", ...(improved ? ["--improved"] : [])],
    l,
    {
      embeddings,
    },
  );
  return JSON.parse(l.logLines.join("\n")).findings as unknown[];
};

describe("yakcc emit/audit --improved (#1694 phase 2)", () => {
  it("a caller's closure takes the fix of the function it calls", async () => {
    expect(fixedRoot).toBeDefined();
    const plain = await emitted(scoreRoot, false, join(root, "out-plain"));
    expect(plain.text).not.toMatch(/< \(0\)/);
    const better = await emitted(scoreRoot, true, join(root, "out-improved"));
    expect(better.log).toMatch(/^took [0-9a-f]{12} → [0-9a-f]{12} {2}fix \[checked\]/m);
    expect(better.text).toMatch(/< \(0\)/);
    expect(await findingsOf(scoreRoot, false)).toHaveLength(1);
    expect(await findingsOf(scoreRoot, true)).toHaveLength(0);
  });

  it("the fixed function itself, given as the root, is emitted and audited as its fix", async () => {
    const better = await emitted(clampRoot, true, join(root, "out-self"));
    expect(better.text).toMatch(/< \(0\)/);
    expect(await findingsOf(clampRoot, true)).toHaveLength(0);
  });

  it("refuses to put a module's graph in place of a function's", async () => {
    const r = await openRegistry(registry, { embeddings });
    try {
      // clampPercent, given as a root, is held by its module's atom: that atom's root is a module's.
      const own = await collectClosure(r, [await resolveGraphRoot(r, clampRoot)]);
      const moduleRoot = own.atoms.find((a) => a.module !== undefined)?.graphRoot as string;
      expect(moduleRoot).toBeDefined();
      await expect(
        collectClosure(r, [await resolveGraphRoot(r, scoreRoot)], {
          substitutions: new Map([[clampRoot, moduleRoot]]),
        }),
      ).rejects.toBeInstanceOf(SubstitutionError);
    } finally {
      await r.close();
    }
  });
});
