// SPDX-License-Identifier: Apache-2.0
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { modeFetches, modeSends, networkMode } from "./network-mode.js";

const project = (rc?: string): string => {
  const dir = mkdtempSync(join(tmpdir(), "yakcc-mode-"));
  if (rc !== undefined) writeFileSync(join(dir, ".yakccrc.json"), rc);
  return dir;
};

describe("networkMode (DEC-CLI-NETWORK-MODES-001)", () => {
  it("is global with no project file, and with one that names no mode", () => {
    expect(networkMode(project(), {})).toBe("global");
    expect(networkMode(project('{"version":1}'), {})).toBe("global");
    expect(networkMode(project('{"mode":"global"}'), {})).toBe("global");
  });

  it("reads local and airgapped from the project file", () => {
    expect(networkMode(project('{"mode":"local"}'), {})).toBe("local");
    expect(networkMode(project('{"mode":"airgapped"}'), {})).toBe("airgapped");
  });

  it("finds the project file from a directory below it", () => {
    const dir = project('{"mode":"local"}');
    const below = join(dir, "src", "deep");
    mkdirSync(below, { recursive: true });
    expect(networkMode(below, {})).toBe("local");
  });

  it("YAKCC_AIRGAP=1 and its alias are airgapped whatever the project says", () => {
    const dir = project('{"mode":"global"}');
    expect(networkMode(dir, { YAKCC_AIRGAP: "1" })).toBe("airgapped");
    expect(networkMode(dir, { YAKCC_AIRGAPPED: "1" })).toBe("airgapped");
    expect(networkMode(dir, { YAKCC_AIRGAP: "0" })).toBe("global");
  });

  it("YAKCC_LOCAL=1 stops sends and never loosens a project", () => {
    expect(networkMode(project(), { YAKCC_LOCAL: "1" })).toBe("local");
    expect(networkMode(project('{"mode":"global"}'), { YAKCC_LOCAL: "1" })).toBe("local");
    expect(networkMode(project('{"mode":"airgapped"}'), { YAKCC_LOCAL: "1" })).toBe("airgapped");
    expect(networkMode(project(), { YAKCC_LOCAL: "1", YAKCC_AIRGAP: "1" })).toBe("airgapped");
    expect(networkMode(project(), { YAKCC_LOCAL: "0" })).toBe("global");
  });

  it("sends nothing when the file is unreadable or the mode unknown", () => {
    expect(networkMode(project("{not json"), {})).toBe("local");
    expect(networkMode(project('{"mode":"Local"}'), {})).toBe("local");
    expect(networkMode(project("null"), {})).toBe("global");
  });

  it("only global sends; only airgapped fetches nothing", () => {
    expect([modeSends("global"), modeSends("local"), modeSends("airgapped")]).toEqual([
      true,
      false,
      false,
    ]);
    expect([modeFetches("global"), modeFetches("local"), modeFetches("airgapped")]).toEqual([
      true,
      true,
      false,
    ]);
  });
});
