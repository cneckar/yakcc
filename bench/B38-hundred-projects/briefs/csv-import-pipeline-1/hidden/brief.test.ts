import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCsv, mapColumns, parseValue, validateRows, dedupeRows, formatErrorReport, importCsv } from "../src/index.ts";

const no = { ok: false };
const yes = (value: unknown) => ({ ok: true, value });

test("parseCsv quoting and line endings", () => {
  assert.deepStrictEqual(parseCsv('a,b\r\n"x,y","say ""hi"""\n'), [["a", "b"], ["x,y", 'say "hi"']]);
  assert.deepStrictEqual(parseCsv('\uFEFFa\r"l1\r\nl2",5" x'), [["a"], ["l1\r\nl2", '5" x']]);
  assert.deepStrictEqual(parseCsv('a; b\n\n;\n""', ";"), [["a", " b"], ["", ""], [""]]);
  assert.deepStrictEqual(parseCsv(""), []);
});

test("parseCsv errors", () => {
  assert.throws(() => parseCsv('"abc'), Error);
  assert.throws(() => parseCsv('"a"b,c'), Error);
  for (const d of ["", ";;", '"', "\n", "\r"]) assert.throws(() => parseCsv("a", d), Error);
});

test("mapColumns", () => {
  const f = [
    { name: "email", type: "string" as const, required: true, aliases: ["E-mail Address", "contact"] },
    { name: "age", type: "integer" as const },
  ];
  assert.deepStrictEqual(mapColumns(["Age ", "e-mail address", "Notes"], f), { mapping: { email: 1, age: 0 }, missing: [], unmapped: [2] });
  assert.deepStrictEqual(mapColumns(["name"], f), { mapping: {}, missing: ["email"], unmapped: [0] });
  assert.deepStrictEqual(mapColumns(["contact", "E_MAIL", "email"], f), { mapping: { email: 1 }, missing: [], unmapped: [0, 2] });
  assert.deepStrictEqual(mapColumns(["contact", "email address"], f).mapping, { email: 1 });
  const g = [{ name: "a", type: "string" as const, aliases: ["b"] }, { name: "b", type: "string" as const }];
  assert.deepStrictEqual(mapColumns(["b", "--"], g), { mapping: { b: 0 }, missing: [], unmapped: [1] });
});

test("parseValue text and numbers", () => {
  assert.deepStrictEqual(parseValue("  ", "integer"), yes(null));
  assert.deepStrictEqual(parseValue(" hi ", "string"), yes("hi"));
  assert.deepStrictEqual(parseValue(" -1,234 ", "integer"), yes(-1234));
  assert.deepStrictEqual(
    [parseValue("12,34", "number"), parseValue("1.0", "integer"), parseValue("9007199254740992", "integer")],
    [no, no, no],
  );
  assert.deepStrictEqual(
    [parseValue("+1,234,567.50", "number"), parseValue("-0", "integer"), parseValue("007", "integer")],
    [yes(1234567.5), yes(0), yes(7)],
  );
  assert.deepStrictEqual([".5", "5.", "1e3", "Infinity"].map((s) => parseValue(s, "number")), [no, no, no, no]);
});

test("parseValue booleans and dates", () => {
  assert.deepStrictEqual(["YES", "0", "n", "on"].map((s) => parseValue(s, "boolean")), [yes(true), yes(false), yes(false), no]);
  assert.deepStrictEqual(parseValue("2/29/2024", "date"), yes("2024-02-29"));
  assert.deepStrictEqual(parseValue("2000-02-29", "date"), yes("2000-02-29"));
  assert.deepStrictEqual(
    ["1900-02-29", "2024-4-01", "13/01/2024", "04/31/2024", "0999-01-01"].map((s) => parseValue(s, "date")),
    [no, no, no, no, no],
  );
});

test("validateRows", () => {
  const f = [
    { name: "id", type: "integer" as const, required: true },
    { name: "ok", type: "boolean" as const },
  ];
  assert.deepStrictEqual(validateRows([["7", ""]], { id: 0, ok: 1 }, f), { valid: [{ row: 2, values: { id: 7, ok: null } }], errors: [] });
  assert.deepStrictEqual(validateRows([[" ", ""], ["", " maybe"], ["3"]], { id: 0, ok: 1 }, f), {
    valid: [{ row: 4, values: { id: 3, ok: null } }],
    errors: [
      { row: 3, field: "id", code: "required", value: "" },
      { row: 3, field: "ok", code: "invalid_type", value: " maybe" },
    ],
  });
  assert.deepStrictEqual(validateRows([["", "note"]], {}, f).errors, [{ row: 2, field: "id", code: "required", value: "" }]);
});

test("dedupeRows", () => {
  const u = [
    { name: "a", type: "string" as const, unique: true },
    { name: "b", type: "integer" as const, unique: true },
  ];
  const r = (row: number, a: string | null, b: number | null) => ({ row, values: { a, b } });
  assert.deepStrictEqual(dedupeRows([r(2, "X", 1), r(3, "x", 2), r(4, "y", 2), r(5, "Y", 1)], u), {
    unique: [r(2, "X", 1), r(4, "y", 2)],
    errors: [
      { row: 3, field: "a", code: "duplicate", value: "x" },
      { row: 5, field: "a", code: "duplicate", value: "Y" },
      { row: 5, field: "b", code: "duplicate", value: "1" },
    ],
  });
  assert.deepStrictEqual(dedupeRows([r(2, null, null), r(3, null, null)], u), { unique: [r(2, null, null), r(3, null, null)], errors: [] });
});

test("formatErrorReport", () => {
  assert.strictEqual(formatErrorReport([]), "row,field,code,value");
  const input = [
    { row: 10, field: "a", code: "invalid_type" as const, value: "=1,2" },
    { row: 2, field: "@b", code: "required" as const, value: "" },
    { row: 2, field: "c", code: "invalid_type" as const, value: ' "q' },
  ];
  const copy = structuredClone(input);
  assert.strictEqual(formatErrorReport(input), "row,field,code,value\n2,'@b,required,\n2,c,invalid_type,\" \"\"q\"\n10,a,invalid_type,\"'=1,2\"");
  assert.deepStrictEqual(input, copy);
  assert.strictEqual(
    formatErrorReport([
      { row: 2, field: "x", code: "invalid_type", value: "-5" },
      { row: 3, field: "x", code: "invalid_type", value: "+a\nb " },
    ]),
    "row,field,code,value\n2,x,invalid_type,'-5\n3,x,invalid_type,\"'+a\nb \"",
  );
});

test("importCsv", () => {
  const g = [{ name: "id", type: "integer" as const, required: true, unique: true }];
  assert.deepStrictEqual(importCsv("ID\n1\n\n1\nx\n", g), {
    rows: [{ id: 1 }],
    errors: [
      { row: 3, field: "id", code: "duplicate", value: "1" },
      { row: 4, field: "id", code: "invalid_type", value: "x" },
    ],
    missing: [], total: 3, imported: 1, rejected: 2,
  });
  const none = { rows: [], errors: [], missing: ["id"], total: 0, imported: 0, rejected: 0 };
  assert.deepStrictEqual(importCsv("name\nbob", g), none);
  assert.deepStrictEqual(importCsv("", g), none);
  assert.deepStrictEqual(importCsv("id,n\n , \n2,z", g), { rows: [{ id: 2 }], errors: [], missing: [], total: 1, imported: 1, rejected: 0 });
  assert.throws(() => importCsv('id\n"1', g), Error);
});
