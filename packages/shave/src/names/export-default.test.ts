// SPDX-License-Identifier: Apache-2.0
// `export-default` (DEC-SHAVE-EXPORT-DEFAULT-001; the steward, #1667 12-26 13:40: the unread bindings,
// largest first, each rule with its refused counterexamples). `export default <expression>` binds
// `default` to its value, as `const` does: it has no effect where a declaration's initializer would
// have none and it reads only names bound before it.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { moduleImplementations } from "./root-graphs.js";

const FILES: Record<string, string> = {
  // uuid's regex.js, as its build writes it.
  "regex.js":
    "export default /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i;\n",
  "number.js": "export default 42;\n",
  "string.js": 'export default "nil";\n',
  "bound.js": 'export const MAX = "ffffffff";\nexport default MAX.length;\n',
  // A call runs code of the program's.
  "call.js": "export function f() { globalThis.seen = true; return 1; }\nexport default f();\n",
  // A read of a `let` before it is bound throws, and the lift refuses the file (cneckar/yakcc#2904).
  "before.js": 'export default later.length;\nexport let later = "x";\n',
  // A constructor of the program's runs code.
  "new.js":
    "export class K { constructor() { globalThis.seen = true; } }\nexport default new K();\n",
  // A host's object, absent from some hosts: a ReferenceError.
  "host.js": "export default process.env;\n",
};

const dir = mkdtempSync(join(tmpdir(), "yakcc-export-default-"));
for (const [f, s] of Object.entries(FILES)) writeFileSync(join(dir, f), s);
writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "pkg", type: "module" }));
const sources = Object.entries(FILES).map(([file, source]) => ({
  file,
  path: join(dir, file),
  source,
}));

/** The effect recorded for the statement of `file` that declares `default`. */
function effectOf(file: string, off = ""): string | undefined {
  const before = process.env.YAKCC_PURITY_OFF;
  process.env.YAKCC_PURITY_OFF = off;
  try {
    const m = moduleImplementations("pkg@1.0.0", sources, dir, { split: true }).find(
      (x) => x.file === file,
    );
    const r = JSON.parse(m?.record.record ?? "{}") as {
      statements: { declares: string[]; effect: string }[];
    };
    return r.statements?.find((s) => s.declares.includes("default"))?.effect;
  } finally {
    if (before === undefined) Reflect.deleteProperty(process.env, "YAKCC_PURITY_OFF");
    else process.env.YAKCC_PURITY_OFF = before;
  }
}

describe("export-default: export default of an expression that runs nothing has no effect (DEC-SHAVE-EXPORT-DEFAULT-001)", () => {
  it("takes a regular expression, a number, a string and a read of a name bound before", () => {
    for (const f of ["regex.js", "number.js", "string.js", "bound.js"])
      expect(effectOf(f), f).toBe("none");
  });

  it("refuses a call, a constructor of the program's and a host's object", () => {
    for (const f of ["call.js", "new.js", "host.js"]) expect(effectOf(f), f).toBe("some");
  });

  it("refuses the whole file where a name is read before its binding (the lift's dead-zone refusal, cneckar/yakcc#2904)", () => {
    const files = moduleImplementations("pkg@1.0.0", sources, dir, { split: true }).map(
      (x) => x.file,
    );
    expect(files).not.toContain("before.js");
    expect(files).toContain("call.js");
  });

  it("YAKCC_PURITY_OFF turns it off by name", () => {
    expect(effectOf("regex.js", "export-default")).toBe("some");
    expect(effectOf("number.js", "export-default")).toBe("some");
  });
});
