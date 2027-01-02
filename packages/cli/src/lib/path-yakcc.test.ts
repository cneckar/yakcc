// SPDX-License-Identifier: Apache-2.0
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { otherYakccOnPath, yakccOnPath } from "./path-yakcc.js";

// #1667 01-02 05:30: init names another `yakcc` first on the PATH.
describe.skipIf(process.platform === "win32")("otherYakccOnPath", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "path-yakcc-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const fake = (sub: string, version: string): string => {
    mkdirSync(join(dir, sub), { recursive: true });
    const p = join(dir, sub, "yakcc");
    writeFileSync(p, `#!/bin/sh\necho ${version}\n`);
    chmodSync(p, 0o755);
    return p;
  };

  it("names the first yakcc on the PATH when it gives another version", () => {
    const old = fake("a", "0.8.0-alpha.0");
    fake("b", "0.9.0-rc.1");
    const env = { PATH: `${join(dir, "a")}:${join(dir, "b")}` };
    expect(yakccOnPath(env)).toBe(old);
    expect(otherYakccOnPath("0.9.0-rc.1", "/elsewhere/bin.js", env)).toEqual({
      path: old,
      version: "0.8.0-alpha.0",
    });
  });

  it("says nothing when it gives this version, when it is this script, or when there is none", () => {
    const same = fake("a", "0.9.0-rc.1");
    const env = { PATH: join(dir, "a") };
    expect(otherYakccOnPath("0.9.0-rc.1", "/elsewhere/bin.js", env)).toBeUndefined();
    expect(otherYakccOnPath("0.10.0", same, env)).toBeUndefined();
    expect(otherYakccOnPath("0.9.0-rc.1", undefined, { PATH: join(dir, "none") })).toBeUndefined();
  });
});
