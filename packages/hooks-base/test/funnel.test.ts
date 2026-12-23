// SPDX-License-Identifier: Apache-2.0
// The funnel recorder (DEC-FIELD-FEEDBACK-001, #2029): local always, sent only in global, and
// only what wireEvent passes.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateFunnelEnvelope } from "@yakcc/contracts";
import { describe, expect, it } from "vitest";
import { FunnelRecorder, funnelSessionId, readFunnelEnvelopes } from "../src/funnel.js";

const scratch = () => mkdtempSync(join(tmpdir(), "funnel-"));
const lines = (f: string) =>
  readFileSync(f, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));

/** A project directory in the given network mode, in an experiment arm when one is given. */
function project(mode: string, arm?: string): string {
  const d = scratch();
  writeFileSync(
    join(d, ".yakccrc.json"),
    JSON.stringify({ mode, ...(arm !== undefined ? { arm } : {}) }),
  );
  return d;
}

/** The shape of a value: its keys all the way down, with no values. */
function shape(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(shape);
  if (v !== null && typeof v === "object")
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, shape((v as Record<string, unknown>)[k])]),
    );
  return typeof v;
}

describe("the funnel recorder (#2029)", () => {
  it("records every event on this machine, one valid envelope per line", () => {
    const dir = scratch();
    const r = new FunnelRecorder({
      sessionId: "s1",
      dir,
      env: { YAKCC_LOCAL: "1" },
      context: { client: { name: "test-client", version: "1" } },
    });
    r.record("session.start");
    r.record("search", { tool: "find_modules", examples: 3, spec: true, decision: "none", ms: 4 });
    const got = lines(join(dir, "funnel", "s1.jsonl"));
    expect(got.map((e) => e.events[0].kind)).toEqual(["session.start", "search"]);
    for (const e of got) expect(validateFunnelEnvelope(e)).toMatchObject({ ok: true });
    expect(got[0].context.client.name).toBe("test-client");
    expect(r.sends).toBe(false);
  });

  it("groups sessions by project with a salted hash, and never sends the directory (#2457)", () => {
    const dir = scratch();
    const project = mkdtempSync(join(tmpdir(), "yakcc-project-"));
    const make = (sessionId: string) =>
      new FunnelRecorder({ sessionId, dir, cwd: project, env: { YAKCC_LOCAL: "1" } });
    make("p1").record("session.start");
    make("p2").record("session.start");
    const a = lines(join(dir, "funnel", "p1.jsonl"))[0];
    const b = lines(join(dir, "funnel", "p2.jsonl"))[0];
    expect(a.context.project).toMatch(/^[0-9a-f]{16}$/);
    expect(b.context.project).toBe(a.context.project);
    expect(readFileSync(join(dir, "project-salt"), "utf8").trim()).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.stringify(a)).not.toContain(project);
  });

  it("does not record an event the registry refuses", () => {
    const dir = scratch();
    const r = new FunnelRecorder({ sessionId: "s2", dir, env: { YAKCC_LOCAL: "1" } });
    expect(r.record("search", { tool: "find_modules" })).toBeNull();
    expect(readdirSync(dir)).toEqual([]);
  });

  it("takes the model id from the environment", () => {
    const r = new FunnelRecorder({
      sessionId: "s3",
      dir: scratch(),
      env: { YAKCC_LOCAL: "1", ANTHROPIC_MODEL: "example-model" },
    });
    expect(r.getContext().model).toBe("example-model");
  });

  it("sends nothing in local or airgapped mode", () => {
    for (const env of [{ YAKCC_LOCAL: "1" }, { YAKCC_AIRGAP: "1" }]) {
      const r = new FunnelRecorder({
        sessionId: "s4",
        dir: scratch(),
        env: { ...env, YAKCC_TELEMETRY_ENDPOINT: "http://127.0.0.1:9/x" },
      });
      expect(r.sends).toBe(false);
    }
  });

  it("in global mode sends version-3 envelopes of wire fields only", async () => {
    const bodies: unknown[] = [];
    const server = createServer((req, res) => {
      let b = "";
      req.on("data", (c) => {
        b += c;
      });
      req.on("end", () => {
        bodies.push(JSON.parse(b));
        res.end("{}");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    const cwd = process.cwd();
    process.chdir(project("global"));
    try {
      const r = new FunnelRecorder({
        sessionId: "s5",
        dir: scratch(),
        env: { YAKCC_TELEMETRY_ENDPOINT: `http://127.0.0.1:${port}/v1/telemetry/ingest` },
      });
      expect(r.sends).toBe(true);
      r.record("search", {
        tool: "find_modules",
        examples: 2,
        spec: false,
        decision: "none",
        ms: 3,
      });
      r.record("said", { about: "candidate", code: "too-large", detail: "my own words" });
      await r.flush(3000);
    } finally {
      process.chdir(cwd);
      server.close();
    }
    expect(bodies).toHaveLength(1);
    const env = bodies[0] as { schemaVersion: number; events: Record<string, unknown>[] };
    expect(env.schemaVersion).toBe(3);
    expect(validateFunnelEnvelope(env)).toMatchObject({ ok: true });
    expect(env.events.map((e) => e.kind)).toEqual(["search", "said"]);
    expect(JSON.stringify(env)).not.toContain("my own words");
  });

  it("flush returns within its cap when the endpoint does not answer", async () => {
    const server = createServer(() => {
      // never answers
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    const cwd = process.cwd();
    process.chdir(project("global"));
    try {
      const r = new FunnelRecorder({
        sessionId: "s6",
        dir: scratch(),
        env: { YAKCC_TELEMETRY_ENDPOINT: `http://127.0.0.1:${port}/` },
      });
      r.record("session.start");
      const t = Date.now();
      await r.flush(200);
      expect(Date.now() - t).toBeLessThan(1500);
    } finally {
      process.chdir(cwd);
      server.closeAllConnections();
      server.close();
    }
  });

  it("carries the project's experiment arm, a known name only (#2034)", () => {
    const at = (rc: string | undefined, env: Record<string, string> = {}) =>
      new FunnelRecorder({
        sessionId: "s7",
        dir: scratch(),
        env: { YAKCC_LOCAL: "1", ...env },
        ...(rc !== undefined ? { cwd: rc } : { cwd: scratch() }),
      }).getContext().arm;
    expect(at(undefined)).toBeUndefined();
    expect(at(project("global", "asks-on"))).toBe("asks-on");
    expect(at(project("global", "my secret project name"))).toBe("default");
    expect(at(project("local"), { YAKCC_ARM: "asks-on" })).toBe("asks-on");
  });

  it("no arm sends more than the default: the same fields, the arm's name aside (#2034)", async () => {
    const bodies: unknown[] = [];
    const server = createServer((req, res) => {
      let b = "";
      req.on("data", (c) => {
        b += c;
      });
      req.on("end", () => {
        bodies.push(JSON.parse(b));
        res.end("{}");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    const cwd = process.cwd();
    try {
      for (const arm of ["default", "asks-on"]) {
        const d = project("global", arm);
        process.chdir(d);
        const r = new FunnelRecorder({
          sessionId: `s8-${arm}`,
          dir: scratch(),
          cwd: d,
          version: "0.0.0",
          env: { YAKCC_TELEMETRY_ENDPOINT: `http://127.0.0.1:${port}/v1/telemetry/ingest` },
        });
        r.record("session.start");
        r.record("search", {
          tool: "find_modules",
          examples: 2,
          spec: true,
          decision: "ambiguous",
          ms: 3,
        });
        await r.flush(3000);
      }
    } finally {
      process.chdir(cwd);
      server.close();
    }
    expect(bodies).toHaveLength(2);
    const [base, asks] = bodies as { context: { arm?: string } }[];
    expect(base?.context.arm).toBe("default");
    expect(asks?.context.arm).toBe("asks-on");
    expect(shape(asks)).toEqual(shape(base));
  });

  it("takes its session from the hook payload, else Claude Code's, never a path", () => {
    expect(funnelSessionId("bb6e53df-8707-4f67-946e-b190ac766108")).toBe(
      "bb6e53df-8707-4f67-946e-b190ac766108",
    );
    for (const bad of ["", "..", "../x", "a/b", "a\\b", "x".repeat(129), 7, undefined])
      expect(funnelSessionId(bad)).toBeUndefined();
    const at = (sessionId: string | undefined, env: Record<string, string>) =>
      new FunnelRecorder({ dir: scratch(), env: { YAKCC_LOCAL: "1", ...env }, sessionId })
        .sessionId;
    const both = { CLAUDE_CODE_SESSION_ID: "code", CLAUDE_SESSION_ID: "old" };
    expect(at("hook", both)).toBe("hook");
    expect(at(undefined, both)).toBe("code");
    expect(at(undefined, { CLAUDE_SESSION_ID: "old" })).toBe("old");
    expect(at("../escape", { CLAUDE_CODE_SESSION_ID: "code" })).toBe("code");
  });
});

describe("reading the funnel back (#2032)", () => {
  it("reads every session's envelopes, skips bad lines and wire copies, and finds none in an empty dir", () => {
    const dir = scratch();
    expect(readFunnelEnvelopes(dir)).toEqual({ envelopes: [], files: 0, skippedLines: 0 });
    const cwd = project("local");
    const a = new FunnelRecorder({ sessionId: "a", dir, cwd, env: { YAKCC_LOCAL: "1" } });
    a.record("session.start");
    a.record("search", {
      tool: "yakcc_find_modules",
      examples: 2,
      spec: false,
      decision: "none",
      ms: 3,
    });
    const b = new FunnelRecorder({ sessionId: "b", dir, cwd, env: { YAKCC_LOCAL: "1" } });
    b.record("session.start");
    writeFileSync(
      join(dir, "funnel", "b.jsonl"),
      `${readFileSync(join(dir, "funnel", "b.jsonl"), "utf8")}not json\n{"schemaVersion":2}\n`,
    );
    mkdirSync(join(dir, "funnel"), { recursive: true });
    writeFileSync(
      join(dir, "funnel", "a.wire.jsonl"),
      `${readFileSync(join(dir, "funnel", "a.jsonl"), "utf8")}`,
    );
    const got = readFunnelEnvelopes(dir);
    expect(got.files).toBe(2);
    expect(got.skippedLines).toBe(2);
    expect(got.envelopes.map((e) => [e.sessionId, e.events[0]?.kind])).toEqual([
      ["a", "session.start"],
      ["a", "search"],
      ["b", "session.start"],
    ]);
  });
});
