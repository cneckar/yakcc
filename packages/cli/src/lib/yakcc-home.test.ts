// SPDX-License-Identifier: Apache-2.0
// yakcc's places outside a project (#2634 item 2, the steward 12-25 15:40): recorded by `init`,
// removed by `uninstall --purge` with the last project that uses them, kept while another does.

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { uninstall } from "../commands/uninstall.js";
import { CollectingLogger } from "../index.js";
import {
  forgetProject,
  otherProjects,
  recordProject,
  yakccCacheDir,
  yakccHome,
} from "./yakcc-home.js";

let root: string;
let home: string;

function project(name: string): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".yakccrc.json"), '{"version":1}');
  return dir;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "yakcc-home-test-"));
  home = join(root, "home");
  mkdirSync(home);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("yakcc-home: the projects that use yakcc's places", () => {
  it("records each project once, forgets it, and counts only those still set up", () => {
    const a = project("a");
    const b = project("b");
    recordProject(a, home);
    recordProject(a, home);
    recordProject(b, home);
    expect(otherProjects(a, home)).toEqual([b]);
    rmSync(join(b, ".yakccrc.json"));
    expect(otherProjects(a, home)).toEqual([]);
    forgetProject(a, home);
    writeFileSync(join(b, ".yakccrc.json"), "{}");
    expect(otherProjects(b, home)).toEqual([]);
  });

  it("counts a project an earlier version set up when runs.log names a directory inside it", () => {
    const a = project("a");
    const old = project("old");
    mkdirSync(join(old, "src"));
    mkdirSync(join(yakccHome(home), "telemetry"), { recursive: true });
    writeFileSync(
      join(yakccHome(home), "telemetry", "runs.log"),
      `${JSON.stringify({ t: 1, what: "mcp", project: join(old, "src") })}\n`,
    );
    expect(otherProjects(a, home)).toEqual([old]);
  });

  it("a home given has its own cache directory, whatever XDG_CACHE_HOME says", () => {
    expect(yakccCacheDir(home, { XDG_CACHE_HOME: "/elsewhere" })).toBe(
      join(home, ".cache", "yakcc"),
    );
    expect(yakccCacheDir(undefined, { XDG_CACHE_HOME: "/elsewhere" })).toBe(
      join("/elsewhere", "yakcc"),
    );
  });
});

describe("uninstall --purge: yakcc's places go with the last project", () => {
  function places(): string[] {
    const model = join(yakccHome(home), "models", "m.onnx");
    const seed = join(yakccCacheDir(home), "seed", "s.sqlite");
    for (const f of [model, seed]) {
      mkdirSync(join(f, ".."), { recursive: true });
      writeFileSync(f, "x");
    }
    return [yakccHome(home), yakccCacheDir(home)];
  }

  it("removes ~/.yakcc and ~/.cache/yakcc when no other project uses them", async () => {
    const a = project("a");
    recordProject(a, home);
    const [own, cache] = places();
    const logger = new CollectingLogger();
    expect(await uninstall(["--target", a, "--purge"], logger, { overrideHome: home })).toBe(0);
    expect(existsSync(own as string)).toBe(false);
    expect(existsSync(cache as string)).toBe(false);
    expect(logger.logLines.join("\n")).toContain("No other project on this machine uses yakcc");
  });

  it("keeps them, and says which project still uses them, while another does", async () => {
    const a = project("a");
    const b = project("b");
    recordProject(a, home);
    recordProject(b, home);
    const [own, cache] = places();
    const logger = new CollectingLogger();
    expect(await uninstall(["--target", a, "--purge"], logger, { overrideHome: home })).toBe(0);
    expect(existsSync(join(own as string, "models", "m.onnx"))).toBe(true);
    expect(existsSync(join(cache as string, "seed", "s.sqlite"))).toBe(true);
    expect(logger.logLines.join("\n")).toContain(`another project uses them (${b})`);
    expect(otherProjects(b, home)).toEqual([]);
  });
});
