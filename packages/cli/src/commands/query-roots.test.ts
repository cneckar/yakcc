// SPDX-License-Identifier: Apache-2.0
// `yakcc query` (#1657, #2346): the catalog's exported roots ranked by their rendered names, by default.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { type RootNameRow, openRegistry } from "@yakcc/registry";
import { describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { query, rankRoots } from "./query.js";

const row = (id: string, rendered: string, exported = true): RootNameRow => ({
  pkg: "p",
  id,
  name: id.split("#")[1] ?? id,
  file: id.split("#")[0] ?? id,
  exported,
  graphRoot: null,
  closureSize: 1,
  closureChars: 10,
  version: 2,
  record: "{}",
  rendered,
  source: "",
});

// Letter counts: texts sharing letters are near.
const embed = async (t: string): Promise<Float32Array> => {
  const v = new Float32Array(26);
  for (const c of t.toLowerCase()) {
    const i = c.charCodeAt(0) - 97;
    if (i >= 0 && i < 26) v[i] = (v[i] ?? 0) + 1;
  }
  return v;
};

describe("rankRoots (#1657)", () => {
  it("ranks exported roots nearest first, leaves unexported ones out, and keeps k", async () => {
    const rows = [
      row("a.ts#zzz", "zzz"),
      row("a.ts#parse", "parse csv"),
      row("a.ts#hidden", "parse csv", false),
      row("b.ts#spare", "spare"),
    ];
    const ranked = await rankRoots(rows, "parse csv", embed, 2);
    expect(ranked.map((r) => r.row.id)).toEqual(["a.ts#parse", "b.ts#spare"]);
    expect(ranked[0]?.similarity).toBeCloseTo(1, 6);
  });
});

describe("yakcc query searches roots by default (#2346, steward 12-23 07:40)", () => {
  const embeddings = createOfflineEmbeddingProvider();
  const run = async (registry: string, args: string[]) => {
    const l = new CollectingLogger();
    const code = await query([...args, "--registry", registry], l, { embeddings });
    return { code, out: l.logLines.join("\n"), err: l.errLines.join("\n") };
  };

  it("ranks the root catalog when there is one, atoms on --atoms, and says so when there is none", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-query-roots-"));
    try {
      const withRoots = join(dir, "roots.sqlite");
      const r = await openRegistry(withRoots, { embeddings });
      await r.replaceRootNames("bytes@3.1.2", [
        {
          ...row("index.js#format", "bytes › format(value, options) → string"),
          pkg: "bytes@3.1.2",
        },
      ]);
      await r.close();
      const plain = await run(withRoots, ["format a number of bytes"]);
      expect(plain.code).toBe(0);
      expect(plain.out).toMatch(
        /^1\. similarity=\S+ graph=\S+ root=bytes@3\.1\.2\/index\.js#format/,
      );
      expect((await run(withRoots, ["format bytes", "--roots"])).out).toMatch(/root=bytes@3\.1\.2/);
      const atoms = await run(withRoots, ["format bytes", "--atoms"]);
      expect(atoms.code).toBe(0);
      expect(atoms.out).not.toMatch(/root=bytes/);
      expect((await run(withRoots, ["x", "--atoms", "--roots"])).code).toBe(1);

      const empty = join(dir, "empty.sqlite");
      await (await openRegistry(empty, { embeddings })).close();
      const none = await run(empty, ["format bytes"]);
      expect(none.code).toBe(0);
      expect(none.out).toMatch(/^no root catalog in this registry: ranking atoms/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
