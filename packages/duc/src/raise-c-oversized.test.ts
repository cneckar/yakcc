// SPDX-License-Identifier: Apache-2.0
// A declaration whose clang JSON is longer than a JavaScript string (V8's `Builtins`, a gigabyte for
// its `kBuiltinCount`): read in parts, not whole (DEC-DUC-V8-NATIVE-CONTEXT-001).
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { oversizedDecl } from "./raise-c.js";

const work = mkdtempSync(join(tmpdir(), "yakcc-c-oversized-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe("a declaration longer than a string (V8's Builtins and its kBuiltinCount)", () => {
  const variable = (kind: string): object => ({
    id: "0x1",
    kind,
    name: "kCount",
    mangledName: "_ZN1B6kCountE",
    type: { qualType: "const int" },
    constexpr: true,
    init: "c",
    inner: [
      {
        id: "0x2",
        kind: "BinaryOperator",
        opcode: "+",
        inner: [{ kind: "IntegerLiteral", value: '"inner"' }],
      },
    ],
  });
  // (A class named `inner`: its name is not its children.)
  const record = {
    id: "0x9",
    kind: "CXXRecordDecl",
    name: "inner",
    tagUsed: "class",
    completeDefinition: true,
    inner: [
      { id: "0xa", kind: "FinalAttr" },
      variable("VarDecl"),
      { id: "0xb", kind: "CXXMethodDecl", name: "code", inner: [{ kind: "CompoundStmt" }] },
    ],
  };
  const read = (kind: string, json: object) => {
    const file = join(work, `${kind}.json`);
    const text = `[${JSON.stringify(json, null, 2)}]`;
    writeFileSync(file, text);
    const fd = openSync(file, "r");
    try {
      return oversizedDecl({ fd }, { kind, name: "kCount", start: 1, end: text.length - 1 });
    } finally {
      closeSync(fd);
    }
  };

  it("a variable: its own fields, up to its children, and its initializer stood for by clang's value", () => {
    const d = read("VarDecl", variable("VarDecl")) as unknown as Record<string, unknown>;
    expect(d.mangledName).toBe("_ZN1B6kCountE");
    expect(d.constexpr).toBe(true);
    expect(d.type).toEqual({ qualType: "const int" });
    expect(d.inner).toEqual([{ kind: "YkOversizedInitializer" }]);
  });

  it("a class: its own fields, and each of its children read on its own", () => {
    const d = read("CXXRecordDecl", record) as unknown as {
      name: string;
      completeDefinition: boolean;
      inner: { kind: string; name?: string; inner?: unknown[] }[];
    };
    expect(d.name).toBe("inner");
    expect(d.completeDefinition).toBe(true);
    expect(d.inner.map((c) => c.kind)).toEqual(["FinalAttr", "VarDecl", "CXXMethodDecl"]);
    expect(d.inner[1]?.name).toBe("kCount");
    expect(d.inner[2]?.inner).toEqual([{ kind: "CompoundStmt" }]);
  });

  it("refuses any other declaration that long", () => {
    expect(() => read("FunctionDecl", variable("FunctionDecl"))).toThrow(
      /FunctionDecl kCount: .* longer than a string/,
    );
  });
});
