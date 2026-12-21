// SPDX-License-Identifier: Apache-2.0
// A function whose clang tree is longer than a string is refused on its own; the unit's other
// functions are still raised (#2150: one function of V8's atoms' module, 2.3 MB of IR and a
// gigabyte of clang's JSON, refused all 15,327). The limit is lowered here so a small unit
// reaches it.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

vi.stubEnv("YAKCC_RAISE_STRING_LIMIT", "20000");
const { shaveCUnit } = await import("./raise-c.js");

const work = mkdtempSync(join(tmpdir(), "yakcc-oversized-root-"));
afterAll(() => {
  rmSync(work, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe("a function longer than a string (#2150)", () => {
  it("is refused alone; the rest of its unit is raised", () => {
    // `big`'s tree is far over the lowered limit; `small`'s is far under it.
    const steps = Array.from({ length: 400 }, (_, i) => `  x = x * ${i + 3} + ${i};`).join("\n");
    const file = join(work, "unit.cc");
    writeFileSync(
      file,
      [
        `extern "C" int big(int x) {\n${steps}\n  return x;\n}`,
        `extern "C" int small(int x) { return x + 1; }`,
        "",
      ].join("\n"),
    );
    const unit = shaveCUnit(file, ["big", "small"], ["-std=c++20"], "clang++", "unit.cc");
    expect([...unit.atoms.keys()]).toEqual(["small"]);
    expect([...unit.refused.keys()]).toEqual(["big"]);
    expect(unit.refused.get("big")).toMatch(
      /FunctionDecl big: \d+ bytes of clang's JSON, longer than a string/,
    );
  });
});
