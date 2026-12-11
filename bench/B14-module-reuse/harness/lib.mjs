// SPDX-License-Identifier: Apache-2.0
// B14 harness core: scoring in the sandbox (with or without a reused module in scope), the
// prompts of each arm, and the arms themselves. Clients are injected; nothing here calls a
// model or the network.
import vm from "node:vm";
import { transpile } from "../../B11-reuse-economics/harness/lib.mjs";
import { bareContext, freshModule, taggedEqual } from "../../B12-need-to-code/harness/sandbox.mjs";

export const SCORE_TIMEOUT_MS = 2000;

/** What a client may see of a task: never the held-out cases or check. */
export function clientView(t) {
  return {
    id: t.id,
    spec: t.spec,
    lib: t.lib,
    referenceGlue: t.referenceGlue,
    referenceScratch: t.referenceScratch,
  };
}

/** Extract the first fenced code block, or the whole text. */
export function extractCode(text) {
  const m = /```(?:ts|typescript|js|javascript)?\n([\s\S]*?)```/.exec(text);
  return (m ? m[1] : text).trim();
}

/**
 * Score a candidate against a task's held-out test. With `reuse` ({ file, name }), the candidate
 * runs inside a fresh context of that corpus module, with `lib.<name>` bound, so glue and module
 * share one realm. Without it, the candidate runs in a bare context. `globals` names host globals
 * to bind in the context (B18 passes the standard web ones, such as `URL` and `TextEncoder`, which
 * a self-contained solution may use: DEC-B18-SCORER-GLOBALS-001).
 */
export function scoreSolution(task, code, reuse = null, { globals = [] } = {}) {
  let context;
  if (reuse) {
    const m = freshModule(reuse.file, reuse.name);
    if (m === null)
      return { pass: false, error: `reused module ${reuse.file}#${reuse.name} did not load` };
    context = m.context;
    context.lib = { [reuse.name]: m.binding };
  } else context = bareContext();
  for (const name of globals) context[name] = globalThis[name];
  let js;
  try {
    js = transpile(code);
  } catch (err) {
    return { pass: false, error: `transpile: ${String(err.message).slice(0, 200)}` };
  }
  try {
    vm.runInContext(
      `(function(){ var module = { exports: {} }; var exports = module.exports; ${js}\n; globalThis.__solve = module.exports.solve; })()`,
      context,
      { timeout: SCORE_TIMEOUT_MS },
    );
  } catch (err) {
    return { pass: false, error: `load: ${String(err.message).slice(0, 200)}` };
  }
  if (vm.runInContext("typeof __solve", context) !== "function")
    return { pass: false, error: "no exported solve" };
  try {
    for (const c of task.cases ?? []) {
      context.__args = JSON.stringify(c.args);
      const r = JSON.parse(
        vm.runInContext(
          "JSON.stringify((function(){ try { return { ok: true, v: __enc(__solve.apply(undefined, __dec(JSON.parse(__args)))) }; } catch (e) { return { ok: false, e: String(e && e.message) }; } })())",
          context,
          { timeout: SCORE_TIMEOUT_MS },
        ),
      );
      if (c.throws === true) {
        if (r.ok)
          return {
            pass: false,
            error: `expected a throw for ${JSON.stringify(c.args).slice(0, 80)}`,
          };
      } else if (!r.ok)
        return { pass: false, error: `threw ${r.e} for ${JSON.stringify(c.args).slice(0, 80)}` };
      else if (!taggedEqual(r.v, c.returns))
        return {
          pass: false,
          error: `got ${JSON.stringify(r.v).slice(0, 80)} for ${JSON.stringify(c.args).slice(0, 80)}`,
        };
    }
    if (task.check)
      vm.runInContext(`(function(fn){${task.check}\n})(__solve)`, context, {
        timeout: SCORE_TIMEOUT_MS,
      });
    return { pass: true, error: null };
  } catch (err) {
    return { pass: false, error: String(err.message).slice(0, 200) };
  }
}

const CODE_RULES =
  "Return only the TypeScript code in one fenced block. Use only the ECMAScript standard library: no imports, no Node or browser APIs.";

export function scratchPrompt(task) {
  return `Task: ${task.spec}\n\n${CODE_RULES}`;
}

/** The need prompt without its escape: a library is always searched (B16's forced arm). */
export function forcedNeedPrompt(task) {
  return needPrompt(task).replace(
    /\s*If the task is small enough that no library would help, reply NONE\.$/,
    " A library search will be run with what you say, so say it even if you would write the code yourself.",
  );
}

export function needPrompt(task) {
  return `Task: ${task.spec}\n\nBefore writing any code, say what reusable library module would do the heavy lifting for this task, as one or two sentences for a code search: the capability, its inputs and outputs, the behavior that matters. No code. If the task is small enough that no library would help, reply NONE.`;
}

/**
 * Lines of from-scratch code below which the routed arm writes instead of searching. Tuned on
 * Haiku 5.5 over 15, 30, 45 and 60 (README, "Tuning the threshold"): 15 was cheapest per passing
 * task and passed every test.
 */
export const ROUTE_LINES = 15;

/**
 * The routed arm's first prompt: write it now when it is small, else name the module to search
 * for. B14's first live run put break-even near 2,000 output tokens of from-scratch code; the
 * model cannot count tokens before writing, so the threshold is stated in lines.
 */
export function routePrompt(task, lines = ROUTE_LINES) {
  return `Task: ${task.spec}\n\nIf you can write this correctly in about ${lines} lines of code or fewer, write it now. ${CODE_RULES}\n\nOtherwise, do not write any code: say what reusable library module would do the heavy lifting, as one or two sentences for a code search: the capability, its inputs and outputs, the behavior that matters.`;
}

/**
 * The routed prompt with a standards rule first (B16's T arm): search whenever the behavior is
 * defined outside the task (a standard, a specification, another library's rules), else route by
 * size as routePrompt does. Phase 1g: the size rule wrote short tasks a standard defines, wrongly.
 */
export function standardsRoutePrompt(task, lines = ROUTE_LINES) {
  return `Task: ${task.spec}\n\nIf the behavior is defined by a published standard or specification, a country's or an industry's rules, or another library's documented behavior (an identifier's check rules, a format, a protocol, a package's semantics), do not write any code: say what reusable library module would do the heavy lifting, as one or two sentences for a code search: the capability, its inputs and outputs, the behavior that matters.\n\nOtherwise, if you can write this correctly in about ${lines} lines of code or fewer, write it now. ${CODE_RULES}\n\nOtherwise, do not write any code: describe the module to search for in the same way.`;
}

/**
 * The routed prompt gated by the model's own confidence (B16's C arm): write it now only when
 * the model rates its from-scratch code likely to pass strict tests, else describe the module to
 * search for. Haiku's confidence separated the hard tasks from the easy (AUC 0.91,
 * results/confidence-probe.json); 60 was the threshold there.
 */
export function confidenceRoutePrompt(task, threshold = 60) {
  return `Task: ${task.spec}\n\nFirst estimate the probability, from 0 to 100, that code you write now from scratch, with no library, passes a strict hidden test suite on the first try (published test vectors, edge cases and random inputs, every case exact).\n\nIf your estimate is ${threshold} or more, write the code now. ${CODE_RULES}\n\nIf it is below ${threshold}, do not write any code: say what reusable library module would do the heavy lifting, as one or two sentences for a code search: the capability, its inputs and outputs, the behavior that matters.`;
}

export function confirmPrompt(task, need, candidates) {
  const lines = [
    `Task: ${task.spec}`,
    "",
    `You searched a module library for: ${need}`,
    "",
    "Candidates:",
    ...candidates.map((c, i) => `${i + 1}. ${c.text.split("\n").join("\n   ")}`),
    "",
    'Which candidate would you reuse to do the heavy lifting? Reply with one JSON object and nothing else: {"pick": candidate number}, or {"pick": 0} if none fits.',
  ];
  return lines.join("\n");
}

/**
 * What of a card the glue prompt shows: its `cases:` line, the keys the function dispatches on
 * (the whole card, glue-cards-1, made Haiku rewrite the function instead of calling it).
 */
export const cardKeys = (text) =>
  (text ?? "")
    .split("\n")
    .filter((l) => l.startsWith("cases: "))
    .map((l) => `It dispatches on these keys (pass one as given): ${l.slice(7)}`)
    .join("\n") || undefined;

export function gluePrompt(task, name, rootSource, card) {
  return [
    `Task: ${task.spec}`,
    "",
    // (Its card too, when there is one: what it covers, the keys it dispatches on, `hr-HR` and not
    // `HR`, which the definition alone does not show.)
    ...(card ? [card, ""] : []),
    `A library function is already in scope as \`lib.${name}\` (do not import or redefine it). Its definition:`,
    "```js",
    rootSource.length > 4000 ? `${rootSource.slice(0, 4000)}\n// … (truncated)` : rootSource,
    "```",
    "",
    `Write the task's code, calling \`lib.${name}\` for the heavy lifting. ${CODE_RULES}`,
  ].join("\n");
}

/** The pick from a confirm reply (an integer), or null when unreadable. */
export function parsePick(text) {
  const end = text.lastIndexOf("}");
  for (let s = text.lastIndexOf("{", end); s >= 0; s = text.lastIndexOf("{", s - 1)) {
    try {
      const v = JSON.parse(text.slice(s, end + 1));
      const n = Number(v?.pick);
      return v?.pick !== undefined && v?.pick !== null && Number.isInteger(n) ? n : null;
    } catch {}
    if (s === 0) break;
  }
  return null;
}

/** Whether a module index entry is a task's target module. */
export const isTargetEntry = (task, e) =>
  e.sourceFile === task.lib.file && e.name === task.lib.name;

/** The scratch arm: one call, the model writes everything. */
export async function runScratch({ task, client, score: scoreFn = scoreSolution }) {
  const t0 = Date.now();
  const r = await client.complete(scratchPrompt(task));
  const code = extractCode(r.text);
  const score = scoreFn(task, code);
  return {
    arm: "scratch",
    task: task.id,
    ...score,
    code,
    stopReason: r.stopReason ?? null,
    inputTokens: r.inputTokens,
    outputTokens: r.outputTokens,
    turns: 1,
    ms: Date.now() - t0,
  };
}

/**
 * The reuse arm: the model names the capability it needs; the library shows the top k modules;
 * the model picks one or none; with a pick, it writes glue around `lib.<name>`, which the
 * scorer binds to the picked module; with none (or NONE), it writes everything itself.
 *
 * With `route`, the first call is routePrompt: a reply with code is the solution (one call, no
 * search); a reply without code is the need, and the reuse path continues from it.
 */
export async function runReuse({
  task,
  client,
  search,
  rootSourceOf,
  k = 5,
  route = false,
  // Always search: the need prompt has no NONE escape, and a NONE still given searches the task.
  force = false,
  // With route: the routed prompt with a standards rule first (standardsRoutePrompt).
  standards = false,
  // The picked module's card in the glue prompt, beside its definition.
  cards = false,
  // With route: the confidence-gated routed prompt (confidenceRoutePrompt).
  confidence = false,
  routeLines = ROUTE_LINES,
  // The scorer (task, code, reuse?) → { pass, ... }; B16 passes one that counts every case.
  score: scoreFn = scoreSolution,
}) {
  const t0 = Date.now();
  let inputTokens = 0;
  let outputTokens = 0;
  let turns = 0;
  const call = async (prompt) => {
    const r = await client.complete(prompt);
    inputTokens += r.inputTokens;
    outputTokens += r.outputTokens;
    turns++;
    return r.text;
  };
  const arm = route ? "routed" : "reuse";
  const first = (
    await call(
      route
        ? confidence
          ? confidenceRoutePrompt(task)
          : (standards ? standardsRoutePrompt : routePrompt)(task, routeLines)
        : force
          ? forcedNeedPrompt(task)
          : needPrompt(task),
    )
  ).trim();
  if (route && /```/.test(first)) {
    const code = extractCode(first);
    const score = scoreFn(task, code);
    return {
      arm,
      task: task.id,
      ...score,
      inputTokens,
      outputTokens,
      turns,
      ms: Date.now() - t0,
      routedTo: "write",
      code,
      need: null,
      targetShown: false,
      picked: null,
      pickedTarget: false,
    };
  }
  const needText = force && /^NONE\b/i.test(first) ? task.spec : first;
  let picked = null;
  let shown = [];
  if (!/^NONE\b/i.test(needText)) {
    shown = await search(needText, k);
    const pick = parsePick(await call(confirmPrompt(task, needText, shown)));
    if (pick !== null && pick >= 1 && pick <= shown.length) picked = shown[pick - 1];
  }
  let code;
  let score;
  if (picked) {
    code = extractCode(
      await call(
        gluePrompt(
          task,
          picked.name,
          rootSourceOf(picked.id),
          cards ? cardKeys(picked.text) : undefined,
        ),
      ),
    );
    score = scoreFn(task, code, { file: picked.sourceFile, name: picked.name });
  } else {
    code = extractCode(await call(scratchPrompt(task)));
    score = scoreFn(task, code);
  }
  return {
    arm,
    task: task.id,
    ...score,
    inputTokens,
    outputTokens,
    turns,
    ms: Date.now() - t0,
    ...(route ? { routedTo: "search" } : {}),
    code,
    need: needText.slice(0, 300),
    targetShown: shown.some((e) => isTargetEntry(task, e)),
    picked: picked?.id ?? null,
    pickedTarget: picked ? isTargetEntry(task, picked) : false,
  };
}

/** Per-arm summary: pass rate, mean tokens, cost at a (input, output) price per million. */
export function summarize(rows, price) {
  const out = {};
  for (const arm of [...new Set(rows.map((r) => r.arm))]) {
    const rs = rows.filter((r) => r.arm === arm);
    const mean = (f) => rs.reduce((s, r) => s + f(r), 0) / rs.length;
    const cost = (r) => (r.inputTokens * price[0] + r.outputTokens * price[1]) / 1e6;
    out[arm] = {
      n: rs.length,
      passRate: rs.filter((r) => r.pass).length / rs.length,
      meanInputTokens: mean((r) => r.inputTokens),
      meanOutputTokens: mean((r) => r.outputTokens),
      meanTurns: mean((r) => r.turns),
      meanDollars: mean(cost),
      dollarsPerPass: rs.some((r) => r.pass)
        ? rs.reduce((s, r) => s + cost(r), 0) / rs.filter((r) => r.pass).length
        : null,
      ...(arm === "routed"
        ? { routedToWrite: rs.filter((r) => r.routedTo === "write").length / rs.length }
        : {}),
      ...(arm === "reuse" || arm === "routed"
        ? {
            reuseRate: rs.filter((r) => r.picked).length / rs.length,
            targetShown: rs.filter((r) => r.targetShown).length / rs.length,
            pickedTarget: rs.filter((r) => r.pickedTarget).length / rs.length,
          }
        : {}),
    };
  }
  return out;
}
