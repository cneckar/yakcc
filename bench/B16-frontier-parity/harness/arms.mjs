// SPDX-License-Identifier: Apache-2.0
// B16 arms (PROTOCOL.md §3). Every arm sees the same task text; they differ in the model, the
// effort, and whether the library is in the loop.
//   scratch   one call: the model writes the whole solution
//   routed    B14's routed arm (15-line threshold): write at once if small, else search the
//             library, pick a module or none, write glue around it
//   search    B14's reuse arm: always search the library first (no route), pick a module or none,
//             write glue around it; added after phase 1, where every routed miss was a task
//             routed to write (PROTOCOL.md §3)
//   forced    always search, with no way to decline before seeing the candidates (the need
//             prompt has no NONE); added after phase 1c, where A-haiku declined on every hard
//             validation task (PROTOCOL.md §3)
//   standards the routed arm with a standards rule first: search when a standard, a specification
//             or another library defines the behavior, else route by size (added after phase 1g)
//   confidence the routed arm gated by the model's own confidence in writing it (added after the
//             confidence probe, AUC 0.91)
//   probe     a separate confidence call, then from scratch (60 or more) or forced search
//   session   G-haiku: Claude Code with yakcc installed, the reuse gate and need-spec search
//             (harness/session-arm.mjs; #2001)
//   oracle    the target module is handed over (its root source), the model writes glue only:
//             the upper bound of the reuse path, so discovery losses can be told from glue losses
import {
  cardKeys,
  extractCode,
  gluePrompt,
  isTargetEntry,
  runReuse,
  runScratch,
} from "../../B14-module-reuse/harness/lib.mjs";
import { scoreSolution } from "./score.mjs";

/** The confidence question, asked on its own before any code (confidence-probe.mjs). */
const PROBE_QUESTION = (t) =>
  `Task: ${t.spec}\n\nDo not write code. If you wrote this now from scratch, with no library, what is the probability (0 to 100) that your code passes a strict hidden test suite on the first try: published test vectors, edge cases and random inputs, every case exact? Reply with one integer and nothing else.`;

export const MODELS = {
  haiku: "claude-haiku-5-5",
  sonnet: "claude-sonnet-5-5",
  opus: "claude-opus-5-5",
  fable: "claude-fable-5-2",
};

/** The arms, in report order. `phase` 1 is the cheap calibration; 2 is the frontier. */
export const ARMS = [
  { id: "S-haiku", model: "haiku", effort: "high", strategy: "scratch", phase: 1 },
  { id: "S-haiku-max", model: "haiku", effort: "max", strategy: "scratch", phase: 1 },
  { id: "R-haiku", model: "haiku", effort: "high", strategy: "routed", phase: 1 },
  { id: "A-haiku", model: "haiku", effort: "high", strategy: "search", phase: 1 },
  { id: "F-haiku", model: "haiku", effort: "high", strategy: "forced", phase: 1 },
  { id: "T-haiku", model: "haiku", effort: "high", strategy: "standards", phase: 1 },
  { id: "C-haiku", model: "haiku", effort: "high", strategy: "confidence", phase: 1 },
  { id: "P-haiku", model: "haiku", effort: "high", strategy: "probe", phase: 1 },
  { id: "O-haiku", model: "haiku", effort: "high", strategy: "oracle", phase: 1 },
  { id: "S-sonnet", model: "sonnet", effort: "high", strategy: "scratch", phase: 2 },
  { id: "S-opus", model: "opus", effort: "high", strategy: "scratch", phase: 2 },
  { id: "S-fable", model: "fable", effort: "high", strategy: "scratch", phase: 2 },
  // The product path as shipped (#2001): a Claude Code session after `yakcc init`, run by
  // harness/session-arm.mjs, not by runArm.
  { id: "G-haiku", model: "haiku", effort: "default", strategy: "session", phase: "session" },
];

/** Run one arm on one task. `library` is B14's moduleLibrary over B16's index. */
export async function runArm({ arm, task, client, library }) {
  // (B16_GLUE_CARDS=1: the picked module's card beside its definition in the glue prompt.)
  const cards = process.env.B16_GLUE_CARDS === "1";
  const t0 = Date.now();
  let row;
  if (arm.strategy === "scratch") {
    row = await runScratch({ task, client, score: scoreSolution });
  } else if (arm.strategy === "routed") {
    row = await runReuse({
      task,
      client,
      search: library.search,
      rootSourceOf: library.rootSourceOf,
      route: true,
      cards,
      score: scoreSolution,
    });
  } else if (arm.strategy === "probe") {
    // A separate confidence call first (confidence-probe.mjs's question): from scratch at 60 or
    // more, else forced search. Asked inside the routed prompt (C-haiku), Haiku rated the national
    // IDs it gets wrong above 60; asked alone, 43-56.
    const probe = await client.complete(PROBE_QUESTION(task));
    const n = Number(/\d+/.exec(probe.text)?.[0] ?? "0");
    const inner =
      n >= 60
        ? await runScratch({ task, client, score: scoreSolution })
        : await runReuse({
            task,
            client,
            search: library.search,
            rootSourceOf: library.rootSourceOf,
            force: true,
            cards,
            score: scoreSolution,
          });
    row = {
      ...inner,
      confidence: n,
      inputTokens: inner.inputTokens + probe.inputTokens,
      outputTokens: inner.outputTokens + probe.outputTokens,
      turns: (inner.turns ?? 1) + 1,
    };
  } else if (arm.strategy === "confidence") {
    row = await runReuse({
      task,
      client,
      search: library.search,
      rootSourceOf: library.rootSourceOf,
      route: true,
      confidence: true,
      cards,
      score: scoreSolution,
    });
  } else if (arm.strategy === "standards") {
    row = await runReuse({
      task,
      client,
      search: library.search,
      rootSourceOf: library.rootSourceOf,
      route: true,
      standards: true,
      cards,
      score: scoreSolution,
    });
  } else if (arm.strategy === "forced") {
    row = await runReuse({
      task,
      client,
      search: library.search,
      rootSourceOf: library.rootSourceOf,
      force: true,
      cards,
      score: scoreSolution,
    });
  } else if (arm.strategy === "search") {
    row = await runReuse({
      task,
      client,
      search: library.search,
      rootSourceOf: library.rootSourceOf,
      route: false,
      cards,
      score: scoreSolution,
    });
  } else if (arm.strategy === "oracle") {
    const entry = library.index.entries.find((e) => isTargetEntry(task, e));
    const r = await client.complete(
      gluePrompt(
        task,
        task.lib.name,
        entry ? library.rootSourceOf(entry.id) : "",
        cards && entry ? cardKeys(entry.text) : undefined,
      ),
    );
    row = {
      ...scoreSolution(task, extractCode(r.text), task.lib),
      inputTokens: r.inputTokens,
      outputTokens: r.outputTokens,
      turns: 1,
      code: extractCode(r.text),
      stopReason: r.stopReason,
    };
  } else throw new Error(`unknown strategy ${arm.strategy}`);
  return { ...row, arm: arm.id, task: task.id, ms: Date.now() - t0 };
}
