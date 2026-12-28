// SPDX-License-Identifier: Apache-2.0
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ARMS,
  ARM_SETTINGS,
  HOLDOUT_ARM,
  HOLDOUT_SHARE,
  OFFERED_ARMS,
  assignArm,
  clientSessionId,
  holdoutPoint,
  projectArm,
  projectKey,
  sessionHeldOut,
} from "./arms.js";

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
      noMarker: true,
      holdOnce: false,
      noRoute: false,
      ownCardsFree: true,
      anyLookupLooks: false,
      packFirst: true,
      asciiAsk: false,
      postconditionLine: false,
      oneOffCheck: false,
    });
    expect(projectArm(d, { YAKCC_ARM: "asks-on" }).settings.checkClaims).toBe(false);
    expect(projectArm(d, {}).settings.checkClaims).toBe(false);
    expect(OFFERED_ARMS.map((o) => o.arm)).not.toContain("check-claims");
  });

  it("no-marker sets only noMarker, and is not offered (#2346 item 2)", () => {
    const d = dir();
    expect(projectArm(d, { YAKCC_ARM: "no-marker" }).settings).toEqual({
      asks: false,
      checkClaims: false,
      noMarker: true,
      holdOnce: false,
      noRoute: false,
      ownCardsFree: true,
      anyLookupLooks: false,
      packFirst: true,
      asciiAsk: false,
      postconditionLine: false,
      oneOffCheck: false,
    });
    // The default since 12-24 (steward 10:40, #2346): the arm now sets what the default does.
    expect(projectArm(d, {}).settings.noMarker).toBe(true);
    expect(OFFERED_ARMS.map((o) => o.arm)).not.toContain("no-marker");
  });

  it("hold-once sets only holdOnce, and is not offered (#2346 item 1)", () => {
    const d = dir();
    expect(projectArm(d, { YAKCC_ARM: "hold-once" }).settings).toEqual({
      asks: false,
      checkClaims: false,
      noMarker: true,
      holdOnce: true,
      noRoute: false,
      ownCardsFree: true,
      anyLookupLooks: false,
      packFirst: true,
      asciiAsk: false,
      postconditionLine: false,
      oneOffCheck: false,
    });
    expect(OFFERED_ARMS.map((o) => o.arm)).not.toContain("hold-once");
  });

  it("evidence is retired: the name now gives the default settings and is reported unknown (#1667 12-24)", () => {
    const p = projectArm(dir(), { YAKCC_ARM: "evidence" });
    expect(p.arm).toBe("default");
    expect(p.unknown).toBe("evidence");
    expect(p.settings).toEqual(projectArm(dir(), {}).settings);
  });

  it("info-lines sets asciiAsk and postconditionLine only, and is not offered (steward 12-26 13:20)", () => {
    const d = dir();
    expect(projectArm(d, { YAKCC_ARM: "info-lines" }).settings).toEqual({
      ...ARM_SETTINGS,
      asciiAsk: true,
      postconditionLine: true,
    });
    expect(OFFERED_ARMS.map((o) => o.arm)).not.toContain("info-lines");
  });

  it("one-off-check sets oneOffCheck only, and is not offered (#2347 ruling 2, steward 21:50 12-28)", () => {
    const d = dir();
    expect(projectArm(d, { YAKCC_ARM: "one-off-check" }).settings).toEqual({
      ...ARM_SETTINGS,
      oneOffCheck: true,
    });
    expect(projectArm(d, {}).settings.oneOffCheck).toBe(false);
    expect(OFFERED_ARMS.map((o) => o.arm)).not.toContain("one-off-check");
  });

  it("ascii-ask sets only asciiAsk, and is not offered (#2634 item 9)", () => {
    const d = dir();
    expect(projectArm(d, { YAKCC_ARM: "ascii-ask" }).settings).toEqual({
      ...ARM_SETTINGS,
      asciiAsk: true,
    });
    expect(OFFERED_ARMS.map((o) => o.arm)).not.toContain("ascii-ask");
  });

  it("no-route sets only noRoute, and is not offered (#2347)", () => {
    const d = dir();
    expect(projectArm(d, { YAKCC_ARM: "no-route" }).settings).toEqual({
      asks: false,
      checkClaims: false,
      noMarker: true,
      holdOnce: false,
      noRoute: true,
      ownCardsFree: true,
      anyLookupLooks: false,
      packFirst: true,
      asciiAsk: false,
      postconditionLine: false,
      oneOffCheck: false,
    });
    expect(projectArm(d, {}).settings.noRoute).toBe(false);
    expect(OFFERED_ARMS.map((o) => o.arm)).not.toContain("no-route");
  });

  it("show-outputs is retired: the name sets nothing (12-25, #2347)", () => {
    const d = dir();
    expect(projectArm(d, { YAKCC_ARM: "show-outputs" }).arm).toBe("default");
  });

  it("gentle-gate sets no-marker, hold-once and the two gate rulings, and is not offered (#2346)", () => {
    const d = dir();
    expect(projectArm(d, { YAKCC_ARM: "gentle-gate" }).settings).toEqual({
      asks: false,
      checkClaims: false,
      noMarker: true,
      holdOnce: true,
      noRoute: false,
      ownCardsFree: true,
      anyLookupLooks: true,
      packFirst: true,
      asciiAsk: false,
      postconditionLine: false,
      oneOffCheck: false,
    });
    expect(OFFERED_ARMS.map((o) => o.arm)).not.toContain("gentle-gate");
  });

  it("pack-first is the default since 12-24; own-first is its control, and neither is offered", () => {
    const d = dir();
    const diff = (arm: string) =>
      Object.entries(projectArm(d, { YAKCC_ARM: arm }).settings).filter(
        ([k, v]) => v !== ARM_SETTINGS[k as keyof typeof ARM_SETTINGS],
      );
    expect(ARM_SETTINGS.packFirst).toBe(true);
    expect(projectArm(d, { YAKCC_ARM: "pack-first" }).settings.packFirst).toBe(true);
    expect(diff("pack-first")).toEqual([]);
    expect(diff("own-first")).toEqual([["packFirst", false]]);
    expect(OFFERED_ARMS.map((o) => o.arm)).not.toContain("pack-first");
    expect(OFFERED_ARMS.map((o) => o.arm)).not.toContain("own-first");
  });

  it("gentle-gate's parts B and C are arms of their own, not offered (steward 12-24 04:10)", () => {
    const d = dir();
    const on = (arm: string) =>
      Object.entries(projectArm(d, { YAKCC_ARM: arm }).settings)
        // What each changes from the default.
        .filter(([k, v]) => v !== ARM_SETTINGS[k as keyof typeof ARM_SETTINGS])
        .map(([k]) => k)
        .sort();
    // no-marker is the default since 12-24 (steward 10:40, #2346): it changes nothing.
    expect(on("no-marker")).toEqual([]);
    // own-cards-free is the default since 12-24 (steward 14:45, #2346); own-cards-hold is its control.
    expect(on("own-cards-free")).toEqual([]);
    expect(on("own-cards-hold")).toEqual(["ownCardsFree"]);
    expect(projectArm(d, { YAKCC_ARM: "own-cards-hold" }).settings.ownCardsFree).toBe(false);
    expect(on("hold-once-lookup")).toEqual(["anyLookupLooks", "holdOnce"]);
    expect(OFFERED_ARMS.map((o) => o.arm)).not.toContain("own-cards-free");
    expect(OFFERED_ARMS.map((o) => o.arm)).not.toContain("own-cards-hold");
    expect(OFFERED_ARMS.map((o) => o.arm)).not.toContain("hold-once-lookup");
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

describe("the holdout (#2457)", () => {
  const project = (mode?: string) => {
    const d = dir();
    if (mode !== undefined) writeFileSync(join(d, ".yakccrc.json"), JSON.stringify({ mode }));
    return d;
  };
  // Ids in the order the hash places them: the first under the share, the first over it.
  const ids = Array.from(
    { length: 200 },
    (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  );
  const held = ids.find((i) => holdoutPoint(i) < HOLDOUT_SHARE) as string;
  const kept = ids.find((i) => holdoutPoint(i) >= HOLDOUT_SHARE) as string;
  const env = {};

  it("is the owner's one in ten, and not an arm a project can name", () => {
    expect(HOLDOUT_SHARE).toBe(0.1);
    expect(Object.hasOwn(ARMS, HOLDOUT_ARM)).toBe(false);
    expect(projectArm(project(), { YAKCC_ARM: HOLDOUT_ARM }).arm).toBe("default");
  });

  it("holds out about one session in ten, the same session every time", () => {
    const n = 10_000;
    let out = 0;
    for (let i = 0; i < n; i++) if (holdoutPoint(`session-${i}`) < HOLDOUT_SHARE) out++;
    expect(out / n).toBeGreaterThan(0.09);
    expect(out / n).toBeLessThan(0.11);
    expect(holdoutPoint(held)).toBe(holdoutPoint(held));
  });

  it("holds a session out only in a global project with telemetry on", () => {
    expect(sessionHeldOut(held, project(), env)).toBe(true);
    expect(sessionHeldOut(held, project("global"), env)).toBe(true);
    expect(sessionHeldOut(kept, project("global"), env)).toBe(false);
    expect(sessionHeldOut(held, project("local"), env)).toBe(false);
    expect(sessionHeldOut(held, project("airgapped"), env)).toBe(false);
    expect(sessionHeldOut(held, project(), { YAKCC_AIRGAP: "1" })).toBe(false);
    expect(sessionHeldOut(held, project(), { YAKCC_LOCAL: "1" })).toBe(false);
    expect(sessionHeldOut(held, project(), { YAKCC_TELEMETRY_DISABLED: "1" })).toBe(false);
    expect(sessionHeldOut(held, project(), { YAKCC_TELEMETRY_ENDPOINT: "off" })).toBe(false);
    expect(sessionHeldOut(held, project(), env, 0)).toBe(false);
  });

  it("goes by the client's session id: the hook payload's, else the one Claude Code gives the server", () => {
    expect(clientSessionId(held, { CLAUDE_CODE_SESSION_ID: kept })).toBe(held);
    expect(clientSessionId(undefined, { CLAUDE_CODE_SESSION_ID: held })).toBe(held);
    expect(clientSessionId(undefined, { CLAUDE_SESSION_ID: held })).toBe(held);
    expect(sessionHeldOut(undefined, project(), { CLAUDE_CODE_SESSION_ID: held })).toBe(true);
    // No id, or one that is not an id: never held out.
    expect(sessionHeldOut(undefined, project(), env)).toBe(false);
    expect(clientSessionId("../etc", env)).toBeUndefined();
    expect(clientSessionId("..", env)).toBeUndefined();
  });
});

describe("the project key (#2457)", () => {
  it("is 16 hex digits, the same for one project and salt, different across salts", () => {
    const d = dir();
    const k = projectKey(d, "a".repeat(32));
    expect(k).toMatch(/^[0-9a-f]{16}$/);
    expect(projectKey(d, "a".repeat(32))).toBe(k);
    expect(projectKey(d, "b".repeat(32))).not.toBe(k);
    expect(projectKey(dir(), "a".repeat(32))).not.toBe(k);
  });

  it("names the project by its .yakccrc.json, from any directory under it", () => {
    const d = dir();
    writeFileSync(join(d, ".yakccrc.json"), "{}");
    mkdirSync(join(d, "src", "deep"), { recursive: true });
    expect(projectKey(join(d, "src", "deep"), "s")).toBe(projectKey(d, "s"));
  });
});
