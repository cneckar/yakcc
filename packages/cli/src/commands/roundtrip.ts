// SPDX-License-Identifier: Apache-2.0
//
// roundtrip.ts — `yakcc roundtrip <file>` verb.
//
// Chains @yakcc/duc's Python raiser → the graph's Python backend → diff; emits a per-function
// status table.
// Python-only MVP.  TS branch errors with a follow-up pointer.
//
// @decision DEC-WI877-003
// @title yakcc roundtrip arg shape; Python-only MVP, TS branch stubbed
// @status accepted (WI-877)
// @rationale
//   roundtrip is a new verb that chains the Python raiser (in-memory; @yakcc/duc since #1652) and the graph Python backend
//   to produce a per-function status table.  TS roundtrip is out of scope for this
//   MVP (exits 1 with #877 follow-up note).  The dispatcher case exists so the verb
//   is registered and --help lists it.
//   Cross-reference: PLAN.md §3.1 §4 / #877
//
// @decision DEC-WI877-004
// @title Per-function continuation + exit-code semantics
// @status accepted (WI-877)
// @rationale
//   exit 0 if any function reached round-trip stage; exit 1 if all failed;
//   exit 2 if file unparseable or target unsupported.
//   Cross-reference: PLAN.md §4 / #877
//
// @decision DEC-CLI-ROUNDTRIP-GRAPH-001 (#1663)
// @title The lowering half is the graph's Python backend
// @status accepted
// @rationale
//   The raised atoms are lifted to graphs and lowered with `yakcc emit`'s Python backend
//   (pythonClosureBackend), as any root is: one way to lower to Python. It keeps the graph's
//   meaning exactly (a prelude gives JavaScript's operations) and refuses what it cannot express,
//   where @yakcc/compile-python wrote approximations with a warning (`Math.floor` as `int`, JS `%`
//   as Python's). A refusal is the row's compile error, with its reason.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  PY_PRELUDE,
  type PyNode,
  RaiseError,
  emitClosure,
  liftAtom,
  pythonAst,
  raisePythonAtoms,
} from "@yakcc/duc";
import type { Logger } from "../index.js";
import { TARGETS_TRACKED, inferTarget } from "./lang-target.js";
import { topLevelFunctions } from "./shave-py-route.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** "refused": the raiser met a construct it cannot represent exactly (a RaiseError). */
type ShaveStatus = "pass" | "refused" | "error";

type CompileStatus = "pass" | "skipped" | "error";

type RoundtripStatus = "pass" | "clean-but-renamed" | `diff (${number} lines)` | "skipped";

interface FunctionRow {
  fn: string;
  shave: ShaveStatus;
  compile: CompileStatus;
  roundtrip: RoundtripStatus;
  notes: string;
}

// ---------------------------------------------------------------------------
// Lowering
// ---------------------------------------------------------------------------

/**
 * The raised function and the helpers it calls, lowered to Python by the graph backend: the
 * module (runnable: the prelude gives JavaScript's operations), and its definitions alone.
 */
function lowerToPython(
  atoms: ReturnType<typeof raisePythonAtoms>,
  name: string,
): { module: string; definitions: string } {
  // In the raiser's order, the function first: Python binds a call's name when it runs.
  const closure = {
    atoms: atoms.map((a) => ({ name: a.name, graph: liftAtom(a.typescript) })),
    exports: [name],
  };
  const [file] = emitClosure(closure, "python", {});
  const module = typeof file?.contents === "string" ? file.contents : "";
  const definitions = module
    .slice(PY_PRELUDE.length)
    .replace(/\n__all__ = .*\n?$/, "")
    .trim();
  return { module, definitions };
}

// ---------------------------------------------------------------------------
// Status table renderer
// ---------------------------------------------------------------------------

function renderTable(rows: FunctionRow[]): string {
  const headers = ["function", "shave", "compile", "round-trip", "notes"];
  const colWidths = headers.map((h) => h.length);
  for (const row of rows) {
    const cells = [row.fn, row.shave, row.compile, row.roundtrip, row.notes];
    for (let i = 0; i < cells.length; i++) {
      // i is bounded by cells.length === headers.length === colWidths.length (always 5).
      // biome-ignore lint/style/noNonNullAssertion: i is always in range; both arrays have length 5
      colWidths[i] = Math.max(colWidths[i]!, (cells[i] as string).length);
    }
  }

  const separator = colWidths.map((w) => "-".repeat(w + 2)).join("+");
  const header = headers.map((h, i) => ` ${h.padEnd(colWidths[i] ?? 0)} `).join("|");

  const lines: string[] = [header, separator];
  for (const row of rows) {
    const cells = [row.fn, row.shave, row.compile, row.roundtrip, row.notes];
    lines.push(cells.map((c, i) => ` ${c.padEnd(colWidths[i] ?? 0)} `).join("|"));
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Python roundtrip implementation
// ---------------------------------------------------------------------------

/** Each top-level function's source text, by name (`ast.get_source_segment`). */
const PY_FUNCTION_SOURCES = `import ast, json, sys
src = sys.stdin.read()
print(json.dumps({n.name: ast.get_source_segment(src, n) for n in ast.parse(src).body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))}))
`;

function functionSources(source: string, python: string): Record<string, string> {
  const out = execFileSync(python, ["-I", "-c", PY_FUNCTION_SOURCES], {
    input: source,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  });
  return JSON.parse(out) as Record<string, string>;
}

async function runRoundtripPython(
  filePath: string,
  outDir: string | undefined,
  logger: Logger,
  python = "python3",
): Promise<number> {
  let content: string;
  try {
    content = readFileSync(filePath, "utf-8");
  } catch (err) {
    logger.error(`error: cannot read file ${filePath}: ${(err as Error).message}`);
    return 1;
  }

  let module: PyNode;
  let sources: Record<string, string>;
  try {
    module = pythonAst(content, python);
    sources = functionSources(content, python);
  } catch (err) {
    logger.error(`error: parse failed for ${filePath}: ${(err as Error).message}`);
    return 2;
  }

  const functions = topLevelFunctions(module);
  if (functions.length === 0) {
    logger.error(`error: no functions found in ${filePath}`);
    return 1;
  }

  if (outDir !== undefined) {
    mkdirSync(outDir, { recursive: true });
  }

  const rows: FunctionRow[] = [];
  let anyReachedRoundtrip = false;

  for (const { name } of functions) {
    const row: FunctionRow = {
      fn: name,
      shave: "pass",
      compile: "skipped",
      roundtrip: "skipped",
      notes: "",
    };

    // The function first, then the helpers its lowering calls (`__divmod`), as `yakcc shave`
    // raises them (DEC-CLI-SHAVE-PY-ROUTE-001).
    let atoms: ReturnType<typeof raisePythonAtoms>;
    try {
      atoms = raisePythonAtoms(module, name);
    } catch (err) {
      row.shave = err instanceof RaiseError ? "refused" : "error";
      row.notes = ((err as Error).message.split("\n")[0] ?? "").slice(0, 60);
      rows.push(row);
      continue;
    }
    const ir = atoms.map((a) => a.typescript).join("\n");

    // The function and its helpers, lowered by the graph's Python backend; a refusal is an error.
    let compiledSource: string;
    let compiledModule: string;
    try {
      ({ definitions: compiledSource, module: compiledModule } = lowerToPython(atoms, name));
      row.compile = "pass";
    } catch (err) {
      row.compile = "error";
      row.notes = (err as Error).message.slice(0, 60);
      rows.push(row);
      continue;
    }

    const originalSource = (sources[name] ?? "").trim();
    const compiledTrimmed = compiledSource.trim();

    if (compiledTrimmed === originalSource) {
      row.roundtrip = "pass";
    } else {
      const origLines = originalSource.split("\n");
      const compLines = compiledTrimmed.split("\n");
      const maxLen = Math.max(origLines.length, compLines.length);
      let diffLines = 0;
      for (let i = 0; i < maxLen; i++) {
        if ((origLines[i] ?? "") !== (compLines[i] ?? "")) diffLines++;
      }
      if (
        origLines.length === compLines.length &&
        compiledTrimmed.replace(/[_a-z][a-z0-9_]*/g, "X") ===
          originalSource.replace(/[_a-z][a-z0-9_]*/g, "X")
      ) {
        row.roundtrip = "clean-but-renamed";
      } else {
        row.roundtrip = `diff (${diffLines} lines)`;
      }
    }
    anyReachedRoundtrip = true;

    if (outDir !== undefined) {
      writeFileSync(join(outDir, `${name}.ir.ts`), ir, "utf-8");
      writeFileSync(join(outDir, `${name}.module.py`), compiledModule, "utf-8");
      const diffText = `--- original\n+++ compiled\n${originalSource}\n---\n${compiledTrimmed}`;
      writeFileSync(join(outDir, `${name}.diff.txt`), diffText, "utf-8");
    }

    rows.push(row);
  }

  logger.log(renderTable(rows));

  return anyReachedRoundtrip ? 0 : 1;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Handler for `yakcc roundtrip <file> [--target <lang>] [--out <dir>]`.
 *
 * @param argv   - Remaining argv after "roundtrip" has been consumed.
 * @param logger - Output sink.
 * @returns Promise<number> — 0 if any function round-tripped, 1 all failed, 2 parse/target error.
 */
export async function roundtrip(argv: ReadonlyArray<string>, logger: Logger): Promise<number> {
  // Use the null-return pattern (same as shave.ts) so TypeScript can narrow
  // `values` to the typed result rather than a union with `{}`.
  const parsed = (() => {
    try {
      return parseArgs({
        args: [...argv],
        options: {
          target: { type: "string" },
          out: { type: "string", short: "o" },
          help: { type: "boolean", short: "h", default: false },
        },
        allowPositionals: true,
        strict: true,
      });
    } catch (err) {
      logger.error(`error: ${(err as Error).message}`);
      return null;
    }
  })();
  if (parsed === null) return 1;
  const { values, positionals } = parsed;

  if (values.help) {
    logger.log(
      "Usage: yakcc roundtrip <file> [--target <ts|python|rust|go>] [--out <dir>]\n" +
        "  Chain shave → compile → diff for every function in <file>.\n" +
        "  Outputs a per-function status table (shave | compile | round-trip | notes).\n" +
        "  .py files use the Python pipeline (default). TS round-trip is not yet wired.\n" +
        "  --target: override extension inference.\n" +
        "  --out <dir>: persist per-function artifacts (<fn>.ir.ts, <fn>.module.py, <fn>.diff.txt).\n" +
        "  Exit 0 if any function round-tripped; 1 if all failed; 2 if file unparseable.",
    );
    return 0;
  }

  const filePath = positionals[0];
  if (filePath === undefined) {
    logger.error("error: missing file argument. Usage: yakcc roundtrip <file>");
    logger.log("Usage: yakcc roundtrip <file> [--target <ts|python|rust|go>] [--out <dir>]");
    return 1;
  }

  const target = inferTarget(filePath, values.target as string | undefined);

  if (target === "python") {
    return runRoundtripPython(filePath, values.out as string | undefined, logger);
  }

  if (target === "ts") {
    logger.error(
      "error: roundtrip --target ts is not wired in this MVP; tracked as #877 follow-up",
    );
    return 1;
  }

  if (target === "rust" || target === "go") {
    const issue = TARGETS_TRACKED[target];
    logger.error(`error: --target ${target} is not yet wired; tracked at #${issue}`);
    return 2;
  }

  // unknown extension + no --target
  if (values.target !== undefined) {
    logger.error(
      `error: unknown --target value: ${String(values.target)}. Must be one of: ts, python, rust, go`,
    );
  } else {
    logger.error(
      "error: cannot infer language from file extension. Use --target to specify: ts, python, rust, or go",
    );
  }
  return 2;
}
