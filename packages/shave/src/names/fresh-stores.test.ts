// SPDX-License-Identifier: Apache-2.0
// `fresh-stores` (DEC-SHAVE-FRESH-STORES-001; the steward, #1667 12-29 03:45): a counted loop at the
// top level that only stores into fresh literal objects is split into one loop per object, each
// writing its one object and running nothing, so a slice keeps each loop with its object. Refused,
// each by its own file: an object aliased, handed to a call, spread, deleted from, stored outside
// such a loop, or made by a call; a key or value that calls the program or reads a module name; a
// store inside a key; an accessor; a `var` counter, a counter assigned in the body; an array key
// other than the counter; an object stored twice; a read of a later object or of its own.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { moduleImplementations } from "./root-graphs.js";

const HEAD = ['"use strict";', 'Object.defineProperty(exports, "__esModule", { value: true });'];
/** react-native-uuid's `dist/cjs/utils.js`, its first lines, as it writes them. */
const UUID = [
  ...HEAD,
  "exports.hexToByte = exports.byteToHex = void 0;",
  "const _byteToHex = [];",
  "const _hexToByte = {};",
  "for (let i = 0; i < 256; i++) {",
  "    _byteToHex[i] = (i + 0x100).toString(16).slice(1);",
  "    _hexToByte[_byteToHex[i]] = i;",
  "}",
  "exports.byteToHex = _byteToHex;",
  "exports.hexToByte = _hexToByte;",
  "function hex(b) { return _byteToHex[b]; }",
  "exports.hex = hex;",
];
/** A loop of the uuid file's form, with the lines before it and one line changed. */
const variant = (before: string[], body: string[], after: string[] = []): string =>
  [
    ...HEAD,
    "const a = [];",
    "const o = {};",
    ...before,
    "for (let i = 0; i < 4; i++) {",
    ...body,
    "}",
    ...after,
    "",
  ].join("\n");
const BODY = ["    a[i] = i.toString(16);", "    o[a[i]] = i;"];

const FILES: Record<string, string> = {
  "uuid.js": [...UUID, ""].join("\n"),
  // The form every refused file below is one line away from: taken.
  "base.js": variant([], BODY),
  "one.js": variant([], ["    a[i] = (i * 2 + 1).toString(36).toUpperCase();"]),
  "alias.js": variant([], BODY, ["const p = o;"]),
  "argument.js": variant([], BODY, ["Object.freeze(o);"]),
  "spread.js": variant([], BODY, ["const c = { ...o };"]),
  "shorthand.js": variant([], BODY, ["const s = { o };"]),
  "method.js": variant([], BODY, ["function m() { return o.hasOwnProperty('a'); }"]),
  "deleted.js": variant([], BODY, ["function d() { delete o.a; }"]),
  "stored.js": variant([], BODY, ["function w() { o.x = 1; }"]),
  "made.js": [
    ...HEAD,
    "const a = Array.from([]);",
    "for (let i = 0; i < 4; i++) {",
    "    a[i] = i;",
    "}",
    "",
  ].join("\n"),
  "calls.js": variant(["function f(x) { globalThis.seen = x; return x; }"], ["    a[i] = f(i);"]),
  "global.js": variant([], ["    a[i] = String(i);"]),
  "inkey.js": variant([], ["    a[i] = i;", "    o[a[i] = 1] = i;"]),
  "accessor.js": [
    ...HEAD,
    "const o = { set x(v) { globalThis.seen = v; } };",
    "for (let i = 0; i < 4; i++) {",
    '    o["x"] = i;',
    "}",
    "",
  ].join("\n"),
  "var.js": [
    ...HEAD,
    "const a = [];",
    "for (var i = 0; i < 4; i++) {",
    "    a[i] = i;",
    "}",
    "",
  ].join("\n"),
  "counter.js": variant([], ["    a[i] = i;", "    o[i] = i++;"]),
  "arraykey.js": variant([], ["    a[i + 1] = i;"]),
  "twice.js": variant([], ["    a[i] = i;", "    a[i] = i + 1;"]),
  "later.js": variant([], ["    o[a[i]] = i;", "    a[i] = i.toString();"]),
  "own.js": variant([], ["    a[i] = i;", "    o[i] = o[i];"]),
};

const dir = mkdtempSync(join(tmpdir(), "yakcc-fresh-stores-"));
for (const [f, s] of Object.entries(FILES)) writeFileSync(join(dir, f), s);
writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "pkg" }));
const sources = Object.entries(FILES).map(([file, source]) => ({
  file,
  path: join(dir, file),
  source,
}));

interface Statement {
  readonly declares: string[];
  readonly effect: string;
  readonly writes?: string[];
}

/** The statements of `file` that declare nothing (its loops, its stores), in order. */
function loops(file: string, off = ""): Statement[] {
  const before = process.env.YAKCC_PURITY_OFF;
  process.env.YAKCC_PURITY_OFF = off;
  try {
    const m = moduleImplementations("pkg@1.0.0", sources, dir, { split: true }).find(
      (x) => x.file === file,
    );
    const r = JSON.parse(m?.record.record ?? "{}") as { statements?: Statement[] };
    // The first is the file's `"use strict"`, which every file here starts with.
    return (r.statements ?? [])
      .filter((s) => s.declares.length === 0 && !(s.writes ?? []).includes("module.exports"))
      .slice(1);
  } finally {
    if (before === undefined) Reflect.deleteProperty(process.env, "YAKCC_PURITY_OFF");
    else process.env.YAKCC_PURITY_OFF = before;
  }
}

/** Whether the rule took a loop of `file`: some statement of it writes `a` or `o`, or `uuid.js`'s tables. */
function taken(file: string): boolean {
  const before = process.env.YAKCC_PURITY_OFF;
  process.env.YAKCC_PURITY_OFF = "";
  try {
    const m = moduleImplementations("pkg@1.0.0", sources, dir, { split: true }).find(
      (x) => x.file === file,
    );
    const r = JSON.parse(m?.record.record ?? "{}") as { statements?: Statement[] };
    return (r.statements ?? []).some((s) => (s.writes ?? []).some((w) => w === "a" || w === "o"));
  } finally {
    if (before === undefined) Reflect.deleteProperty(process.env, "YAKCC_PURITY_OFF");
    else process.env.YAKCC_PURITY_OFF = before;
  }
}

describe("fresh-stores: a loop filling fresh literal objects is one loop per object (DEC-SHAVE-FRESH-STORES-001)", () => {
  it("splits react-native-uuid's table loop in two, each writing its own table and running nothing", () => {
    expect(loops("uuid.js").map((s) => [s.effect, s.writes])).toEqual([
      ["none", ["_byteToHex"]],
      ["none", ["_hexToByte"]],
    ]);
  });

  it("takes a loop filling one object, unsplit, with toString(36) and toUpperCase", () => {
    expect(loops("one.js").map((s) => [s.effect, s.writes])).toEqual([["none", ["a"]]]);
    expect(taken("one.js")).toBe(true);
    expect(loops("base.js").map((s) => [s.effect, s.writes])).toEqual([
      ["none", ["a"]],
      ["none", ["o"]],
    ]);
  });

  it("refuses an object aliased, handed to a call, spread, written as a shorthand, called a method of, deleted from, or stored outside the loop", () => {
    for (const f of [
      "alias.js",
      "argument.js",
      "spread.js",
      "shorthand.js",
      "method.js",
      "deleted.js",
      "stored.js",
    ])
      expect(taken(f), f).toBe(false);
  });

  it("refuses an object made by a call, a value that calls the program or a global, a store inside a key, and an accessor", () => {
    for (const f of ["made.js", "calls.js", "global.js", "inkey.js", "accessor.js"])
      expect(taken(f), f).toBe(false);
  });

  it("refuses a var counter, a counter changed in the body, an array key that is not the counter, an object stored twice, and a read of a later object or its own", () => {
    for (const f of ["var.js", "counter.js", "arraykey.js", "twice.js", "later.js", "own.js"])
      expect(taken(f), f).toBe(false);
  });

  it("YAKCC_PURITY_OFF=fresh-stores keeps the loop whole, as an effect", () => {
    expect(loops("uuid.js", "fresh-stores").map((s) => [s.effect, s.writes ?? []])).toEqual([
      ["some", []],
    ]);
  });
});
