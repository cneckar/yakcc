// SPDX-License-Identifier: Apache-2.0
// B5 live (#1807): multi-turn sessions on the real hook behavior. Turn 1 is a B14 task, where
// the yakcc arm can find and reuse a corpus module. Turns 2 and 3 change the same `solve`, as
// B5's iterative-refinement shape does, so a later turn has to work with what turn 1 wrote.
// Every turn has its own held-out cases; the expected values are the corpus library's own
// results (live.test.mjs recomputes them), never shown to the model.

export const followups = [
  {
    task: "best-compatible-version",
    turns: [
      {
        prompt:
          "Now give `solve` a third parameter, `includePrerelease = false`. When it is true, a prerelease version satisfies a range whenever its version numbers do, as npm's `includePrerelease` option does; when it is false, behave as before. Update solution.ts.",
        cases: [
          {
            args: [["1.2.3", "1.3.0-beta.1", "1.2.4-rc.1", "2.0.0-alpha"], "^1.2.0", true],
            returns: "1.3.0-beta.1",
          },
          {
            args: [["1.2.3", "1.3.0-beta.1", "1.2.4-rc.1", "2.0.0-alpha"], "^1.2.0", false],
            returns: "1.2.3",
          },
          { args: [["1.0.0", "1.1.0-rc.1"], ">=1.0.0 <2", true], returns: "1.1.0-rc.1" },
          { args: [["2.0.0-alpha", "2.0.0-beta"], "^1", true], returns: null },
          { args: [["abc", "1.0.0", "1.0.1-pre"], "*", true], returns: "1.0.1-pre" },
          { args: [["1.2.3", "1.2.9", "1.3.0"], "~1.2.1", true], returns: "1.2.9" },
          { args: [["0.2.1", "0.3.0"], "^0.2.0"], returns: "0.2.1" },
        ],
      },
      {
        prompt:
          "Now make `solve` return the lowest satisfying version instead of the highest, keeping the `includePrerelease` parameter. Update solution.ts.",
        cases: [
          {
            args: [["1.2.3", "1.3.0-beta.1", "1.2.4-rc.1", "2.0.0-alpha"], "^1.2.0", true],
            returns: "1.2.3",
          },
          { args: [["1.2.3", "1.2.9", "1.3.0"], "~1.2.1"], returns: "1.2.3" },
          { args: [["1.1.0-rc.1", "1.0.5"], ">=1.0.0 <2", true], returns: "1.0.5" },
          { args: [["1.1.0-rc.1", "1.2.0"], ">=1.1.0-rc.0 <2"], returns: "1.1.0-rc.1" },
          { args: [["1.0.0"], "^2"], returns: null },
          { args: [["abc", "1.0.1-pre", "1.0.0"], "*", true], returns: "1.0.0" },
        ],
      },
    ],
  },
  {
    task: "md5-hex",
    turns: [
      {
        prompt:
          'Now give `solve` a second parameter, `encoding: "hex" | "base64"` (default "hex"), and return the digest in that encoding; base64 is the standard alphabet with `=` padding. Update solution.ts.',
        cases: [
          { args: ["abc", "base64"], returns: "kAFQmDzST7DWlj99KOF/cg==" },
          { args: ["", "base64"], returns: "1B2M2Y8AsgTpgAmY7PhCfg==" },
          { args: ["héllo", "base64"], returns: "vlDoR4zyT/NZW8cwf7kbUA==" },
          { args: ["abc", "hex"], returns: "900150983cd24fb0d6963f7d28e17f72" },
          { args: ["abc"], returns: "900150983cd24fb0d6963f7d28e17f72" },
        ],
      },
      {
        prompt:
          "Now add a third parameter, `rounds = 1`: hash `rounds` times, each round hashing the previous round's digest string (in the chosen encoding) as text. Update solution.ts.",
        cases: [
          { args: ["abc", "hex", 3], returns: "beeac7b932b2d5e23b905c5e6aa5614d" },
          { args: ["", "hex", 3], returns: "acf7ef943fdeb3cbfed8dd0d8f584731" },
          { args: ["héllo", "hex", 3], returns: "f1fdcaf9bf0a79af68896662b938e78c" },
          { args: ["abc", "base64", 2], returns: "QirjYdQaP/NQhTyj8i8E8Q==" },
          { args: ["", "base64", 2], returns: "2iu9I2HkRim3Dk3gBSXrow==" },
          { args: ["abc"], returns: "900150983cd24fb0d6963f7d28e17f72" },
        ],
      },
    ],
  },
  {
    task: "canonical-emails",
    turns: [
      {
        prompt:
          "Now keep the dots in Gmail local parts: for gmail.com and googlemail.com, still lowercase, remove any `+suffix` and use the domain gmail.com, but leave the dots. Everything else stays as it is. Update solution.ts.",
        cases: [
          {
            args: [["Foo.Bar+news@Gmail.com", "foobar@googlemail.com", "Alice@Example.org"]],
            returns: ["foo.bar@gmail.com", "foobar@gmail.com", "alice@example.org"],
          },
          {
            args: [["f.o.o.bar@gmail.com", "foobar@gmail.com", "x+y@outlook.com", "X@Outlook.com"]],
            returns: ["f.o.o.bar@gmail.com", "foobar@gmail.com", "x@outlook.com"],
          },
        ],
      },
      {
        prompt:
          "Now return the distinct canonical forms sorted alphabetically instead of in first-seen order. Update solution.ts.",
        cases: [
          {
            args: [["Foo.Bar+news@Gmail.com", "foobar@googlemail.com", "Alice@Example.org"]],
            returns: ["alice@example.org", "foo.bar@gmail.com", "foobar@gmail.com"],
          },
          {
            args: [["x+y@outlook.com", "foobar@gmail.com", "f.o.o.bar@gmail.com", "X@Outlook.com"]],
            returns: ["f.o.o.bar@gmail.com", "foobar@gmail.com", "x@outlook.com"],
          },
          { args: [["Zed@b.com", "a.b@example.com"]], returns: ["a.b@example.com", "zed@b.com"] },
        ],
      },
    ],
  },
  {
    task: "sort-iso-timestamps",
    turns: [
      {
        prompt:
          "Now, instead of throwing on a string that is not a valid date, skip it. Update solution.ts.",
        cases: [
          {
            args: [["2024-02-29T10:00:00Z", "nope", "2024-02-29"]],
            returns: [1709164800000, 1709200800000],
          },
          { args: [["2024-13-01"]], returns: [] },
          { args: [["2024-W09-4", "2024-060"]], returns: [1709164800000, 1709164800000] },
          {
            args: [["2024-03-01T01:30:00.250+02:00", "2024-02-29T10:00:00Z"]],
            returns: [1709200800000, 1709249400250],
          },
        ],
      },
      {
        prompt: "Now return them sorted descending, with duplicates removed. Update solution.ts.",
        cases: [
          {
            args: [["2024-W09-4", "2024-060", "2024-02-29T10:00:00Z", "bad"]],
            returns: [1709200800000, 1709164800000],
          },
          {
            args: [["2024-03-01T01:30:00.250+02:00", "2024-02-29"]],
            returns: [1709249400250, 1709164800000],
          },
          { args: [["x"]], returns: [] },
        ],
      },
    ],
  },
];
