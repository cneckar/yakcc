// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { endedPastCap, forkCapped } from "./worker-cap.js";

const dir = mkdtempSync(join(tmpdir(), "worker-cap-"));
const script = (name: string, body: string) => {
  const f = join(dir, name);
  writeFileSync(f, body);
  return pathToFileURL(f);
};
// Answers its start data, then each message, with its own heap limit.
const probe = script(
  "probe.mjs",
  `import v8 from "node:v8";
   process.on("message", (m) => process.send({ m, limit: v8.getHeapStatistics().heap_size_limit }));
   process.on("disconnect", () => process.exit(0));`,
);
// Keeps what it allocates until V8 ends it.
const allocating = script(
  "allocating.mjs",
  `const keep = [];
   setInterval(() => { for (let i = 0; i < 4; i++) { const a = []; for (let j = 0; j < 1 << 16; j++) a.push({ j }); keep.push(a); } }, 5);`,
);
const ended = (child: ReturnType<typeof forkCapped>) =>
  new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.once("exit", (code, signal) => resolve({ code, signal })),
  );

describe("capped work runs in a process with its own heap flag (#1667 12-29)", () => {
  it("gets its own limit under a larger heap flag in the server's arguments and NODE_OPTIONS", async () => {
    const before = process.env.NODE_OPTIONS;
    process.env.NODE_OPTIONS = "--max-old-space-size=4096";
    try {
      const child = forkCapped(probe, 128, { hello: 1 }, ["--max-old-space-size=8192"]);
      const first = await new Promise<{ m: unknown; limit: number }>((resolve) =>
        child.once("message", (m) => resolve(m as { m: unknown; limit: number })),
      );
      child.kill();
      // The start data arrives first, by structured clone.
      expect(first.m).toEqual({ start: { hello: 1 } });
      // The old generation's 128 MB and the young generation's few: far from 4 or 8 GB.
      expect(first.limit / 2 ** 20).toBeLessThan(256);
    } finally {
      if (before === undefined) Reflect.deleteProperty(process.env, "NODE_OPTIONS");
      else process.env.NODE_OPTIONS = before;
    }
  });

  it("is ended by V8 past its cap, and that end is told apart", async () => {
    const child = forkCapped(allocating, 64);
    const end = await ended(child);
    expect(endedPastCap(end.code, end.signal)).toBe(true);
  }, 60_000);

  it("a process ended another way is not read as past its cap", async () => {
    const child = forkCapped(probe, 64);
    child.kill("SIGTERM");
    const end = await ended(child);
    expect(endedPastCap(end.code, end.signal)).toBe(false);
  });

  it("changes no V8 flag in the server at run time", () => {
    // cneckar/yakcc#2770 set --max-old-space-size to 0 and back while a capped worker started; the
    // server's heap was corrupted (`corrupted double-linked list`, exit 129) in 4 of 12 runs.
    const source = readFileSync(new URL("./worker-cap.ts", import.meta.url), "utf8");
    expect(source.includes("setFlagsFromString")).toBe(false);
  });
});

// Answers, and keeps running when its parent goes, as a child deep in the readable passes does
// (its event loop busy, the channel's close unheard).
const stubborn = script(
  "stubborn.mjs",
  `process.on("message", (m) => process.send(m));
   process.on("disconnect", () => {});
   setInterval(() => {}, 1000);`,
);

describe("the server ends its capped children when it ends (#1667 12-29 10:10)", () => {
  it("leaves no child behind after the parent exits", async () => {
    const { spawnSync } = await import("node:child_process");
    const workerCap = new URL("./worker-cap.ts", import.meta.url).href;
    // A parent that starts a capped child which never ends by itself, then exits.
    const parent = script(
      "parent.mjs",
      `const { forkCapped } = await import(${JSON.stringify(workerCap)});
       const child = forkCapped(new URL(${JSON.stringify(stubborn.href)}), 64);
       child.once("message", () => { console.log(child.pid); process.exit(0); });
       child.send("ping");`,
    );
    const r = spawnSync(process.execPath, [parent.pathname], { encoding: "utf8", timeout: 30_000 });
    expect(r.status).toBe(0);
    const pid = Number(r.stdout.trim());
    expect(pid).toBeGreaterThan(0);
    await new Promise((res) => setTimeout(res, 300));
    // Gone, or a zombie its new parent has not reaped yet: ended either way. Off Linux, a signal 0.
    let alive: boolean;
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      alive = stat.slice(stat.lastIndexOf(")") + 2)[0] !== "Z";
    } catch {
      try {
        process.kill(pid, 0);
        alive = process.platform !== "linux";
      } catch {
        alive = false;
      }
    }
    expect(alive).toBe(false);
  });
});
