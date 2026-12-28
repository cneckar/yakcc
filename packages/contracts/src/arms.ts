import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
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
import { findProjectRc, networkMode } from "./network-mode.js";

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
   * No marker in the user's source (#2346 item 2, steward 12-23 08:45): no prompt, tool answer or
   * hold tells the session to write `// yakcc: NONE …` into the code. A decline of a decided module
   * is said in the session's reply, and a `none` from the lookup needs nothing written at all.
   * The default since 12-24 (steward 10:40, #2346): it met its bars on B18 and on B16. The `no-marker`
   * arm keeps its name and now sets what the default does.
   */
  noMarker: true as boolean,
  /**
   * The gate holds a request's writes once (#2346 item 1, steward 12-23 08:45): after one hold, a
   * lookup, a decline said in the reply, or nothing at all lets every later write in that request
   * through, and the hold names the two ways forward in one line. In cost run A the gate held the
   * first edit in 21 of 22 excalidraw sessions, all with nothing to reuse, 9 of them two to four
   * times.
   */
  holdOnce: false as boolean,
  /**
   * No size route (#2347, owner 12-22 23:50): `yakcc_lookup`'s description drops "more than about 15
   * lines" and "not for code you can write correctly in 15 lines", so a session may look up at any
   * size. The rules' half of the arm is a rules file (bench/B16-frontier-parity/arms/
   * rules-rev10-noroute.md), installed by B18_RULES / B16_RULES in the runs.
   */
  noRoute: false as boolean,
  /**
   * Cards that are all the project's own code do not hold a write (#2346, steward 12-23 14:40,
   * ruling 1): the gate holds only when at least one card shown is not the project's own package.
   * In cost run A's calcom tasks two sessions fetched the function they were fixing to get past it.
   * The default since 12-24 (steward 14:45, #2346): it met its bars on B18 and on cost run A's hook
   * inputs replayed. The `own-cards-free` arm keeps its name and now sets what the default does.
   */
  ownCardsFree: true as boolean,
  /**
   * Any `yakcc_lookup` in the request counts as having looked, with or without examples (ruling 2).
   * A lookup without examples answers "unread" and says that examples would let yakcc decide.
   */
  anyLookupLooks: false as boolean,
  /**
   * Pack and commons candidates run before the project's own (#2346, steward 12-23 19:15): in cost
   * run A's large projects the project's own roots filled the running budget (25 of 29 listed on
   * the budget-cut lookups were own) and lookups ended "unread" for lack of time. The default since
   * 12-24 (steward 07:10, #2346: adopted when its replay bar is met): replaying cost run A's 67
   * lookups on calcom, excalidraw and reactive-resume, those ending unread for lack of time fell
   * from 30 to 26 and every reuse stayed. `pack-first` keeps its name and now sets what the default
   * does; `own-first` is the control.
   */
  packFirst: true as boolean,
  /**
   * Examples that are ASCII only (#2634 item 9, steward 12-25 18:45): a reuse decided on examples
   * whose strings are all ASCII says "Verified on ASCII text only", and where the need names an
   * encoding or Unicode the lookup asks for one example outside ASCII instead of deciding reuse. In
   * the first-ten-minutes rerun a CRC-32 "of a string's UTF-8 bytes" passed three ASCII examples and
   * hashed UTF-16 code units. Tried on B18 and B16 by the paired rule before it is the default.
   */
  asciiAsk: false as boolean,
  /**
   * A candidate that reproduces every example and fails only the session's postconditions is named
   * as such (#2634, steward 12-26 13:20): "passes every example; fails your postcondition … on …",
   * the decision unchanged. In the first-ten-minutes runs a session's postcondition was false for any
   * output containing "~", so the right module was answered none.
   */
  postconditionLine: false as boolean,
  /**
   * One differing example is a `check`, not a `none` (#2347, steward 21:50 UTC 12-28, ruling 2):
   * where the first-ranked candidate reproduces every example but one (and at least two), the
   * answer shows that example with the module's value beside the session's and says which to
   * verify and how; the lookup decides no reuse. On set 4, 31 of the 43 `none-passes` answers
   * recalled the right module at rank 1 and were vetoed by one wrong example. Judged on set 5,
   * whose none tasks include near variants that differ from a pinned module on one example.
   */
  oneOffCheck: false as boolean,
} as const;

export type ArmSettings = { -readonly [K in keyof typeof ARM_SETTINGS]: (typeof ARM_SETTINGS)[K] };

/** Every arm and what it sets. A name, once used, is never given other settings. */
export const ARMS: Readonly<Record<string, Partial<ArmSettings>>> = {
  default: {},
  "asks-on": { asks: true },
  "check-claims": { checkClaims: true },
  "no-marker": { noMarker: true },
  "hold-once": { holdOnce: true },
  // `evidence` (needEvidence: a yes/no reuse needs four examples with both outcomes) was retired on
  // 12-24: B16 phase 14 −0.033 against control, sessions fetched less and lost correct answers
  // (steward 07:10, #1667). Its rows are kept; the name is not given to anything else.
  "no-route": { noRoute: true },
  // `show-outputs` (P3: a none showed what matching candidates returned on the examples they failed)
  // and the near-module arm were retired on 12-25: held-out set 2, −0.039 against default with an
  // interval including 0 (steward 05:45, #2347). Their rows are kept; the names are not given to
  // anything else.
  /** The four gate changes tested as one (steward 12-23 14:40): ship together if it passes. */
  "gentle-gate": { noMarker: true, holdOnce: true, ownCardsFree: true, anyLookupLooks: true },
  "pack-first": { packFirst: true },
  /** pack-first's control (12-24): the project's own candidates run in rank order with the rest, as before. */
  "own-first": { packFirst: false },
  /** gentle-gate split (steward 12-24 04:10): B, cards that are all the project's own hold no write. */
  "own-cards-free": { ownCardsFree: true },
  /**
   * B's control since it became the default (steward 12-24 14:45): cards that are all the project's
   * own code hold the write again, as before 12-24.
   */
  "own-cards-hold": { ownCardsFree: false },
  /** gentle-gate split (steward 12-24 04:10): C, one hold per request, and any lookup counts as looking. */
  "hold-once-lookup": { holdOnce: true, anyLookupLooks: true },
  /** #2634 item 9: say when the examples were ASCII only, and ask for one outside it where the need names an encoding. */
  "ascii-ask": { asciiAsk: true },
  /** The lookup's information lines tried as one (steward 12-26 13:20): ascii-ask's and the postcondition line. */
  "info-lines": { asciiAsk: true, postconditionLine: true },
  /** #2347 ruling 2 (steward 21:50 UTC 12-28): one differing example answers `check`. Judged on set 5. */
  "one-off-check": { oneOffCheck: true },
};

/**
 * The arms `yakcc init` assigns from, with their shares. Only `default` until the owner sets a
 * share for another: an arm can always be chosen by hand.
 */
export const OFFERED_ARMS: readonly { readonly arm: string; readonly share: number }[] = [
  { arm: "default", share: 1 },
];

/**
 * The holdout (#2457, the owner's decision of 12-23): about one session in ten runs with yakcc
 * silent, so the field can compare a session's spend with yakcc and without.
 *
 * - **Per session, not per project:** a hash of the session id decides, so every project
 *   contributes to both sides and the two see the same mix of work. A session with no id from its
 *   client (no hook payload id, no `CLAUDE_CODE_SESSION_ID`) is never held out.
 * - **Only where it measures something:** a `global` project whose telemetry is on. A `local` or
 *   `airgapped` project, `YAKCC_TELEMETRY_DISABLED=1` or `YAKCC_TELEMETRY_ENDPOINT=off` has no
 *   holdout, since a held-out session there would lose yakcc for nothing.
 * - **What it does:** the prompt hook shows no card, the edit hook holds no write, and every tool
 *   answers `HOLDOUT_ANSWER`. The session's events carry the arm `holdout`, and it reports the
 *   same `session.end`.
 * - **The share changes only on the owner's word.** `init`'s notice and the README say it.
 */
export const HOLDOUT_SHARE = 0.1;

/** The arm a held-out session's events carry. Not in `ARMS`: a project cannot be put in it. */
export const HOLDOUT_ARM = "holdout";

/** What every yakcc tool answers in a held-out session. */
export const HOLDOUT_ANSWER =
  "yakcc is not in use this session: about one session in ten runs without yakcc, to measure what it saves (#2457). Write the code yourself; nothing is searched or fetched in this session.";

const SESSION_ID = /^[A-Za-z0-9._-]{1,128}$/;
const sessionIdOf = (raw: unknown): string | undefined =>
  typeof raw === "string" && SESSION_ID.test(raw) && !/^\.+$/.test(raw) ? raw : undefined;

/**
 * The client's session id, as the funnel files it: the hook payload's `session_id`, else
 * `CLAUDE_CODE_SESSION_ID` (which Claude Code gives the MCP server it starts), else
 * `CLAUDE_SESSION_ID`. Undefined when none is a usable id.
 */
export function clientSessionId(
  raw: unknown,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  return (
    sessionIdOf(raw) ??
    sessionIdOf(env.CLAUDE_CODE_SESSION_ID) ??
    sessionIdOf(env.CLAUDE_SESSION_ID)
  );
}

/** Where a session id falls in [0, 1): the first 32 bits of its hash. */
export function holdoutPoint(sessionId: string): number {
  const h = blake3(new TextEncoder().encode(`yakcc-holdout:${sessionId}`));
  const x = (((h[0] ?? 0) << 24) | ((h[1] ?? 0) << 16) | ((h[2] ?? 0) << 8) | (h[3] ?? 0)) >>> 0;
  return x / 2 ** 32;
}

/**
 * Whether the session is held out: it has a client session id that falls under the share, and
 * the work in `dir` is in a `global` project with telemetry on. `raw` is the hook payload's
 * `session_id`, when there is one.
 */
export function sessionHeldOut(
  raw: unknown,
  dir: string = process.cwd(),
  env: Record<string, string | undefined> = process.env,
  share: number = HOLDOUT_SHARE,
): boolean {
  if (!(share > 0)) return false;
  const id = clientSessionId(raw, env);
  if (id === undefined) return false;
  if (env.YAKCC_TELEMETRY_DISABLED === "1" || env.YAKCC_TELEMETRY_ENDPOINT === "off") return false;
  if (networkMode(dir, env) !== "global") return false;
  return holdoutPoint(id) < share;
}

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

/**
 * The project a session works in, as `context.project` carries it (#2457): 16 hex digits of
 * blake3(salt, NUL, the project's directory). The directory is the one holding the nearest
 * `.yakccrc.json` at or above `dir`, else `dir` itself. `salt` is random and kept on the machine,
 * so one project reads the same on one install and the directory cannot be recovered.
 */
export function projectKey(dir: string, salt: string): string {
  const rc = findProjectRc(dir);
  const root = rc !== undefined ? dirname(rc) : resolve(dir);
  const bytes = blake3(new TextEncoder().encode(`${salt}\u0000${root}`));
  return Array.from(bytes.slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}
