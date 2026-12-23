// SPDX-License-Identifier: Apache-2.0
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ARMS, ARM_SETTINGS, OFFERED_ARMS, assignArm, projectArm } from "./arms.js";

const dir = () => mkdtempSync(join(tmpdir(), "yakcc-arm-"));

describe("experiment arms (#2034)", () => {
  it("the default arm sets nothing, and every arm sets only known settings", () => {
    expect(ARMS.default).toEqual({});
    for (const settings of Object.values(ARMS))
      for (const k of Object.keys(settings)) expect(Object.keys(ARM_SETTINGS)).toContain(k);
    for (const o of OFFERED_ARMS) expect(Object.hasOwn(ARMS, o.arm)).toBe(true);
  });

  it("assigns the same arm to the same directory, by share", () => {
    expect(assignArm("/p/a")).toBe("default");
    const offered = [
      { arm: "default", share: 1 },
      { arm: "asks-on", share: 1 },
    ];
    expect(assignArm("/p/a", offered)).toBe(assignArm("/p/a", offered));
    const got = new Set(Array.from({ length: 64 }, (_, i) => assignArm(`/p/${i}`, offered)));
    expect(got).toEqual(new Set(["default", "asks-on"]));
    expect(assignArm("/p/a", [{ arm: "asks-on", share: 0 }])).toBe("default");
    expect(assignArm("/p/a", [{ arm: "asks-on", share: 3 }])).toBe("asks-on");
  });

  it("reads the arm from the nearest project file, YAKCC_ARM first", () => {
    const d = dir();
    expect(projectArm(d, {})).toMatchObject({ arm: "default", from: "none" });
    expect(projectArm(d, {}).settings).toEqual(ARM_SETTINGS);
    writeFileSync(join(d, ".yakccrc.json"), JSON.stringify({ mode: "global", arm: "asks-on" }));
    mkdirSync(join(d, "src"));
    const p = projectArm(join(d, "src"), {});
    expect(p).toMatchObject({ arm: "asks-on", from: "project" });
    expect(p.settings.asks).toBe(true);
    expect(projectArm(d, { YAKCC_ARM: "default" })).toMatchObject({ arm: "default", from: "env" });
  });

  it("check-claims sets only checkClaims; every other arm leaves it off (#2129)", () => {
    const d = dir();
    expect(projectArm(d, { YAKCC_ARM: "check-claims" }).settings).toEqual({
      asks: false,
      checkClaims: true,
      nearModule: false,
    });
    expect(projectArm(d, { YAKCC_ARM: "asks-on" }).settings.checkClaims).toBe(false);
    expect(projectArm(d, {}).settings.checkClaims).toBe(false);
    expect(OFFERED_ARMS.map((o) => o.arm)).not.toContain("check-claims");
  });

  it("near-module sets only nearModule, and is not offered (#2347 P1)", () => {
    const d = dir();
    expect(projectArm(d, { YAKCC_ARM: "near-module" }).settings).toEqual({
      asks: false,
      checkClaims: false,
      nearModule: true,
    });
    expect(projectArm(d, {}).settings.nearModule).toBe(false);
    expect(OFFERED_ARMS.map((o) => o.arm)).not.toContain("near-module");
  });

  it("an unknown arm is the default, and says so", () => {
    const d = dir();
    writeFileSync(join(d, ".yakccrc.json"), JSON.stringify({ arm: "no-such-arm" }));
    expect(projectArm(d, {})).toMatchObject({
      arm: "default",
      from: "project",
      unknown: "no-such-arm",
    });
    writeFileSync(join(d, ".yakccrc.json"), "{not json");
    expect(projectArm(d, {})).toMatchObject({ arm: "default", from: "none" });
  });
});
