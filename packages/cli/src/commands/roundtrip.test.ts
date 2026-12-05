// SPDX-License-Identifier: Apache-2.0
//
// roundtrip.test.ts — unit tests for `yakcc roundtrip`.
//
// The chain runs for real: the system's python3 parses (`ast`), @yakcc/duc's raiser raises,
// the graph's Python backend lowers (#1663). Since #1652 the verb no longer calls a separate raiser, so
// nothing is mocked (python3 is already required by the Python shave tests in this package).

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { roundtrip } from "./roundtrip.js";

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "roundtrip-test-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function fixture(name: string, content = "def double(x: int) -> int:\n    return x + x\n"): string {
  const p = join(tempDir, name);
  writeFileSync(p, content, "utf-8");
  return p;
}

/** The table row of a function, its cells trimmed. */
function row(table: string, fn: string): string[] {
  const line = table.split("\n").find((l) => l.split("|")[0]?.trim() === fn);
  if (line === undefined) throw new Error(`no row for ${fn} in\n${table}`);
  return line.split("|").map((c) => c.trim());
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("roundtrip — two functions raise and compile", () => {
  it("prints a row for each and returns 0", async () => {
    const file = fixture(
      "two.py",
      "def add(x: int, y: int) -> int:\n    return x + y\n\ndef sub(x: int, y: int) -> int:\n    return x - y\n",
    );
    const logger = new CollectingLogger();
    const code = await roundtrip([file], logger);

    expect(code).toBe(0);
    const table = logger.logLines.join("\n");
    expect(row(table, "add").slice(1, 3)).toEqual(["pass", "pass"]);
    expect(row(table, "sub").slice(1, 3)).toEqual(["pass", "pass"]);
    expect(logger.errLines).toHaveLength(0);
  });
});

describe("roundtrip — a function the raiser refuses", () => {
  it("is a refused row with the reason; the others still round-trip (exit 0)", async () => {
    const file = fixture(
      "mixed.py",
      "def pure_fn() -> int:\n    return 1\n\ndef impure_fn(x):\n    print(x)\n",
    );
    const logger = new CollectingLogger();
    const code = await roundtrip([file], logger);

    expect(code).toBe(0);
    const table = logger.logLines.join("\n");
    expect(row(table, "pure_fn")[1]).toBe("pass");
    const refused = row(table, "impure_fn");
    expect(refused.slice(1, 4)).toEqual(["refused", "skipped", "skipped"]);
    expect(refused[4]).toContain("print");
  });

  it("returns 1 when every function is refused", async () => {
    const file = fixture(
      "allfail.py",
      "def a(n):\n    yield n\n\ndef b(f):\n    with open(f) as h:\n        return h.read()\n",
    );
    const logger = new CollectingLogger();
    const code = await roundtrip([file], logger);
    expect(code).toBe(1);
    const table = logger.logLines.join("\n");
    expect(row(table, "a")[1]).toBe("refused");
    expect(row(table, "b")[1]).toBe("refused");
  });
});

describe("roundtrip — .ts input → exit 1 with follow-up note", () => {
  it("returns 1 and mentions #877 follow-up", async () => {
    const file = fixture("foo.ts", "export function foo() {}");
    const logger = new CollectingLogger();
    const code = await roundtrip([file], logger);
    expect(code).toBe(1);
    expect(logger.errLines.join("\n")).toContain("877");
    expect(logger.errLines.join("\n")).toContain("not wired");
  });
});

describe("roundtrip — unparseable input → exit 2", () => {
  it("returns 2 when Python cannot parse the file", async () => {
    const file = fixture("bad.py", "<<< not python >>>");
    const logger = new CollectingLogger();
    const code = await roundtrip([file], logger);
    expect(code).toBe(2);
    expect(logger.errLines.join("\n")).toContain("parse failed");
  });

  it("returns 1 when the module has no functions", async () => {
    const file = fixture("empty.py", "X = 1\n");
    const logger = new CollectingLogger();
    expect(await roundtrip([file], logger)).toBe(1);
    expect(logger.errLines.join("\n")).toContain("no functions");
  });
});

describe("roundtrip — --out <dir> writes per-function artifacts", () => {
  it("writes the raised IR, the compiled module and the diff against the original", async () => {
    const file = fixture("out.py");
    const outDir = join(tempDir, "artifacts");
    const logger = new CollectingLogger();
    const code = await roundtrip([file, "--out", outDir], logger);

    expect(code).toBe(0);
    expect(readdirSync(outDir).sort()).toEqual([
      "double.diff.txt",
      "double.ir.ts",
      "double.module.py",
    ]);
    expect(readFileSync(join(outDir, "double.ir.ts"), "utf-8")).toContain(
      "export function double(",
    );
    expect(readFileSync(join(outDir, "double.module.py"), "utf-8")).toContain("def double(");
    // The diff's original side is the whole function as written.
    expect(readFileSync(join(outDir, "double.diff.txt"), "utf-8")).toContain(
      "def double(x: int) -> int:\n    return x + x",
    );
  });
});

describe("roundtrip — --help returns 0 and prints usage", () => {
  it("returns 0 and mentions roundtrip usage", async () => {
    const logger = new CollectingLogger();
    const code = await roundtrip(["--help"], logger);
    expect(code).toBe(0);
    expect(logger.logLines.join("\n")).toContain("roundtrip");
    expect(logger.logLines.join("\n")).toContain("--target");
  });
});

describe("roundtrip — no args → exit 1 + usage", () => {
  it("returns 1 with usage hint when no file given", async () => {
    const logger = new CollectingLogger();
    const code = await roundtrip([], logger);
    expect(code).toBe(1);
    expect(logger.errLines.join("\n")).toContain("missing file");
  });
});

describe("roundtrip — --target rust → exit 2 with #869 pointer (compile/lower tracked at #869)", () => {
  it("returns 2 and mentions #869", async () => {
    const file = fixture("foo.py");
    const logger = new CollectingLogger();
    const code = await roundtrip([file, "--target", "rust"], logger);
    expect(code).toBe(2);
    expect(logger.errLines.join("\n")).toContain("869");
  });
});

describe("roundtrip — --target go → exit 2 with #870 pointer", () => {
  it("returns 2 and mentions #870", async () => {
    const file = fixture("foo.py");
    const logger = new CollectingLogger();
    const code = await roundtrip([file, "--target", "go"], logger);
    expect(code).toBe(2);
    expect(logger.errLines.join("\n")).toContain("870");
  });
});

describe("roundtrip — a function and the helper its lowering calls", () => {
  it("compiles the helper into the same module, after the function", async () => {
    const file = fixture(
      "dm.py",
      "def dm(a: float, b: float) -> float:\n    q, r = divmod(a, b)\n    return q + r\n",
    );
    const outDir = join(tempDir, "dm");
    const logger = new CollectingLogger();
    const code = await roundtrip([file, "--out", outDir], logger);

    expect(code).toBe(0);
    expect(row(logger.logLines.join("\n"), "dm")[1]).toBe("pass");
    const ir = readFileSync(join(outDir, "dm.ir.ts"), "utf-8");
    expect(ir.indexOf("export function dm(")).toBeLessThan(ir.indexOf("export function __divmod("));
    const py = readFileSync(join(outDir, "dm.module.py"), "utf-8");
    expect(py.indexOf("def dm(")).toBeLessThan(py.indexOf("def __divmod("));
    // The module runs and gives what the original gives, on negative operands too (#1663): the
    // text-based lowering wrote Python's `%` for JavaScript's and got these wrong.
    const calls = "print(dm(-7, 2), dm(7, -2), dm(-7.5, 2))";
    const run = (code: string): string => {
      const r = spawnSync("python3", ["-c", `${code}\n${calls}`], { encoding: "utf8" });
      expect(r.stderr).toBe("");
      return r.stdout.trim();
    };
    expect(run(py)).toBe(run(readFileSync(file, "utf-8")));
  });
});
