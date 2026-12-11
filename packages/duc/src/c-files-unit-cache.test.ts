// SPDX-License-Identifier: Apache-2.0
/**
 * `YAKCC_UNIT_CACHE`: a multi-file shave keeps each unit it makes and reads it back on the next run,
 * so a shave of many hours resumes where it stopped (#1563). What it reads back is the unit it made.
 */
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { shaveCFiles } from "./c-files.js";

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
  });
});
