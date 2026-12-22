// SPDX-License-Identifier: Apache-2.0
//
// bench/starter-pack/differential.mjs
//
// The property a starter atom is admitted on (cneckar/yakcc#2348): its emitted TypeScript computes
// what the package's own function computes. The package's function is the definition in its file,
// taken by name from the module as Node runs it (with its own `require`); the atom is the emitted
// closure's export. fast-check draws the arguments from the contract's input types, with a fixed
// seed: both give the same value (deep equality, a function compared as a function), or both throw.
//
// Usage (Node with type stripping, as the emitted file is TypeScript):
//   node differential.mjs <module file> <name> <closure.ts>
// (Node 22.18 or later, which runs the emitted TypeScript by stripping its types.)
// Prints one JSON line: { ok, runs, seed } or { ok: false, why, counterexample }.

import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const [file, name, closure] = process.argv.slice(2);
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const fromCli = createRequire(join(REPO, "packages", "cli", "package.json"));
const RUNS = 200;
const SEED = 2348;

// fast-check is the CLI's own dependency (docs/ATOMS.md: property tests are fast-check tests).
const fc = (await import(pathToFileURL(fromCli.resolve("fast-check")).href)).default;
const ts = fromCli("typescript");

/** The type of each parameter of the root, as its contract gives them. */
function parameterTypes() {
  const text = readFileSync(closure, "utf8");
  // The provenance header's signature line: `//   name(a: T, b?: U): R; effects …`.
  const line = text.match(/^\/\/ {3}[\w$]+\((.*)\): .*; effects /m);
  if (line !== null) {
    const sig = ts.createSourceFile(
      "sig.ts",
      `declare function f(${line[1]}): void;`,
      ts.ScriptTarget.Latest,
      true,
    );
    const f = sig.statements[0];
    if (f !== undefined && ts.isFunctionDeclaration(f) && sig.parseDiagnostics.length === 0)
      return f.parameters.map((p) => ({
        type: p.type ? p.type.getText(sig) : "unknown",
        optional: Boolean(p.questionToken),
        rest: Boolean(p.dotDotDotToken),
      }));
  }
  const sf = ts.createSourceFile("closure.ts", text, ts.ScriptTarget.Latest, true);
  // The declaration of `name` nearest the top: the export itself, or (a root inside a module
  // record) the function the record's binding holds, which carries no types.
  const queue = [...sf.statements];
  while (queue.length > 0) {
    const n = queue.shift();
    if (ts.isFunctionDeclaration(n) && n.name?.text === name)
      return n.parameters.map((p) => ({
        type: p.type ? p.type.getText(sf) : "unknown",
        optional: Boolean(p.questionToken || p.initializer),
        rest: Boolean(p.dotDotDotToken),
      }));
    ts.forEachChild(n, (c) => {
      queue.push(c);
    });
  }
  return undefined;
}

/** The package's definition of `name`, from its module as Node would run it. */
async function original() {
  const source = readFileSync(file, "utf8");
  if (/^\s*(?:import\s*[\w{*"']|export\s)/m.test(source)) {
    // An ES module: a copy beside it (so its imports resolve the same) that exports the binding too.
    const copy = `${file}.differential.mjs`;
    writeFileSync(copy, `${source}\n;export { ${name} as __differential };\n`);
    try {
      return (await import(pathToFileURL(copy).href)).__differential;
    } finally {
      rmSync(copy, { force: true });
    }
  }
  const module = { exports: {} };
  // A CommonJS module's scope, with a `return` of the binding at its end.
  const run = new Function(
    "exports",
    "require",
    "module",
    "__filename",
    "__dirname",
    `${source}\n;return typeof ${name} === "undefined" ? undefined : ${name};`,
  );
  return run(module.exports, createRequire(file), module, file, dirname(file));
}

/** An arbitrary for a parameter: what a caller may pass. */
function parameter(p) {
  if (p.rest) return fc.array(arbitrary(p.type.replace(/\[\]$/, "")), { maxLength: 3 });
  return p.optional ? fc.option(arbitrary(p.type), { nil: undefined }) : arbitrary(p.type);
}

/** An arbitrary for a contract type. */
function arbitrary(type) {
  const t = String(type ?? "unknown").trim();
  if (t.endsWith("[]")) return fc.array(arbitrary(t.slice(0, -2)), { maxLength: 8 });
  if (/^(string|"[^"]*")$/.test(t)) return fc.string({ maxLength: 24 });
  if (t === "integer" || t === "int") return fc.integer();
  if (t === "number" || t === "float" || t === "double") return fc.double();
  if (t === "boolean") return fc.boolean();
  if (t === "null") return fc.constant(null);
  if (t === "undefined" || t === "void") return fc.constant(undefined);
  // Not known: any plain value (JSON-like, with undefined, NaN and -0).
  return fc.anything({ maxDepth: 2, withNullPrototype: false, withBoxedValues: false });
}

/** The realm's built-in prototypes. */
const BUILTIN = new Set(
  Object.getOwnPropertyNames(globalThis)
    .map((k) => globalThis[k])
    .filter((v) => typeof v === "function" && v.prototype !== undefined)
    .map((v) => v.prototype),
);
for (const p of [...BUILTIN]) if (p !== null) BUILTIN.add(Object.getPrototypeOf(p));
BUILTIN.add(Object.getPrototypeOf(Uint8Array.prototype));

/** A value with every function in it replaced by a mark: functions compare by being functions. */
function comparable(value, seen = new Map()) {
  if (typeof value === "function") return "[function]";
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return seen.get(value);
  if (Array.isArray(value)) {
    const out = [];
    seen.set(value, out);
    for (const v of value) out.push(comparable(v, seen));
    return out;
  }
  // A built-in (Map, Date, a typed array, ...) is compared as itself; the package and the emitted
  // closure share the realm's built-ins. An instance of a class each defines for itself (cookie's
  // `NullObject`) cannot share a prototype, so it is compared by its own properties.
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null && BUILTIN.has(proto)) return value;
  const out = {};
  seen.set(value, out);
  for (const k of Object.keys(value)) out[k] = comparable(value[k], seen);
  return out;
}

/** What a call gives: its value (awaited when it is a promise) or the kind of error it throws. */
const outcome = async (f, args, rest) => {
  try {
    const xs = structuredClone(args);
    let value = f(...(rest ? [...xs.slice(0, -1), ...xs.at(-1)] : xs));
    if (value instanceof Promise) value = await value;
    return { value: comparable(value) };
  } catch (e) {
    return { threw: e?.constructor?.name ?? typeof e };
  }
};

const result = await (async () => {
  let a;
  try {
    a = await original();
  } catch (e) {
    return {
      ok: false,
      why: `the package's module does not run alone: ${String(e?.message ?? e).slice(0, 160)}`,
    };
  }
  if (typeof a !== "function") return { ok: false, why: `the package's ${name} is not a function` };
  const m = await import(pathToFileURL(closure).href);
  // The export by the root's name; or the closure's one export, when the registry already held
  // the same atom under another name (content addressing keeps the first).
  const exported = Object.values(m).filter((v) => typeof v === "function");
  const b = m[name] ?? (exported.length === 1 ? exported[0] : undefined);
  if (typeof b !== "function")
    return { ok: false, why: `the emitted closure exports no function ${name}` };
  // With neither a header nor a declaration, as many parameters of unknown type as it declares.
  const params =
    parameterTypes() ??
    Array.from({ length: b.length }, () => ({ type: "unknown", optional: false, rest: false }));
  const rest = params.at(-1)?.rest ?? false;
  const args = fc.tuple(...params.map(parameter));
  let counterexample;
  const check = await fc.check(
    fc.asyncProperty(args, async (xs) => {
      const x = await outcome(a, xs, rest);
      const y = await outcome(b, xs, rest);
      const same =
        "threw" in x
          ? "threw" in y && x.threw === y.threw
          : "value" in y && isDeepStrictEqual(x.value, y.value);
      if (!same) counterexample = { args: xs, package: x, emitted: y };
      return same;
    }),
    { numRuns: RUNS, seed: SEED },
  );
  if (check.failed)
    return {
      ok: false,
      why: "computes otherwise",
      counterexample: JSON.stringify(counterexample).slice(0, 300),
    };
  return { ok: true, runs: RUNS, seed: SEED };
})();
console.log(JSON.stringify(result));
