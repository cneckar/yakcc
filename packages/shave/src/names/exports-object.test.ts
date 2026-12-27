// SPDX-License-Identifier: Apache-2.0
// `exports-object` (DEC-SHAVE-EXPORTS-OBJECT-001; the steward, #1667 12-26 13:40: the unread bindings,
// largest first, each rule with its refused counterexamples). An object literal of the module's own
// exports, read while they can have no accessor, set on its exports, runs no code.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { moduleImplementations } from "./root-graphs.js";

const HEAD = [
  '"use strict";',
  'Object.defineProperty(exports, "__esModule", { value: true });',
  "exports.end = exports.toSeconds = void 0;",
  "var end = function (x) { return x + 1; };",
  "exports.end = end;",
  "var toSeconds = function (x) { return end(x) * 2; };",
  "exports.toSeconds = toSeconds;",
];

const FILES: Record<string, string> = {
  // iso8601-duration's lib/index.js, as TypeScript writes its default export.
  "taken.js": [
    ...HEAD,
    // `new RegExp` set on the exports (DEC-SHAVE-NEW-REGEXP-001), before the object reads it.
    'var iso = "P(?:".concat("\\d+", "Y)?");',
    "exports.pattern = new RegExp(iso);",
    'exports.default = { end: exports.end, toSeconds: exports.toSeconds, "pattern": exports["pattern"], n: 1 };',
    "",
  ].join("\n"),
  // An accessor on the exports: a read of them may run it.
  "getter.js": [
    ...HEAD.slice(0, 2),
    'Object.defineProperty(exports, "seen", { get: function () { globalThis.seen = true; return 1; } });',
    ...HEAD.slice(2),
    "exports.default = { end: exports.end, seen: exports.seen };",
    "",
  ].join("\n"),
  // A spread, a computed key, a call and `__proto__` in the object run code or set its prototype. (A
  // getter defined in it runs nothing, which a pure object already says.)
  "spread.js": [...HEAD, "exports.default = { ...exports };", ""].join("\n"),
  "computed.js": [...HEAD, "exports.default = { [exports.end]: exports.toSeconds };", ""].join(
    "\n",
  ),
  "call.js": [...HEAD, "exports.default = { end: exports.end, t: exports.toSeconds(1) };", ""].join(
    "\n",
  ),
  "proto.js": [...HEAD, "exports.default = { __proto__: exports.end };", ""].join("\n"),
  // An invalid pattern set on the exports throws at load.
  "badregexp.js": [...HEAD, 'exports.pattern = new RegExp("(");', ""].join("\n"),
  // A host object's member: it may have an accessor.
  "other.js": [...HEAD, "exports.default = { end: exports.end, t: globalThis.process };", ""].join(
    "\n",
  ),
};

const dir = mkdtempSync(join(tmpdir(), "yakcc-exports-object-"));
for (const [f, s] of Object.entries(FILES)) writeFileSync(join(dir, f), s);
writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "pkg", main: "taken.js" }));
const sources = Object.entries(FILES).map(([file, source]) => ({
  file,
  path: join(dir, file),
  source,
}));

/** The effect recorded for the last statement of `file`, `exports.default = …`. */
function lastEffect(file: string, off = ""): string | undefined {
  const before = process.env.YAKCC_PURITY_OFF;
  process.env.YAKCC_PURITY_OFF = off;
  try {
    const m = moduleImplementations("pkg@1.0.0", sources, dir, { split: true }).find(
      (x) => x.file === file,
    );
    const r = JSON.parse(m?.record.record ?? "{}") as { statements?: { effect: string }[] };
    return r.statements?.at(-1)?.effect;
  } finally {
    if (before === undefined) Reflect.deleteProperty(process.env, "YAKCC_PURITY_OFF");
    else process.env.YAKCC_PURITY_OFF = before;
  }
}

/** The effect recorded for the statement of `file` whose source line is `line`. */
function effectAt(file: string, line: string, off = ""): string | undefined {
  const before = process.env.YAKCC_PURITY_OFF;
  process.env.YAKCC_PURITY_OFF = off;
  try {
    const m = moduleImplementations("pkg@1.0.0", sources, dir, { split: true }).find(
      (x) => x.file === file,
    );
    const r = JSON.parse(m?.record.record ?? "{}") as { statements?: { effect: string }[] };
    // Each line of the file is one statement, `"use strict"` the first.
    const at = (FILES[file] ?? "").split("\n").indexOf(line);
    return r.statements?.[at]?.effect;
  } finally {
    if (before === undefined) Reflect.deleteProperty(process.env, "YAKCC_PURITY_OFF");
    else process.env.YAKCC_PURITY_OFF = before;
  }
}

describe("exports-object: an object of the module's own exports runs nothing (DEC-SHAVE-EXPORTS-OBJECT-001)", () => {
  it("takes plain and string keys whose values read the exports or are pure", () => {
    expect(lastEffect("taken.js")).toBe("none");
  });

  it("refuses exports with an accessor, a spread, a computed key, a call, `__proto__` and another object", () => {
    for (const f of ["getter.js", "spread.js", "computed.js", "call.js", "proto.js", "other.js"])
      expect(lastEffect(f), f).toBe("some");
  });

  it("takes new RegExp of computed strings set on the exports, and refuses an invalid one", () => {
    expect(effectAt("taken.js", "exports.pattern = new RegExp(iso);")).toBe("none");
    expect(effectAt("taken.js", "exports.pattern = new RegExp(iso);", "new-regexp")).toBe("some");
    expect(lastEffect("badregexp.js")).toBe("some");
  });

  it("is off by name", () => {
    expect(lastEffect("taken.js", "exports-object")).toBe("some");
  });
});
