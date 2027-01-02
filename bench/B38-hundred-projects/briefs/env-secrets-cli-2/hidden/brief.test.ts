import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveStage, buildChildEnv, expandArgs, redactOutput, replayHistory, planRollback } from "../src/index.ts";

test("resolveStage inherits, overrides, removes and restores", () => {
  const stages = {
    base: { vars: { HOST: "h", DEBUG: "1", SAME: "s" } },
    mid: { extends: "base", vars: { DEBUG: null, SAME: "s", NOPE: null } },
    leaf: { extends: "mid", vars: { DEBUG: "" } },
  };
  assert.deepStrictEqual(resolveStage(stages, "mid"), {
    HOST: { value: "h", from: "base" },
    SAME: { value: "s", from: "mid" },
  });
  assert.deepStrictEqual(resolveStage(stages, "leaf"), {
    HOST: { value: "h", from: "base" },
    SAME: { value: "s", from: "mid" },
    DEBUG: { value: "", from: "leaf" },
  });
});

test("resolveStage errors", () => {
  assert.throws(() => resolveStage({}, "x"), { message: "unknown stage: x" });
  assert.throws(() => resolveStage({ a: { extends: "ghost", vars: {} } }, "a"), { message: "unknown stage: ghost" });
  const s = { a: { extends: "b", vars: {} }, b: { extends: "c", vars: {} }, c: { extends: "b", vars: {} } };
  assert.throws(() => resolveStage(s, "a"), { message: "cycle: a -> b -> c -> b" });
});

test("buildChildEnv defaults and undefined parent values", () => {
  const parent = { A: "old", U: undefined, V: undefined };
  const r = buildChildEnv(parent, { b: "2", A: "new", _c: "3", U: "u" });
  assert.deepStrictEqual(r, { env: { A: "new", b: "2", _c: "3", U: "u" }, injected: ["A", "U", "_c", "b"], skipped: [] });
  assert.deepStrictEqual(parent, { A: "old", U: undefined, V: undefined });
  assert.deepStrictEqual(buildChildEnv({ U: undefined }, { U: "u" }, { override: false }).injected, ["U"]);
});

test("buildChildEnv filtering and no override", () => {
  const s = { DB_URL: "1", DB_: "2", db_x: "3", XDB_Y: "4", "A.B": "5", AXB: "6" };
  assert.deepStrictEqual(buildChildEnv({}, s, { only: ["DB_*"] }).injected, ["DB_", "DB_URL"]);
  assert.deepStrictEqual(buildChildEnv({}, s, { only: ["A.B"] }).injected, ["A.B"]);
  assert.deepStrictEqual(buildChildEnv({}, s, { only: [] }).injected, []);
  assert.deepStrictEqual(buildChildEnv({}, s, { only: ["*DB*"], except: ["*URL"] }).injected, ["DB_", "XDB_Y"]);
  assert.deepStrictEqual(buildChildEnv({ DB_: "p", AXB: "q" }, s, { override: false, only: ["DB_*"] }), {
    env: { DB_: "p", AXB: "q", DB_URL: "1" },
    injected: ["DB_URL"],
    skipped: ["DB_"],
  });
});

test("expandArgs substitution and literals", () => {
  const env = { A: "x y", E: "", R: "${A}$$" };
  assert.deepStrictEqual(expandArgs(["${A}", "${E}", "${R}", "<${A}${A}>"], env), ["x y", "", "${A}$$", "<x yx y>"]);
  assert.deepStrictEqual(expandArgs(["$$", "$${A}", "$$${E}"], env), ["$", "${A}", "$"]);
  assert.deepStrictEqual(expandArgs(["$A", "${1X}", "${A-b}", "${A", "a$"], env), ["$A", "${1X}", "${A-b}", "${A", "a$"]);
  assert.deepStrictEqual(
    expandArgs(["${A:-d}", "${E:-d}", "${N:-}", "${N:-$$}", "${N:-${A}}"], env),
    ["x y", "d", "", "$$", "${A}"],
  );
});

test("expandArgs missing variable", () => {
  assert.throws(() => expandArgs(["ok", "${ONE} ${TWO}", "${THREE}"], {}), { message: "missing variable: ONE" });
});

test("redactOutput basics and minLength", () => {
  assert.equal(redactOutput("abcd abcd ABCD", { T: "abcd" }), "[REDACTED:T] [REDACTED:T] ABCD");
  assert.equal(redactOutput("abc a.c+", { S: "abc", R: "a.c+" }), "abc [REDACTED:R]");
  assert.equal(redactOutput("abc", { S: "abc" }, { minLength: 3 }), "[REDACTED:S]");
  assert.equal(redactOutput("abc", { S: "" }, { minLength: 0 }), "abc");
});

test("redactOutput overlaps and ties", () => {
  assert.equal(redactOutput("aaaaa", { A: "aaaa" }), "[REDACTED:A]");
  assert.equal(redactOutput("abcdefgh", { A: "efgh", B: "abcd" }), "[REDACTED:B][REDACTED:A]");
  assert.equal(redactOutput("abcdefghij!", { Z: "abcd", B: "cdefg", C: "fghij" }), "[REDACTED:Z]!");
  assert.equal(redactOutput("secretvalue", { A: "secr", B: "secretvalue" }), "[REDACTED:B]");
  assert.equal(redactOutput("same", { b: "same", a: "same" }), "[REDACTED:a]");
});

test("redactOutput multiline values", () => {
  const s = { KEY: "line-one\r\nxy\nline-two" };
  assert.equal(redactOutput("> line-two | xy | line-one", s), "> [REDACTED:KEY] | xy | [REDACTED:KEY]");
  assert.equal(redactOutput("[line-one\r\nxy\nline-two]", s), "[[REDACTED:KEY]]");
});

const log = [
  { version: 3, op: "unset" as const, key: "A" },
  { version: 1, op: "set" as const, key: "A", value: "1" },
  { version: 2, op: "set" as const, key: "B", value: "x" },
  { version: 2, op: "set" as const, key: "B", value: "2" },
  { version: 4, op: "set" as const, key: "C", value: "" },
  { version: 4, op: "unset" as const, key: "Z" },
];

test("replayHistory ordering and upTo", () => {
  const copy = structuredClone(log);
  assert.deepStrictEqual(replayHistory(log), { B: "2", C: "" });
  assert.deepStrictEqual(replayHistory(log, 2), { A: "1", B: "2" });
  assert.deepStrictEqual(replayHistory(log, 0), {});
  assert.deepStrictEqual(log, copy);
});

test("replayHistory missing value", () => {
  assert.throws(() => replayHistory([{ version: 5, op: "set", key: "K" }], 1), { message: "missing value: K" });
});

test("planRollback", () => {
  assert.deepStrictEqual(planRollback(log, 1), [
    { version: 5, op: "set", key: "A", value: "1" },
    { version: 5, op: "unset", key: "B" },
    { version: 5, op: "unset", key: "C" },
  ]);
  assert.deepStrictEqual(planRollback(log, 0), [
    { version: 5, op: "unset", key: "B" },
    { version: 5, op: "unset", key: "C" },
  ]);
  assert.deepStrictEqual(planRollback([], 0), []);
});

test("planRollback invalid target", () => {
  for (const t of [-1, 5, 1.5]) {
    assert.throws(() => planRollback(log, t), { message: `invalid version: ${t}` });
  }
});
