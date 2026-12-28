// SPDX-License-Identifier: Apache-2.0
//
// bench/starter-pack/differential.mjs
//
// The property a starter atom is admitted on (cneckar/yakcc#2348): its emitted TypeScript computes
// what the package's own function computes. The package's function is the one it publishes: the
// root's file loaded as a user loads it (`require` or `import`) and its export by the root's name
// (the steward's ruling of 01:05 UTC 12-23 on #1667). A file that exports no such function is not
// loadable, and the root is not admitted. The definition in the file's source, run with its
// module, is still compared as a weaker check (`sourceCheck`), which decides nothing. The atom is
// the emitted closure's export. fast-check draws the arguments from the contract's input types, with a fixed
// seed: both give the same value (deep equality, a function compared as a function), or both throw
// an error of the same kind with the same message. An error is known by its constructor's name and
// its message wherever it is compared or counted (the steward's ruling of 19:45 UTC 12-28 on
// #1667): two functions whose errors say different things do not agree. The one exception is an
// error the engine raises (`engineMessage`), whose message quotes how the code is written (`op is
// not iterable` for a destructuring, `op[Symbol.iterator] is not a function` for the protocol it
// stands for): two such errors of one kind agree whatever they quote, as the emit may write the
// same operation another way.
//
// The property must exercise the function (the steward's ruling of 21:30 UTC 12-21 on #2348): a
// call exercises it when neither side throws and its result is not the most frequent result of
// the run (a validator answering `false` 190 times and `true` 10 times exercises it 10 times).
// Where the arguments drawn from the types exercise it fewer than EXERCISED times, the property
// runs again with arguments seeded from the package's own examples: the literal arguments of calls
// to the function in the pinned tarball's README code blocks, test files and `@example`
// documentation comments, and mutations of them
// (a character inserted, removed or replaced, a prefix, a number moved), mixed with typed ones.
// Nothing is written for the pack. Both runs must agree; the count is the run's that decides.
// Once the property has passed, a further run draws each parameter from the string and number
// literals the closure compares it (or a field of it) with, or switches on (`literalSeeds`; the
// steward's rulings of 06:45 and 07:40 UTC 12-25 on #1667): the two must agree on every call.
//
// Usage (Node with type stripping, as the emitted file is TypeScript):
//   node differential.mjs <module file> <name> <closure.ts> [<declared parameters as JSON>]
// (the declared parameters, [{ type, optional, rest }], come from surface.mjs: the arguments are
// drawn from them in place of the contract's types)
// (Node 22.18 or later, which runs the emitted TypeScript by stripping its types.)
// Prints one JSON line: { ok, runs, seed, exercised, typed, seeded?, examples } or
// { ok: false, why, counterexample, exercised? }, with `reference: "published"` and the weaker
// check's verdict `sourceCheck` ("agrees", "differs", "does not run alone", "not a function"), or
// { ok: false, loadable: false, why } when the file exports no function of the root's name.

import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const [file, name, closure, declaredJson] = process.argv.slice(2);
/**
 * The declared parameter types (the surface stage's, from bundled declarations or @types), if any:
 * `{ params, returns }`, `{ overloads }`, or (as written before) the parameters alone.
 */
const declaredGiven = declaredJson === undefined ? undefined : JSON.parse(declaredJson);
const declared = Array.isArray(declaredGiven?.params) ? declaredGiven.params : declaredGiven;
/** The declared return type, when there is one signature. */
const declaredReturns =
  typeof declaredGiven?.returns === "string" ? declaredGiven.returns : undefined;
/** Each overload's declared return type, in order, when the declaration is overloaded. */
const overloadReturns = Array.isArray(declaredGiven?.overloadReturns)
  ? declaredGiven.overloadReturns
  : undefined;
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
/**
 * Each call's arguments and the emitted atom's outcome, in order, when YAKCC_DIFFERENTIAL_LOG=1:
 * the machine stage (`machine.mjs`) compares them across time zones and locales.
 */
const LOG = process.env.YAKCC_DIFFERENTIAL_LOG === "1" ? [] : undefined;
const fromCli = createRequire(join(REPO, "packages", "cli", "package.json"));
/**
 * The calls each run of the property makes: 200, the pack's. A harness may give another budget in
 * YAKCC_DIFFERENTIAL_RUNS (B29's experiment admission draws up to 2,000, cneckar/yakcc#2793); the
 * floor of exercising calls, EXERCISED, is the same whatever the budget.
 */
const RUNS = budget(process.env.YAKCC_DIFFERENTIAL_RUNS);
const SEED = 2348;
/** The exercising calls admission needs, of RUNS. */
const EXERCISED = 50;
/** A budget of calls given as a whole number of at least EXERCISED, or the pack's 200. */
function budget(given) {
  if (given === undefined || given === "") return 200;
  const n = Number(given);
  if (!Number.isInteger(n) || n < 50)
    throw new Error(`YAKCC_DIFFERENTIAL_RUNS must be a whole number of at least 50, not ${given}`);
  return n;
}
/** The event loop's turns a call that answers through a callback is waited for (overloads only). */
const SETTLE = 20;

// fast-check is the CLI's own dependency (docs/ATOMS.md: property tests are fast-check tests).
const fc = (await import(pathToFileURL(fromCli.resolve("fast-check")).href)).default;
const ts = fromCli("typescript");

/**
 * The regular expressions the function tests its input against, from its own emitted source (the
 * steward's ruling of 06:55 UTC 12-22 on #2348: evidence in the function's own source, not inputs
 * written for the pack): each regular expression in the closure (a literal, or `RegExp` of constant text), when the closure tests or
 * matches with one (`.test`, `.exec`, `.match`, `.matchAll`, `.search`). Strings are drawn from
 * them as well as at random, so a validator's accepting path is reached.
 */
function patterns() {
  const text = readFileSync(closure, "utf8");
  const sf = ts.createSourceFile("closure.ts", text, ts.ScriptTarget.Latest, true);
  const found = [];
  let tests = false;
  const visit = (n) => {
    if (ts.isRegularExpressionLiteral(n)) found.push(n.text);
    // `new RegExp("…", "…")` or `RegExp("…")` with constant text, as the emit writes some.
    if (
      (ts.isNewExpression(n) || ts.isCallExpression(n)) &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === "RegExp" &&
      n.arguments !== undefined &&
      n.arguments.length >= 1 &&
      n.arguments.every((a) => ts.isStringLiteralLike(a))
    )
      found.push(`/${n.arguments[0].text}/${n.arguments[1]?.text ?? ""}`);
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      ["test", "exec", "match", "matchAll", "search"].includes(n.expression.name.text)
    )
      tests = true;
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (!tests) return [];
  const out = [];
  for (const literal of new Set(found)) {
    const end = literal.lastIndexOf("/");
    // A global or sticky flag keeps state between calls; the pattern is what is drawn from.
    const flags = literal.slice(end + 1).replace(/[gyi]/g, "");
    try {
      const re = new RegExp(literal.slice(1, end), flags);
      // fast-check builds the generator from the pattern; one it cannot read is left out.
      fc.sample(fc.stringMatching(re), { numRuns: 1, seed: SEED });
      out.push(fc.stringMatching(re));
    } catch {}
  }
  return out;
}
const PATTERNS = patterns();
/**
 * A string, at random or (when the function tests against patterns) drawn from one of them, three
 * times in four: a random string takes the one path that rejects it, and a function of two such
 * strings reaches its accepting paths only when both match.
 */
const stringArbitrary = () =>
  PATTERNS.length === 0
    ? fc.string({ maxLength: 24 })
    : fc.oneof(
        { weight: 1, arbitrary: fc.string({ maxLength: 24 }) },
        { weight: 3, arbitrary: fc.oneof(...PATTERNS) },
      );

/**
 * The literals the function compares its input with (the steward's rulings of 06:45 and 07:40 UTC
 * 12-25 on #1667: a random string is never one of a function's own case labels, so `serialize`'s
 * `sameSite: "none"` was never drawn). Each string or number literal the closure compares a value
 * against (`===`, `!==`, `==`, `!=`, `<`, `<=`, `>`, `>=`) or switches on (`case "none":`) is
 * traced back to the root's parameter, or the field of a parameter, it is compared with, through
 * the root's own `const`/`let` bindings, a conditional's arms, and `.toLowerCase()`-like calls. A
 * `typeof` test's string is a type's name, not a value, and is not one. A literal that traces to no
 * parameter (compared in a helper on its own parameters) is kept loose, for every parameter that
 * may take one of its kind. A number is seeded with its neighbours, so a bound is drawn on both
 * sides. Evidence from the function's own source, as the patterns are; nothing is written for the
 * pack.
 */
function literalSeeds() {
  const text = readFileSync(closure, "utf8");
  const sf = ts.createSourceFile("closure.ts", text, ts.ScriptTarget.Latest, true);
  const exported = (n) =>
    (ts.getCombinedModifierFlags(n) & ts.ModifierFlags.Export) !== 0 ||
    (ts.isVariableDeclaration(n) &&
      (ts.getCombinedModifierFlags(n.parent.parent) & ts.ModifierFlags.Export) !== 0);
  // The root: the exported function of its name, else the file's one exported function.
  const fns = [];
  const findFns = (n) => {
    if (ts.isFunctionDeclaration(n) && n.name !== undefined)
      fns.push([n.name.text, n, exported(n)]);
    if (
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.initializer !== undefined &&
      (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))
    )
      fns.push([n.name.text, n.initializer, exported(n)]);
    ts.forEachChild(n, findFns);
  };
  findFns(sf);
  const ex = fns.filter(([, , e]) => e);
  const root = (ex.find(([n]) => n === name) ?? (ex.length === 1 ? ex[0] : undefined))?.[1];
  const params = new Map();
  const destructured = new Map();
  root?.parameters.forEach((p, i) => {
    if (ts.isIdentifier(p.name)) params.set(p.name.text, i);
    else if (ts.isObjectBindingPattern(p.name))
      for (const e of p.name.elements)
        if (ts.isIdentifier(e.name))
          destructured.set(e.name.text, {
            param: i,
            field: e.propertyName !== undefined ? e.propertyName.getText(sf) : e.name.text,
          });
  });
  // The bindings each name is given in the root: its initializer and the values assigned to it.
  const given = new Map();
  const collect = (n) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer !== undefined)
      given.set(n.name.text, [...(given.get(n.name.text) ?? []), n.initializer]);
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(n.left)
    )
      given.set(n.left.text, [...(given.get(n.left.text) ?? []), n.right]);
    ts.forEachChild(n, collect);
  };
  if (root !== undefined) collect(root);
  const VALUE_CALLS = new Set([
    "toLowerCase",
    "toUpperCase",
    "toLocaleLowerCase",
    "toLocaleUpperCase",
    "trim",
    "trimStart",
    "trimEnd",
    "toString",
    "valueOf",
    "normalize",
  ]);
  /** The parameters (and fields) an expression's value comes from. */
  const trace = (given0, depth = 0, seen = new Set()) => {
    if (depth > 8) return [];
    let e = given0;
    while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e))
      e = e.expression;
    if (ts.isIdentifier(e)) {
      if (params.has(e.text)) return [{ param: params.get(e.text) }];
      if (destructured.has(e.text)) return [destructured.get(e.text)];
      if (seen.has(e.text)) return [];
      seen.add(e.text);
      return (given.get(e.text) ?? []).flatMap((v) => trace(v, depth + 1, seen));
    }
    if (ts.isConditionalExpression(e))
      return [...trace(e.whenTrue, depth + 1, seen), ...trace(e.whenFalse, depth + 1, seen)];
    if (
      ts.isBinaryExpression(e) &&
      [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(
        e.operatorToken.kind,
      )
    )
      return [...trace(e.left, depth + 1, seen), ...trace(e.right, depth + 1, seen)];
    if (
      ts.isCallExpression(e) &&
      ts.isPropertyAccessExpression(e.expression) &&
      VALUE_CALLS.has(e.expression.name.text)
    )
      return trace(e.expression.expression, depth + 1, seen);
    if (
      ts.isCallExpression(e) &&
      ts.isIdentifier(e.expression) &&
      ["String", "Number"].includes(e.expression.text) &&
      e.arguments.length === 1
    )
      return trace(e.arguments[0], depth + 1, seen);
    const field = ts.isPropertyAccessExpression(e)
      ? e.name.text
      : ts.isElementAccessExpression(e) && ts.isStringLiteralLike(e.argumentExpression)
        ? e.argumentExpression.text
        : undefined;
    if (field !== undefined && field !== "length")
      return trace(e.expression, depth + 1, seen)
        .filter((t) => t.field === undefined)
        .map((t) => ({ param: t.param, field }));
    return [];
  };
  const constantOf = (given0) => {
    let e = given0;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (ts.isStringLiteralLike(e)) return e.text;
    if (ts.isNumericLiteral(e)) return Number(e.text);
    if (
      ts.isPrefixUnaryExpression(e) &&
      e.operator === ts.SyntaxKind.MinusToken &&
      ts.isNumericLiteral(e.operand)
    )
      return -Number(e.operand.text);
    return undefined;
  };
  const isTypeof = (given0) => {
    let e = given0;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    return ts.isTypeOfExpression(e);
  };
  const COMPARE = new Set([
    ts.SyntaxKind.EqualsEqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsEqualsToken,
    ts.SyntaxKind.EqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsToken,
    ts.SyntaxKind.LessThanToken,
    ts.SyntaxKind.LessThanEqualsToken,
    ts.SyntaxKind.GreaterThanToken,
    ts.SyntaxKind.GreaterThanEqualsToken,
  ]);
  const byParam = new Map();
  const loose = new Set();
  const add = (value, against) => {
    const values = typeof value === "number" ? [value, value - 1, value + 1] : [value];
    const targets = against === undefined || isTypeof(against) ? undefined : trace(against);
    if (against !== undefined && isTypeof(against)) return;
    if (targets === undefined || targets.length === 0) {
      for (const v of values) loose.add(v);
      return;
    }
    for (const t of targets) {
      const at = byParam.get(t.param) ?? { values: new Set(), fields: new Map() };
      byParam.set(t.param, at);
      const into =
        t.field === undefined
          ? at.values
          : (at.fields.get(t.field) ?? at.fields.set(t.field, new Set()).get(t.field));
      for (const v of values) into.add(v);
    }
  };
  const visit = (n) => {
    if (ts.isBinaryExpression(n) && COMPARE.has(n.operatorToken.kind)) {
      const l = constantOf(n.left);
      const r = constantOf(n.right);
      if (l !== undefined && r === undefined) add(l, n.right);
      else if (r !== undefined && l === undefined) add(r, n.left);
    }
    if (ts.isSwitchStatement(n))
      for (const c of n.caseBlock.clauses)
        if (ts.isCaseClause(c)) {
          const v = constantOf(c.expression);
          if (v !== undefined) add(v, n.expression);
        }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { byParam, loose: [...loose] };
}
const LITERALS = literalSeeds();
/** How many literals the closure compares with: traced to a parameter or field, and loose. */
const literalCount = () =>
  [...LITERALS.byParam.values()].reduce(
    (n, at) => n + at.values.size + [...at.fields.values()].reduce((m, f) => m + f.size, 0),
    0,
  ) + LITERALS.loose.length;
/** Whether a parameter of type `t` may be given a value of `v`'s kind. */
const takes = (t, v) => {
  const ts_ = String(t);
  if (/^(unknown|any)$/.test(ts_)) return true;
  return typeof v === "string"
    ? /\bstring\b|^".*"$|^'.*'$/.test(ts_) || ts_.split("|").some((u) => /^\s*["']/.test(u))
    : /\b(number|integer|int|float|double)\b/.test(ts_);
};
/**
 * A parameter's arbitrary with the literals it is compared with mixed in, two times in three: the
 * value itself, and a record of the fields it is compared on (merged into what its type draws, when
 * that is an object). The arbitrary of a parameter compared with nothing is its own.
 */
function seededParameter(p, i) {
  const base = parameter(p);
  if (p.rest) return base;
  const at = LITERALS.byParam.get(i);
  const values = [
    ...(at?.values ?? []),
    ...LITERALS.loose.filter((v) => takes(p.type, v) && !(at?.values.has(v) ?? false)),
  ].filter((v) => takes(p.type, v) || at?.values.has(v));
  const fields = at === undefined ? [] : [...at.fields];
  const seeds = [];
  if (values.length > 0) seeds.push(fc.constantFrom(...values));
  if (fields.length > 0) {
    const record = fc.record(
      Object.fromEntries(fields.map(([f, vs]) => [f, fc.constantFrom(...vs)])),
      { requiredKeys: [] },
    );
    seeds.push(
      fc
        .tuple(arbitrary(p.type), record)
        .map(([b, r]) =>
          typeof b === "object" && b !== null && !Array.isArray(b) ? { ...b, ...r } : r,
        ),
    );
  }
  if (seeds.length === 0) return base;
  return fc.oneof({ weight: 1, arbitrary: base }, { weight: 2, arbitrary: fc.oneof(...seeds) });
}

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

/**
 * Whether Node runs a file as an ES module: by its extension (`.mjs`, `.cjs`), else by the nearest
 * `package.json`'s `type`; a `.js` file with neither is read by what it holds (an `import` or
 * `export` statement), as a bundler would.
 */
function isModule(path, source) {
  if (path.endsWith(".mjs")) return true;
  if (path.endsWith(".cjs")) return false;
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    const pkg = join(dir, "package.json");
    if (existsSync(pkg)) {
      const type = JSON.parse(readFileSync(pkg, "utf8")).type;
      if (type === "module") return true;
      if (type === "commonjs") return false;
      break;
    }
    if (dirname(dir) === dir) break;
  }
  return /^\s*(?:import\s*[\w{*"']|export\s)/m.test(source);
}

/**
 * The package's published function (the steward's ruling of 01:05 UTC 12-23 on #1667): the root's
 * file loaded as a user loads it, `require` for CommonJS and `import` for an ES module, and the
 * function it exports under the root's name, or the module itself where the module is that
 * function (`module.exports = hash`, an ES module's default). Undefined where the file exports no
 * such function: the root is not reachable as an export.
 */
async function published() {
  const source = readFileSync(file, "utf8");
  const path = resolve(file);
  const m = isModule(path, source)
    ? await import(pathToFileURL(path).href)
    : createRequire(path)(path);
  const named = (v) => typeof v === "function" && v.name === name;
  if (typeof m?.[name] === "function") return m[name];
  if (named(m)) return m;
  if (typeof m?.default?.[name] === "function") return m.default[name];
  if (named(m?.default)) return m.default;
  // Exported under another name (`exports.parse = querystring`): the one exported function that is
  // this declaration, by its own name.
  const others = [m, m?.default]
    .filter((o) => o !== null && (typeof o === "object" || typeof o === "function"))
    .flatMap((o) => Object.values(o))
    .filter(named);
  return new Set(others).size === 1 ? others[0] : undefined;
}

/**
 * The definition of `name` in the root's own source, run with its module (the reference before
 * the ruling of 01:05 UTC 12-23): a weaker check, kept beside the published function's and
 * reported apart. It does not decide admission.
 */
async function original() {
  const source = readFileSync(file, "utf8");
  if (isModule(file, source)) {
    // An ES module: a copy beside it (so its imports resolve the same) that exports the binding too.
    const copy = `${file}.differential.mjs`;
    writeFileSync(copy, `${source}\n;export { ${name} as __differential };\n`);
    try {
      return (await import(pathToFileURL(copy).href)).__differential;
    } finally {
      rmSync(copy, { force: true });
    }
  }
  // A CommonJS module's scope, with a `return` of the binding at its end.
  const ran = runCommonJs(
    `${source}\n;return typeof ${name} === "undefined" ? undefined : ${name};`,
  );
  const top = ran.value;
  if (typeof top === "function") return top;
  // A UMD factory that writes `exports.name = name`: the module's own export of that name.
  const exported = ran.module.exports?.[name];
  if (typeof exported === "function") return exported;
  // Declared inside a function the module calls at once (an IIFE or a UMD factory, which the
  // shave reads as the module): the one declaration of the name in statement position is captured
  // where it stands, when the module runs.
  const declaration = new RegExp(
    `(^|[;{}\\n])(\\s*)function\\s+${name.replace(/\$/g, "\\$")}\\s*\\(`,
    "g",
  );
  const found = [...source.matchAll(declaration)];
  if (found.length !== 1) return top;
  const at = found[0].index + found[0][1].length + found[0][2].length;
  return runCommonJs(
    `var __differential;\n${source.slice(0, at)}__differential = ${name};${source.slice(at)}\n;return __differential;`,
  ).value;
}

/** A CommonJS module's body, run as Node runs the file: what it returns, and its module. */
function runCommonJs(body) {
  const module = { exports: {} };
  const run = new Function("exports", "require", "module", "__filename", "__dirname", body);
  return { value: run(module.exports, createRequire(file), module, file, dirname(file)), module };
}

/** An arbitrary for a parameter: what a caller may pass. */
function parameter(p) {
  if (p.rest) return fc.array(arbitrary(p.type.replace(/\[\]$/, "")), { maxLength: 3 });
  return p.optional ? fc.option(arbitrary(p.type), { nil: undefined }) : arbitrary(p.type);
}

/** The return type of a function type `(…) => R` (its parameters in balanced parentheses), if it is one. */
function functionType(t) {
  if (!t.startsWith("(")) return undefined;
  let depth = 0;
  for (let i = 0; i < t.length; i++) {
    if ("([{<".includes(t[i])) depth++;
    else if (")]}>".includes(t[i]) && !(t[i] === ">" && t[i - 1] === "=")) depth--;
    if (depth === 0) {
      const rest = t.slice(i + 1).trim();
      return rest.startsWith("=>") ? rest.slice(2).trim() : undefined;
    }
  }
  return undefined;
}

/** The parts of a type at its top level split on `sep` (outside brackets, braces and quotes). */
function topLevel(t, sep) {
  const parts = [];
  let depth = 0;
  let quote;
  let start = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (quote !== undefined) {
      if (c === quote && t[i - 1] !== "\\") quote = undefined;
    } else if (c === '"' || c === "'") quote = c;
    else if ("([{<".includes(c)) depth++;
    else if (")]}>".includes(c) && !(c === ">" && t[i - 1] === "=")) depth--;
    else if (depth === 0 && c === sep) {
      parts.push(t.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(t.slice(start).trim());
  return parts.filter((x) => x.length > 0);
}

/**
 * An arbitrary for a type as a contract or a declaration writes it: primitives, literal types,
 * unions, arrays, `bigint`, byte arrays. A name the arbitrary does not know (an options interface)
 * is any plain value, with `undefined` often, as a caller leaves options out.
 */
function arbitrary(type) {
  const t = String(type ?? "unknown").trim();
  // A function type, `(a0: T, a1: U) => R`: a function of its arguments to an R, the same for the
  // same arguments (fast-check's `func`), so both sides of the property get one function.
  const fn = functionType(t);
  if (fn !== undefined) return fc.func(arbitrary(fn));
  const union = topLevel(t, "|");
  if (union.length > 1) return fc.oneof(...union.map(arbitrary));
  if (/^\(.*\)$/.test(t) && topLevel(t.slice(1, -1), "|").length > 0 && !t.includes("=>"))
    return arbitrary(t.slice(1, -1));
  if (t.endsWith("[]")) return fc.array(arbitrary(t.slice(0, -2)), { maxLength: 8 });
  const generic = /^(?:readonly\s+)?(?:Array|ReadonlyArray)<(.*)>$/.exec(t);
  if (generic !== null) return fc.array(arbitrary(generic[1]), { maxLength: 8 });
  if (/^"(?:[^"\\]|\\.)*"$/.test(t) || /^'(?:[^'\\]|\\.)*'$/.test(t))
    return fc.constant(
      JSON.parse(t.startsWith("'") ? `"${t.slice(1, -1).replace(/"/g, '\\"')}"` : t),
    );
  if (/^-?\d+(\.\d+)?$/.test(t)) return fc.constant(Number(t));
  if (t === "true" || t === "false") return fc.constant(t === "true");
  if (t === "string") return stringArbitrary();
  if (t === "integer" || t === "int") return fc.integer();
  // Small integers as often as wide ones: an index, a count or a length is most often small.
  if (t === "number" || t === "float" || t === "double")
    return fc.oneof(
      fc.integer({ min: -2, max: 16 }),
      fc.integer({ min: -1e6, max: 1e6 }),
      fc.double(),
    );
  if (t === "bigint") return fc.bigInt({ min: -(2n ** 70n), max: 2n ** 70n });
  if (t === "boolean") return fc.boolean();
  if (t === "null") return fc.constant(null);
  if (t === "undefined" || t === "void") return fc.constant(undefined);
  // Bytes, with or without the buffer type TypeScript 5.7 writes after it (`Uint8Array<ArrayBufferLike>`).
  if (/^(?:Uint8Array|Buffer)(?:<[\w\s|]*>)?$/.test(t)) return fc.uint8Array({ maxLength: 32 });
  if (/^Uint8ClampedArray(?:<[\w\s|]*>)?$/.test(t))
    return fc.uint8Array({ maxLength: 32 }).map((xs) => new Uint8ClampedArray(xs));
  // An object literal type, `{ "a": T; "b"?: U }`, as the surface stage writes a declared
  // interface out: a record of its properties, an optional one left out at times.
  if (t.startsWith("{") && t.endsWith("}")) {
    const fields = {};
    const optional = [];
    for (const part of topLevel(t.slice(1, -1), ";")) {
      const m = /^("(?:[^"\\]|\\.)*"|[\w$]+)(\??):\s*([\s\S]*)$/.exec(part);
      if (m === null) continue;
      const k = m[1].startsWith('"') ? JSON.parse(m[1]) : m[1];
      fields[k] = arbitrary(m[3]);
      if (m[2] === "?") optional.push(k);
    }
    const required = Object.keys(fields).filter((k) => !optional.includes(k));
    return fc.record(fields, { requiredKeys: required });
  }
  // A key (a type parameter bounded by `PropertyKey`, as the surface stage writes it): drawn from
  // a small set, so that a lookup of one in a map drawn the same way finds something.
  if (t === "PropertyKey") return fc.constantFrom("a", "b", "c", "d");
  // A map or a set, of entries or elements of the types it holds.
  const map = /^Map<(.*)>$/.exec(t);
  if (map !== null) {
    const [k, v] = topLevel(map[1], ",");
    if (k !== undefined && v !== undefined)
      return fc
        .array(fc.tuple(arbitrary(k), arbitrary(v)), { maxLength: 6 })
        .map((entries) => new Map(entries));
  }
  const set = /^Set<(.*)>$/.exec(t);
  if (set !== null) return fc.array(arbitrary(set[1]), { maxLength: 6 }).map((xs) => new Set(xs));
  const arrayLike = /^(?:ArrayLike|Iterable)<(.*)>$/.exec(t);
  if (arrayLike !== null) return fc.array(arbitrary(arrayLike[1]), { maxLength: 8 });
  const record = /^Record<string,\s*(.*)>$/.exec(t);
  if (record !== null)
    return fc.dictionary(fc.string({ maxLength: 8 }), arbitrary(record[1]), { maxKeys: 4 });
  if (/^[A-Z][\w.]*(<.*>)?$/.test(t))
    return fc.oneof(
      { weight: 2, arbitrary: fc.constant(undefined) },
      {
        weight: 1,
        arbitrary: fc.anything({ maxDepth: 2, withNullPrototype: false, withBoxedValues: false }),
      },
    );
  // Not known: any plain value (JSON-like, with undefined, NaN and -0), or a string the
  // function's patterns match.
  const anything = fc.anything({ maxDepth: 2, withNullPrototype: false, withBoxedValues: false });
  return PATTERNS.length === 0 ? anything : fc.oneof(anything, fc.oneof(...PATTERNS));
}

/** The package's directory: the nearest one up from the module with a package.json. */
function packageDir() {
  let dir = dirname(file);
  while (!existsSync(join(dir, "package.json")) && dirname(dir) !== dir) dir = dirname(dir);
  return dir;
}

/** The value of a literal expression (strings, numbers, booleans, null, arrays and objects of them), or NONE. */
const NONE = Symbol("none");
function literal(n) {
  if (ts.isParenthesizedExpression(n)) return literal(n.expression);
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text;
  if (ts.isNumericLiteral(n)) return Number(n.text);
  if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.MinusToken) {
    const v = literal(n.operand);
    return typeof v === "number" ? -v : NONE;
  }
  if (n.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (n.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (n.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isIdentifier(n) && n.text === "undefined") return undefined;
  if (ts.isArrayLiteralExpression(n)) {
    const out = n.elements.map(literal);
    return out.includes(NONE) ? NONE : out;
  }
  if (ts.isObjectLiteralExpression(n)) {
    const out = {};
    for (const p of n.properties) {
      if (!ts.isPropertyAssignment(p)) return NONE;
      const key = ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) ? p.name.text : undefined;
      const v = literal(p.initializer);
      if (key === undefined || v === NONE) return NONE;
      out[key] = v;
    }
    return out;
  }
  return NONE;
}

/**
 * The package's own examples of calling `name`: the literal argument lists of calls to it (by
 * itself or as a member, `x.name(...)`) in the pinned tarball's README code blocks and the
 * JavaScript or TypeScript files under a test, spec or example folder or named so, and the
 * `@example` blocks of the documentation comments in its other JavaScript and declaration files.
 */
function examples() {
  const dir = packageDir();
  const texts = [];
  const walk = (d, depth) => {
    for (const e of readdirSync(d)) {
      if (e === "node_modules") continue;
      const p = join(d, e);
      if (statSync(p).isDirectory()) {
        if (depth < 4) walk(p, depth + 1);
        continue;
      }
      const rel = p.slice(dir.length + 1);
      if (/^readme(\.\w+)?$/i.test(e)) {
        for (const m of readFileSync(p, "utf8").matchAll(/```[\w-]*\n([\s\S]*?)```/g))
          texts.push(m[1]);
      } else if (
        /\.(c|m)?[jt]s$/.test(e) &&
        /(^|\/)(tests?|spec|__tests__|examples?)(\/|$)|\.(test|spec)\.|(^|\/)(test|example)s?\.[cm]?[jt]s$/i.test(
          rel,
        )
      ) {
        texts.push(readFileSync(p, "utf8"));
      } else if (/\.(c|m)?[jt]s$/.test(e)) {
        // The package's documentation comments: each `@example` block, to the next tag or the end
        // of its comment, with the comment's leading `*` taken off.
        for (const c of readFileSync(p, "utf8").matchAll(/\/\*\*([\s\S]*?)\*\//g))
          for (const m of c[1].matchAll(/@example\b([\s\S]*?)(?=\n\s*\*\s*@\w|$)/g))
            texts.push(
              m[1]
                .split("\n")
                .map((l) => l.replace(/^\s*\* ?/, ""))
                .join("\n")
                .replace(/```[\w-]*/g, ""),
            );
      }
    }
  };
  walk(dir, 0);
  const found = new Map();
  for (const text of texts) {
    const sf = ts.createSourceFile("x.ts", text, ts.ScriptTarget.Latest, true);
    const visit = (n) => {
      if (ts.isCallExpression(n)) {
        const callee = n.expression;
        const called = ts.isIdentifier(callee)
          ? callee.text
          : ts.isPropertyAccessExpression(callee)
            ? callee.name.text
            : undefined;
        if (called === name) {
          const args = n.arguments.map(literal);
          if (!args.includes(NONE) && args.length > 0) found.set(JSON.stringify(args), args);
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return [...found.values()];
}

/** An arbitrary that mutates a value a little: what the examples' neighborhood holds. */
function mutated(value) {
  if (typeof value === "string")
    return fc.oneof(
      fc.constant(value),
      fc
        .tuple(fc.nat(value.length), fc.string({ minLength: 1, maxLength: 1 }))
        .map(([i, c]) => value.slice(0, i) + c + value.slice(i)),
      fc.nat(Math.max(0, value.length - 1)).map((i) => value.slice(0, i) + value.slice(i + 1)),
      fc
        .tuple(fc.nat(Math.max(0, value.length - 1)), fc.string({ minLength: 1, maxLength: 1 }))
        .map(([i, c]) => value.slice(0, i) + c + value.slice(i + 1)),
      fc.nat(value.length).map((i) => value.slice(0, i)),
    );
  if (typeof value === "number")
    return fc.oneof(
      fc.constant(value),
      fc.integer({ min: -3, max: 3 }).map((d) => value + d),
      fc.constantFrom(value * 10, value / 10, -value, Math.trunc(value)),
    );
  if (Array.isArray(value)) return fc.tuple(...value.map(mutated));
  return fc.constant(value);
}

/** A key that identifies a call's result for counting: two equal results give the same key. */
function key(value) {
  const seen = new WeakSet();
  return JSON.stringify(value, (_, v) => {
    if (typeof v === "bigint") return `${v}n`;
    if (typeof v === "number" && !Number.isFinite(v)) return String(v);
    if (v === undefined) return "[undefined]";
    if (typeof v === "object" && v !== null) {
      if (seen.has(v)) return "[cycle]";
      seen.add(v);
      // A regular expression or a date is told apart by what it holds, which `JSON.stringify`
      // drops (every RegExp writes `{}`): a function that builds one is exercised by the ones it builds.
      if (v instanceof RegExp) return `[RegExp ${String(v)}]`;
      // An error, by its kind and message, which `JSON.stringify` drops too (every one writes `{}`).
      if (v instanceof Error) return `[${errorName(v)}: ${v.message}]`;
      if (v instanceof Date) return `[Date ${v.getTime()}]`;
      if (v instanceof Map) return ["[Map]", ...v];
      if (v instanceof Set) return ["[Set]", ...v];
      if (ArrayBuffer.isView(v))
        return ["[bytes]", ...new Uint8Array(v.buffer, v.byteOffset, v.byteLength)];
    }
    return v;
  });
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
  // An error of a class the package defines: its message is its own property but not enumerable.
  if (value instanceof Error) out["[error]"] = `${errorName(value)}: ${value.message}`;
  for (const k of Object.keys(value)) out[k] = comparable(value[k], seen);
  return out;
}

/** An error's kind: its constructor's name, as a thrown error is known by. */
function errorName(e) {
  return e?.constructor?.name ?? "Error";
}

/** What a thrown value says: an error's message, or the value itself as text. */
function thrownMessage(e) {
  if (e instanceof Error) return e.message;
  try {
    return String(e);
  } catch {
    return typeof e;
  }
}

/**
 * The messages V8 gives the errors it raises itself, which quote the code that failed rather than
 * anything the function chose to say. A message not listed here is compared as written, so a
 * template missing from the list refuses a root and admits none.
 */
const ENGINE_MESSAGES = [
  /^.+ is not iterable( \(cannot read property Symbol\(Symbol\.iterator\)\))?$/,
  /^.+ is not a function( or its return value is not iterable)?$/,
  /^.+ is not a constructor$/,
  /^.+ is not defined$/,
  /^Cannot read properties of (undefined|null) \(reading '.*'\)$/s,
  /^Cannot set properties of (undefined|null) \(setting '.*'\)$/s,
  /^Cannot destructure /,
  /^Cannot create property '.*' on /s,
  /^Cannot access '.*' before initialization$/,
  /^Assignment to constant variable\.$/,
  /^Cannot convert (undefined or null|a Symbol value|a BigInt value|object) to /,
  /^Cannot mix BigInt and other types/,
  /^Cannot use 'in' operator to search for /,
  /^Right-hand side of 'instanceof' /,
  /^Spread syntax requires /,
  /^Found non-callable @@iterator$/,
  /^Result of the Symbol\.iterator method is not an object$/,
  /^Iterator result .* is not an object$/s,
  /^Reduce of empty array with no initial value$/,
  /^Invalid array length$/,
  /^Maximum call stack size exceeded$/,
  /^Division by zero$/,
  /^Invalid time value$/,
];

/** Whether a thrown message is one the engine gives an error it raises (ENGINE_MESSAGES). */
function engineMessage(message) {
  return typeof message === "string" && ENGINE_MESSAGES.some((m) => m.test(message));
}

/** Whether two thrown outcomes say the same: one message, or two the engine gives, of one kind. */
function sameThrow(x, y) {
  return (
    x.threw === y.threw &&
    (x.message === y.message || (engineMessage(x.message) && engineMessage(y.message)))
  );
}

/** Whether an object is a plain one: the language's object prototype, or none. */
const plain = (value) => {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/**
 * A copy of generated arguments for one side of the property, each function in them wrapped to
 * record what it is called with (`structuredClone` cannot copy a function): both sides get their
 * own copies, and the calls each makes of a function it is given are compared as well as its value.
 */
function copied(value, calls) {
  if (typeof value === "function")
    return function (...a) {
      calls.push(comparable(a));
      return value.apply(this, a);
    };
  if (Array.isArray(value)) return value.map((v) => copied(v, calls));
  // A plain object, with the language's prototype or none (fast-check's `record` draws both):
  // copied property by property, its prototype kept, so a function in it is wrapped and not
  // handed to `structuredClone` (which cannot copy one and throws on both sides alike).
  if (value !== null && typeof value === "object" && plain(value)) {
    const out = Object.getPrototypeOf(value) === null ? Object.create(null) : {};
    for (const k of Object.keys(value)) out[k] = copied(value[k], calls);
    return out;
  }
  return structuredClone(value);
}

/** The keys of every map in a value (its own, its properties', its elements'), a few levels down. */
function mapKeys(value, out = new Set(), depth = 0) {
  if (depth > 3 || value === null || typeof value !== "object") return out;
  if (value instanceof Map) for (const k of value.keys()) out.add(k);
  const children =
    value instanceof Map || value instanceof Set
      ? [...value.values()]
      : Array.isArray(value)
        ? value
        : plain(value)
          ? Object.values(value)
          : [];
  for (const v of children) mapKeys(v, out, depth + 1);
  return out;
}

/**
 * Arguments where a key parameter (a type parameter bounded by `PropertyKey`) is, half the time, one
 * of the keys of the maps among the other arguments: a function given a map keyed by `K` and a `K`
 * looks the one up in the other, and a key drawn apart from the map is most often not in it.
 */
function keyed(args, ps) {
  if (!ps.some((p) => p.type === "PropertyKey")) return args;
  return args.chain((xs) => {
    const keys = [...mapKeys(xs)];
    if (keys.length === 0) return fc.constant(xs);
    return fc.tuple(
      ...xs.map((x, i) =>
        ps[i]?.type === "PropertyKey"
          ? fc.oneof(fc.constant(x), fc.constantFrom(...keys))
          : fc.constant(x),
      ),
    );
  });
}

/**
 * Whether a value is of a type as the surface stage writes it, at run time (the steward's ruling of
 * 20:40 UTC 12-23 on #1667): by `typeof`, by constructor, and through unions, arrays, tuples and
 * object literals. `true`, `false`, or `undefined` where no such check decides it (a name the
 * check does not know).
 */
function conforms(value, type) {
  const t = String(type ?? "unknown").trim();
  if (t === "unknown" || t === "any") return true;
  if (functionType(t) !== undefined) return typeof value === "function";
  const every = (each) =>
    each.includes(false) ? false : each.includes(undefined) ? undefined : true;
  const union = topLevel(t, "|");
  if (union.length > 1) {
    const each = union.map((u) => conforms(value, u));
    return each.includes(true) ? true : each.includes(undefined) ? undefined : false;
  }
  const both = topLevel(t, "&");
  if (both.length > 1) return every(both.map((u) => conforms(value, u)));
  if (/^\(.*\)$/.test(t) && !t.includes("=>")) return conforms(value, t.slice(1, -1));
  // The call's value is awaited before it is compared.
  const promise = /^Promise<(.*)>$/.exec(t);
  if (promise !== null) return conforms(value, promise[1]);
  const all = (xs, of) => every(xs.map((x) => conforms(x, of)));
  if (t.endsWith("[]")) return Array.isArray(value) ? all(value, t.slice(0, -2)) : false;
  const generic = /^(?:readonly\s+)?(?:Array|ReadonlyArray)<(.*)>$/.exec(t);
  if (generic !== null) return Array.isArray(value) ? all(value, generic[1]) : false;
  if (t.startsWith("[") && t.endsWith("]")) {
    const items = topLevel(t.slice(1, -1), ",");
    if (items.some((x) => x.startsWith("...") || x.endsWith("?"))) return undefined;
    if (!Array.isArray(value) || value.length !== items.length) return false;
    return every(items.map((x, i) => conforms(value[i], x.replace(/^[\w$]+\s*:\s*/, ""))));
  }
  if (/^"(?:[^"\\]|\\.)*"$/.test(t)) return value === JSON.parse(t);
  if (/^-?\d+(\.\d+)?$/.test(t)) return value === Number(t);
  if (t === "true" || t === "false") return value === (t === "true");
  if (t === "string") return typeof value === "string";
  if (t === "number") return typeof value === "number";
  if (t === "bigint") return typeof value === "bigint";
  if (t === "boolean") return typeof value === "boolean";
  if (t === "symbol") return typeof value === "symbol";
  if (t === "integer" || t === "int") return Number.isInteger(value);
  if (t === "null") return value === null;
  if (t === "undefined" || t === "void") return value === undefined;
  if (t === "never") return false;
  if (t === "object" || t === "Object" || t === "{}")
    return (typeof value === "object" && value !== null) || typeof value === "function";
  if (t === "PropertyKey") return ["string", "number", "symbol"].includes(typeof value);
  if (t.startsWith("{") && t.endsWith("}")) {
    if (typeof value !== "object" || value === null) return false;
    const each = [];
    for (const part of topLevel(t.slice(1, -1), ";")) {
      const m = /^("(?:[^"\\]|\\.)*"|[\w$]+)(\??):\s*([\s\S]*)$/.exec(part);
      if (m === null) return undefined;
      const k = m[1].startsWith('"') ? JSON.parse(m[1]) : m[1];
      if (!(k in value)) each.push(m[2] === "?");
      else each.push(m[2] === "?" && value[k] === undefined ? true : conforms(value[k], m[3]));
    }
    return every(each);
  }
  const record = /^Record<string,\s*(.*)>$/.exec(t);
  if (record !== null)
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? all(Object.values(value), record[1])
      : false;
  // A class of the language's library by its constructor: `Uint8Array<ArrayBufferLike>`, `Map<K, V>`.
  const named = /^([A-Z]\w*)(?:<.*>)?$/.exec(t);
  if (named !== null && !["String", "Number", "Boolean"].includes(named[1])) {
    const C = globalThis[named[1]];
    if (typeof C === "function" && typeof C.prototype === "object") return value instanceof C;
  }
  return undefined;
}

/** The parameters of a function type `(a0: T, a1?: U) => R`, as `[{ type, optional, rest }]`. */
function functionParams(t) {
  if (functionType(t) === undefined) return undefined;
  let depth = 0;
  let end = 0;
  for (let i = 0; i < t.length; i++) {
    if ("([{<".includes(t[i])) depth++;
    else if (")]}>".includes(t[i]) && !(t[i] === ">" && t[i - 1] === "=")) depth--;
    if (depth === 0) {
      end = i;
      break;
    }
  }
  const out = [];
  for (const part of topLevel(t.slice(1, end), ",")) {
    const m = /^(\.\.\.)?\s*[\w$]+(\?)?\s*:\s*([\s\S]*)$/.exec(part);
    if (m === null) return undefined;
    out.push({ type: m[3], optional: m[2] !== undefined, rest: m[1] !== undefined });
  }
  return out;
}

/**
 * What a call gives: its value (awaited when it is a promise) or the kind and message of what it throws; the
 * calls it made of the functions it was given; and, when it returns a function and the declaration
 * says how to call it, what that function gives on `then`.
 */
let thenRest = false;
const outcome = async (f, args, rest, then, settle = false) => {
  const calls = [];
  try {
    const xs = copied(args, calls);
    let value = f(...(rest ? [...xs.slice(0, -1), ...xs.at(-1)] : xs));
    if (value instanceof Promise) value = await value;
    // `settle`: a call that gives nothing and has made no call of the functions it was given may
    // answer through them later (diff's callback form answers from a timer); its result is what
    // they are given, so it is waited for, a few turns of the event loop at most.
    for (let turn = 0; settle && value === undefined && calls.length === 0 && turn < SETTLE; turn++)
      await new Promise((r) => setTimeout(r, 0));
    if (typeof value === "function" && then !== undefined) {
      const next = await outcome(value, then, thenRest, undefined);
      return { value: { returned: next, calls }, raw: value };
    }
    return {
      value: calls.length === 0 ? comparable(value) : { value: comparable(value), calls },
      raw: value,
    };
  } catch (e) {
    return {
      threw: e?.constructor?.name ?? typeof e,
      message: thrownMessage(e),
      ...(calls.length > 0 ? { calls } : {}),
    };
  }
};

/** The weaker check: the typed property against the root's own source, when it runs. */
let sourceCheck = async () => "not run";
/**
 * The run on the closure's own literals (`literalSeeds`), after the property has passed: the two
 * must agree on every call. It decides no exercise count (the typed and seeded runs do); it finds
 * the inputs a random draw never makes.
 */
let literalRun = async () => undefined;
const decided = await (async () => {
  let a;
  try {
    a = await published();
  } catch (e) {
    return {
      ok: false,
      loadable: false,
      why: `the package's file does not load: ${String(e?.message ?? e).slice(0, 160)}`,
    };
  }
  if (typeof a !== "function")
    return { ok: false, loadable: false, why: `the package's file exports no function ${name}` };
  const m = await import(pathToFileURL(closure).href);
  // The export by the root's name; or the closure's one export, when the registry already held
  // the same atom under another name (content addressing keeps the first).
  const exported = Object.values(m).filter((v) => typeof v === "function");
  const b = m[name] ?? (exported.length === 1 ? exported[0] : undefined);
  if (typeof b !== "function")
    return { ok: false, why: `the emitted closure exports no function ${name}` };
  // With neither a header nor a declaration, as many parameters of unknown type as it declares.
  // An overloaded declaration: each call drawn from one of its overloads, padded to the longest.
  const overloads = Array.isArray(declared?.overloads) ? declared.overloads : undefined;
  const params =
    (overloads === undefined
      ? declared
      : overloads.reduce((a, o) => (o.length > a.length ? o : a))) ??
    parameterTypes() ??
    Array.from({ length: b.length }, () => ({ type: "unknown", optional: false, rest: false }));
  const rest = params.at(-1)?.rest ?? false;
  // A function the call returns is called too, with arguments of the declared function type's.
  const returnedParams =
    declaredReturns === undefined ? undefined : functionParams(declaredReturns);
  thenRest = returnedParams?.at(-1)?.rest ?? false;
  const thenArgs =
    returnedParams === undefined
      ? fc.constant(undefined)
      : fc.tuple(...returnedParams.map(parameter));
  /**
   * One run of the property on `args`: whether the two agree, and how many calls exercise it.
   * With `returns` (an overload's declared return type), every value the call gives must be of
   * that type at run time too; `untyped` says when no run-time check decides it. `settle` waits
   * for a call that answers through a callback.
   */
  const property = async (args, reference = a, returns = undefined, settle = false) => {
    let counterexample;
    let wrongType;
    const results = [];
    // The value itself (`raw`) is for the type check, not for the report.
    const shown = ({ raw: _, ...o }) => o;
    const check = await fc.check(
      fc.asyncProperty(fc.tuple(args, thenArgs), async ([xs, then]) => {
        const x = await outcome(reference, xs, rest, then, settle);
        const y = await outcome(b, xs, rest, then, settle);
        LOG?.push([key(xs), "threw" in y ? `threw ${y.threw}: ${y.message}` : key(y.value)]);
        const same =
          "threw" in x
            ? "threw" in y && sameThrow(x, y) && isDeepStrictEqual(x.calls, y.calls)
            : "value" in y && isDeepStrictEqual(x.value, y.value);
        if (!same) counterexample = { args: xs, package: shown(x), emitted: shown(y) };
        else if (!("threw" in x)) {
          if (returns !== undefined) {
            const of = conforms(y.raw, returns);
            if (of !== true) {
              wrongType = { untyped: of === undefined, args: xs, emitted: y.value };
              return false;
            }
          }
          results.push(key(x.value));
        }
        return same;
      }),
      { numRuns: RUNS, seed: SEED },
    );
    // The calls whose result is not the run's most frequent one.
    const counts = new Map();
    for (const k of results) counts.set(k, (counts.get(k) ?? 0) + 1);
    const mode = Math.max(0, ...counts.values());
    return { failed: check.failed, counterexample, wrongType, exercised: results.length - mode };
  };
  const typedArgs =
    overloads === undefined
      ? keyed(fc.tuple(...params.map(parameter)), params)
      : fc.oneof(
          ...overloads.map((o) =>
            fc
              .tuple(...o.map(parameter))
              .map((xs) => [
                ...xs,
                ...Array(Math.max(0, params.length - xs.length)).fill(undefined),
              ]),
          ),
        );
  sourceCheck = async () => {
    let own;
    try {
      own = await original();
    } catch {
      return "does not run alone";
    }
    if (typeof own !== "function") return "not a function";
    return (await property(typedArgs, own)).failed ? "differs" : "agrees";
  };
  literalRun = async () => {
    if (literalCount() === 0) return { literals: 0 };
    const literalArgs =
      overloads === undefined
        ? keyed(fc.tuple(...params.map(seededParameter)), params)
        : fc.oneof(
            ...overloads.map((o) =>
              fc
                .tuple(...o.map(seededParameter))
                .map((xs) => [
                  ...xs,
                  ...Array(Math.max(0, params.length - xs.length)).fill(undefined),
                ]),
            ),
          );
    const run = await property(literalArgs, a, undefined, overloads !== undefined);
    return {
      literals: literalCount(),
      failed: run.failed,
      counterexample: run.counterexample,
      exercised: run.exercised,
    };
  };
  // An overloaded declaration (the steward's ruling of 20:40 UTC 12-23 on #1667): the property
  // runs on each overload's own calls; each call's value is of that overload's declared return
  // type at run time as well as the published function's, and each overload is exercised.
  if (overloads !== undefined) return overloaded(overloads, property, params);
  const typed = await property(typedArgs);
  if (typed.failed)
    return {
      ok: false,
      why: "computes otherwise",
      counterexample: JSON.stringify(typed.counterexample).slice(0, 300),
    };
  if (typed.exercised >= EXERCISED)
    return { ok: true, runs: RUNS, seed: SEED, exercised: typed.exercised, typed: typed.exercised };
  // Seeded from the package's own examples, of the function's arity, mixed with typed arguments.
  const own = examples()
    .filter((xs) => rest || xs.length <= params.length)
    .map((xs) => (rest ? xs : [...xs, ...Array(params.length - xs.length).fill(undefined)]));
  if (own.length === 0)
    return {
      ok: false,
      why: `exercised by ${typed.exercised} of ${RUNS} calls (at least ${EXERCISED}), and the package has no examples to seed from`,
      exercised: typed.exercised,
      typed: typed.exercised,
      examples: 0,
    };
  const seededArgs = fc.oneof(
    { weight: 2, arbitrary: fc.constantFrom(...own) },
    { weight: 3, arbitrary: fc.constantFrom(...own).chain((xs) => fc.tuple(...xs.map(mutated))) },
    { weight: 1, arbitrary: typedArgs },
  );
  const seeded = await property(seededArgs);
  if (seeded.failed)
    return {
      ok: false,
      why: "computes otherwise (on the package's examples)",
      counterexample: JSON.stringify(seeded.counterexample).slice(0, 300),
    };
  if (seeded.exercised < EXERCISED)
    return {
      ok: false,
      why: `exercised by ${seeded.exercised} of ${RUNS} calls seeded from ${own.length} examples (typed: ${typed.exercised}; at least ${EXERCISED})`,
      exercised: seeded.exercised,
      typed: typed.exercised,
      examples: own.length,
    };
  return {
    ok: true,
    runs: RUNS,
    seed: SEED,
    exercised: seeded.exercised,
    typed: typed.exercised,
    seeded: true,
    examples: own.length,
  };
})();
/**
 * The property for each overload: drawn from its own parameters (then from the package's examples
 * whose arguments are of its types, when those exercise it too little), every value of its own
 * return type, and at least EXERCISED exercising calls each. The result's `exercised` and `typed`
 * are the least of any overload's; `overloads` has each.
 */
async function overloaded(overloads, property, params) {
  const pad = (xs) => [...xs, ...Array(Math.max(0, params.length - xs.length)).fill(undefined)];
  const all = examples();
  const each = [];
  for (let k = 0; k < overloads.length; k++) {
    const o = overloads[k];
    const returns = overloadReturns?.[k];
    const at = `overload ${k + 1} of ${overloads.length}`;
    if (returns === undefined)
      return { ok: false, why: `${at}: the declaration gives no return type to check` };
    const failure = (r, on) =>
      r.wrongType !== undefined
        ? {
            ok: false,
            why: r.wrongType.untyped
              ? `${at}: its return type ${returns} has no run-time check`
              : `${at}: returns a value not of its declared type ${returns}${on}`,
            counterexample: JSON.stringify(r.wrongType).slice(0, 300),
          }
        : {
            ok: false,
            why: `${at}: computes otherwise${on}`,
            counterexample: JSON.stringify(r.counterexample).slice(0, 300),
          };
    const typedArgs = fc.tuple(...o.map(parameter)).map(pad);
    const typed = await property(typedArgs, undefined, returns, true);
    if (typed.failed) return failure(typed, "");
    if (typed.exercised >= EXERCISED) {
      each.push({ exercised: typed.exercised, typed: typed.exercised });
      continue;
    }
    // The package's examples whose every argument may be of this overload's type.
    const own = all
      .filter(
        (xs) => xs.length <= o.length && xs.every((x, i) => conforms(x, o[i]?.type) !== false),
      )
      .map(pad);
    if (own.length === 0)
      return {
        ok: false,
        why: `${at}: exercised by ${typed.exercised} of ${RUNS} calls (at least ${EXERCISED}), and the package has no examples of its types to seed from`,
        exercised: typed.exercised,
        typed: typed.exercised,
        examples: 0,
      };
    const seeded = await property(
      fc.oneof(
        { weight: 2, arbitrary: fc.constantFrom(...own) },
        {
          weight: 3,
          arbitrary: fc.constantFrom(...own).chain((xs) => fc.tuple(...xs.map(mutated))),
        },
        { weight: 1, arbitrary: typedArgs },
      ),
      undefined,
      returns,
      true,
    );
    if (seeded.failed) return failure(seeded, " (on the package's examples)");
    if (seeded.exercised < EXERCISED)
      return {
        ok: false,
        why: `${at}: exercised by ${seeded.exercised} of ${RUNS} calls seeded from ${own.length} examples (typed: ${typed.exercised}; at least ${EXERCISED})`,
        exercised: seeded.exercised,
        typed: typed.exercised,
        examples: own.length,
      };
    each.push({
      exercised: seeded.exercised,
      typed: typed.exercised,
      seeded: true,
      examples: own.length,
    });
  }
  return {
    ok: true,
    runs: RUNS,
    seed: SEED,
    exercised: Math.min(...each.map((e) => e.exercised)),
    typed: Math.min(...each.map((e) => e.typed)),
    ...(each.some((e) => e.seeded) ? { seeded: true } : {}),
    examples: Math.max(0, ...each.map((e) => e.examples ?? 0)),
    overloads: each,
  };
}

// The closure's own literals, once the property has passed (the steward, 12-25 06:45 ruling 3).
const literalResult = decided.ok === true ? await literalRun() : undefined;
const literalOutcome =
  literalResult === undefined
    ? {}
    : literalResult.failed
      ? {
          ok: false,
          why: "computes otherwise (on the literals the function compares with)",
          counterexample: JSON.stringify(literalResult.counterexample).slice(0, 300),
          literals: literalResult.literals,
        }
      : {
          literals: literalResult.literals,
          ...(literalResult.literals > 0 ? { literalExercised: literalResult.exercised } : {}),
        };
const logged = LOG?.length;
const result = {
  ...decided,
  ...literalOutcome,
  reference: "published",
  ...(decided.loadable === false ? {} : { sourceCheck: await sourceCheck() }),
};
// The log is of the property's calls only, not the weaker check's, which runs after them.
if (LOG !== undefined) result.log = LOG.slice(0, logged);
console.log(JSON.stringify(result));
