// SPDX-License-Identifier: Apache-2.0
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { openRegistry } from "@yakcc/registry";
import { afterEach, describe, expect, it } from "vitest";
import { hookEnd } from "./hook-end.js";
import {
  candidateIds,
  contributeWrittenInstead,
  projectSends,
  writtenInsteadWrites,
} from "./written-instead-send.js";

const CODE = `/** Sum of squares of the numbers. */
export function sumSquares(xs: number[]): number {
  let total = 0;
  for (const x of xs) total += x * x;
  return total;
}
`;

let n = 0;
const use = (name: string, input: Record<string, unknown>) => {
  const id = `t${++n}`;
  return {
    id,
    line: JSON.stringify({
      type: "assistant",
      message: { content: [{ type: "tool_use", id, name, input }] },
    }),
  };
};
const result = (id: string, text: string) =>
  JSON.stringify({
    type: "user",
    message: {
      content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }] }],
    },
  });
const lookup = (answer: string, examples = [{ args: [[1, 2]], returns: 5 }]) => {
  const u = use("mcp__yakcc__yakcc_lookup", { need: "sum of squares", examples });
  return [u.line, result(u.id, answer)];
};
const write = (file: string, content = CODE) => use("Write", { file_path: file, content }).line;
const NONE =
  "Decision — none: no candidate reproduces every example: write it yourself.\n1. a@1 › f\n   id: a@1.0.0/index.js#f";
const REUSE =
  "Decision — reuse b@2.0.0/index.js#g: the only candidate that reproduces every example\n1. b@2 › g\n   id: b@2.0.0/index.js#g";

describe("writtenInsteadWrites: what a session wrote after a lookup it took no module from", () => {
  it("a write after a `none` answer, with the candidates it ran and the lookup's examples", () => {
    const t = [...lookup(NONE), write("/p/src/sq.ts")].join("\n");
    expect(writtenInsteadWrites(t)).toEqual([
      {
        filePath: "/p/src/sq.ts",
        code: CODE,
        decision: "none",
        candidates: ["a@1.0.0/index.js#f"],
        examples: [[[1, 2]]],
      },
    ]);
  });

  it("a write after candidates were shown and none fetched is a decline", () => {
    const t = [...lookup(REUSE), write("/p/src/sq.ts")].join("\n");
    expect(writtenInsteadWrites(t)[0]).toMatchObject({
      decision: "declined",
      candidates: ["b@2.0.0/index.js#g"],
    });
  });

  it("nothing after a fetch, nothing without a lookup, nothing that is not a code file", () => {
    const fetched = [
      ...lookup(REUSE),
      use("mcp__yakcc__yakcc_get_module", { id: "b@2.0.0/index.js#g", into: "src/g.ts" }).line,
      write("/p/src/sq.ts"),
    ];
    expect(writtenInsteadWrites(fetched.join("\n"))).toEqual([]);
    expect(writtenInsteadWrites(write("/p/src/sq.ts"))).toEqual([]);
    expect(
      writtenInsteadWrites([...lookup(NONE), write("/p/README.md", "# notes")].join("\n")),
    ).toEqual([]);
  });

  it("an error answer opens nothing; the next lookup's answer replaces the last", () => {
    expect(
      writtenInsteadWrites([...lookup("index_unavailable"), write("/p/a.ts")].join("\n")),
    ).toEqual([]);
    const t = [...lookup(NONE), ...lookup(REUSE), write("/p/a.ts")].join("\n");
    expect(writtenInsteadWrites(t).map((w) => w.decision)).toEqual(["declined"]);
  });

  it("reads candidate ids from cards and from JSON answers", () => {
    expect(candidateIds('{"candidates":[{"id":"c@1.0.0/x.js#h"}]}')).toEqual(["c@1.0.0/x.js#h"]);
  });
});

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function project(mode?: string): string {
  const d = mkdtempSync(join(tmpdir(), "yakcc-contribute-"));
  dirs.push(d);
  mkdirSync(join(d, ".yakcc"), { recursive: true });
  writeFileSync(join(d, ".yakccrc.json"), JSON.stringify(mode === undefined ? {} : { mode }));
  return d;
}

describe("contributeWrittenInstead: the atom and its links, nothing else", () => {
  it("stores the atom, records a link to each candidate, and sends the atom with them", async () => {
    const d = project();
    const registryPath = join(d, ".yakcc", "registry.sqlite");
    const sent: { root: string; links: number; status: string[] }[] = [];
    const r = await contributeWrittenInstead({
      projectRoot: d,
      registryPath,
      writes: writtenInsteadWrites([...lookup(NONE), write(join(d, "src/sq.ts"))].join("\n")),
      send: async (row, links) => {
        sent.push({
          root: row.blockMerkleRoot,
          links: links.length,
          status: links.map((l) => l.status),
        });
        return true;
      },
    });
    expect(r).toMatchObject({ writes: 1, atoms: 1, links: 1, sent: 1, failed: 0 });
    // The candidate's text is not in this project's cache, so the link says it was not run.
    expect(sent).toEqual([{ root: expect.any(String), links: 1, status: ["unverified"] }]);
    const reg = await openRegistry(registryPath);
    try {
      const links = (await reg.listWrittenInsteadOf?.(sent[0]?.root as string)) ?? [];
      expect(links.map((l) => [l.declinedRoot, l.detail?.after])).toEqual([
        ["a@1.0.0/index.js#f", "none"],
      ]);
    } finally {
      await reg.close();
    }
  }, 120_000);

  it("an atom the edit hook stored already is found and sent all the same", async () => {
    const d = project();
    const registryPath = join(d, ".yakcc", "registry.sqlite");
    const writes = writtenInsteadWrites([...lookup(NONE), write(join(d, "src/sq.ts"))].join("\n"));
    const roots: string[] = [];
    const send = async (row: { blockMerkleRoot: string }) => {
      roots.push(row.blockMerkleRoot);
      return true;
    };
    await contributeWrittenInstead({ projectRoot: d, registryPath, writes, send });
    await contributeWrittenInstead({ projectRoot: d, registryPath, writes, send });
    expect(roots).toHaveLength(2);
    expect(roots[1]).toBe(roots[0]);
  }, 120_000);

  it("verifies a link by running both where the candidate's text is cached", async () => {
    const d = project();
    const registryPath = join(d, ".yakcc", "registry.sqlite");
    writeFileSync(
      join(d, ".yakcc", "emitted-roots.cache.json"),
      JSON.stringify({
        keys: { "a@1.0.0/index.js#f": "k1" },
        roots: { k1: "function f(xs) { return xs.length; }" },
      }),
    );
    const links: string[] = [];
    await contributeWrittenInstead({
      projectRoot: d,
      registryPath,
      writes: writtenInsteadWrites([...lookup(NONE), write(join(d, "src/sq.ts"))].join("\n")),
      send: async (_row, l) => {
        links.push(
          ...l.map(
            (x) =>
              `${x.status} ${JSON.stringify(x.example)} ${JSON.stringify(x.newOut)} ${JSON.stringify(x.declinedOut)}`,
          ),
        );
        return true;
      },
    });
    expect(links).toEqual(["verified [[1,2]] 5 2"]);
  }, 120_000);
});

describe("which projects send: global set up by init, never local or airgapped", () => {
  it("projectSends", () => {
    expect(projectSends(project())).toBe(true);
    expect(projectSends(project("local"))).toBe(false);
    expect(projectSends(project("airgapped"))).toBe(false);
    const bare = mkdtempSync(join(tmpdir(), "yakcc-bare-"));
    dirs.push(bare);
    expect(projectSends(bare)).toBe(false);
  });

  it("hook-end starts the contributing process in a global project only, and only with something to send", async () => {
    const run = async (d: string, lines: string[]) => {
      const transcript = join(d, "t.jsonl");
      writeFileSync(transcript, lines.join("\n"));
      const stdin = new PassThrough();
      stdin.end(JSON.stringify({ transcript_path: transcript, cwd: d, session_id: "s1" }));
      const started: string[] = [];
      await hookEnd({
        stdin,
        funnel: { record: () => {}, flush: async () => {} } as never,
        spawnContribute: (p) => started.push(p),
      });
      return started.length;
    };
    const after = [...lookup(NONE), write("/p/src/sq.ts")];
    expect(await run(project(), after)).toBe(1);
    expect(await run(project("local"), after)).toBe(0);
    expect(await run(project("airgapped"), after)).toBe(0);
    expect(await run(project(), [write("/p/src/sq.ts")])).toBe(0);
  });
});

describe("sendWithLinks: the links are optional; a receiver that refuses them still gets the atom", () => {
  it("a listener that rejects unknown fields stores the atom sent again without them", async () => {
    const { createServer } = await import("node:http");
    const { sendWithLinks } = await import("../lib/commons-submit.js");
    const known = new Set([
      "blockMerkleRoot",
      "specHash",
      "specCanonicalBytes",
      "implSource",
      "proofManifestJson",
      "artifactBytes",
      "level",
      "createdAt",
      "canonicalAstHash",
      "parentBlockRoot",
      "graphRoot",
    ]);
    const got: { status: number; keys: string[] }[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        const keys = Object.keys(JSON.parse(body) as object);
        const status = keys.every((k) => known.has(k)) ? 200 : 400;
        got.push({ status, keys });
        res.writeHead(status, { "content-type": "application/json" }).end("{}");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as { port: number };
    const d = project();
    const registryPath = join(d, ".yakcc", "registry.sqlite");
    let ok: boolean[] = [];
    try {
      await contributeWrittenInstead({
        projectRoot: d,
        registryPath,
        writes: writtenInsteadWrites([...lookup(NONE), write(join(d, "src/sq.ts"))].join("\n")),
        send: async (row, links) => {
          const r = await sendWithLinks(row, links, `http://127.0.0.1:${port}`);
          ok.push(r);
          return r;
        },
      });
    } finally {
      server.close();
    }
    expect(ok).toEqual([true]);
    expect(got.map((g) => [g.status, g.keys.includes("writtenInsteadOf")])).toEqual([
      [400, true],
      [200, false],
    ]);
    ok = [];
  }, 120_000);
});
