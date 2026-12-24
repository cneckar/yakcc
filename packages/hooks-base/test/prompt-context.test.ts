// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { transcriptShowsSearch } from "../src/hook-advice.js";
import {
  PROMPT_CANDIDATES,
  PROMPT_CONTEXT_MAX_CHARS,
  contextForPrompt,
  cutCard,
  pickCard,
} from "../src/prompt-context.js";

const cand = (n: number) => ({
  id: `pkg/m.js#f${n}@1`,
  module: `pkg › f${n}(x)\nDoes thing ${n}.`,
});

describe("contextForPrompt (#1705)", () => {
  it("shows the top candidates for a request, numbered, with how to use one", async () => {
    const asked: [string, number][] = [];
    const text = await contextForPrompt({
      prompt: "  Write a function that returns the md5 hex digest of a string  ",
      search: async (need, k) => {
        asked.push([need, k]);
        return [1, 2, 3, 4].map(cand);
      },
    });
    expect(asked).toEqual([
      ["Write a function that returns the md5 hex digest of a string", PROMPT_CANDIDATES],
    ]);
    expect(text).toMatch(/^yakcc searched its module library for this request/);
    expect(text).toContain("1. pkg › f1(x)\nDoes thing 1.");
    expect(text).toContain("3. pkg › f3(x)");
    // A ready fetch for each (#1828), so the model need not compose the call.
    expect(text).toContain(
      'fetch: yakcc_get_module({ id: "pkg/m.js#f1@1", into: "<your file>", append: "<your code>" })',
    );
    // Revision 11 (#2346, steward 12-24 10:40): a none writes no comment into the code.
    expect(text).toContain("If it decides none, write the code.");
    expect(text).not.toContain("yakcc: NONE");
    expect(text).not.toContain("yakcc: skip");
    expect(text).not.toContain("f4");
    expect(text).toMatch(/its fetch line writes the whole module into your file/);
    // A write before the lookup is held (DEC-HOOK-REUSE-GATE-001), so the card says so rather
    // than inviting one (#1854 H4: a held write is a wasted turn).
    expect(text).toMatch(/first call yakcc_lookup\(\{ need, examples \}\) once;/);
    expect(text).toContain("the edit hook holds a write made before it.");
    expect(text).not.toMatch(/with Edit/);
    // #2347, 12-22: the cards were found by words, and a near one is not a pick. Without these
    // two clauses B18 sessions fetched semver's satisfies for a maxSatisfying task unsearched.
    expect(text).toContain("These were found from your request's words.");
    expect(text).toContain("Use one that does exactly what is asked");
    expect(text).toContain("If none does, or you cannot tell, do not write the code yet");
  });

  it("names the search the server serves: yakcc_find_modules on the legacy surface (#2347)", async () => {
    const before = process.env.YAKCC_MCP_TOOLS;
    process.env.YAKCC_MCP_TOOLS = "legacy";
    try {
      const text = await contextForPrompt({
        prompt: "Write a function that returns the md5 hex digest of a string",
        search: async () => [cand(1)],
      });
      expect(text).toContain("yakcc_find_modules({ spec: { need, examples } })");
      expect(text).not.toContain("yakcc_lookup");
    } finally {
      if (before === undefined) Reflect.deleteProperty(process.env, "YAKCC_MCP_TOOLS");
      else process.env.YAKCC_MCP_TOOLS = before;
    }
  });

  it("adds nothing without a registry, for a short reply, with no candidates, or when search fails", async () => {
    const search = async () => [cand(1)];
    expect(
      await contextForPrompt({ prompt: "Write the md5 hex digest of a string" }),
    ).toBeUndefined();
    expect(await contextForPrompt({ prompt: "yes, run the tests", search })).toBeUndefined();
    expect(
      await contextForPrompt({
        prompt: "Write the md5 hex digest of a string",
        search: async () => [],
      }),
    ).toBeUndefined();
    expect(
      await contextForPrompt({
        prompt: "Write the md5 hex digest of a string",
        search: async () => {
          throw new Error("no index");
        },
      }),
    ).toBeUndefined();
  });

  it("stays within its cap however long the cards are (#2347: at most 400 tokens)", async () => {
    const long = (n: number) => ({
      id: `pkg/m.js#f${n}@1`,
      module: `pkg › f${n}(x)\n${"A long line of a module card's description. ".repeat(60)}`,
    });
    const text = await contextForPrompt({
      prompt: "Write a function that returns the md5 hex digest of a string",
      search: async () => [1, 2, 3].map(long),
    });
    expect(text).toBeDefined();
    expect((text as string).length).toBeLessThanOrEqual(PROMPT_CONTEXT_MAX_CHARS);
    expect(text).toContain("1. pkg › f1(x)\n");
    expect(text).toContain('fetch: yakcc_get_module({ id: "pkg/m.js#f1@1"');
    expect(text).toContain("…");
    expect(text).toMatch(/yakcc_lookup/);
  });

  it("keeps a card's name and cases under the cap, and drops its structure lines first", async () => {
    const taxId = {
      id: "validator@13.15.35/lib/isTaxID.js#isTaxID",
      module: [
        "validator@13.15.35 › isTaxID(str) [entry]",
        `Validator function Return true if the passed string is a valid tax identification number for the specified locale. ${"More words. ".repeat(20)}`,
        "calls assertString; closure 1 definitions, 153 nodes; used by 0",
        "no host APIs; throws",
        "no loops of its own",
        "cases: bg-BG cs-CZ de-AT de-DE dk-DK el-CY el-GR en-CA en-GB en-IE en-US es-AR es-ES",
        'about: locale input strcopy concat error str assert check; literals "en-US"',
        "licence: MIT",
      ].join("\n"),
    };
    const other = (n: number) => ({
      id: `pkg/m.js#f${n}@1`,
      module: `pkg › f${n}(x)\n${"Words. ".repeat(80)}`,
    });
    const text = (await contextForPrompt({
      prompt: "Write a function that checks a German tax identification number",
      search: async () => [taxId, other(2), other(3)],
    })) as string;
    expect(text.length).toBeLessThanOrEqual(PROMPT_CONTEXT_MAX_CHARS);
    expect(text).toContain("1. validator@13.15.35 › isTaxID(str) [entry]\nValidator function");
    expect(text).toContain("cases: bg-BG cs-CZ de-AT de-DE");
    expect(text).not.toContain("closure 1 definitions");
    expect(text).not.toContain("licence: MIT");
    expect(pickCard(taxId.module, 1000)).toContain("cases: bg-BG");
  });

  it("cuts a card at a line end where it can, and marks the cut", () => {
    expect(cutCard("short", 100)).toBe("short");
    expect(cutCard("line one is here\nline two is longer than that", 30)).toBe("line one is here…");
  });
});
