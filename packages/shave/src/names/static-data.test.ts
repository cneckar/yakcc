// SPDX-License-Identifier: Apache-2.0
// Load-time data that runs nothing (DEC-SHAVE-STATIC-DATA-001; the steward, #1667 12-27 07:45:
// email-validator's toAsciiDomain fetched 17 KB of tables it never reads). Each shape the email
// module uses is discharged, and each has a counterexample that stays an effect.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { moduleImplementations } from "./root-graphs.js";

const FILES: Record<string, string> = {
  // The shapes of email-validator's dist/canonical-CV9twNO3.cjs.
  "tables.cjs": [
    '"use strict";',
    "var PROVIDERS = {",
    '  $comment: "the table",',
    "  providers: [",
    '    { name: "gmail", domains: ["gmail.com", "googlemail.com"], typoNames: ["gmail"] },',
    '    { name: "proton", domains: ["proton.me"], typoNames: [] },',
    "  ],",
    "}.providers;",
    "var BY_DOMAIN = new Map(PROVIDERS.flatMap((provider) => provider.domains.map((domain) => [domain, provider])));",
    "var BY_TYPO = new Map(PROVIDERS.flatMap((p) => p.typoNames.map((n) => [n, p])));",
    "var DOMAINS = [...BY_DOMAIN.keys()];",
    'var TLDS = new Set(`\ncom\nme\n`.split("\\n").filter((line) => line.length > 0));',
    'var ROLES = ["admin", "info"];',
    "var ROLE_SET = new Set(ROLES);",
    "var LIMITS = { min: 3, max: 20 };",
    "var SPAN = LIMITS.max - LIMITS.min;",
    "var BIG = DOMAINS.length > 2 ? DOMAINS.slice(0, 2) : DOMAINS;",
    "function toAscii(d) { return d.trim().toLowerCase(); }",
    "function providerOf(d) { return BY_DOMAIN.get(d); }",
    "function isRole(n) { return ROLE_SET.has(n); }",
    'Object.defineProperty(exports, "toAscii", { enumerable: true, get: function () { return toAscii; } });',
    'Object.defineProperty(exports, "PROVIDERS", { enumerable: true, get: function () { return PROVIDERS; } });',
    "",
  ].join("\n"),
  // Refused: each stays an effect.
  "refused.cjs": [
    '"use strict";',
    // A Map's entries must be objects: of strings it throws at load.
    'var STRINGS = ["a", "b"];',
    "var THROWS = new Map(STRINGS);",
    // A callback that calls the program's own function.
    "function log(x) { console.log(x); return x; }",
    "var CALLS = STRINGS.map((s) => log(s));",
    // A member the literal does not define is read off Object.prototype.
    "var PROTO = { a: 1 }.toString;",
    // A getter in the literal runs when the member is read.
    "var GOT = { get k() { return 1; } }.k;",
    // A member of undefined throws.
    "var OBJS = [{ a: [1] }, { b: 2 }];",
    "var MISSING = OBJS.flatMap((o) => o.a.map((x) => x));",
    // A table written in place by a function: not frozen, so what is made from it is not static.
    'var EDITED = ["x"];',
    "function edit() { EDITED.push(1); }",
    "var FROM_EDITED = new Set(EDITED);",
    // A table a member is written to at load.
    'var SET_AT_LOAD = { a: "x" };',
    "SET_AT_LOAD.a = 1;",
    "var FROM_SET_AT_LOAD = new Map([[SET_AT_LOAD.a, 1]]);",
    // After a statement that runs code, nothing before it is static: it may have changed it.
    'var BEFORE = ["p"];',
    "log(BEFORE);",
    "var AFTER = new Set(BEFORE);",
    // A RegExp's own methods would run: a split by one is refused.
    'var BY_RE = "a,b".split(/,/);',
    // `Map` rebound in the file is not the built-in.
    "",
  ].join("\n"),
  "rebound.cjs": [
    '"use strict";',
    "var Map = function () { console.log(1); };",
    'var M = new Map([["a", 1]]);',
    "",
  ].join("\n"),
};

describe("load-time data that runs nothing (DEC-SHAVE-STATIC-DATA-001)", () => {
  const dir = mkdtempSync(join(tmpdir(), "yakcc-static-data-"));
  for (const [f, s] of Object.entries(FILES)) writeFileSync(join(dir, f), s);
  const sources = Object.entries(FILES).map(([file, source]) => ({
    file,
    path: join(dir, file),
    source,
  }));
  const effects = (off: string) => {
    const before = process.env.YAKCC_PURITY_OFF;
    process.env.YAKCC_PURITY_OFF = off;
    try {
      const out = new Map<string, Map<string, string>>();
      for (const m of moduleImplementations("pkg@1.0.0", sources, dir, { split: true })) {
        const r = JSON.parse(m.record.record) as {
          statements: { declares: string[]; effect: string; inert?: boolean }[];
        };
        const by = new Map<string, string>();
        for (const s of r.statements)
          for (const n of s.declares) by.set(n, s.inert === true ? `${s.effect} inert` : s.effect);
        out.set(m.file, by);
      }
      return out;
    } finally {
      if (before === undefined) Reflect.deleteProperty(process.env, "YAKCC_PURITY_OFF");
      else process.env.YAKCC_PURITY_OFF = before;
    }
  };
  const on = effects("");

  it("email-validator's tables run nothing at load", () => {
    const t = on.get("tables.cjs");
    for (const n of [
      "PROVIDERS",
      "BY_DOMAIN",
      "BY_TYPO",
      "DOMAINS",
      "TLDS",
      "ROLES",
      "ROLE_SET",
      "LIMITS",
      "SPAN",
      "BIG",
    ])
      expect(t?.get(n), n).toBe("none inert");
  });

  it("only a statement whose every name has its value at shave is inert: may run as the file loads", () => {
    const r = on.get("refused.cjs");
    // Made of literals, but a function or a statement writes it: none, not inert.
    expect(r?.get("EDITED")).toBe("none");
    expect(r?.get("SET_AT_LOAD")).toBe("none");
    expect(r?.get("STRINGS")).toBe("none inert");
    expect(r?.get("log")).toBe("none");
  });

  it("refuses a Map of strings, a callback that calls the program, a prototype member, a getter, a member of undefined", () => {
    const r = on.get("refused.cjs");
    for (const n of ["THROWS", "CALLS", "PROTO", "GOT", "MISSING"])
      expect(r?.get(n), n).toBe("some");
  });

  it("refuses data a function or a statement writes, data before a statement that runs code, a split by a RegExp, and a rebound Map", () => {
    const r = on.get("refused.cjs");
    for (const n of ["FROM_EDITED", "FROM_SET_AT_LOAD", "AFTER", "BY_RE"])
      expect(r?.get(n), n).toBe("some");
    expect(on.get("rebound.cjs")?.get("M")).toBe("some");
  });

  it("turned off by name, the tables are effects again", () => {
    const t = effects("static-data").get("tables.cjs");
    for (const n of ["PROVIDERS", "BY_DOMAIN", "DOMAINS", "TLDS", "ROLE_SET", "SPAN"])
      expect(t?.get(n), n).toBe("some");
  });
});
