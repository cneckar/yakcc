// SPDX-License-Identifier: Apache-2.0
/**
 * The hook-only entry (steward 12-23 22:05 on #1667, ruling 2). `.yakcc/hook.mjs` runs this
 * instead of bin.js, so a hook call loads the hook commands and what they import, not the whole
 * CLI. The commands themselves are hook-run.ts's, the same the full CLI dispatches to; this file
 * only does what bin.js does around them: run, wait a bounded time for what was sent, exit.
 */
import { runHook } from "./hook-run.js";
import { settleCommonsSends } from "./lib/commons-pending.js";

const args = process.argv.slice(2);
runHook(args, {
  log: (message: string) => {
    console.log(message);
  },
  error: (message: string) => {
    console.error(message);
  },
}).then(async (code) => {
  // As bin.js: the hook's foreground call is on the agent's clock, a quarter second at most.
  const onTheClock = !(args[0] === "hook-intercept" && args.includes("--background"));
  const { drainTelemetry } = await import("@yakcc/hooks-base/telemetry.js");
  await Promise.allSettled([settleCommonsSends(), drainTelemetry(onTheClock ? 250 : 2_000)]);
  process.exit(code);
});
