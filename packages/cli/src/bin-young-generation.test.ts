// SPDX-License-Identifier: Apache-2.0
// `yakcc shave` runs itself again with a larger young generation (#1652): V8 reads the size only at
// startup. Each process the command starts writes its own Node flags to a log, from a preload.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const bin = fileURLToPath(new URL("../dist/bin.js", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "yakcc-bin-young-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const preload = join(dir, "flags.cjs");
writeFileSync(
  preload,
  'require("fs").appendFileSync(process.env.FLAGS_LOG, JSON.stringify(process.execArgv) + "\\n");\n',
);

/** Each process's Node flags, in the order they started, and the command's exit code. */
function run(
  args: string[],
  env: Record<string, string> = {},
): { flags: string[][]; code: number | null } {
  const log = join(dir, `log-${Math.random().toString(36).slice(2)}`);
  const r = spawnSync(process.execPath, ["--require", preload, bin, ...args], {
    cwd: dir,
    env: { ...process.env, ...env, FLAGS_LOG: log },
    encoding: "utf8",
  });
  const flags = existsSync(log)
    ? readFileSync(log, "utf8")
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l) as string[])
    : [];
  return { flags, code: r.status };
}

describe.skipIf(!existsSync(bin))("yakcc shave's young generation (#1652)", () => {
  it("runs shave once more with the flag, keeping the flags it was given and its exit code", () => {
    const r = run(["shave", join(dir, "missing.c"), "--offline"]);
    expect(r.flags).toHaveLength(2);
    expect(r.flags[0]).not.toContain("--max-semi-space-size=64");
    expect(r.flags[1]).toEqual(["--max-semi-space-size=64", "--require", preload]);
    expect(r.code).toBe(1);
  });

  it("runs once when the size is given already, and for any other command", () => {
    expect(
      run(["shave", join(dir, "missing.c"), "--offline"], {
        NODE_OPTIONS: "--max-semi-space-size=32",
      }).flags,
    ).toHaveLength(1);
    expect(run(["--version"]).flags).toHaveLength(1);
  });
});
