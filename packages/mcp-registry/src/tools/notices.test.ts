// SPDX-License-Identifier: Apache-2.0
// A fetched module carries its package's notice (cneckar/yakcc#2960 row 6): the written file's
// header names the package, its licence and its copyright lines, and THIRD-PARTY-NOTICES.md holds
// the licence text, once; nothing is made up for a package whose shave recorded none.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseModuleIndex } from "@yakcc/discovery-search";
import { describe, expect, it, vi } from "vitest";
import type { HttpClient } from "../http-client.js";
import { type ModuleToolDeps, closurePackages, makeGetModuleTool } from "./modules.js";
import {
  type BlockNoticeRegistry,
  type ModuleNotice,
  NOTICES_BEGIN,
  NOTICES_END,
  NO_GRAPH_FOR_BLOCK,
  NO_IMPLEMENTATION_FOR_GRAPH,
  type RecordedNotice,
  modulePackages,
  noticeEntry,
  withNoticeEntries,
} from "./notices.js";

// The fetch's closure (closurePackages) is read from the registry these stand in for; each test
// that reads one sets what they return. The other tests never open a registry.
const opened = vi.hoisted(() => ({
  registry: undefined as unknown,
  closure: undefined as unknown,
}));
vi.mock("@yakcc/registry", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  openRegistry: async () => opened.registry,
}));
vi.mock("@yakcc/compile", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveGraphRoot: async () => ({ specHash: "s", graphRoot: "gE" }),
  collectClosure: async () => opened.closure,
}));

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

describe("yakcc_get_module credits every package its module carries (decision 3 on #2960 row 6)", () => {
  // tinyclamp's clamp calls a helper shaved from a second package, `helpers@2.0.0`.
  const helpers: ModuleNotice = {
    pkg: "helpers@2.0.0",
    licence: "ISC",
    notice: {
      file: "LICENSE",
      text: "ISC License\n\nCopyright (c) 2019 Grace Hopper\n",
      copyright: ["Copyright (c) 2019 Grace Hopper"],
      author: null,
    },
  };
  const two = (root: string) => deps(root, { loadPackages: async () => [helpers] });
  const HEADER =
    "// From helpers@2.0.0, licence ISC; its notice is in THIRD-PARTY-NOTICES.md.\n// Copyright (c) 2019 Grace Hopper\n// From tinyclamp@1.2.3, licence MIT; its notice is in THIRD-PARTY-NOTICES.md.\n// Copyright (c) 2021 Ada Lovelace\n";

  it("with into: the header names both packages, sorted, and THIRD-PARTY-NOTICES.md holds each once", async () => {
    const root = mkdtempSync(join(tmpdir(), "yakcc-notices-"));
    try {
      const tool = makeGetModuleTool(two(root));
      const r = await json(tool.handler({ id: "tinyclamp@1.2.3/clamp", into: "src/a.ts" }, http));
      expect(r.wrote).toBe("src/a.ts");
      expect(r.notices).toContain("helpers@2.0.0, tinyclamp@1.2.3");
      expect(readFileSync(join(root, "src/a.ts"), "utf8")).toBe(`${HEADER}${BUNDLE}\n`);
      const notices = readFileSync(join(root, "THIRD-PARTY-NOTICES.md"), "utf8");
      expect(notices.split("\n").filter((l) => l.startsWith("### "))).toEqual([
        "### helpers@2.0.0",
        "### tinyclamp@1.2.3",
      ]);
      expect(count(notices, "ISC License")).toBe(1);
      expect(count(notices, MIT_TEXT.trimEnd())).toBe(1);
      // Fetched again, or the helper's package alone already there: nothing is added.
      await tool.handler({ id: "tinyclamp@1.2.3/clamp", into: "src/b.ts" }, http);
      expect(readFileSync(join(root, "THIRD-PARTY-NOTICES.md"), "utf8")).toBe(notices);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("without into: the bundle's header and `notice` carry both packages", async () => {
    const root = mkdtempSync(join(tmpdir(), "yakcc-notices-"));
    try {
      const r = await json(
        makeGetModuleTool(two(root)).handler({ id: "tinyclamp@1.2.3/clamp", full: true }, http),
      );
      expect(r.bundle).toBe(`${HEADER}${BUNDLE}`);
      expect(r.notice.split("\n").filter((l: string) => l.startsWith("### "))).toEqual([
        "### helpers@2.0.0",
        "### tinyclamp@1.2.3",
      ]);
      expect(r.notice).toContain("ISC License");
      expect(r.notice).toContain(MIT_TEXT.trimEnd());
      expect(r.note).toMatch(/carries code of 2 packages/);
      expect(existsSync(join(root, "THIRD-PARTY-NOTICES.md"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("a module of one package writes what it wrote before, its own package named again or not", async () => {
    for (const more of [[], [{ pkg: "tinyclamp@1.2.3", licence: "ISC", notice: null }]]) {
      const root = mkdtempSync(join(tmpdir(), "yakcc-notices-"));
      try {
        const tool = makeGetModuleTool(deps(root, { loadPackages: async () => more }));
        await tool.handler({ id: "tinyclamp@1.2.3/clamp", into: "a.ts" }, http);
        const r = await json(tool.handler({ id: "tinyclamp@1.2.3/clamp", full: true }, http));
        const before = mkdtempSync(join(tmpdir(), "yakcc-notices-"));
        try {
          const old = makeGetModuleTool(deps(before));
          await old.handler({ id: "tinyclamp@1.2.3/clamp", into: "a.ts" }, http);
          const was = await json(old.handler({ id: "tinyclamp@1.2.3/clamp", full: true }, http));
          for (const f of ["a.ts", "THIRD-PARTY-NOTICES.md"])
            expect(readFileSync(join(root, f))).toEqual(readFileSync(join(before, f)));
          expect(r).toEqual(was);
        } finally {
          rmSync(before, { recursive: true, force: true });
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

  it("answers an error and writes nothing when the module's packages cannot be read", async () => {
    const root = mkdtempSync(join(tmpdir(), "yakcc-notices-"));
    try {
      const tool = makeGetModuleTool(
        deps(root, {
          loadPackages: async () => {
            throw new Error("disk I/O error");
          },
        }),
      );
      const r = await json(tool.handler({ id: "tinyclamp@1.2.3/clamp", into: "a.ts" }, http));
      expect(r.error).toBe("notice_unreadable");
      expect(existsSync(join(root, "a.ts"))).toBe(false);
      expect(existsSync(join(root, "THIRD-PARTY-NOTICES.md"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("closurePackages: the closure's other atoms' packages, a shared graph root crediting each holder, the entry's own by its id", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-notices-"));
    try {
      const path = join(dir, "registry.sqlite");
      writeFileSync(path, "");
      // gE is the entry's graph, which copycat also holds; gH a helper that helpers and
      // helpers-fork hold with the same code; gO another function of tinyclamp; gS a statement of
      // a file of `mod`; gN a graph no package is recorded for.
      const rows = [
        { pkg: "tinyclamp@1.2.3", id: "index.js#clamp", graphRoot: "gE" },
        { pkg: "copycat@1.0.0", id: "c.js#clamp", graphRoot: "gE" },
        { pkg: "helpers@2.0.0", id: "h.js#h", graphRoot: "gH" },
        { pkg: "helpers-fork@2.0.1", id: "h.js#h", graphRoot: "gH" },
        { pkg: "tinyclamp@1.2.3", id: "index.js#other", graphRoot: "gO" },
      ];
      opened.registry = {
        listRootNames: async () => rows,
        getDucImplementation: async (_s: string, g: string) =>
          g === "gMissing" ? null : { blockMerkleRoot: null, graphIdentity: `i${g}` },
        listDucImplementations: async () => [],
        listDucModules: async () => [
          {
            moduleRoot: "m",
            record: JSON.stringify({
              id: "mod@0.1.0/m.js",
              statements: [{ identity: "igS", specHash: "s" }],
            }),
          },
        ],
        listSources: async (pkg?: string) =>
          [
            ...rows.map((r) => ({
              pkg: r.pkg,
              file: r.id.split("#")[0],
              version: r.pkg.split("@")[1],
              licence: "MIT",
            })),
            { pkg: "mod@0.1.0", file: "m.js", version: "0.1.0", licence: "BSD-3-Clause" },
          ].filter((r) => pkg === undefined || r.pkg === pkg),
        getNotice: async () => null,
        close: async () => {},
      };
      const atom = (graphRoot: string) => ({ specHash: "s", graphRoot });
      opened.closure = { atoms: ["gH", "gO", "gS", "gN", "gMissing", "gE"].map(atom) };
      const entry = { pkg: "tinyclamp@1.2.3", sourceFile: "index.js", name: "clamp" };
      expect((await closurePackages(entry, path)).map((n) => [n.pkg, n.licence])).toEqual([
        ["helpers-fork@2.0.1", "MIT"],
        ["helpers@2.0.0", "MIT"],
        ["mod@0.1.0", "BSD-3-Clause"],
      ]);
      // A closure of the entry's own graph alone credits nothing more.
      opened.closure = { atoms: [atom("gE")] };
      const alone = { ...entry, name: "alone" };
      expect(await closurePackages(alone, path)).toEqual([]);
      // No project registry: nothing is known part by part.
      expect(await closurePackages(entry, join(dir, "none.sqlite"))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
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

  it("credits a graph part, known by its contract and graph root, as the block shaved as it", async () => {
    const got = await modulePackages(
      registry,
      [
        { graphRoot: "gA", specHash: "s" },
        { graphRoot: "gB", specHash: "s" },
        { graphRoot: "gA", specHash: "s" },
      ],
      "gA",
    );
    expect((got as { pkg: string }[]).map((p) => p.pkg)).toEqual(["a@1.0.0", "b@2.0.0"]);
    expect(await modulePackages(registry, [{ graphRoot: "gZ", specHash: "s" }], "gZ")).toBe(
      NO_IMPLEMENTATION_FOR_GRAPH,
    );
  });

  it("says why, in the entry's words, when no block has a package", async () => {
    expect(await modulePackages(registry, [{ blockMerkleRoot: "S", specHash: "s" }], "S")).toBe(
      NO_GRAPH_FOR_BLOCK,
    );
  });
});
