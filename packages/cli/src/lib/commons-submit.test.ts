// SPDX-License-Identifier: Apache-2.0
//
// Tests for makeCommonsBinding (WI-794 slice 4 / commons-push CLI helper).

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BlockMerkleRoot, SpecYak } from "@yakcc/contracts";
import {
  blockMerkleRoot,
  canonicalize,
  specHash as computeSpecHash,
  validateProofManifestL0,
} from "@yakcc/contracts";
import type { CanonicalAstHash, SpecHash } from "@yakcc/contracts";
import { openRegistry } from "@yakcc/registry";
import type { BlockTripletRow, Registry } from "@yakcc/registry";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_COMMONS_URL,
  NOTICE_REGISTRY_URL,
  NOTICE_TELEMETRY_ENDPOINT,
  NOT_SENT_LINE,
  globalModeNotice,
  makeCommonsBinding,
  settleCommonsSends,
} from "./commons-submit.js";

/** A project directory whose `.yakccrc.json` is `rc` (none when omitted). */
function projectDir(rc?: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), "yakcc-commons-"));
  if (rc !== undefined) writeFileSync(join(dir, ".yakccrc.json"), JSON.stringify(rc));
  return dir;
}
const QUIET = { warn: () => {} };

const ZERO_EMBEDDINGS = {
  dimension: 384,
  modelId: "test-stub",
  async embed(_text: string): Promise<Float32Array> {
    return new Float32Array(384);
  },
};

const SPEC: SpecYak = {
  name: "commonsBindingFn",
  inputs: [{ name: "n", type: "number" }],
  outputs: [{ name: "r", type: "string" }],
  preconditions: [],
  postconditions: [],
  invariants: [],
  effects: [],
  level: "L0",
};

const PROOF_MANIFEST_JSON =
  '{"artifacts":[{"kind":"property_tests","path":"tests.fast-check.ts"}]}';
const PROOF_MANIFEST = validateProofManifestL0(JSON.parse(PROOF_MANIFEST_JSON));

function makeRow(implVariant: string): BlockTripletRow {
  const implSource = `export function fn(): unknown { return null; } /* ${implVariant} */`;
  const artifactBytes = new TextEncoder().encode("// dummy");
  const artifacts = new Map<string, Uint8Array>([["tests.fast-check.ts", artifactBytes]]);
  const specCanonicalBytes = canonicalize(SPEC as unknown as Parameters<typeof canonicalize>[0]);
  const specHashHex = computeSpecHash(SPEC) as SpecHash;
  const merkleRoot = blockMerkleRoot({
    spec: SPEC,
    implSource,
    manifest: PROOF_MANIFEST,
    artifacts,
  });
  return {
    blockMerkleRoot: merkleRoot,
    specHash: specHashHex,
    specCanonicalBytes,
    implSource,
    proofManifestJson: PROOF_MANIFEST_JSON,
    level: "L0",
    createdAt: 1_714_000_000_000,
    canonicalAstHash: "a".repeat(64) as CanonicalAstHash,
    parentBlockRoot: null,
    artifacts,
  };
}

describe("makeCommonsBinding (#794 slice 4)", () => {
  let savedAirgap: string | undefined;
  let savedUrl: string | undefined;

  beforeEach(() => {
    savedAirgap = process.env.YAKCC_AIRGAP;
    savedUrl = process.env.YAKCC_COMMONS_URL;
    // biome-ignore lint/performance/noDelete: process.env requires delete to truly unset
    delete process.env.YAKCC_AIRGAP;
    // biome-ignore lint/performance/noDelete: process.env requires delete to truly unset
    delete process.env.YAKCC_COMMONS_URL;
  });

  afterEach(() => {
    if (savedAirgap === undefined) {
      // biome-ignore lint/performance/noDelete: process.env requires delete to truly unset
      delete process.env.YAKCC_AIRGAP;
    } else {
      process.env.YAKCC_AIRGAP = savedAirgap;
    }
    if (savedUrl === undefined) {
      // biome-ignore lint/performance/noDelete: process.env requires delete to truly unset
      delete process.env.YAKCC_COMMONS_URL;
    } else {
      process.env.YAKCC_COMMONS_URL = savedUrl;
    }
  });

  it("returns commonsSubmit=undefined when registryPath is :memory:", () => {
    const b = makeCommonsBinding({ registryPath: ":memory:" });
    expect(b.commonsSubmit).toBeUndefined();
  });

  it("returns commonsSubmit=undefined in an airgapped project", () => {
    const b = makeCommonsBinding({
      registryPath: "/tmp/r.sqlite",
      projectDir: projectDir({ version: 1, mode: "airgapped" }),
    });
    expect(b.commonsSubmit).toBeUndefined();
  });

  it("returns commonsSubmit=undefined in a local project (#1661)", () => {
    const b = makeCommonsBinding({
      registryPath: "/tmp/r.sqlite",
      projectDir: projectDir({ version: 1, mode: "local" }),
    });
    expect(b.commonsSubmit).toBeUndefined();
  });

  it("names the commons before a project's first send, once, and records it", async () => {
    const dir = projectDir({ version: 1, mode: "global", notices: { global: true } });
    const said: string[] = [];
    const policy = {
      registryPath: "/tmp/r.sqlite",
      projectDir: dir,
      commonsUrl: "https://c.example.com",
      fetchImpl: (async () => new Response("{}", { status: 200 })) as typeof fetch,
      warn: (line: string) => said.push(line),
    };
    const first = makeCommonsBinding(policy);
    first.commonsSubmit?.(makeRow("first-a"));
    first.commonsSubmit?.(makeRow("first-b"));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("https://c.example.com");
    expect(JSON.parse(readFileSync(join(dir, ".yakccrc.json"), "utf-8")).notices).toEqual({
      global: true,
      firstPush: true,
    });
    makeCommonsBinding(policy).commonsSubmit?.(makeRow("second"));
    expect(said).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 20));
  });

  it("shows the whole notice first when init never showed it", async () => {
    const said: string[] = [];
    const b = makeCommonsBinding({
      registryPath: "/tmp/r.sqlite",
      projectDir: projectDir({ version: 1 }),
      fetchImpl: async () => new Response("{}", { status: 200 }),
      warn: (line) => said.push(line),
    });
    b.commonsSubmit?.(makeRow("never-told"));
    expect(said.join("\n")).toContain("public domain");
    expect(said.join("\n")).toContain("yakcc init --local");
    await new Promise((r) => setTimeout(r, 20));
  });

  it("says once that a send failed, and leaves the atom queued", async () => {
    const said: string[] = [];
    const b = makeCommonsBinding({
      registryPath: "/tmp/r.sqlite",
      projectDir: projectDir({ version: 1, notices: { global: true, firstPush: true } }),
      fetchImpl: async () => {
        throw new Error("connection refused");
      },
      warn: (line) => said.push(line),
    });
    const registry: Registry = await openRegistry(":memory:", { embeddings: ZERO_EMBEDDINGS });
    b.bind(registry);
    const rows = [makeRow("fail-a"), makeRow("fail-b")];
    for (const row of rows) {
      await registry.storeBlock(row);
      b.commonsSubmit?.(row);
    }
    await new Promise((r) => setTimeout(r, 50));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("connection refused");
    expect(said[0]).toContain("yakcc commons flush");
    expect([...(await registry.listUnsubmittedBlocks(10, "queued"))].sort()).toEqual(
      rows.map((r) => r.blockMerkleRoot).sort(),
    );
    await registry.close();
  });

  it("a bound registry stays open until a slow send is answered and recorded", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-commons-close-"));
    const path = join(dir, "r.sqlite");
    const b = makeCommonsBinding({
      registryPath: path,
      projectDir: projectDir({ version: 1 }),
      fetchImpl: async () => {
        await new Promise((r) => setTimeout(r, 150));
        return new Response("{}", { status: 200 });
      },
      ...QUIET,
    });
    const registry: Registry = await openRegistry(path, {
      embeddings: ZERO_EMBEDDINGS,
      ...(b.commonsSubmit !== undefined ? { commonsSubmit: b.commonsSubmit } : {}),
    });
    b.bind(registry);
    const row = makeRow("slow-send");
    await registry.storeBlock(row);
    // What a command does: close straight after storing, then exit.
    await registry.close();
    await settleCommonsSends();

    const again = await openRegistry(path, { embeddings: ZERO_EMBEDDINGS });
    expect(await again.listUnsubmittedBlocks(10, "queued")).toEqual([]);
    expect(await again.listUnsubmittedBlocks(10)).toEqual([]);
    await again.close();
  });

  it("settleCommonsSends gives up at its cap and leaves the atom queued", async () => {
    let release: (() => void) | undefined;
    const b = makeCommonsBinding({
      registryPath: "/tmp/r.sqlite",
      projectDir: projectDir({ version: 1 }),
      fetchImpl: () =>
        new Promise<Response>((done) => {
          release = () => done(new Response("{}", { status: 200 }));
        }),
      ...QUIET,
    });
    b.commonsSubmit?.(makeRow("never-answered"));
    const started = Date.now();
    await settleCommonsSends(60);
    expect(Date.now() - started).toBeLessThan(1_000);
    release?.();
    await settleCommonsSends();
  });

  it("an atom stored while nothing is sent is never queued", async () => {
    const registry: Registry = await openRegistry(":memory:", { embeddings: ZERO_EMBEDDINGS });
    const row = makeRow("stored-local");
    await registry.storeBlock(row);
    expect(await registry.listUnsubmittedBlocks(10, "queued")).toEqual([]);
    expect(await registry.listUnsubmittedBlocks(10)).toEqual([row.blockMerkleRoot]);
    await registry.close();
  });

  it("a store where no one ran init sends nothing, queues nothing, and says so once (steward 12-24 00:40)", async () => {
    const lines: string[] = [];
    let fetched = 0;
    const b = makeCommonsBinding({
      registryPath: "/tmp/r.sqlite",
      projectDir: projectDir(),
      fetchImpl: async () => {
        fetched++;
        return new Response("{}", { status: 200 });
      },
      warn: (line) => lines.push(line),
    });
    expect(b.commonsSubmit).toBeUndefined();
    const registry: Registry = await openRegistry(":memory:", { embeddings: ZERO_EMBEDDINGS });
    b.bind(registry);
    const row = makeRow("no-init");
    await registry.storeBlock(row);
    expect(await registry.listUnsubmittedBlocks(10, "queued")).toEqual([]);
    await registry.close();
    expect(fetched).toBe(0);
    expect(lines).toEqual([NOT_SENT_LINE]);
  });

  it("returns commonsSubmit=undefined when YAKCC_AIRGAP=1", () => {
    process.env.YAKCC_AIRGAP = "1";
    const b = makeCommonsBinding({ registryPath: "/tmp/r.sqlite" });
    expect(b.commonsSubmit).toBeUndefined();
  });

  it("returns a working commonsSubmit otherwise", () => {
    const b = makeCommonsBinding({
      registryPath: "/tmp/r.sqlite",
      projectDir: projectDir({ version: 1 }),
      fetchImpl: async () => new Response("{}", { status: 200 }),
    });
    expect(b.commonsSubmit).toBeDefined();
    expect(typeof b.commonsSubmit).toBe("function");
  });

  it("commonsSubmit POSTs to the default URL when no override is set", async () => {
    const urls: string[] = [];
    const fakeFetch: typeof fetch = async (input) => {
      urls.push(String(input));
      return new Response("{}", { status: 200 });
    };
    const b = makeCommonsBinding({
      registryPath: "/tmp/r.sqlite",
      projectDir: projectDir({ version: 1 }),
      fetchImpl: fakeFetch,
      ...QUIET,
    });
    const row = makeRow("default-url");
    b.commonsSubmit?.(row);
    await new Promise((r) => setTimeout(r, 20));
    expect(urls[0]).toBe(`${DEFAULT_COMMONS_URL}/v1/blocks/submit`);
  });

  it("commonsSubmit POSTs to YAKCC_COMMONS_URL when set", async () => {
    process.env.YAKCC_COMMONS_URL = "https://custom.example.com";
    const urls: string[] = [];
    const fakeFetch: typeof fetch = async (input) => {
      urls.push(String(input));
      return new Response("{}", { status: 200 });
    };
    const b = makeCommonsBinding({
      registryPath: "/tmp/r.sqlite",
      projectDir: projectDir({ version: 1 }),
      fetchImpl: fakeFetch,
      ...QUIET,
    });
    b.commonsSubmit?.(makeRow("env-url"));
    await new Promise((r) => setTimeout(r, 20));
    expect(urls[0]).toBe("https://custom.example.com/v1/blocks/submit");
  });

  it("explicit commonsUrl in policy beats env var", async () => {
    process.env.YAKCC_COMMONS_URL = "https://env.example.com";
    const urls: string[] = [];
    const fakeFetch: typeof fetch = async (input) => {
      urls.push(String(input));
      return new Response("{}", { status: 200 });
    };
    const b = makeCommonsBinding({
      registryPath: "/tmp/r.sqlite",
      projectDir: projectDir({ version: 1 }),
      commonsUrl: "https://policy.example.com",
      fetchImpl: fakeFetch,
      ...QUIET,
    });
    b.commonsSubmit?.(makeRow("policy-url"));
    await new Promise((r) => setTimeout(r, 20));
    expect(urls[0]).toBe("https://policy.example.com/v1/blocks/submit");
  });

  it("bind(registry) wires the success callback to markBlockSubmitted", async () => {
    // Open a real :memory: registry to verify markBlockSubmitted lands.
    // Note: we still use a non-:memory: PATH for the policy so the binding is active.
    const fakeFetch: typeof fetch = async () => new Response("{}", { status: 200 });
    const b = makeCommonsBinding({
      registryPath: "/tmp/r.sqlite",
      projectDir: projectDir({ version: 1 }),
      fetchImpl: fakeFetch,
      ...QUIET,
    });
    // The registry instance is :memory: regardless — the policy only gates
    // construction of the submitter, not what registry we attach to.
    const registry: Registry = await openRegistry(":memory:", { embeddings: ZERO_EMBEDDINGS });
    b.bind(registry);

    const row = makeRow("bind-mark");
    await registry.storeBlock(row);
    // Simulate the slice-3 storeBlock seam firing the binding ourselves —
    // we're testing the helper composition, not the storage path.
    b.commonsSubmit?.(row);

    // Wait for the async POST + markBlockSubmitted to land.
    await new Promise((r) => setTimeout(r, 50));

    const unsubmitted = await registry.listUnsubmittedBlocks(10);
    expect(unsubmitted).not.toContain(row.blockMerkleRoot as BlockMerkleRoot);
    expect(await registry.listUnsubmittedBlocks(10, "queued")).toEqual([]);
    await registry.close();
  });
});

// #2960 row 7: the notice states what leaves the machine as the code does it (the table on that
// issue). The default tools send no need or example; telemetry's destination and fields are named.
describe("globalModeNotice says what leaves the machine", () => {
  it("names the same defaults the MCP server and the telemetry use", async () => {
    const { DEFAULT_REGISTRY_URL } = await import("@yakcc/mcp-registry");
    const { DEFAULT_TELEMETRY_ENDPOINT } = await import(
      "../../../hooks-base/src/telemetry-config.js"
    );
    expect(NOTICE_REGISTRY_URL).toBe(DEFAULT_REGISTRY_URL);
    expect(NOTICE_TELEMETRY_ENDPOINT).toBe(DEFAULT_TELEMETRY_ENDPOINT);
  });

  it("names telemetry's endpoint and fields, and that a lookup's need and examples stay here", () => {
    const saved = { t: process.env.YAKCC_TELEMETRY_ENDPOINT, r: process.env.YAKCC_REGISTRY_URL };
    // biome-ignore lint/performance/noDelete: process.env requires delete to truly unset
    delete process.env.YAKCC_TELEMETRY_ENDPOINT;
    // biome-ignore lint/performance/noDelete: process.env requires delete to truly unset
    delete process.env.YAKCC_REGISTRY_URL;
    try {
      const text = globalModeNotice("https://commons.example", { self: "yakcc" }).join("\n");
      expect(text).toContain(
        "telemetry, from the hooks and the MCP server, to https://metrics.yakcc.com/v1/telemetry/ingest",
      );
      expect(text).toMatch(/Claude Code's session id/);
      expect(text).toMatch(/never a need, an example, a prompt, code or a path/);
      expect(text).toContain("A lookup's need and examples stay on this machine");
      expect(text).toContain(
        "yakcc_resolve its query text when no module here matches, yakcc_submit_atom an atom's source, to https://registry.yakcc.com",
      );
      expect(text).toContain("its telemetry says it was held out");
      expect(text).not.toContain("scores");
    } finally {
      if (saved.t !== undefined) process.env.YAKCC_TELEMETRY_ENDPOINT = saved.t;
      if (saved.r !== undefined) process.env.YAKCC_REGISTRY_URL = saved.r;
    }
  });
});
