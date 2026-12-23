import { existsSync, readFileSync } from "node:fs";
// SPDX-License-Identifier: Apache-2.0
/**
 * Experiment arms (DEC-FIELD-FEEDBACK-001 point 6, #2034): a change to yakcc's interface is tried
 * on a share of projects before it is the default, and the field's funnel is compared by arm.
 *
 * - **An arm is a named set of interface settings**, each from the closed list in `ARM_SETTINGS`,
 *   each defaulting to today's behaviour. The `default` arm sets nothing.
 * - **A project's arm is in its `.yakccrc.json`** (`"arm": "<name>"`), where it can be seen and
 *   changed. `yakcc init` writes one, in a `global` project only, picked from the arms on offer by
 *   a hash of the project's directory, so the same project gets the same arm. A `local` or
 *   `airgapped` project is never given one: it has an arm only if one is written there by hand.
 *   `YAKCC_ARM` overrides the file for one run.
 * - **No arm sends anything the default does not.** A setting changes what a tool or the prompt
 *   does on this machine; none is a network setting.
 * - **Every funnel envelope carries the arm** (`context.arm`), so the field reads per arm.
 */
import { blake3 } from "@noble/hashes/blake3.js";
import { findProjectRc } from "./network-mode.js";

/** The interface settings an arm may set, and what each is when an arm does not set it. */
export const ARM_SETTINGS = {
  /** `yakcc_find_modules` asks once when it cannot decide (#2023, not adopted in the lab). */
  asks: false as boolean,
  /**
   * The tools check what a session claims about a candidate it turns down (#2129): a
   * `behaviour-differs` report with an input is answered with what the candidate returns there, and
   * a candidate that fails an example shows what it returned beside what was expected.
   */
  checkClaims: false as boolean,
  /**
   * `yakcc_lookup`'s none names the near modules (#2347 P1): when no candidate passes but some
   * ran, the closest one or two with their call, their size, and what they returned on the
   * session's own examples, and that one may be fetched and wrapped. It never says reuse.
   */
  nearModule: false as boolean,
} as const;

export type ArmSettings = { -readonly [K in keyof typeof ARM_SETTINGS]: (typeof ARM_SETTINGS)[K] };

/** Every arm and what it sets. A name, once used, is never given other settings. */
export const ARMS: Readonly<Record<string, Partial<ArmSettings>>> = {
  default: {},
  "asks-on": { asks: true },
  "check-claims": { checkClaims: true },
  "near-module": { nearModule: true },
};

/**
 * The arms `yakcc init` assigns from, with their shares. Only `default` until the owner sets a
 * share for another: an arm can always be chosen by hand.
 */
export const OFFERED_ARMS: readonly { readonly arm: string; readonly share: number }[] = [
  { arm: "default", share: 1 },
];

/** The arm for a project directory, by a hash of it, from the arms on offer. */
export function assignArm(
  projectDir: string,
  offered: readonly { readonly arm: string; readonly share: number }[] = OFFERED_ARMS,
): string {
  const total = offered.reduce((s, o) => s + (o.share > 0 ? o.share : 0), 0);
  if (total <= 0) return "default";
  const h = blake3(new TextEncoder().encode(`yakcc-arm:${projectDir}`));
  const x = (((h[0] ?? 0) << 24) | ((h[1] ?? 0) << 16) | ((h[2] ?? 0) << 8) | (h[3] ?? 0)) >>> 0;
  let at = (x / 2 ** 32) * total;
  for (const o of offered) {
    if (o.share <= 0) continue;
    if (at < o.share) return o.arm;
    at -= o.share;
  }
  return offered.find((o) => o.share > 0)?.arm ?? "default";
}

export interface ProjectArm {
  /** The arm in force: `default` when none is named, or the name is not a known arm. */
  readonly arm: string;
  /** Where it came from. */
  readonly from: "env" | "project" | "none";
  /** A name that was given but is not a known arm. */
  readonly unknown?: string;
  readonly settings: ArmSettings;
}

/** The arm in force for work done in `dir`: `YAKCC_ARM`, else the project file's `arm`. */
export function projectArm(
  dir: string = process.cwd(),
  env: Record<string, string | undefined> = process.env,
): ProjectArm {
  let named: string | undefined;
  let from: ProjectArm["from"] = "none";
  if (env.YAKCC_ARM !== undefined && env.YAKCC_ARM !== "") {
    named = env.YAKCC_ARM;
    from = "env";
  } else {
    const rc = findProjectRc(dir);
    if (rc !== undefined && existsSync(rc)) {
      try {
        const arm = (JSON.parse(readFileSync(rc, "utf-8")) as { arm?: unknown } | null)?.arm;
        if (typeof arm === "string" && arm !== "") {
          named = arm;
          from = "project";
        }
      } catch {
        // An unreadable project file names no arm.
      }
    }
  }
  const known = named !== undefined && Object.hasOwn(ARMS, named);
  const arm = known ? (named as string) : "default";
  return {
    arm,
    from,
    ...(named !== undefined && !known ? { unknown: named.slice(0, 200) } : {}),
    settings: { ...ARM_SETTINGS, ...(ARMS[arm] ?? {}) },
  };
}
