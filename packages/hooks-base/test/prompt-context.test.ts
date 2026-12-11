// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { transcriptShowsSearch } from "../src/hook-advice.js";
import { PROMPT_CANDIDATES, contextForPrompt } from "../src/prompt-context.js";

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
    expect(text).toContain("1. pkg/m.js#f1@1\npkg › f1(x)\nDoes thing 1.");
    expect(text).toContain("3. pkg/m.js#f3@1");
    // A ready fetch for each (#1828), so the model need not compose the call.
    expect(text).toContain(
      'fetch: yakcc_get_module({ id: "pkg/m.js#f1@1", into: "<your file>", append: "<your code that calls it>" })',
    );
    expect(text).toContain("// yakcc: NONE <the reason>");
    expect(text).not.toContain("f4");
    expect(text).toMatch(
      /fetch it with yakcc_get_module .*\(append\): the file is then complete\./,
    );
    // A write before the spec search is held (DEC-HOOK-REUSE-GATE-001), so the card says so
    // rather than inviting one (#1854 H4: a held write is a wasted turn).
    expect(text).toMatch(/do not write the code yet: first search the library by need-spec/);
    expect(text).toContain("The edit hook holds a write made before that search.");
    expect(text).not.toMatch(/with Edit/);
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
});
