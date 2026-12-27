// SPDX-License-Identifier: Apache-2.0
// `typescript-helpers` (DEC-SHAVE-TYPESCRIPT-HELPERS-001, the steward, #1667 12-26 13:40: the unread
// bindings, each rule with its refused counterexamples). TypeScript's module helpers, known by their
// graph as the emitter's exports rewrite knows them, run nothing at load while the exports they read
// `this.<helper>` off can have no accessor; `__importStar(require(s))` and `__importDefault(..)` of a
// module whose exports have no accessor read its exports and make objects, once every helper they
// call is bound. Each condition has a refused counterexample.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TYPESCRIPT_HELPERS } from "@yakcc/duc";
import { describe, expect, it } from "vitest";
import { moduleImplementations } from "./root-graphs.js";

const text = (name: string, length?: number): string => {
  const h = TYPESCRIPT_HELPERS.find(
    (x) => x.name === name && (length === undefined || x.text.length === length),
  );
  if (h === undefined) throw new Error(`no helper ${name}`);
  return h.text;
};
const HEADER = 'Object.defineProperty(exports, "__esModule", { value: true });';
const HELPERS = [
  text("__createBinding", 476),
  text("__setModuleDefault"),
  text("__importStar", 331),
];

const FILES: Record<string, string> = {
  // ip-address's constants module, as TypeScript compiles it.
  "constants.js": [
    '"use strict";',
    HEADER,
    "exports.BITS = exports.GROUPS = void 0;",
    "exports.BITS = 128;",
    "exports.GROUPS = 8;",
    "",
  ].join("\n"),
  // A module whose exports have a getter.
  "getter.js": [
    '"use strict";',
    "Object.defineProperty(exports, 'x', { get() { globalThis.seen = true; return 1; } });",
    "",
  ].join("\n"),
  // ip-address's regular-expressions.js prologue.
  "main.js": [
    '"use strict";',
    ...HELPERS,
    text("__importDefault"),
    HEADER,
    'const v6 = __importStar(require("./constants"));',
    'const d = __importDefault(require("./constants"));',
    'const g = __importStar(require("./getter"));',
    "function f(x) { return x * v6.BITS + d.default; }",
    "exports.f = f;",
    "",
  ].join("\n"),
  // A lookalike: the same shape, another body.
  "lookalike.js": [
    '"use strict";',
    "var __importStar = (this && this.__importStar) || function (mod) { globalThis.seen = mod; return mod; };",
    'const v6 = __importStar(require("./constants"));',
    "exports.v6 = v6;",
    "",
  ].join("\n"),
  // The helper assigned again, anywhere.
  "assigned.js": [
    '"use strict";',
    ...HELPERS,
    'const v6 = __importStar(require("./constants"));',
    "function later() { __importStar = function (m) { globalThis.seen = m; return m; }; }",
    "exports.later = later;",
    "",
  ].join("\n"),
  // The call before the helper's statement: `__importStar` is still undefined there.
  "early.js": [
    '"use strict";',
    'const v6 = __importStar(require("./constants"));',
    ...HELPERS,
    "exports.v6 = v6;",
    "",
  ].join("\n"),
  // `__importStar` whose `__createBinding` is not TypeScript's.
  "partial.js": [
    '"use strict";',
    "var __createBinding = function (o, m, k) { globalThis.seen = k; o[k] = m[k]; };",
    text("__setModuleDefault"),
    text("__importStar", 331),
    'const v6 = __importStar(require("./constants"));',
    "exports.v6 = v6;",
    "",
  ].join("\n"),
  // An accessor on the exports before the helper reads `this.__importDefault` off them.
  "dirty.js": [
    '"use strict";',
    "Object.defineProperty(exports, '__importDefault', { get() { globalThis.seen = true; } });",
    text("__importDefault"),
    "exports.d = __importDefault;",
    "",
  ].join("\n"),
};

const dir = mkdtempSync(join(tmpdir(), "yakcc-typescript-helpers-"));
for (const [f, s] of Object.entries(FILES)) writeFileSync(join(dir, f), s);
writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "pkg" }));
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

describe("typescript-helpers: TypeScript's module helpers run nothing at load (DEC-SHAVE-TYPESCRIPT-HELPERS-001)", () => {
  it("takes each helper's statement, and a call of one on a module whose exports have no accessor", () => {
    for (const n of ["__createBinding", "__setModuleDefault", "__importStar", "__importDefault"])
      expect(effectOf("main.js", n), n).toBe("none");
    expect(effectOf("main.js", "v6")).toBe("none");
    expect(effectOf("main.js", "d")).toBe("none");
  });

  it("refuses a module whose exports have a getter", () => {
    expect(effectOf("main.js", "g")).toBe("some");
  });

  it("refuses a lookalike, a helper assigned again, a call before the helper is bound", () => {
    expect(effectOf("lookalike.js", "__importStar")).toBe("some");
    expect(effectOf("lookalike.js", "v6")).toBe("some");
    expect(effectOf("assigned.js", "__importStar")).toBe("some");
    expect(effectOf("assigned.js", "v6")).toBe("some");
    expect(effectOf("early.js", "v6")).toBe("some");
  });

  it("refuses __importStar whose __createBinding is not TypeScript's, and exports with an accessor", () => {
    expect(effectOf("partial.js", "__importStar")).toBe("none");
    expect(effectOf("partial.js", "v6")).toBe("some");
    expect(effectOf("dirty.js", "__importDefault")).toBe("some");
  });

  it("YAKCC_PURITY_OFF turns it off by name", () => {
    expect(effectOf("main.js", "__importStar", "typescript-helpers")).toBe("some");
    expect(effectOf("main.js", "v6", "typescript-helpers")).toBe("some");
  });
});
