// SPDX-License-Identifier: Apache-2.0
/**
 * `YAKCC_UNIT_CACHE`: a multi-file shave keeps each unit it makes and reads it back on the next run,
 * so a shave of many hours resumes where it stopped (#1563). What it reads back is the unit it made.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { type PoolUnit, shaveCFiles } from "./c-files.js";

const work = mkdtempSync(join(tmpdir(), "yakcc-unit-cache-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

describe("c-files: the unit cache", () => {
  it("reads back each unit as it was shaved, and shaves without it when unset or empty", () => {
    const file = join(work, "a.c");
    writeFileSync(
      file,
      "static int tbl[3] = {1, 2, 3};\nint g = 5;\nint f(int x) { return tbl[x % 3] + g; }\n",
    );
    const cache = join(work, "cache");
    vi.stubEnv("YAKCC_UNIT_CACHE", cache);
    const first = shaveCFiles([file], ["f"], []);
    expect(readdirSync(cache)).toHaveLength(1);
    const again = shaveCFiles([file], ["f"], []);
    vi.stubEnv("YAKCC_UNIT_CACHE", "");
    const uncached = shaveCFiles([file], ["f"], []);
    expect(first.atoms.has("f")).toBe(true);
    expect([...(first.units[0]?.statics.keys() ?? [])]).toEqual(["a.c:tbl", "g"]);
    expect(isDeepStrictEqual(again, first)).toBe(true);
    expect(isDeepStrictEqual(uncached, first)).toBe(true);
    // (Another text of the file is another unit.)
    writeFileSync(file, "int f(int x) { return x; }\n");
    vi.stubEnv("YAKCC_UNIT_CACHE", cache);
    expect(shaveCFiles([file], ["f"], []).units[0]?.statics.size).toBe(0);
    expect(readdirSync(cache)).toHaveLength(2);
    // (Three shaves with clang: 10 to 13 s on a CI runner, as the raise-c tests give theirs (#1923).)
  }, 120_000);

  it("YAKCC_SHAVE_JOBS: a wave's units made in parallel by the built pool, the shave's result unchanged (#1897)", () => {
    const cache = join(work, "pool-cache");
    const files = ["a", "b", "c"].map((n) => join(work, `${n}.c`));
    writeFileSync(
      files[0] as string,
      "int g(int);\nint h(int);\nint f(int x) { return g(x) + h(x); }\n",
    );
    writeFileSync(files[1] as string, "static int k = 7;\nint g(int x) { return x * k; }\n");
    writeFileSync(files[2] as string, "int h(int x) { return x - 1; }\n");
    // The pool alone: both units of the second wave, made into the cache.
    const units: PoolUnit[] = [
      {
        file: files[1] as string,
        names: ["g"],
        args: [],
        clang: "clang",
        statics: [],
        cxx: false,
        v8ApiLeaves: true,
      },
      {
        file: files[2] as string,
        names: ["h"],
        args: [],
        clang: "clang",
        statics: [],
        cxx: false,
        v8ApiLeaves: true,
      },
    ];
    const pool = fileURLToPath(new URL("../dist/c-files-pool.js", import.meta.url));
    const run = spawnSync(process.execPath, [pool], {
      input: JSON.stringify({ units, jobs: 2 }),
      env: { ...process.env, YAKCC_UNIT_CACHE: cache },
      encoding: "utf8",
    });
    expect(run.status).toBe(0);
    expect(readdirSync(cache)).toHaveLength(2);
    // The shave with it, its own cache made and removed, equals the shave without it.
    vi.stubEnv("YAKCC_UNIT_CACHE", "");
    const serial = shaveCFiles(files, ["f"], []);
    vi.stubEnv("YAKCC_SHAVE_JOBS", "2");
    const parallel = shaveCFiles(files, ["f"], []);
    expect([...serial.atoms.keys()].sort()).toEqual(["f", "g", "h"]);
    expect(isDeepStrictEqual(parallel, serial)).toBe(true);
    expect(process.env.YAKCC_UNIT_CACHE).toBe("");
  }, 120_000);
});
