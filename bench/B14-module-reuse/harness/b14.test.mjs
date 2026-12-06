// SPDX-License-Identifier: Apache-2.0
// B14 self-test: every task's held-out test passes its reference glue (with the module bound)
// and rejects a stub; scratch references pass without the module; scoring isolation; prompts
// never carry the held-out test; the arms' control flow with a scripted client.
process.env.TZ = "UTC";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { tasks } from "../tasks.mjs";
import {
  clientView,
  confirmPrompt,
  gluePrompt,
  needPrompt,
  parsePick,
  routePrompt,
  runReuse,
  runScratch,
  scoreSolution,
  scratchPrompt,
  summarize,
} from "./lib.mjs";

const byId = Object.fromEntries(tasks.map((t) => [t.id, t]));

describe("held-out tests", () => {
  for (const t of tasks) {
    it(`${t.id}: the reference glue passes with the module bound`, () => {
      assert.deepEqual(scoreSolution(t, t.referenceGlue, t.lib), { pass: true, error: null });
    });
    it(`${t.id}: a stub fails`, () => {
      assert.equal(scoreSolution(t, "export function solve() { return null; }").pass, false);
    });
    if (t.referenceScratch)
      it(`${t.id}: the scratch reference passes without the module`, () => {
        assert.equal(scoreSolution(t, t.referenceScratch).pass, true);
      });
  }
  it("glue that relies on lib fails when the module is not bound (the scratch arm cannot cheat)", () => {
    const t = byId["best-compatible-version"];
    assert.match(scoreSolution(t, t.referenceGlue).error, /lib is not defined/);
  });
  it("the scoring context has no host globals, and a hang is bounded", () => {
    const t = byId["build-order"];
    assert.equal(
      scoreSolution(
        t,
        "export function solve() { if (typeof process !== 'undefined') return ['leak']; throw new Error('no'); }",
      ).pass,
      false,
    );
    assert.match(scoreSolution(t, "export function solve() { for (;;) {} }").error, /timed out/);
  });
});

describe("prompts", () => {
  it("never carry the held-out cases or check, and the client view has none", () => {
    for (const t of tasks) {
      const prompts = [
        scratchPrompt(t),
        needPrompt(t),
        confirmPrompt(t, "need", [{ text: "a › b" }]),
        gluePrompt(t, "f", "function f() {}"),
        routePrompt(t),
      ];
      for (const p of prompts) {
        if (t.check) assert.equal(p.includes(t.check), false);
        for (const c of t.cases ?? [])
          assert.equal(
            p.includes(JSON.stringify(c.returns)) && JSON.stringify(c.returns).length > 12,
            false,
            t.id,
          );
      }
      assert.deepEqual(Object.keys(clientView(t)).sort(), [
        "id",
        "lib",
        "referenceGlue",
        "referenceScratch",
        "spec",
      ]);
    }
  });
  it("reads a pick from prose with braces before the answer", () => {
    assert.equal(parsePick('It returns {} here. {"pick": 2}'), 2);
    assert.equal(parsePick("no answer"), null);
  });
});

describe("arms (scripted client)", () => {
  const t = byId["best-compatible-version"];
  const entry = {
    id: "e1",
    sourceFile: t.lib.file,
    name: t.lib.name,
    text: "semver › maxSatisfying(versions, range)",
  };
  const other = { id: "e0", sourceFile: "x/y.js", name: "y", text: "x › y()" };
  const scripted = (replies) => {
    const prompts = [];
    return {
      prompts,
      async complete(p) {
        prompts.push(p);
        return { text: replies[prompts.length - 1], inputTokens: 100, outputTokens: 10 };
      },
    };
  };
  const search = async () => [other, entry];

  it("reuse: names a need, picks the target, writes glue that the scorer binds to the module", async () => {
    const c = scripted([
      "highest version matching a range",
      '{"pick": 2}',
      `\`\`\`ts\n${t.referenceGlue}\n\`\`\``,
    ]);
    const r = await runReuse({
      task: t,
      client: c,
      search,
      rootSourceOf: () => "function maxSatisfying() {}",
    });
    assert.equal(r.pass, true);
    assert.equal(r.turns, 3);
    assert.equal(r.inputTokens, 300);
    assert.equal(r.targetShown, true);
    assert.equal(r.pickedTarget, true);
    assert.match(c.prompts[2], /lib\.maxSatisfying/);
  });
  it("reuse: a pick of 0 falls back to writing it, without lib", async () => {
    const c = scripted(["need", '{"pick": 0}', `\`\`\`ts\n${t.referenceGlue}\n\`\`\``]);
    const r = await runReuse({ task: t, client: c, search, rootSourceOf: () => "" });
    assert.equal(r.picked, null);
    assert.equal(r.pass, false); // glue without the module bound fails
    assert.match(c.prompts[2], /^Task: /);
  });
  it("reuse: NONE skips the search and writes it", async () => {
    const c = scripted(["NONE", "```ts\nexport function solve() { return null; }\n```"]);
    const r = await runReuse({
      task: t,
      client: c,
      search: async () => assert.fail("searched"),
      rootSourceOf: () => "",
    });
    assert.equal(r.turns, 2);
  });
  it("routed: a reply with code is the solution, in one call, with no search", async () => {
    const s = byId["build-order"];
    const c = scripted([`\`\`\`ts\n${s.referenceScratch}\n\`\`\``]);
    const r = await runReuse({
      task: s,
      client: c,
      search: async () => assert.fail("searched"),
      rootSourceOf: () => "",
      route: true,
    });
    assert.equal(r.arm, "routed");
    assert.equal(r.routedTo, "write");
    assert.equal(r.turns, 1);
    assert.equal(r.pass, true);
    assert.match(c.prompts[0], /about 15 lines/);
    assert.match(routePrompt(s, 20), /about 20 lines/);
  });
  it("routed: a reply without code is the need, and the reuse path continues", async () => {
    const c = scripted([
      "highest version matching a range",
      '{"pick": 2}',
      `\`\`\`ts\n${t.referenceGlue}\n\`\`\``,
    ]);
    const r = await runReuse({
      task: t,
      client: c,
      search,
      rootSourceOf: () => "function maxSatisfying() {}",
      route: true,
    });
    assert.equal(r.routedTo, "search");
    assert.equal(r.turns, 3);
    assert.equal(r.pass, true);
    assert.equal(r.pickedTarget, true);
  });
  it("scratch: one call, scored without lib", async () => {
    const s = byId["build-order"];
    const r = await runScratch({
      task: s,
      client: scripted([`\`\`\`ts\n${s.referenceScratch}\n\`\`\``]),
    });
    assert.equal(r.pass, true);
    assert.equal(r.turns, 1);
  });
  it("summaries price tokens per arm and count reuse", () => {
    const s = summarize(
      [
        { arm: "scratch", pass: true, inputTokens: 1e6, outputTokens: 0, turns: 1 },
        {
          arm: "reuse",
          pass: true,
          inputTokens: 0,
          outputTokens: 1e6,
          turns: 3,
          picked: "x",
          targetShown: true,
          pickedTarget: true,
        },
      ],
      [1, 5],
    );
    assert.equal(s.scratch.meanDollars, 1);
    assert.equal(s.reuse.meanDollars, 5);
    assert.equal(s.reuse.reuseRate, 1);
    const r = summarize(
      [
        { arm: "routed", pass: true, inputTokens: 1, outputTokens: 1, turns: 1, routedTo: "write" },
        {
          arm: "routed",
          pass: true,
          inputTokens: 1,
          outputTokens: 1,
          turns: 3,
          routedTo: "search",
          picked: "x",
        },
      ],
      [1, 5],
    );
    assert.equal(r.routed.routedToWrite, 0.5);
    assert.equal(r.routed.reuseRate, 0.5);
  });
});

describe("hook arm (#1569: B14 through the hook path)", async () => {
  const { runHook, hookPrompt, moduleName, cachedDollars, withConversationCache } = await import(
    "./hook.mjs"
  );
  const task = tasks.find((t) => t.id === "best-compatible-version");
  const usage = { input_tokens: 10, cache_read_input_tokens: 100, output_tokens: 5 };
  const scripted = (replies) => {
    const seen = [];
    return {
      seen,
      async send(messages) {
        seen.push(structuredClone(messages));
        return { content: replies.shift(), stopReason: "end_turn", usage };
      },
    };
  };
  const entry = { id: `${task.lib.file}#${task.lib.name}@1`, ...task.lib, sourceFile: task.lib.file };

  it("the prompt carries no held-out case", () => {
    const p = hookPrompt(task);
    for (const c of task.cases) assert.ok(!p.includes(JSON.stringify(c.returns)) || c.returns === null);
    assert.match(p, /lib\.<its name>/);
    assert.equal(moduleName(entry.id), "maxSatisfying");
  });

  it("search, fetch, glue: binds the fetched module and scores the glue", async () => {
    const client = scripted([
      [{ type: "tool_use", id: "a", name: "yakcc_find_modules", input: { need: "semver range" } }],
      [{ type: "tool_use", id: "b", name: "yakcc_get_module", input: { id: entry.id } }],
      [{ type: "text", text: `PICK 1\n\`\`\`ts\n${task.referenceGlue}\n\`\`\`` }],
    ]);
    const r = await runHook({
      task,
      client,
      tools: { yakcc_find_modules: async () => "{}", yakcc_get_module: async () => "{}" },
      advise: async () => undefined,
      entryOf: (id) => (id === entry.id ? entry : null),
    });
    assert.equal(r.pass, true);
    assert.equal(r.turns, 3);
    assert.equal(r.wroteAtOnce, false);
    assert.equal(r.pickedTarget, true);
    assert.equal(r.inputTokens, 330);
    assert.equal(client.seen[1].at(-1).content[0].type, "tool_result");
    assert.ok(Math.abs(cachedDollars(r, [1, 10]) - (30 + 300 * 0.1 + 150) / 1e6) < 1e-12);
  });

  it("writes at once; the hook's advice is given back once and the revision is scored", async () => {
    const client = scripted([
      [{ type: "text", text: "```ts\nexport function solve() { return null; }\n```" }],
      [{ type: "text", text: "```ts\nexport function solve() { return 1; }\n```" }],
    ]);
    let asked = 0;
    const r = await runHook({
      task,
      client,
      tools: {},
      advise: async (_code, searched, advised) => {
        asked++;
        assert.equal(searched, false);
        return advised ? undefined : { kind: "search-first", message: "yakcc: search first" };
      },
      entryOf: () => null,
    });
    assert.equal(asked, 1);
    assert.equal(r.turns, 2);
    assert.equal(r.wroteAtOnce, true);
    assert.equal(r.advice, "search-first");
    assert.equal(client.seen[1].at(-1).content, "yakcc: search first");
    assert.match(r.code, /return 1/);
    assert.equal(r.pass, false);
  });

  it("shown (#1705): the prompt hook's candidates go with the request; fetch and glue", async () => {
    const client = scripted([
      [{ type: "tool_use", id: "b", name: "yakcc_get_module", input: { id: entry.id } }],
      [{ type: "text", text: `\`\`\`ts\n${task.referenceGlue}\n\`\`\`` }],
    ]);
    const r = await runHook({
      task,
      client,
      tools: { yakcc_get_module: async () => "{}" },
      advise: async () => undefined,
      entryOf: (id) => (id === entry.id ? entry : null),
      shown: async (spec) => {
        assert.equal(spec, task.spec);
        return "yakcc searched: 1. maxSatisfying";
      },
    });
    assert.equal(r.shown, true);
    assert.match(client.seen[0][0].content, /\n\n<context>\nyakcc searched: 1\. maxSatisfying\n<\/context>$/);
    assert.equal(r.searches, 0);
    assert.equal(r.pickedTarget, true);
    assert.equal(r.pass, true);
  });

  it("--cache-conversation marks only the last block of the last message", () => {
    const m = [
      { role: "user", content: "task" },
      { role: "assistant", content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] },
    ];
    const c = withConversationCache(m);
    assert.deepEqual(c[0], m[0]);
    assert.equal(c[1].content[0].cache_control, undefined);
    assert.deepEqual(c[1].content[1].cache_control, { type: "ephemeral" });
    assert.equal(m[1].content[1].cache_control, undefined);
    assert.deepEqual(withConversationCache([{ role: "user", content: "t" }])[0].content, [
      { type: "text", text: "t", cache_control: { type: "ephemeral" } },
    ]);
  });
});
