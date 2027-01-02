// SPDX-License-Identifier: Apache-2.0
// A fetched module carries its package's notice (cneckar/yakcc#2960 row 6): the written file's
// header names the package, its licence and its copyright lines, and THIRD-PARTY-NOTICES.md holds
// the licence text, once; nothing is made up for a package whose shave recorded none.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseModuleIndex } from "@yakcc/discovery-search";
import { describe, expect, it } from "vitest";
import type { HttpClient } from "../http-client.js";
import { type ModuleToolDeps, makeGetModuleTool } from "./modules.js";
import {
  type BlockNoticeRegistry,
  NOTICES_BEGIN,
  NOTICES_END,
  NO_GRAPH_FOR_BLOCK,
  type RecordedNotice,
  modulePackages,
  noticeEntry,
  withNoticeEntries,
} from "./notices.js";

const http = {} as HttpClient;
const entry = (pkg: string, licence: string | null) => ({
  id: `${pkg}/clamp`,
  pkg,
  sourceFile: "index.js",
  name: "clamp",
  text: `${pkg} › clamp(x, lo, hi) [entry]\nClamp a number into a range.`,
  closureTokens: 20,
  closure: [`${pkg}/clamp`],
  ...(licence !== null ? { licence } : {}),
});
const index = parseModuleIndex({
  version: 1,
  model: "test-model",
  entries: [
    entry("tinyclamp@1.2.3", "MIT"),
    entry("bare@0.1.0", null),
    entry("served@2.0.0", "ISC"),
  ],
  vectors: [
    [1, 0],
    [0, 1],
    [1, 1],
  ],
  sources: {
    "tinyclamp@1.2.3/clamp": "function clamp(x, lo, hi) { return x < lo ? lo : x > hi ? hi : x; }",
    "bare@0.1.0/clamp": "function clamp(x) { return x; }",
    "served@2.0.0/clamp": "function clamp(x) { return x; }",
  },
});
const MIT_TEXT =
  "MIT License\n\nCopyright (c) 2021 Ada Lovelace\n\nPermission is hereby granted, free of charge, to any person obtaining a copy.\n";
const recorded: Record<string, RecordedNotice> = {
  "tinyclamp@1.2.3": {
    file: "LICENSE",
    text: MIT_TEXT,
    copyright: ["Copyright (c) 2021 Ada Lovelace"],
    author: "Ada",
  },
  // Shaved with no licence file: recorded with none.
  "bare@0.1.0": { file: null, text: null, copyright: [], author: "Someone" },
  // served@2.0.0: a root the server's catalog serves, with no notice in the project's registry.
};
const BUNDLE = "const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);";
const deps = (root: string, over: Partial<ModuleToolDeps> = {}): ModuleToolDeps => ({
  loadIndex: async () => index,
  embed: async () => ({ vector: Float32Array.from([1, 0]), model: "test-model" }),
  loadBundle: async () => BUNDLE,
  loadNotice: async (pkg) => recorded[pkg] ?? null,
  projectRoot: () => root,
  ...over,
});
const json = async (p: Promise<{ text: string }[]>) => JSON.parse((await p)[0]?.text ?? "null");
const count = (s: string, part: string) => s.split(part).length - 1;

describe("yakcc_get_module with into writes the package's notice (#2960 row 6)", () => {
  it("heads the file with the package, licence and copyright line, and writes THIRD-PARTY-NOTICES.md once", async () => {
    const root = mkdtempSync(join(tmpdir(), "yakcc-notices-"));
    try {
      const tool = makeGetModuleTool(deps(root));
      const r = await json(tool.handler({ id: "tinyclamp@1.2.3/clamp", into: "src/a.ts" }, http));
      expect(r).toMatchObject({ wrote: "src/a.ts", licence: "MIT" });
      expect(r.notices).toMatch(/THIRD-PARTY-NOTICES\.md holds tinyclamp@1\.2\.3's licence/);
      expect(readFileSync(join(root, "src/a.ts"), "utf8")).toBe(
        `// From tinyclamp@1.2.3, licence MIT; its notice is in THIRD-PARTY-NOTICES.md.\n// Copyright (c) 2021 Ada Lovelace\n${BUNDLE}\n`,
      );
      const notices = readFileSync(join(root, "THIRD-PARTY-NOTICES.md"), "utf8");
      expect(notices.startsWith(`${NOTICES_BEGIN}\n`)).toBe(true);
      expect(notices.endsWith(`${NOTICES_END}\n`)).toBe(true);
      expect(notices).toContain(
        "### tinyclamp@1.2.3\n\nLicence: MIT\n\n- Copyright (c) 2021 Ada Lovelace\n",
      );
      expect(count(notices, MIT_TEXT.trimEnd())).toBe(1);
      // A second fetch, into the same file or another, adds nothing.
      await tool.handler({ id: "tinyclamp@1.2.3/clamp", into: "src/a.ts" }, http);
      await tool.handler({ id: "tinyclamp@1.2.3/clamp", into: "src/b.ts" }, http);
      expect(readFileSync(join(root, "THIRD-PARTY-NOTICES.md"), "utf8")).toBe(notices);
      expect(count(readFileSync(join(root, "src/a.ts"), "utf8"), "// From tinyclamp")).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps every byte of an existing THIRD-PARTY-NOTICES.md outside its markers", async () => {
    const root = mkdtempSync(join(tmpdir(), "yakcc-notices-"));
    try {
      const own =
        "# Notices\r\n\r\nleft-pad: WTFPL, by its author.  \r\n\u00e9\u00e8 no newline at end";
      writeFileSync(join(root, "THIRD-PARTY-NOTICES.md"), own);
      const tool = makeGetModuleTool(deps(root));
      await tool.handler({ id: "tinyclamp@1.2.3/clamp", into: "a.ts" }, http);
      const once = readFileSync(join(root, "THIRD-PARTY-NOTICES.md"));
      expect(once.subarray(0, Buffer.byteLength(own)).toString("utf8")).toBe(own);
      // A second package goes inside the section; what is after the end marker stays too.
      writeFileSync(
        join(root, "THIRD-PARTY-NOTICES.md"),
        Buffer.concat([once, Buffer.from("tail\n")]),
      );
      await tool.handler({ id: "bare@0.1.0/clamp", into: "b.ts" }, http);
      const twice = readFileSync(join(root, "THIRD-PARTY-NOTICES.md"), "utf8");
      expect(twice.startsWith(own)).toBe(true);
      expect(twice.endsWith(`${NOTICES_END}\ntail\n`)).toBe(true);
      expect(twice.indexOf("### bare@0.1.0")).toBeGreaterThan(twice.indexOf("### tinyclamp@1.2.3"));
      expect(twice.indexOf("### bare@0.1.0")).toBeLessThan(twice.indexOf(NOTICES_END));
      expect(count(twice, NOTICES_BEGIN)).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("says not recorded for a package shaved with no licence file, or a root the server's catalog serves", async () => {
    const root = mkdtempSync(join(tmpdir(), "yakcc-notices-"));
    try {
      const tool = makeGetModuleTool(deps(root));
      await tool.handler({ id: "bare@0.1.0/clamp", into: "a.ts" }, http);
      expect(readFileSync(join(root, "a.ts"), "utf8")).toBe(
        `// From bare@0.1.0, licence not recorded; its notice is in THIRD-PARTY-NOTICES.md.\n// copyright notice not recorded at its shave\n${BUNDLE}\n`,
      );
      await tool.handler({ id: "served@2.0.0/clamp", into: "b.ts" }, http);
      expect(readFileSync(join(root, "b.ts"), "utf8")).toBe(
        `// From served@2.0.0, licence ISC; its notice is in THIRD-PARTY-NOTICES.md.\n// copyright notice not recorded at its shave\n${BUNDLE}\n`,
      );
      const notices = readFileSync(join(root, "THIRD-PARTY-NOTICES.md"), "utf8");
      expect(notices).toContain(
        "### bare@0.1.0\n\nLicence: not recorded\n\nCopyright notice not recorded at its shave.\n\nLicence text not recorded at its shave.\n",
      );
      expect(notices).toContain("### served@2.0.0\n\nLicence: ISC\n");
      // The author is not made into a copyright line.
      expect(notices).not.toContain("Someone");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses markers it cannot add to and writes nothing", async () => {
    const root = mkdtempSync(join(tmpdir(), "yakcc-notices-"));
    try {
      writeFileSync(join(root, "THIRD-PARTY-NOTICES.md"), `${NOTICES_BEGIN}\nno end\n`);
      const tool = makeGetModuleTool(deps(root));
      const r = await json(tool.handler({ id: "tinyclamp@1.2.3/clamp", into: "a.ts" }, http));
      expect(r.error).toBe("notices_file");
      expect(existsSync(join(root, "a.ts"))).toBe(false);
      expect(readFileSync(join(root, "THIRD-PARTY-NOTICES.md"), "utf8")).toBe(
        `${NOTICES_BEGIN}\nno end\n`,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("answers an error and writes nothing when the notice cannot be read", async () => {
    const root = mkdtempSync(join(tmpdir(), "yakcc-notices-"));
    try {
      const tool = makeGetModuleTool(
        deps(root, {
          loadNotice: async () => {
            throw new Error("disk I/O error");
          },
        }),
      );
      const r = await json(tool.handler({ id: "tinyclamp@1.2.3/clamp", into: "a.ts" }, http));
      expect(r.error).toBe("notice_unreadable");
      expect(existsSync(join(root, "a.ts"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("yakcc_get_module without into hands over the notice (#2960 row 6)", () => {
  it("carries the header in the bundle and the entry, and says to add it to THIRD-PARTY-NOTICES.md", async () => {
    const root = mkdtempSync(join(tmpdir(), "yakcc-notices-"));
    try {
      const tool = makeGetModuleTool(deps(root));
      const r = await json(tool.handler({ id: "tinyclamp@1.2.3/clamp", full: true }, http));
      expect(r.bundle).toBe(
        `// From tinyclamp@1.2.3, licence MIT; its notice is in THIRD-PARTY-NOTICES.md.\n// Copyright (c) 2021 Ada Lovelace\n${BUNDLE}`,
      );
      expect(r.notice).toContain("### tinyclamp@1.2.3");
      expect(r.notice).toContain(MIT_TEXT.trimEnd());
      expect(r.note).toMatch(/Add `notice` to THIRD-PARTY-NOTICES\.md at the project root/);
      expect(existsSync(join(root, "THIRD-PARTY-NOTICES.md"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("noticeEntry and withNoticeEntries", () => {
  const n = { pkg: "x@1.0.0", licence: "MIT", notice: recorded["tinyclamp@1.2.3"] ?? null };

  it("fences a licence text with backticks in it longer than any of its runs", () => {
    const e = noticeEntry({
      ...n,
      notice: { file: "LICENSE", text: "a ```` b\n", copyright: [], author: null },
    });
    expect(e).toContain("`````text\na ```` b\n`````\n");
  });

  it("is null when every entry is there; a new file is the section alone", () => {
    const first = withNoticeEntries(null, [n]);
    expect(first?.toString("utf8").startsWith(NOTICES_BEGIN)).toBe(true);
    expect(withNoticeEntries(first, [n])).toBeNull();
  });

  it("refuses an end marker before its begin, or two sections", () => {
    expect(() => withNoticeEntries(Buffer.from(`${NOTICES_END}\n${NOTICES_BEGIN}\n`), [n])).toThrow(
      /not one of each in that order/,
    );
    const two = `${NOTICES_BEGIN}\n${NOTICES_END}\n${NOTICES_BEGIN}\n${NOTICES_END}\n`;
    expect(() => withNoticeEntries(Buffer.from(two), [n])).toThrow(/markers/);
  });
});

describe("the packages an assembled module carries (decision 3 on #2960 row 6)", () => {
  // Block A is covered by a catalog definition of package `b`; block B was shaved as a whole file of
  // package `a`, so its graph is that file's module record's statement; block S has no graph.
  const impls: Record<string, { blockMerkleRoot: string; graphIdentity: string }> = {
    gA: { blockMerkleRoot: "A", graphIdentity: "iA" },
    gB: { blockMerkleRoot: "B", graphIdentity: "iB" },
  };
  let catalogReads = 0;
  const registry = {
    listDucImplementations: async () => ["gA", "gB"],
    getDucImplementation: async (_s: string, g: string) => impls[g] ?? null,
    listRootNames: async () => {
      catalogReads++;
      return [{ pkg: "b", id: "b.js#f", graphRoot: "gA" }];
    },
    listDucModules: async () => [
      {
        moduleRoot: "m",
        record: JSON.stringify({
          id: "a@1.0.0/src/a.js",
          statements: [{ identity: "iB", specHash: "s" }],
        }),
      },
      { moduleRoot: "n", record: "not json" },
    ],
    listSources: async (pkg?: string) =>
      [
        { pkg: "a@1.0.0", file: "src/a.js", version: "1.0.0", licence: "ISC" },
        { pkg: "b", file: "b.js", version: "2.0.0", licence: "MIT" },
      ].filter((r) => pkg === undefined || r.pkg === pkg),
    getNotice: async (pkg: string) =>
      pkg === "b" ? { file: "LICENSE", text: "MIT", copyright: ["(c) B"], author: null } : null,
  } as unknown as BlockNoticeRegistry;

  it("credits the package of every block, once each and sorted, reading the catalog once", async () => {
    catalogReads = 0;
    const got = await modulePackages(
      registry,
      [
        { blockMerkleRoot: "A", specHash: "s" },
        { blockMerkleRoot: "S", specHash: "s" },
        { blockMerkleRoot: "B", specHash: "s" },
        { blockMerkleRoot: "A", specHash: "s" },
      ],
      "A",
    );
    expect(got).toEqual([
      { pkg: "a@1.0.0", licence: "ISC", notice: null },
      {
        pkg: "b@2.0.0",
        licence: "MIT",
        notice: { file: "LICENSE", text: "MIT", copyright: ["(c) B"], author: null },
      },
    ]);
    expect(catalogReads).toBe(1);
  });

  it("says why, in the entry's words, when no block has a package", async () => {
    expect(await modulePackages(registry, [{ blockMerkleRoot: "S", specHash: "s" }], "S")).toBe(
      NO_GRAPH_FOR_BLOCK,
    );
  });
});
