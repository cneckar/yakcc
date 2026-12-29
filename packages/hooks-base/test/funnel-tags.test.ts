// SPDX-License-Identifier: Apache-2.0
// The session tags (#2793 P4): a runner sets them from the environment; a normal session's
// envelopes carry none of the three.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FunnelRecorder } from "../src/funnel.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** The context of the one envelope a recorder with this environment writes. */
async function contextWith(env: Record<string, string | undefined>) {
  const dir = mkdtempSync(join(tmpdir(), "funnel-tags-"));
  dirs.push(dir);
  const funnel = new FunnelRecorder({
    sessionId: "tags",
    dir,
    cwd: dir,
    env: { YAKCC_LOCAL: "1", ...env },
  });
  funnel.record("session.start");
  await funnel.flush();
  const line = readFileSync(join(dir, "funnel", "tags.jsonl"), "utf8")
    .trim()
    .split("\n")[0];
  return JSON.parse(line ?? "{}").context as Record<string, unknown>;
}

describe("the funnel's session tags (#2793 P4)", () => {
  it("a normal session sends none of projectType, agent and experiment", async () => {
    const context = await contextWith({ HOME: "/home/u", YAKCC_MODEL: "m" });
    expect(Object.keys(context).filter((k) => /^(projectType|agent|experiment)$/.test(k))).toEqual(
      [],
    );
  });

  it("a runner's environment tags every envelope, and a value that is not an id is left out", async () => {
    expect(
      await contextWith({
        YAKCC_PROJECT_TYPE: "cli",
        YAKCC_AGENT: "claude-code",
        YAKCC_EXPERIMENT: "Not An Id",
      }),
    ).toMatchObject({ projectType: "cli", agent: "claude-code" });
    expect(await contextWith({ YAKCC_EXPERIMENT: "Not An Id" })).not.toHaveProperty("experiment");
  });
});
