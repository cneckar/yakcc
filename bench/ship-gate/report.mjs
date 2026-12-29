// SPDX-License-Identifier: Apache-2.0
//
// bench/ship-gate/report.mjs — the gate's verdict on a step and its table, shared by gate.mjs
// (one run, or one shard of it) and join.mjs (the shards' results joined into one run's).

/**
 * A step's outcome against what expected.json says of it. A step that computes its expectation may
 * expect nothing (`none`): its outcome is reported and decides nothing (the steward, #1667 12-29
 * 12:45, first-fetch-fast while the seed holds no text under the build's key).
 */
export function verdictOf(outcome, expected) {
  return outcome === "skipped"
    ? "skipped"
    : expected === "none"
      ? "reported"
      : outcome === expected
        ? "as expected"
        : outcome === "pass"
          ? "CLOSED: flip expected.json"
          : "REGRESSION";
}

/** Whether a verdict fails the gate. */
export const fails = (verdict) => verdict === "REGRESSION" || verdict.startsWith("CLOSED");

const cell = (s) =>
  String(s ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\s*\n\s*/g, " ⏎ ")
    .slice(0, 200);

/** The table of results and its last line, as printed. */
export function report(results) {
  const lines = [
    "| Step | Part | Outcome | Expected | Issue | Detail |",
    "|---|---|---|---|---|---|",
    ...results.map(
      (r) =>
        `| ${r.id}: ${cell(r.what)} | ${r.part} | **${r.outcome}**${r.verdict === "as expected" || r.verdict === "skipped" || r.verdict === "reported" ? "" : ` — ${r.verdict}`} | ${r.expected} | ${r.issue ? `#${r.issue}` : ""} | ${cell(r.detail)} |`,
    ),
  ];
  const passing = results.filter((r) => r.outcome === "pass").length;
  const counted = results.filter((r) => r.outcome !== "skipped").length;
  return {
    text: `${lines.join("\n")}\n\n${passing} of ${counted} steps pass. Shipped means all of them do.`,
    passing,
    counted,
  };
}
