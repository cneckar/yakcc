// SPDX-License-Identifier: Apache-2.0
// `new-regexp` (DEC-SHAVE-NEW-REGEXP-001; the steward, #1667 12-26 13:40: the unread bindings, largest
// first, each rule with its refused counterexamples). `new RegExp(p, f)` of strings `static-data`
// computes, which the shave makes without a throw, runs no code of the program's.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { moduleImplementations } from "./root-graphs.js";

const FILES: Record<string, string> = {
  // semver-parser's modules/semver.js, as it writes them.
  "made.js": [
    "const INT = '0|[1-9]\\\\d*';",
    "const PRE = `(?:${INT}|\\\\d*[a-z-][\\\\da-z-]*)(?:\\\\.(?:${INT}|\\\\d*[a-z-][\\\\da-z-]*))*`;",
    "const SEMVER = `((?:${INT})(?:\\\\.(?:${INT})){2})(?:-(${PRE}))?`;",
    "export const REGEXP_INT = new RegExp(`^(?:${INT})$`);",
    "export const REGEXP_SEMVER = new RegExp(`^v?${SEMVER}$`, 'i');",
    "export const LITERAL = new RegExp('^a+$', 'g');",
    "",
  ].join("\n"),
  "refused.js": [
    // An object's `toString` runs code of the program's.
    "const source = { toString() { globalThis.seen = true; return 'a'; } };",
    "export const OBJECT = new RegExp(source);",
    // An invalid pattern or flags throw a SyntaxError at load.
    "export const PATTERN = new RegExp('(');",
    "export const FLAGS = new RegExp('a', 'zz');",
    // A name assigned again is not data.
    "let changed = 'c';",
    "export const CHANGED = new RegExp(changed);",
    "export function f() { changed = '('; }",
    // Three arguments are not the forms the rule reads.
    "export const THREE = new RegExp('a', 'g', 1);",
    "",
  ].join("\n"),
  // A pattern read before its binding throws, and the lift refuses the file (cneckar/yakcc#2904),
  // so it is a file of its own.
  "before.js": ["export const BEFORE = new RegExp(LATER);", "const LATER = 'b';", ""].join("\n"),
  // The file rebinds RegExp somewhere: no `new` of it is the language's.
  "rebound.js": [
    "export const SHADOWED = new RegExp('a');",
    "export function g() { RegExp = class { constructor() { globalThis.seen = true; } }; }",
    "",
  ].join("\n"),
};

const dir = mkdtempSync(join(tmpdir(), "yakcc-new-regexp-"));
for (const [f, s] of Object.entries(FILES)) writeFileSync(join(dir, f), s);
writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "pkg", type: "module" }));
const sources = Object.entries(FILES).map(([file, source]) => ({
  file,
  path: join(dir, file),
  source,
}));

/** The effect recorded for the statement of `file` that declares `name`. */
function effectOf(file: string, name: string, off = ""): string | undefined {
  const before = process.env.YAKCC_PURITY_OFF;
  process.env.YAKCC_PURITY_OFF = off;
  try {
    const m = moduleImplementations("pkg@1.0.0", sources, dir, { split: true }).find(
      (x) => x.file === file,
    );
    const r = JSON.parse(m?.record.record ?? "{}") as {
      statements: { declares: string[]; effect: string }[];
    };
    return r.statements?.find((s) => s.declares.includes(name))?.effect;
  } finally {
    if (before === undefined) Reflect.deleteProperty(process.env, "YAKCC_PURITY_OFF");
    else process.env.YAKCC_PURITY_OFF = before;
  }
}

describe("new-regexp: new RegExp of computed strings runs nothing (DEC-SHAVE-NEW-REGEXP-001)", () => {
  it("takes a template of string constants, with flags, and literal strings", () => {
    for (const n of ["REGEXP_INT", "REGEXP_SEMVER", "LITERAL"])
      expect(effectOf("made.js", n), n).toBe("none");
  });

  it("refuses an object, an invalid pattern or flags, a name assigned again and three arguments", () => {
    for (const n of ["OBJECT", "PATTERN", "FLAGS", "CHANGED", "THREE"])
      expect(effectOf("refused.js", n), n).toBe("some");
  });

  it("refuses the whole file where a name is read before its binding (the lift's dead-zone refusal, cneckar/yakcc#2904)", () => {
    const files = moduleImplementations("pkg@1.0.0", sources, dir, { split: true }).map(
      (x) => x.file,
    );
    expect(files).not.toContain("before.js");
    expect(files).toContain("refused.js");
  });

  it("refuses a RegExp the file rebinds", () => {
    expect(effectOf("rebound.js", "SHADOWED")).toBe("some");
  });

  it("YAKCC_PURITY_OFF turns it off by name", () => {
    expect(effectOf("made.js", "REGEXP_INT", "new-regexp")).toBe("some");
    expect(effectOf("made.js", "LITERAL", "new-regexp")).toBe("some");
  });
});
