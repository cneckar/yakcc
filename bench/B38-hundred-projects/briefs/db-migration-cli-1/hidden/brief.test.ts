import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MigrationError, createMigrationFilename, parseMigrationFilename, parseMigration,
  checksum, splitStatements, getStatus, planUp, planDown,
} from "../src/index.ts";

const F = (version: string, name: string, checksum: string) => ({ version, name, checksum });
const A = (version: string, checksum = "x") => ({ version, checksum });
const R = (version: string, down: string | null) => ({ version, name: "m", checksum: "x", down });
const fails = (fn: () => unknown, code: string) =>
  assert.throws(fn, (e: unknown) => e instanceof MigrationError && e.code === code);

test("createMigrationFilename slug and timestamp", () => {
  assert.deepEqual(
    [createMigrationFilename("  Drop--OLD index!! ", new Date("2024-03-05T07:08:09.999Z")),
     createMigrationFilename("Café 2", new Date("2023-12-31T23:59:59Z"))],
    ["20240305070809_drop_old_index.sql", "20231231235959_caf_2.sql"]);
});

test("createMigrationFilename errors", () => {
  fails(() => createMigrationFilename("!!!", new Date(NaN)), "INVALID_NAME");
  fails(() => createMigrationFilename("a", new Date(NaN)), "INVALID_DATE");
});

test("parseMigrationFilename", () => {
  assert.deepEqual(parseMigrationFilename("007_Fix-2_things.sql"), { version: "007", name: "Fix-2_things" });
  for (const bad of ["notes.sql", "1_.sql", "1_a.SQL", "dir/1_a.sql", "1_a.sql.bak"])
    assert.equal(parseMigrationFilename(bad), null, bad);
});

test("parseMigration sections", () => {
  assert.deepEqual(parseMigration("-- note\r\n\r\n  -- migrate:up  \r\nSELECT 1;\r\nSELECT 2;\r\n-- migrate:down\r\nDROP;\r\n"),
    { up: "SELECT 1;\nSELECT 2;", down: "DROP;" });
  assert.deepEqual(parseMigration("-- migrate:up\n-- Migrate:down\n"), { up: "-- Migrate:down", down: null });
  assert.deepEqual(parseMigration("-- migrate:up\n-- migrate:down\n"), { up: "", down: "" });
});

test("parseMigration errors", () => {
  fails(() => parseMigration("-- migrate:down\n-- migrate:down"), "DUPLICATE_MARKER");
  fails(() => parseMigration("SELECT 1;"), "MISSING_UP");
  fails(() => parseMigration("x\n-- migrate:down\n-- migrate:up"), "MARKER_ORDER");
  fails(() => parseMigration("SELECT 0;\n-- migrate:up"), "CONTENT_BEFORE_UP");
});

test("checksum", () => {
  const one = "17db4fd369edb9244b9f91d9aeed145c3d04ad8ba6e95d06247f07a63527d11a";
  assert.equal(checksum("SELECT 1; \t\r\n \r\n\n"), one);
  assert.equal(checksum("CREATE TABLE a (id int);\t\r\nDROP TABLE b;\n"),
    "b4a28f400ab51a28b73a073f1684861b9333ac78c5b36fc50855c98d13fd7697");
  assert.notEqual(checksum(" SELECT 1;"), one);
});

test("splitStatements quotes and comments", () => {
  assert.deepEqual(splitStatements(`SELECT 'it''s;--', "a"";b", 'c\\'; SELECT 2`),
    [`SELECT 'it''s;--', "a"";b", 'c\\'`, "SELECT 2"]);
  assert.deepEqual(splitStatements("SELECT 1; -- one; ' done\nSELECT /* ; /* ' */ 2;;\n-- end"),
    ["SELECT 1", "-- one; ' done\nSELECT /* ; /* ' */ 2"]);
  assert.deepEqual(splitStatements("  ;\n/* only; */ ; "), []);
});

test("splitStatements dollar quotes", () => {
  assert.deepEqual(splitStatements("DO $x$ a; $$ b; $x$; SELECT $1; $$;$$"),
    ["DO $x$ a; $$ b; $x$", "SELECT $1", "$$;$$"]);
  assert.deepEqual(splitStatements("SELECT a$$; SELECT 2"), ["SELECT a$$", "SELECT 2"]);
});

test("splitStatements unterminated", () => {
  for (const bad of ["SELECT 'a;", 'SELECT "a', "/* x", "$t$ body $T$", "SELECT 'a''"])
    fails(() => splitStatements(bad), "UNTERMINATED");
});

test("getStatus", () => {
  assert.deepEqual(
    getStatus([F("10", "c", "y"), F("002", "b", "new")], [A("2", "old"), A("1"), A("10", "y")]),
    [{ version: "1", name: null, state: "missing" },
     { version: "002", name: "b", state: "modified" },
     { version: "10", name: "c", state: "applied" }]);
  assert.deepEqual(
    getStatus([F("100000000000000000000002", "b", "x"), F("100000000000000000000001", "a", "x")], [])
      .map((s) => s.version),
    ["100000000000000000000001", "100000000000000000000002"]);
  fails(() => getStatus([F("1", "a", "x"), F("01", "b", "x")], []), "DUPLICATE_VERSION");
});

const files = [F("3", "c", "x"), F("1", "a", "x"), F("2", "b", "x")];

test("planUp selection", () => {
  assert.deepEqual(
    [planUp(files, [A("1")]),
     planUp(files, [], { target: "02" }),
     planUp(files, [A("1"), A("2")], { target: "1" }),
     planUp(files, [A("2")], { allowOutOfOrder: true })],
    [["2", "3"], ["1", "2"], [], ["1", "3"]]);
});

test("planUp errors", () => {
  fails(() => planUp(files, [A("1", "bad")], { target: "9" }), "UNKNOWN_TARGET");
  fails(() => planUp(files, [A("0"), A("3", "bad")], { target: "1" }), "CHECKSUM_MISMATCH");
  fails(() => planUp(files, [A("9")], { target: "1" }), "MISSING_MIGRATION");
  fails(() => planUp(files, [A("2")]), "OUT_OF_ORDER");
});

test("planDown selection", () => {
  const fs = [R("001", "d"), R("2", null), R("3", "d"), R("4", null)];
  const applied = [A("3", "changed"), A("1"), A("2")];
  assert.deepEqual(
    [planDown(fs, applied),
     planDown([R("001", "d"), R("2", "d")], [A("1"), A("2")], { steps: 5 }),
     planDown(fs, applied, { target: "2" }),
     planDown(fs, [A("1")], { target: "00" }),
     planDown(fs, [])],
    [["3"], ["2", "001"], ["3"], ["001"], []]);
});

test("planDown errors", () => {
  const fs = [R("1", "  \n"), R("3", "d")];
  fails(() => planDown(fs, [], { steps: 1, target: "0" }), "INVALID_OPTIONS");
  for (const steps of [0, 1.5]) fails(() => planDown(fs, [A("3")], { steps }), "INVALID_OPTIONS");
  fails(() => planDown(fs, [A("1")], { target: "3" }), "UNKNOWN_TARGET");
  fails(() => planDown(fs, [A("1")]), "IRREVERSIBLE");
  fails(() => planDown(fs, [A("1"), A("2"), A("3")], { steps: 3 }), "MISSING_MIGRATION");
  fails(() => planDown([R("1", "d"), R("01", "d")], [], { steps: 0 }), "DUPLICATE_VERSION");
});
