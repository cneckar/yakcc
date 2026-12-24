// SPDX-License-Identifier: Apache-2.0
//
// bench/starter-pack/machine.mjs
//
// The differential's own calls under another time zone and another locale (the steward's ruling of
// 22:15 UTC 12-24 on cneckar/yakcc#2348, item 2; lane:reuse's harness of #2346, moved here). The
// differential runs with its log on (YAKCC_DIFFERENTIAL_LOG=1: each call's arguments and the
// emitted atom's outcome, in order) under five setups:
//   - UTC with en-US, the base run;
//   - America/St_Johns (a half-hour offset) and Pacific/Chatham (a quarter-hour one, across the
//     date line), with en-US;
//   - UTC with tr-TR (a decimal comma, a dotted capital I);
//   - UTC with en-US again, after the others, so that a read of the clock shows.
// Each run is compared with the base run call by call. One difference refuses the root. So does a
// run that agrees with the package under one setup and not another.

/** The setups, the base run first. Node's ICU takes its default locale from LC_ALL and LANG. */
export const SETUPS = [
  { name: "UTC, en-US", env: { TZ: "UTC", LC_ALL: "en_US.UTF-8", LANG: "en_US.UTF-8" } },
  {
    name: "America/St_Johns, en-US",
    env: { TZ: "America/St_Johns", LC_ALL: "en_US.UTF-8", LANG: "en_US.UTF-8" },
  },
  {
    name: "Pacific/Chatham, en-US",
    env: { TZ: "Pacific/Chatham", LC_ALL: "en_US.UTF-8", LANG: "en_US.UTF-8" },
  },
  { name: "UTC, tr-TR", env: { TZ: "UTC", LC_ALL: "tr_TR.UTF-8", LANG: "tr_TR.UTF-8" } },
  { name: "UTC, en-US, later", env: { TZ: "UTC", LC_ALL: "en_US.UTF-8", LANG: "en_US.UTF-8" } },
];

const short = (s) => (s.length > 120 ? `${s.slice(0, 117)}...` : s);

/**
 * Runs the differential under each setup (`run(env)` gives its result, with `log`) and compares
 * each run with the first, call by call. `{ ok: true, calls, agrees }` (`agrees`: the base run's
 * verdict), or `{ ok: false, setup, why }` naming the first call that differs.
 */
export function machineCheck(run) {
  const [first, ...others] = SETUPS;
  const base = run(first.env);
  if (!Array.isArray(base.log))
    return { ok: false, setup: first.name, why: `no calls logged: ${base.why ?? "no result"}` };
  for (const setup of others) {
    const r = run(setup.env);
    if (!Array.isArray(r.log))
      return { ok: false, setup: setup.name, why: `no calls logged: ${r.why ?? "no result"}` };
    if (r.ok !== base.ok)
      return {
        ok: false,
        setup: setup.name,
        why: `the atom ${r.ok ? "agrees" : "does not agree"} with the package under ${setup.name} and ${base.ok ? "agrees" : "does not"} under ${first.name}${r.counterexample ? `: ${short(r.counterexample)}` : ""}`,
      };
    const n = Math.max(r.log.length, base.log.length);
    for (let i = 0; i < n; i++) {
      const [args, got] = r.log[i] ?? ["(no call)", "(none)"];
      const [baseArgs, want] = base.log[i] ?? ["(no call)", "(none)"];
      if (args === baseArgs && got === want) continue;
      return {
        ok: false,
        setup: setup.name,
        why:
          args === baseArgs
            ? `call ${i + 1}, ${short(args)}, gives ${short(got)} under ${setup.name} and ${short(want)} under ${first.name}`
            : `call ${i + 1} draws ${short(args)} under ${setup.name} and ${short(baseArgs)} under ${first.name}`,
      };
    }
  }
  return { ok: true, calls: base.log.length, agrees: base.ok === true };
}
