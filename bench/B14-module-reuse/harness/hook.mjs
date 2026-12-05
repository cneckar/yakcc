#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// B14 through the hook path (#1569 acceptance): the `hook` arm runs each task the way an IDE
// session with the yakcc hooks does, not through the bench's own prompts:
//   - the system prompt is the live discovery prompt as `yakcc init` installs it
//     (docs/system-prompts/yakcc-discovery.md without its HTML comments, DEC-V3-DISCOVERY-D4-001);
//   - the model has the production tools yakcc_find_modules and yakcc_get_module
//     (@yakcc/mcp-registry makeFindModulesTool / makeGetModuleTool) over B14's library, and calls
//     them itself, or not;
//   - the code it writes goes through the production hook advice (@yakcc/hooks-base
//     adviseForEmission): over 15 lines without a search, the hook's message is given back once,
//     as Claude Code gives a hook's additionalContext, and the model may revise.
// The task text is B14's scratch prompt plus one sentence binding a fetched module: a module
// fetched with yakcc_get_module is in scope as `lib.<name>`. That stands in for
// yakcc_reference's import line (the scorer binds it, as B14's reuse arm does).
// The library is B14's: the module index with --all-builds, only modules that load in the
// sandbox, one per package and name. The hook's registry lookup (its candidate hand-over) needs
// a registry of atoms, which B14's library is not, so the hook here gives its search-first
// advice only.
//
// The routed arm runs in the same invocation (same model, seeds, day) for the comparison.
// The system prompt is sent with prompt caching, as Claude Code sends it; dollars count cache
// writes at 1.25x and cache reads at 0.1x the input price, and the uncached cost is reported too.
//
//   node harness/hook.mjs --dry-run [--seeds 3]
//   CLAUDE_API_KEY=... node harness/hook.mjs --seeds 3 [--model id] [--max-dollars 1]
//     [--out results/hook-<model>.json] [--shown] [--cache-conversation]
// --shown (#1705): the prompt hook runs the module search on each task and shows its top
// candidates with the request (@yakcc/hooks-base contextForPrompt); the model only picks.
// --cache-conversation: a cache breakpoint on the latest message each turn, as Claude Code caches
// the conversation, so later turns read earlier ones at the cache price.
process.env.TZ = "UTC";

import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  DEFAULT_MODEL,
  PRICES,
  apiKeyFromEnv,
  modelClient,
} from "../../B12-need-to-code/harness/model.mjs";
import { tasks as allTasks } from "../tasks.mjs";
import {
  ROUTE_LINES,
  extractCode,
  isTargetEntry,
  runReuse,
  scoreSolution,
  summarize,
} from "./lib.mjs";
import { moduleLibrary } from "./run.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bench = resolve(here, "..");
const repo = resolve(bench, "..", "..");
const dist = (p) => pathToFileURL(join(repo, p)).href;

/** The hook arm's task text: B14's scratch prompt and the binding of a fetched module. */
export function hookPrompt(task) {
  return `Task: ${task.spec}\n\nReturn only the TypeScript code in one fenced block. Use only the ECMAScript standard library and yakcc modules: no imports, no Node or browser APIs. A module you fetch with yakcc_get_module is in scope in your code as \`lib.<its name>\` (for example \`lib.parse\`), so calling it needs no import; do not redefine it.`;
}

/** What a tool result said, in brief: a search's decision and candidates, or an error. */
export function resultGist(out) {
  try {
    const r = JSON.parse(out);
    if (r.error) return { error: r.error };
    if (r.candidates)
      return {
        decision: r.decision ?? null,
        candidates: r.candidates.map((c) => c.id),
        passed: r.candidates.map((c) => (c.examples ? `${c.examples.passed ?? "-"}/${c.examples.total ?? "-"}` : null)),
      };
    return { chars: out.length };
  } catch {
    return { chars: out.length };
  }
}

/** The module's name in an id `<pkg>/<file>#<name>@<line>`. */
export const moduleName = (id) => /#([^@]+)/.exec(id)?.[1] ?? null;

/**
 * One task through the hook path. `client.send(messages)` → { content, stopReason, usage }
 * (Anthropic message content blocks); `tools` maps a tool name to its handler (args → text);
 * `advise(code, searched, advised)` → the hook's message or undefined; `entryOf(id)` → the
 * module index entry. At most `maxTurns` model calls.
 */
export async function runHook({
  task,
  client,
  tools,
  advise,
  entryOf,
  maxTurns = 8,
  score: scoreFn = scoreSolution,
  shown,
  arm = "hook",
}) {
  const t0 = Date.now();
  const prompt = hookPrompt(task);
  // With `shown` (#1705), the prompt hook's context goes with the request, as Claude Code adds a
  // UserPromptSubmit hook's additionalContext: the system searched; the model only picks.
  const context = shown ? await shown(task.spec) : undefined;
  const messages = [
    { role: "user", content: context ? `${prompt}\n\n<context>\n${context}\n</context>` : prompt },
  ];
  const usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  const calls = [];
  let turns = 0;
  let code = null;
  let advised = false;
  let adviceKind = null;
  let firstTurnWrote = null;
  while (turns < maxTurns) {
    const r = await client.send(messages);
    turns++;
    usage.input += r.usage.input_tokens ?? 0;
    usage.cacheWrite += r.usage.cache_creation_input_tokens ?? 0;
    usage.cacheRead += r.usage.cache_read_input_tokens ?? 0;
    usage.output += r.usage.output_tokens ?? 0;
    messages.push({ role: "assistant", content: r.content });
    const uses = r.content.filter((b) => b.type === "tool_use");
    const text = r.content
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("");
    if (firstTurnWrote === null) firstTurnWrote = uses.length === 0 && /```/.test(text);
    if (uses.length > 0) {
      const results = [];
      for (const u of uses) {
        const out = tools[u.name]
          ? await tools[u.name](u.input)
          : JSON.stringify({ error: `no tool ${u.name}` });
        calls.push({ name: u.name, input: u.input, result: resultGist(out) });
        results.push({ type: "tool_result", tool_use_id: u.id, content: out });
      }
      messages.push({ role: "user", content: results });
      continue;
    }
    if (/```/.test(text)) code = extractCode(text);
    // The prompt hook's candidates are a search the system made (transcriptShowsSearch, #1705).
    const searched = context !== undefined || calls.some((c) => c.name === "yakcc_find_modules");
    const advice = code !== null && !advised ? await advise(code, searched, advised) : undefined;
    if (advice === undefined) break;
    advised = true;
    adviceKind = advice.kind;
    // Claude Code gives a PostToolUse hook's additionalContext to the model as context; here, the
    // next user turn.
    messages.push({ role: "user", content: advice.message });
  }
  const fetched = calls.filter((c) => c.name === "yakcc_get_module").map((c) => c.input?.id);
  const searches = calls.filter((c) => c.name === "yakcc_find_modules");
  // The module bound for scoring: the last fetched one the code calls as lib.<name>.
  const bound = [...fetched]
    .reverse()
    .map((id) => entryOf(id))
    .find((e) => e && code !== null && code.includes(`lib.${e.name}`));
  const s =
    code === null
      ? { pass: false, error: "no code" }
      : scoreFn(task, code, bound ? { file: bound.sourceFile, name: bound.name } : null);
  return {
    arm,
    task: task.id,
    shown: context !== undefined,
    ...s,
    // Input tokens as summarize counts them: everything read, cached or not.
    inputTokens: usage.input + usage.cacheWrite + usage.cacheRead,
    outputTokens: usage.output,
    usage,
    turns,
    ms: Date.now() - t0,
    routedTo: firstTurnWrote ? "write" : "search",
    wroteAtOnce: firstTurnWrote === true,
    searches: searches.length,
    examplesPassed: searches.some((c) => (c.input?.examples?.length ?? 0) > 0),
    fetched,
    calls,
    advice: adviceKind,
    code,
    picked: bound?.id ?? null,
    pickedTarget: bound ? isTargetEntry(task, bound) : false,
  };
}

/**
 * The messages with a cache breakpoint on the last block of the last message, as Claude Code marks
 * the conversation so each turn reads the earlier ones from the cache (--cache-conversation).
 */
export function withConversationCache(messages) {
  if (messages.length === 0) return messages;
  const last = messages.at(-1);
  const blocks =
    typeof last.content === "string" ? [{ type: "text", text: last.content }] : last.content;
  const marked = blocks.map((b, i) =>
    i === blocks.length - 1 ? { ...b, cache_control: { type: "ephemeral" } } : b,
  );
  return [...messages.slice(0, -1), { ...last, content: marked }];
}

/** Dollars of a hook row with caching (write 1.25x, read 0.1x) at price [in, out] per million. */
export const cachedDollars = (r, [pi, po]) =>
  (r.usage.input * pi + r.usage.cacheWrite * pi * 1.25 + r.usage.cacheRead * pi * 0.1) / 1e6 +
  (r.usage.output * po) / 1e6;

/** The production tools over B14's library: loadable modules, one per package and name. */
export async function productionTools(indexFile) {
  const library = await moduleLibrary(indexFile);
  const { freshModule } = await import(dist("bench/B12-need-to-code/harness/sandbox.mjs"));
  const seen = new Set();
  const keep = library.index.entries.map((e) => {
    const k = `${e.pkg}#${e.name}`;
    if (seen.has(k) || freshModule(e.sourceFile, e.name) === null) return false;
    seen.add(k);
    return true;
  });
  // Entries and their vectors are parallel arrays: filter both alike.
  const index = {
    ...library.index,
    entries: library.index.entries.filter((_, i) => keep[i]),
    vectors: library.index.vectors.filter((_, i) => keep[i]),
  };
  const { makeFindModulesTool, makeGetModuleTool, defaultModuleDeps } = await import(
    dist("packages/mcp-registry/dist/tools/modules.js")
  );
  const entries = index.entries;
  // The candidate's whole module, as the registry's stored module files give it (#1705): B14's
  // library is not a registry, so the bench sandbox loads the corpus file instead.
  const { CODEC } = await import(dist("packages/mcp-registry/dist/behavior.js"));
  const vm = await import("node:vm");
  const loadRunnable = async (e) => {
    const m = freshModule(e.sourceFile, e.name);
    if (m === null || typeof m.binding !== "function") return null;
    vm.runInContext(CODEC, m.context);
    return { context: m.context, fn: m.binding, arity: m.binding.length };
  };
  const deps = {
    loadIndex: async () => index,
    embed: defaultModuleDeps.embed,
    ...(process.env.B14_NO_STORED ? {} : { loadRunnable }),
  };
  const find = makeFindModulesTool(deps);
  const get = makeGetModuleTool(deps);
  const asText = async (tool, input) => (await tool.handler(input, undefined))[0].text;
  return {
    library,
    index,
    defs: [find, get].map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.inputSchema,
    })),
    handlers: {
      yakcc_find_modules: (input) => asText(find, input),
      yakcc_get_module: (input) => asText(get, input),
    },
    entryOf: (id) => index.entries.find((e) => e.id === id) ?? null,
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const arg = (k, d) => {
    const i = argv.indexOf(`--${k}`);
    return i >= 0 ? argv[i + 1] : d;
  };
  const seeds = Number(arg("seeds", "3"));
  const model = arg("model", DEFAULT_MODEL);
  const maxDollars = Number(arg("max-dollars", "1"));
  const indexFile = resolve(arg("index", join(bench, ".cache", "module-index-all-builds.json")));
  if (!existsSync(indexFile))
    throw new Error(`no module index at ${indexFile}; run scripts/build-module-index.mjs`);
  const only = arg("tasks", null);
  const withRouted = !argv.includes("--hook-only");
  const tasks = only ? allTasks.filter((t) => only.split(",").includes(t.id)) : allTasks;
  // The prompt as `yakcc init` installs it in a project (.yakcc/discovery-prompt.md).
  const { promptForModel } = await import(dist("packages/cli/dist/lib/discovery-prompt.js"));
  const system = promptForModel(
    readFileSync(join(repo, "docs/system-prompts/yakcc-discovery.md"), "utf8"),
  );
  const price = PRICES[model];
  if (!price) throw new Error(`no price for ${model}`);
  // Upper bound: per task and seed, routed ≤ 3 calls of ≤ 6k in and the hook ≤ 8 calls of the
  // system prompt (cached after the first) plus ≤ 12k of conversation, all with ≤ 4k out.
  const sysTokens = Math.ceil(system.length / 4);
  const per =
    (3 * 6000 * price[0] + 3 * 4000 * price[1]) / 1e6 +
    (8 * (sysTokens * 0.1 + 12000) * price[0] + 8 * 4000 * price[1]) / 1e6;
  const estimate = +(per * tasks.length * seeds + (sysTokens * 1.25 * price[0]) / 1e6).toFixed(2);
  if (argv.includes("--dry-run")) {
    console.log(JSON.stringify({ model, tasks: tasks.length, seeds, sysTokens, estimate }, null, 2));
    return;
  }
  if (estimate > maxDollars)
    throw new Error(`upper-bound estimate $${estimate} exceeds --max-dollars ${maxDollars}`);
  const apiKey = apiKeyFromEnv();
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY (or CLAUDE_API_KEY) is not set");
  const req = createRequire(join(repo, "packages/shave/package.json"));
  const { default: Anthropic } = await import(pathToFileURL(req.resolve("@anthropic-ai/sdk")).href);
  const api = new Anthropic({ apiKey, maxRetries: 6 });
  const prod = await productionTools(indexFile);
  const { adviseForEmission } = await import(dist("packages/hooks-base/dist/hook-advice.js"));
  const convoCache = argv.includes("--cache-conversation");
  const { contextForPrompt } = await import(dist("packages/hooks-base/dist/prompt-context.js"));
  // --shown (#1705): the prompt hook's search, through the production find tool.
  const shown = argv.includes("--shown")
    ? (spec) =>
        contextForPrompt({
          prompt: spec,
          search: async (need, k) =>
            JSON.parse(await prod.handlers.yakcc_find_modules({ need, k })).candidates ?? [],
        })
    : undefined;
  const hookClient = {
    send: async (messages) => {
      const m = await api.messages
        .stream({
          model,
          max_tokens: 16000,
          system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
          tools: prod.defs,
          messages: convoCache ? withConversationCache(messages) : messages,
          output_config: { effort: arg("effort", "low") },
        })
        .finalMessage();
      return { content: m.content, stopReason: m.stop_reason, usage: m.usage };
    },
  };
  const c = await modelClient({ model, maxTokens: 16000, effort: arg("effort", "low") });
  const routedClient = { complete: (p) => c.complete("", p), usage: c.usage };
  const rows = [];
  let spent = 0;
  for (let seed = 0; seed < seeds; seed++)
    for (const task of tasks) {
      const routed = withRouted && {
        seed,
        ...(await runReuse({
          task,
          client: routedClient,
          search: prod.library.search,
          rootSourceOf: prod.library.rootSourceOf,
          route: true,
          routeLines: ROUTE_LINES,
        })),
      };
      const hook = {
        seed,
        ...(await runHook({
          task,
          client: hookClient,
          tools: prod.handlers,
          entryOf: prod.entryOf,
          advise: (code, searched, advisedUnsearched) =>
            adviseForEmission({ code, searched, advisedUnsearched }),
          ...(shown ? { shown } : {}),
        })),
      };
      if (routed) rows.push(routed);
      rows.push(hook);
      spent +=
        (routed ? (routed.inputTokens * price[0] + routed.outputTokens * price[1]) / 1e6 : 0) +
        cachedDollars(hook, price);
      console.log(
        `${seed} ${task.id}: routed ${routed ? (routed.pass ? "pass" : "FAIL") : "-"} ${routed?.routedTo ?? ""}; hook ${hook.pass ? "pass" : "FAIL"} ${hook.routedTo} searches=${hook.searches} picked=${hook.picked ?? "-"} advice=${hook.advice ?? "-"} ($${spent.toFixed(3)})`,
      );
      if (spent > maxDollars) throw new Error(`spent $${spent.toFixed(3)} > cap ${maxDollars}`);
    }
  const summary = summarize(rows, price);
  const hookRows = rows.filter((r) => r.arm === "hook");
  const passes = hookRows.filter((r) => r.pass).length;
  summary.hook.dollarsPerPassCached = passes
    ? hookRows.reduce((s, r) => s + cachedDollars(r, price), 0) / passes
    : null;
  summary.hook.routedToWrite = hookRows.filter((r) => r.wroteAtOnce).length / hookRows.length;
  summary.hook.shown = hookRows.filter((r) => r.shown).length / hookRows.length;
  summary.hook.searched = hookRows.filter((r) => r.searches > 0).length / hookRows.length;
  summary.hook.reuseRate = hookRows.filter((r) => r.picked).length / hookRows.length;
  summary.hook.pickedTarget = hookRows.filter((r) => r.pickedTarget).length / hookRows.length;
  summary.hook.advised = hookRows.filter((r) => r.advice).length / hookRows.length;
  const bySize = {};
  for (const size of [...new Set(tasks.map((t) => t.size))]) {
    const rs = rows.filter((r) => tasks.find((t) => t.id === r.task).size === size);
    const hs = rs.filter((r) => r.arm === "hook");
    bySize[size] = {
      ...summarize(rs, price),
      hookDollarsPerPassCached: hs.some((r) => r.pass)
        ? hs.reduce((s, r) => s + cachedDollars(r, price), 0) / hs.filter((r) => r.pass).length
        : null,
      hookWroteAtOnce: hs.filter((r) => r.wroteAtOnce).length / hs.length,
    };
  }
  const out = resolve(arg("out", join(bench, "results", `hook-${model}.json`)));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(
    out,
    `${JSON.stringify({ model, seeds, tasks: tasks.length, systemPrompt: "docs/system-prompts/yakcc-discovery.md", spentDollars: +spent.toFixed(4), summary, bySize, rows }, null, 2)}\n`,
  );
  console.log(JSON.stringify({ summary, bySize }, null, 2));
  console.log(`wrote ${relative(bench, out)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
