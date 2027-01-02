// SPDX-License-Identifier: Apache-2.0
//
// A promise that sandboxed code makes and drops rejects after `call` has returned. It must not end
// the host, as core-js@2's Promise internals ended `yakcc shave` after its fingerprints (#1667,
// 07:00 UTC 01-02). The host's own unhandled rejections still end it, as Node's default does.
// Each case runs in a child process: vitest reports every unhandled rejection itself.

import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const behavior = fileURLToPath(new URL("./behavior.ts", import.meta.url));
const asks = fileURLToPath(new URL("./tools/asks.ts", import.meta.url));
const LEAKY =
  "function leaky(s) { Promise.resolve().then(function () { var c; return c.length; }); return s.length; }";

function run(calls: string, after = ""): { status: number | null; out: string } {
  const dir = mkdtempSync(join(tmpdir(), "yakcc-rejection-"));
  const file = join(dir, "run.mjs");
  writeFileSync(
    file,
    // The sources import each other as ".js"; type stripping runs the ".ts" beside it.
    `import { registerHooks } from "node:module";
     registerHooks({ resolve: (s, c, next) => next(s.startsWith(".") ? s.replace(/\\.js$/, ".ts") : s, c) });
     const { loadFunction, call } = await import(${JSON.stringify(behavior)});
     const { distinguish } = await import(${JSON.stringify(asks)});
     const f = loadFunction(${JSON.stringify(LEAKY)});
     ${calls}
     await new Promise((r) => setTimeout(r, 50));
     console.log("survived");
     ${after}`,
  );
  const r = spawnSync(process.execPath, [file], { encoding: "utf8", timeout: 30_000 });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

describe("a sandboxed function's dropped promise (#1667 07:00 UTC 01-02)", () => {
  it("is called, returns its value, and its later rejection does not end the host", () => {
    const r = run(`console.log(JSON.stringify(call(f, ["abc"])));`);
    expect(r.out).toContain('"ok":true');
    expect(r.out).toContain("survived");
    expect(r.status).toBe(0);
  });

  it("leaves the host's own unhandled rejection ending the process", () => {
    const r = run(
      `console.log(JSON.stringify(call(f, ["abc"])));`,
      `Promise.reject(new Error("the host's own"));`,
    );
    expect(r.out).toContain("survived");
    expect(r.out).toContain("the host's own");
    expect(r.status).toBe(1);
  });

  it("does not end the host when `distinguish` runs it, and `distinguish` still tells it apart", () => {
    const r = run(
      `const g = loadFunction("function twice(s) { return s.length * 2; }");
       const d = distinguish(new Map([["leaky", f], ["twice", g]]), [["abc"], ["a"]]);
       console.log(JSON.stringify(d.picked.map((p) => p.args)));`,
    );
    expect(r.out).toContain('[["abc"]]');
    expect(r.out).toContain("survived");
    expect(r.status).toBe(0);
  });
});
