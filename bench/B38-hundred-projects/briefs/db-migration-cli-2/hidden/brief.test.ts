import { test } from "node:test";
import assert from "node:assert/strict";
import {
  migrationFilename, parseMigration, splitStatements,
  substituteVariables, replayHistory, planExecution,
} from "../src/index.ts";

const d = (s: string) => new Date(s);
const ev = (version: string, direction: "up" | "down", ok = true) => ({ version, direction, ok });

test("filename: slug and timestamp", () => {
  assert.equal(migrationFilename("Add users table!", d("2024-03-05T07:08:09.999Z"), []), "20240305070809_add_users_table.sql");
  assert.equal(migrationFilename("__Café №2__", d("2024-03-05T07:08:09Z"), []), "20240305070809_caf_2.sql");
  assert.equal(migrationFilename("a".repeat(49) + " bc", d("2024-03-05T07:08:09Z"), []), `20240305070809_${"a".repeat(49)}.sql`);
});

test("filename: collisions and errors", () => {
  assert.equal(
    migrationFilename("x", d("2024-12-31T23:59:59Z"), ["20250101000000_b.sql", "20241231235959_a.sql"]),
    "20250101000001_x.sql");
  assert.throws(() => migrationFilename("!!!", d("2024-01-01T00:00:00Z"), []), Error);
  assert.throws(() => migrationFilename("x", d("nope"), []), Error);
});

test("parse: sections", () => {
  assert.deepEqual(
    parseMigration("-- note\n\n-- migrate:up\n  \n  SELECT 1;\n\n-- keep\n\n-- migrate:down\nDROP TABLE t;\n"),
    { up: "  SELECT 1;\n\n-- keep", down: "DROP TABLE t;", transaction: true });
  assert.deepEqual(parseMigration("  -- migrate:up \t transaction:false\r\nA;\r\nB;\r\n"),
    { up: "A;\nB;", down: null, transaction: false });
  assert.deepEqual(parseMigration("-- migrate:up\n-- migrate:down\n\n"), { up: "", down: "", transaction: true });
});

test("parse: errors", () => {
  for (const bad of [
    "SELECT 1;",
    "SELECT 0;\n-- migrate:up\nSELECT 1;",
    "-- migrate:down\n-- migrate:up",
    "-- migrate:up\n-- migrate:up",
    "-- migrate:up\n-- migrate:down\n-- migrate:down",
    "-- migrate:up\n-- migrate:down transaction:false",
    "-- migrate:up transaction:true",
    "-- migrate:up\n-- migrate:sideways",
  ]) assert.throws(() => parseMigration(bad), Error, bad);
});

test("split: quotes and comments", () => {
  assert.deepEqual(splitStatements("INSERT INTO t VALUES ('a;''b');\n-- done; it's\nSELECT 1"),
    ["INSERT INTO t VALUES ('a;''b')", "-- done; it's\nSELECT 1"]);
  assert.deepEqual(splitStatements('SELECT "a"";b" /* ; \' /* */; SELECT \'\\\';'),
    ['SELECT "a"";b" /* ; \' /* */', "SELECT '\\'"]);
  assert.deepEqual(splitStatements(" ; -- a\n; /* b */ ;\n"), []);
  assert.deepEqual(splitStatements("SELECT '--'; SELECT 2"), ["SELECT '--'", "SELECT 2"]);
});

test("split: dollar quotes", () => {
  assert.deepEqual(splitStatements("DO $$ a; $x$ ; $$; DO $fn$ b; $$ ; $fn$;"),
    ["DO $$ a; $x$ ; $$", "DO $fn$ b; $$ ; $fn$"]);
  assert.deepEqual(splitStatements("SELECT a$b$; SELECT $1; SELECT 2"), ["SELECT a$b$", "SELECT $1", "SELECT 2"]);
});

test("split: unterminated", () => {
  for (const bad of ["SELECT 'a", 'SELECT "a', "SELECT 1 /* x", "DO $a$ x $b$"])
    assert.throws(() => splitStatements(bad), Error, bad);
});

test("variables", () => {
  assert.equal(substituteVariables("${s}.t -- ${s} '${e}'", { s: "app", e: "" }), "app.t -- app ''");
  assert.equal(substituteVariables("'$${a}' '${a}' $1 ${1x} ${ a} ${", { a: "${b}$&" }), "'${a}' '${b}$&' $1 ${1x} ${ a} ${");
  assert.throws(() => substituteVariables("${z} ${constructor} ${z} ${ok}", { ok: "1" }),
    { message: "Missing variables: z, constructor" });
});

test("history: normal flow", () => {
  assert.deepEqual(replayHistory([]), { applied: [], dirty: null });
  assert.deepEqual(replayHistory([ev("2", "up"), ev("1", "up"), ev("2", "down"), ev("2", "up")]),
    { applied: ["1", "2"], dirty: null });
  assert.throws(() => replayHistory([ev("1", "up"), ev("1", "up")]), Error);
  assert.throws(() => replayHistory([ev("1", "down", false)]), Error);
});

test("history: dirty", () => {
  assert.deepEqual(replayHistory([ev("1", "up"), ev("2", "up", false)]), { applied: ["1"], dirty: "2" });
  assert.throws(() => replayHistory([ev("1", "up", false), ev("2", "up")]), Error);
  assert.deepEqual(replayHistory([ev("1", "up"), ev("2", "up"), ev("1", "down", false), ev("1", "up")]),
    { applied: ["1", "2"], dirty: null });
  assert.deepEqual(replayHistory([ev("1", "up", false), ev("1", "down", false), ev("1", "down")]),
    { applied: [], dirty: null });
});

test("plan", () => {
  const m = (transaction: boolean, ...statements: string[]) => ({ statements, transaction });
  const list = [m(true, "A", "A2"), m(false), m(true, "B"), m(false, "C"), m(true, "D")];
  assert.deepEqual(planExecution(list, "each"),
    ["BEGIN", "A", "A2", "COMMIT", "BEGIN", "B", "COMMIT", "C", "BEGIN", "D", "COMMIT"]);
  assert.deepEqual(planExecution(list, "all"), ["BEGIN", "A", "A2", "B", "COMMIT", "C", "BEGIN", "D", "COMMIT"]);
  assert.deepEqual(planExecution(list, "none"), ["A", "A2", "B", "C", "D"]);
  assert.deepEqual(planExecution([m(true)], "all"), []);
});
