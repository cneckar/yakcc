// SPDX-License-Identifier: Apache-2.0
/**
 * Running an atom's property tests (DEC-WI954-004): the TypeScript loader they run under, and the
 * runner `emit-atom` gates a store on. `yakcc_check_duplicates` runs a stored atom's tests on a
 * caller's function with the same pieces (#1342 ask 1: each side's tests on the other).
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/** Property-test subprocess timeout in milliseconds (DEC-WI954-014). */
export const PROPERTY_TEST_TIMEOUT_MS = 30_000;

export interface TestRunResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/**
 * Spawn `node --import <loader> proof/tests.fast-check.ts` in `emitDir` (typeScriptLoader).
 *
 * Resolves with the exit code, captured stdout/stderr, and a `timedOut` flag.
 * The child process runs in a clean child process — failures never crash the CLI.
 *
 * DEC-WI954-004, DEC-WI954-008: spawn with cwd=emitDir so relative imports
 * from proof/tests.fast-check.ts resolve correctly (../impl.js → the loader → ../impl.ts).
 */
export function runPropertyTests(
  emitDir: string,
  loader: string,
  testFile: string = join("proof", "tests.fast-check.ts"),
  timeoutMs: number = PROPERTY_TEST_TIMEOUT_MS,
): Promise<TestRunResult> {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath, // node
      ["--import", loader, testFile],
      {
        cwd: emitDir,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env },
      },
    );

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    child.stdout?.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderrChunks.push(chunk));

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, timeoutMs);

    child.on("close", (exitCode) => {
      clearTimeout(timer);
      resolve({
        code: exitCode ?? 1,
        stdout: Buffer.concat(stdoutChunks).toString("utf-8"),
        stderr: Buffer.concat(stderrChunks).toString("utf-8"),
        timedOut,
      });
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({
        code: 1,
        stdout: "",
        stderr: `spawn error: ${err.message}`,
        timedOut: false,
      });
    });
  });
}

/**
 * The `--import` module the property tests run under (DEC-WI954-004): Node module hooks that
 * resolve `../impl.js` to `../impl.ts` and transpile TypeScript with the TypeScript compiler
 * ts-morph carries, a dependency the CLI and this package have anyway. tsx did this, through esbuild, a Go binary:
 * the one path from yakcc's closure to Go (#1517). Passed as `data:` modules, so the loader is the
 * same run from `src` or from `dist`. Null if the compiler cannot be found, which the caller treats
 * as a test-execution failure (exit 5).
 */
export function typeScriptLoader(): string | null {
  let tsMorph: string;
  try {
    tsMorph = pathToFileURL(createRequire(import.meta.url).resolve("ts-morph")).href;
  } catch {
    return null;
  }
  const hooks = `
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import tsMorph from ${JSON.stringify(tsMorph)};
const ts = tsMorph.ts;
const relative = (s) => s.startsWith("./") || s.startsWith("../") || s.startsWith("/") || s.startsWith("file:");
export async function resolve(specifier, context, next) {
  if (relative(specifier) && specifier.endsWith(".js") && context.parentURL !== undefined) {
    const js = new URL(specifier, context.parentURL);
    const ts = new URL(specifier.slice(0, -3) + ".ts", context.parentURL);
    if (!existsSync(fileURLToPath(js)) && existsSync(fileURLToPath(ts)))
      return { url: ts.href, shortCircuit: true };
  }
  return next(specifier, context);
}
export async function load(url, context, next) {
  if (url.startsWith("file:") && /\.[cm]?ts$/.test(url)) {
    const fileName = fileURLToPath(url);
    const source = ts.transpileModule(readFileSync(fileName, "utf8"), {
      fileName,
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    return { format: "module", source, shortCircuit: true };
  }
  return next(url, context);
}
`;
  const register = `import { register } from "node:module"; register(${JSON.stringify(`data:text/javascript,${encodeURIComponent(hooks)}`)});`;
  return `data:text/javascript,${encodeURIComponent(register)}`;
}

/** What running an atom's property tests on other code found. */
export type AtomTestResult =
  | { readonly ran: true; readonly passed: boolean; readonly detail?: string }
  | { readonly ran: false; readonly reason: string };

/**
 * Run a stored atom's property tests on a caller's function (#1342 ask 1): the caller's code is
 * written as the atom's `impl.ts` (its function exported under the atom's name) beside the atom's
 * stored test files, in a scratch folder under `workDir`, so the tests' own imports (fast-check)
 * resolve as the project's do. The folder is removed after.
 */
export async function runAtomTestsOn(opts: {
  /** The atom's stored artifacts: test files by manifest path. */
  readonly artifacts: ReadonlyMap<string, Uint8Array>;
  /** Paths among the artifacts that are property tests (manifest kind `property_tests`). */
  readonly testPaths: readonly string[];
  /** The atom's function name, as its tests import it. */
  readonly atomName: string;
  /** The caller's source, and the name of its function. */
  readonly code: string;
  readonly callerName: string;
  /** Where to make the scratch folder: inside the project, for module resolution. */
  readonly workDir: string;
  readonly timeoutMs?: number;
}): Promise<AtomTestResult> {
  const ts = opts.testPaths.filter((p) => /\.[cm]?ts$/.test(p) && opts.artifacts.has(p));
  if (ts.length === 0)
    return { ran: false, reason: "the atom stores no TypeScript property tests" };
  const loader = typeScriptLoader();
  if (loader === null) return { ran: false, reason: "no TypeScript compiler to run the tests" };
  mkdirSync(opts.workDir, { recursive: true });
  const dir = mkdtempSync(join(opts.workDir, "dup-tests-"));
  try {
    // The tests import the atom's name from ../impl.js: export the caller's function under it.
    const exported = new RegExp(
      `^\\s*export\\s+(?:async\\s+)?function\\s+${opts.atomName}\\b`,
      "m",
    ).test(opts.code);
    const code =
      opts.callerName !== opts.atomName
        ? `${opts.code}\nexport { ${opts.callerName} as ${opts.atomName} };\n`
        : exported
          ? opts.code
          : `${opts.code}\nexport { ${opts.atomName} };\n`;
    writeFileSync(join(dir, "impl.ts"), code);
    for (const p of ts) {
      const target = join(dir, "proof", p);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, opts.artifacts.get(p) as Uint8Array);
    }
    for (const p of ts) {
      const r = await runPropertyTests(dir, loader, join("proof", p), opts.timeoutMs);
      if (r.timedOut) return { ran: true, passed: false, detail: `${p}: timed out` };
      if (r.code !== 0)
        return {
          ran: true,
          passed: false,
          detail: `${p}: ${(r.stderr || r.stdout).trim().split("\n").slice(0, 6).join("\n").slice(0, 600)}`,
        };
    }
    return { ran: true, passed: true };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
