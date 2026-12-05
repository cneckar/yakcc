// SPDX-License-Identifier: Apache-2.0
//
// raise-body.ts — render Python AST body nodes (from the libcst envelope) as
// TS-subset IR expressions and statements (WI-782 slices 2b + 4).
//
// Slice 4 additions to the wire AST:
//   Expr: IfExp (ternary), LenCall (len(x)→x.length), Call (simple calls),
//         ListComp (map / filter patterns), UnaryOp
//   Stmt: Raise (throw new ExcClass(msg))
//
// WI-911 additions to the wire AST:
//   Expr: Subscript — `obj[key]` → `obj[key]`
//
// WI-931 additions to the wire AST:
//   Expr: Attribute — `obj.attr` → `obj.attr` (bare attribute access as expression value)
//
// WI-932 additions to the wire AST:
//   Expr: BinaryOp op="in"/"not_in" — `x in y` → `y.includes(x)`;
//         `x not in y` → `!y.includes(x)`
//
// WI-912 additions to the wire AST:
//   Expr: BinaryOp op="is"/"is_not" — `x is None` → `x === null`;
//         `x is y` (non-None) → `x === y` with identity-approximated warning comment
//
// WI-913 additions to the wire AST:
//   Expr: Tuple — `(a, b)` → `[a, b]` (JS array literal)
//
// Slice 4 error taxonomy: UnsupportedAstError now extends CannotRaiseToIRError
// from @yakcc/contracts so callers can catch either class.
//
// WI-888 additions to the wire AST:
//   Stmt: Docstring    — silently skipped by renderStmt (returns "")
//   Stmt: ImpureStatement — throws ImpureFunctionError(kind:"forbidden_construct")
//
// WI-903 additions to the wire AST:
//   Stmt: If — Python if/elif/else → TS if/else if/else blocks
//
// WI-904 additions to the wire AST:
//   Expr: GeneratorExp — Python generator expression → TS .map()/.filter()
//   Expr: DictComp     — Python dict comprehension → TS Object.fromEntries()
//   Expr: SetComp      — Python set comprehension → TS new Set(.map())
//
// WI-907 additions to the wire AST:
//   Stmt: Assign — Python `x = expr` → TS `const x = <expr>;`
//
// WI-908 additions to the wire AST:
//   Expr: BoolOp — Python `a and b` / `a or b` → TS `(a && b)` / `(a || b)`
//
// WI-909 additions to the wire AST:
//   Comprehension tuple target_kind:"tuple" — `for k, v in items` →
//   destructured arrow param `([k, v]) => ...`
//
// @decision DEC-POLYGLOT-SHAVE-PY-BODY-RAISE-001 (WI-782 slice 2b)
// @title Body translation pass operates on a structured wire AST, not raw text
// @status accepted
//
// @decision DEC-POLYGLOT-SHAVE-PY-ERROR-TAXONOMY-001 (WI-782 slice 4)
// @title UnsupportedAstError extends CannotRaiseToIRError for unified error hierarchy
// @status accepted (WI-782 slice 4)
// @rationale
//   Per #782 acceptance criteria all unsupported construct errors must be
//   CannotRaiseToIRError instances. Extending rather than replacing preserves
//   the `reason` property and existing catch-by-class tests.
//
// @decision DEC-WI888-005 — ImpureStatement wire nodes throw at render time
// @title ImpureStatement is consumed here, not by the checkFunctionPurity walker
// @status accepted
// @rationale Wire-node classification is a statement-level determination already
//   made by the Python layer; no walker recursion is needed. Throw at render time
//   is consistent with how Unsupported is handled. The purity walker handles
//   Call/Attribute/Global *inside expressions*; ImpureStatement is a top-level stmt.
//   Cross-reference: PLAN.md §4 / #888
//
// @decision DEC-WI888-007 — fnName plumbing into renderBody / renderStmt
// @title Optional fnName parameter threads function name to ImpureFunctionError
// @status accepted
// @rationale Avoids a catch+rewrap layer in raise-function.ts. Existing callers
//   that don't pass fnName get "<unknown>" as fallback — backward-compatible.
//   Cross-reference: PLAN.md §4 / #888
//
// @decision DEC-WI903-001 — If statement lowering to TS if/else if/else
// @title Python if/elif/else lowers to nested TS if/else blocks
// @status accepted
// @rationale Standard Python → TS structural equivalence. The elif chain is
//   represented as a nested If in orelse (Python AST convention), which maps
//   naturally to TS `else if`. Single-pass recursive renderStmt handles arbitrary
//   depth. Cross-reference: #903
//
// @decision DEC-WI904-001 — Comprehension lowering MVP: single-source single-clause
// @title ListComp/DictComp/SetComp/GeneratorExp lower to .map/.filter/Object.fromEntries
// @status accepted
// @rationale MVP scope: single generator, no nested comprehension. Multi-source
//   comprehensions are rare in the bs4 target set and raise UnsupportedAstError
//   so they fail loudly rather than silently. Cross-reference: #904

import { CannotRaiseToIRError, type SourceLocation } from "@yakcc/contracts";
import { ImpureFunctionError } from "./purity-check.js";

const UNKNOWN_LOCATION: SourceLocation = { file: "<python-source>", line: 0, col: 0 };

/**
 * Thrown when a wire-AST node carries `{type: "Unsupported"}` — the Python
 * libcst pass encountered a construct outside the supported subset.
 *
 * Extends `CannotRaiseToIRError` so callers can catch either class.
 * The `reason` string is forwarded as the `construct` field of the parent.
 */
export class UnsupportedAstError extends CannotRaiseToIRError {
  constructor(public readonly reason: string) {
    super(
      reason,
      UNKNOWN_LOCATION,
      `Unsupported Python construct for raise to TS-subset IR: ${reason}`,
    );
    this.name = "UnsupportedAstError";
  }
}

// ---------------------------------------------------------------------------
// Wire AST types (mirror the JSON shapes emitted by libcst-parse.py)
// ---------------------------------------------------------------------------

export type WireExpr =
  | { readonly type: "Name"; readonly name: string }
  | { readonly type: "Integer"; readonly value: string }
  | { readonly type: "Float"; readonly value: string }
  | { readonly type: "String"; readonly value: string }
  | { readonly type: "Bool"; readonly value: boolean }
  | { readonly type: "None" }
  | {
      readonly type: "BinaryOp";
      readonly op: string;
      readonly left: WireExpr;
      readonly right: WireExpr;
    }
  | { readonly type: "UnaryOp"; readonly op: string; readonly operand: WireExpr }
  // WI-908: BoolOp — Python `a and b` / `a or b`; op is "and" or "or"
  | {
      readonly type: "BoolOp";
      readonly op: "and" | "or";
      readonly left: WireExpr;
      readonly right: WireExpr;
    }
  | {
      readonly type: "IfExp";
      readonly test: WireExpr;
      readonly body: WireExpr;
      readonly orelse: WireExpr;
    }
  | { readonly type: "LenCall"; readonly arg: WireExpr }
  | { readonly type: "Call"; readonly func: string; readonly args: readonly WireExpr[] }
  | {
      readonly type: "ListComp";
      readonly kind: "map";
      readonly iter: WireExpr;
      readonly param: string;
      readonly elt: WireExpr;
      readonly target_kind?: "tuple";
      readonly target_names?: readonly string[];
    }
  | {
      readonly type: "ListComp";
      readonly kind: "filter";
      readonly iter: WireExpr;
      readonly param: string;
      readonly cond: WireExpr;
      readonly target_kind?: "tuple";
      readonly target_names?: readonly string[];
    }
  // WI-909: ListComp with tuple target and filter condition
  | {
      readonly type: "ListComp";
      readonly kind: "filter_map";
      readonly iter: WireExpr;
      readonly param: string;
      readonly cond: WireExpr;
      readonly elt: WireExpr;
      readonly target_kind: "tuple";
      readonly target_names: readonly string[];
    }
  // WI-904: GeneratorExp — `(f(x) for x in xs [if cond])` → same lowering as ListComp
  // WI-909: optional target_kind/target_names for tuple destructuring
  | {
      readonly type: "GeneratorExp";
      readonly kind: "map";
      readonly iter: WireExpr;
      readonly param: string;
      readonly elt: WireExpr;
      readonly target_kind?: "tuple";
      readonly target_names?: readonly string[];
    }
  | {
      readonly type: "GeneratorExp";
      readonly kind: "filter_map";
      readonly iter: WireExpr;
      readonly param: string;
      readonly cond: WireExpr;
      readonly elt: WireExpr;
      readonly target_kind?: "tuple";
      readonly target_names?: readonly string[];
    }
  // WI-904: DictComp — `{k: v for target in iter [if cond]}` → Object.fromEntries(iter.map(...))
  // WI-909: optional target_kind/target_names for tuple destructuring
  | {
      readonly type: "DictComp";
      readonly iter: WireExpr;
      readonly param: string;
      readonly keyElt: WireExpr;
      readonly valElt: WireExpr;
      readonly cond: WireExpr | null;
      readonly target_kind?: "tuple";
      readonly target_names?: readonly string[];
    }
  // WI-904: SetComp — `{f(x) for x in xs [if cond]}` → new Set(iter.map(...))
  // WI-909: optional target_kind/target_names for tuple destructuring
  | {
      readonly type: "SetComp";
      readonly kind: "map";
      readonly iter: WireExpr;
      readonly param: string;
      readonly elt: WireExpr;
      readonly target_kind?: "tuple";
      readonly target_names?: readonly string[];
    }
  | {
      readonly type: "SetComp";
      readonly kind: "filter_map";
      readonly iter: WireExpr;
      readonly param: string;
      readonly cond: WireExpr;
      readonly elt: WireExpr;
      readonly target_kind?: "tuple";
      readonly target_names?: readonly string[];
    }
  // WI-931: Attribute — `obj.attr` as a bare expression value → `obj.attr`
  // Chained access (a.b.c) is represented as nested Attribute nodes and renders naturally.
  | { readonly type: "Attribute"; readonly value: WireExpr; readonly attr: string }
  // WI-911: Subscript — `obj[key]` → `obj[key]`
  | { readonly type: "Subscript"; readonly value: WireExpr; readonly slice: WireExpr }
  // WI-913: Tuple value — `(a, b)` → `[a, b]` (JS array literal)
  // Empty tuple () → `[]`; single-element `(a,)` → `[a]`.
  | { readonly type: "Tuple"; readonly elements: readonly WireExpr[] }
  | { readonly type: "Unsupported"; readonly reason: string };

export type WireStmt =
  | { readonly type: "Return"; readonly value: WireExpr | null }
  | { readonly type: "Pass" }
  | { readonly type: "Raise"; readonly excClass: string; readonly message: WireExpr | null }
  // WI-888: Docstring — first-statement string literal (PEP-257). renderStmt silently skips.
  // DEC-WI888-001: emit to wire envelope for downstream tooling; TS renderer drops it.
  | { readonly type: "Docstring"; readonly value: string }
  // WI-888: ImpureStatement — bare expression statement (call or other expr).
  // renderStmt throws ImpureFunctionError(kind:"forbidden_construct").
  // DEC-WI888-002/003: bare_call = Expr(Call); bare_expression = everything else.
  // WI-905: nested_function = FunctionDef compound statement inside a body.
  | {
      readonly type: "ImpureStatement";
      readonly construct: "bare_call" | "bare_expression" | "nested_function";
      readonly detail: string;
    }
  // WI-903: If statement — Python if/elif/else → TS if/else if/else (DEC-WI903-001)
  // orelse: [] = no else; [WireStmt...] = else block; [{type:"If",...}] = elif chain.
  | {
      readonly type: "If";
      readonly test: WireExpr;
      readonly body: readonly WireStmt[];
      readonly orelse: readonly WireStmt[];
    }
  // WI-907: Assign — Python `x = expr` → TS `const x = <expr>;`
  // MVP: single-target name binding only. Multi-target / tuple / attribute / subscript /
  // augmented assign are emitted as Unsupported by libcst-parse.py.
  | { readonly type: "Assign"; readonly target: string; readonly value: WireExpr }
  | { readonly type: "Unsupported"; readonly reason: string };

// ---------------------------------------------------------------------------
// Renderers
// ---------------------------------------------------------------------------

/** Operators that libcst-parse.py emits as wire-op strings — must match TS. */
const ALLOWED_BINARY_OPS = new Set<string>([
  "+",
  "-",
  "*",
  "/",
  "//", // WI-875: Python floor-divide; rendered as Math.floor(left/right), not a TS operator
  "%",
  "==",
  "!=",
  "<",
  ">",
  "<=",
  ">=",
  // WI-912: identity comparison ops — rendered specially (None→null, else strict-eq)
  "is",
  "is_not",
  // WI-932: membership ops — rendered as .includes() / !.includes()
  "in",
  "not_in",
]);

const ALLOWED_UNARY_OPS = new Set<string>(["-", "+", "!", "~"]);

/** Render a single expression node to TS source text (no trailing semicolon). */
export function renderExpr(expr: WireExpr): string {
  switch (expr.type) {
    case "Name":
      return expr.name;
    case "Integer":
      return expr.value;
    case "Float":
      return expr.value;
    case "String":
      return JSON.stringify(expr.value);
    case "Bool":
      return expr.value ? "true" : "false";
    case "None":
      return "null";
    case "BinaryOp": {
      if (!ALLOWED_BINARY_OPS.has(expr.op)) {
        throw new UnsupportedAstError(`BinaryOp '${expr.op}'`);
      }
      // WI-875: TS has no floor-divide operator; emit Math.floor(left / right)
      // which matches Python semantics for integer division.
      if (expr.op === "//") {
        return `Math.floor(${renderExpr(expr.left)} / ${renderExpr(expr.right)})`;
      }
      // WI-912: identity comparison `x is None` → `x === null`
      //         `x is not None` → `x !== null`
      //         `x is y` (non-None right) → `x === y`
      //         (Python `is` tests object identity; JS `===` is value-strict-equality.
      //          For None/null this is always correct. For other values it is an
      //          approximation — callers should audit non-None `is` comparisons.)
      if (expr.op === "is" || expr.op === "is_not") {
        const tsOp = expr.op === "is" ? "===" : "!==";
        const right = expr.right.type === "None" ? "null" : renderExpr(expr.right);
        const left = renderExpr(expr.left);
        return `(${left} ${tsOp} ${right})`;
      }
      // WI-932: membership operators `x in y` → `y.includes(x)`, `x not in y` → `!y.includes(x)`
      // MVP: .includes() covers string and array membership which are the common cases.
      // Dict-key membership is rare; callers should audit non-array/string `in` if needed.
      if (expr.op === "in") {
        return `${renderExpr(expr.right)}.includes(${renderExpr(expr.left)})`;
      }
      if (expr.op === "not_in") {
        return `!${renderExpr(expr.right)}.includes(${renderExpr(expr.left)})`;
      }
      // Always parenthesize to avoid precedence surprises across the Python → TS boundary.
      return `(${renderExpr(expr.left)} ${expr.op} ${renderExpr(expr.right)})`;
    }
    case "UnaryOp": {
      if (!ALLOWED_UNARY_OPS.has(expr.op)) {
        throw new UnsupportedAstError(`UnaryOp '${expr.op}'`);
      }
      return `${expr.op}${renderExpr(expr.operand)}`;
    }
    case "BoolOp":
      // WI-908: `a and b` → `(a && b)`, `a or b` → `(a || b)`
      // Python and/or return the operand value (not strictly boolean);
      // TS && / || share the same short-circuit value semantics — no transform needed.
      return `(${renderExpr(expr.left)} ${expr.op === "and" ? "&&" : "||"} ${renderExpr(expr.right)})`;
    case "IfExp":
      // `x if c else y` → `(c ? x : y)` — always parenthesized for safety.
      return `(${renderExpr(expr.test)} ? ${renderExpr(expr.body)} : ${renderExpr(expr.orelse)})`;
    case "LenCall":
      // `len(xs)` → `(xs).length` — wraps the arg to handle complex expressions.
      return `(${renderExpr(expr.arg)}).length`;
    case "Call": {
      const args = expr.args.map(renderExpr).join(", ");
      return `${expr.func}(${args})`;
    }
    case "ListComp": {
      // WI-909: when target_kind is "tuple", destructure the arrow param as ([k, v]) => ...
      const lcParam =
        expr.target_kind === "tuple" && expr.target_names
          ? `([${expr.target_names.join(", ")}])`
          : `(${expr.param})`;
      if (expr.kind === "map") {
        // `[f(x) for x in xs]` → `(xs).map((x) => f(x))`
        return `(${renderExpr(expr.iter)}).map(${lcParam} => ${renderExpr(expr.elt)})`;
      }
      if (expr.kind === "filter_map") {
        // WI-909: `[f(k, v) for k, v in xs if cond]` → filter then map
        return (
          `(${renderExpr(expr.iter)}).filter(${lcParam} => ${renderExpr(expr.cond)})` +
          `.map(${lcParam} => ${renderExpr(expr.elt)})`
        );
      }
      // `[x for x in xs if p(x)]` → `(xs).filter((x) => p(x))`
      return `(${renderExpr(expr.iter)}).filter(${lcParam} => ${renderExpr(expr.cond)})`;
    }
    case "GeneratorExp": {
      // WI-904: generator expressions lower identically to ListComp — the consumer
      // receives an Array (TS doesn't have lazy generators in this subset).
      // WI-909: tuple target → destructured arrow param
      const geParam =
        expr.target_kind === "tuple" && expr.target_names
          ? `([${expr.target_names.join(", ")}])`
          : `(${expr.param})`;
      if (expr.kind === "map") {
        // `(f(x) for x in xs)` → `(xs).map((x) => f(x))`
        return `(${renderExpr(expr.iter)}).map(${geParam} => ${renderExpr(expr.elt)})`;
      }
      // `(f(x) for x in xs if cond)` → `(xs).filter((x) => cond).map((x) => f(x))`
      return (
        `(${renderExpr(expr.iter)}).filter(${geParam} => ${renderExpr(expr.cond)})` +
        `.map(${geParam} => ${renderExpr(expr.elt)})`
      );
    }
    case "DictComp": {
      // WI-904: `{k: v for target in iter [if cond]}`
      // → `Object.fromEntries(<iter>[.filter(...)].map((target) => [k, v]))`
      // WI-909: tuple target → destructured arrow param
      const dcParam =
        expr.target_kind === "tuple" && expr.target_names
          ? `([${expr.target_names.join(", ")}])`
          : `(${expr.param})`;
      const iterPart =
        expr.cond !== null
          ? `(${renderExpr(expr.iter)}).filter(${dcParam} => ${renderExpr(expr.cond)})`
          : `(${renderExpr(expr.iter)})`;
      return `Object.fromEntries(${iterPart}.map(${dcParam} => [${renderExpr(expr.keyElt)}, ${renderExpr(expr.valElt)}]))`;
    }
    case "SetComp": {
      // WI-904: `{f(x) for x in xs [if cond]}` → `new Set(<iter>[.filter(...)].map(...))`
      // WI-909: tuple target → destructured arrow param
      const scParam =
        expr.target_kind === "tuple" && expr.target_names
          ? `([${expr.target_names.join(", ")}])`
          : `(${expr.param})`;
      if (expr.kind === "map") {
        return `new Set((${renderExpr(expr.iter)}).map(${scParam} => ${renderExpr(expr.elt)}))`;
      }
      return (
        `new Set((${renderExpr(expr.iter)}).filter(${scParam} => ${renderExpr(expr.cond)})` +
        `.map(${scParam} => ${renderExpr(expr.elt)}))`
      );
    }
    case "Attribute":
      // WI-931: `obj.attr` → `obj.attr` — bare attribute access as an expression value.
      // value is fully recursive so chained access a.b.c renders naturally:
      // Attribute(Attribute(a, b), c) → renderExpr(Attribute(a,b)) + ".c" → "a.b.c".
      return `${renderExpr(expr.value)}.${expr.attr}`;
    case "Subscript":
      // WI-911: `obj[key]` → `obj[key]`
      // Both value and slice are fully recursive — handles nested subscripts,
      // string keys, integer indices, and any supported expression as the key.
      return `${renderExpr(expr.value)}[${renderExpr(expr.slice)}]`;
    case "Tuple":
      // WI-913: `(a, b)` → `[a, b]`
      // Empty tuple () → `[]`; single-element `(a,)` → `[a]`.
      // Python tuples lower to JS array literals — the most structurally
      // equivalent form available in the TS-subset IR.
      return `[${expr.elements.map(renderExpr).join(", ")}]`;
    case "Unsupported":
      throw new UnsupportedAstError(expr.reason);
  }
}

/**
 * Render a single statement to TS source text (with trailing semicolon).
 *
 * @param stmt      — the wire statement to render
 * @param indent    — indentation prefix (default "  ")
 * @param fnName    — optional function name for ImpureFunctionError messages.
 *   When omitted, ImpureStatement throws with functionName="<unknown>".
 *   Pass the enclosing function's name to produce actionable error messages.
 *   (DEC-WI888-007: optional to preserve backward compatibility.)
 * @param seenNames — mutable set of variable names already declared in this
 *   renderBody scope.  Used by the Assign handler (#940) to emit `let` on the
 *   first declaration and a bare re-assignment on subsequent writes to the
 *   same name.  Callers that don't track re-assignment may omit this parameter;
 *   renderBody always provides it.  NOT exposed externally — callers use
 *   renderBody which owns the set lifecycle.
 *
 * @decision DEC-940-001 — Assign emits let/bare based on seenNames Set
 * @title First Assign → `let name = expr;`; subsequent → bare `name = expr;`
 * @status accepted (#940)
 * @rationale Python allows re-assignment to the same name in the same scope;
 *   TS `const` prevents that.  Tracking seen names in a Set and emitting `let`
 *   vs bare assignment produces valid, idiomatic TS for re-assigned variables
 *   without requiring a pre-scan.  Block scoping (if branches): the same Set
 *   is threaded into If body/orelse so an outer-scope `let` is not re-declared
 *   inside branches — semantically correct Python-like behaviour.
 */
export function renderStmt(
  stmt: WireStmt,
  indent = "  ",
  fnName?: string,
  seenNames?: Set<string>,
): string {
  switch (stmt.type) {
    case "Return": {
      if (stmt.value === null) {
        return `${indent}return;`;
      }
      return `${indent}return ${renderExpr(stmt.value)};`;
    }
    case "Pass":
      // Python's pass has no direct TS equivalent inside a function body.
      // We emit `void 0;` so the function still compiles when this is the only body content.
      return `${indent}void 0;`;
    case "Raise": {
      // `raise ValueError("msg")` → `throw new ValueError("msg");`
      const msgArg = stmt.message !== null ? renderExpr(stmt.message) : "";
      return `${indent}throw new ${stmt.excClass}(${msgArg});`;
    }
    case "Docstring":
      // WI-888 DEC-WI888-001: silently drop. The wire envelope retains the value
      // for downstream tooling; the TS-subset IR has no equivalent and we don't
      // fabricate one. renderFunctionDeclaration filters Docstrings before the
      // void-0 fallback check (DEC-WI888-008).
      return "";
    case "ImpureStatement": {
      // WI-888 DEC-WI888-005: throw at render time, not from the purity walker.
      // The wire node classification was already made by the Python layer.
      const verb = stmt.construct === "bare_call" ? "calls" : "evaluates";
      const detail = `${verb} bare expression-statement: ${stmt.detail}`;
      throw new ImpureFunctionError(fnName ?? "<unknown>", "forbidden_construct", detail);
    }
    case "If": {
      // WI-903 DEC-WI903-001: Python if/elif/else → TS if/else if/else.
      //
      // Python's elif is represented as orelse=[{type:"If",...}] — a single-element
      // list containing a nested If. We detect that shape and emit `else if` rather
      // than a nested `else { if (...) { } }` block, matching Python's flat style.
      //
      // #940: seenNames is threaded into body and orelse so that Assign nodes inside
      // branches can see names already declared at the outer scope (no re-declaration).
      // indent for the inner body uses two extra spaces relative to the current level.
      const innerIndent = `${indent}  `;
      const bodyLines = stmt.body
        .map((s) => renderStmt(s, innerIndent, fnName, seenNames))
        .filter((l) => l !== "")
        .join("\n");
      const bodyBlock = bodyLines || `${innerIndent}void 0;`;
      let result = `${indent}if (${renderExpr(stmt.test)}) {\n${bodyBlock}\n${indent}}`;
      if (stmt.orelse.length > 0) {
        // elif chain: orelse is a single If node — emit `else if`
        const firstOrelse = stmt.orelse[0];
        if (stmt.orelse.length === 1 && firstOrelse?.type === "If") {
          // Recurse: renderStmt will produce `<indent>if (...) { ... }` — splice after `else `.
          const elseIfText = renderStmt(firstOrelse, indent, fnName, seenNames);
          // elseIfText starts with `${indent}if` — trim the leading indent for the else clause.
          result += ` else ${elseIfText.trimStart()}`;
        } else {
          // Plain else block
          const elseLines = stmt.orelse
            .map((s) => renderStmt(s, innerIndent, fnName, seenNames))
            .filter((l) => l !== "")
            .join("\n");
          const elseBlock = elseLines || `${innerIndent}void 0;`;
          result += ` else {\n${elseBlock}\n${indent}}`;
        }
      }
      return result;
    }
    case "Assign": {
      // #940 (DEC-940-001): emit `let` on first assignment, bare on re-assignment.
      // seenNames is always provided when called from renderBody; when called
      // standalone (no seenNames), fall back to `let` for all assignments.
      const isFirstAssign = seenNames === undefined || !seenNames.has(stmt.target);
      if (seenNames !== undefined) {
        seenNames.add(stmt.target);
      }
      if (isFirstAssign) {
        return `${indent}let ${stmt.target} = ${renderExpr(stmt.value)};`;
      }
      // Subsequent assignment: bare re-assignment (no keyword).
      return `${indent}${stmt.target} = ${renderExpr(stmt.value)};`;
    }
    case "Unsupported":
      throw new UnsupportedAstError(stmt.reason);
  }
}

/**
 * Render a list of statements joined by newlines.
 *
 * @param stmts     — wire statements to render
 * @param indent    — indentation prefix (default "  ")
 * @param fnName    — optional function name forwarded to renderStmt for
 *   ImpureFunctionError messages. (DEC-WI888-007)
 * @param seedNames — optional set of names to pre-populate seenNames before
 *   walking the body.  Callers pass function parameter names here so that a
 *   body-level reassignment to a param (`param = expr`) emits bare assignment
 *   rather than `let param = expr` (which would shadow the parameter and cause
 *   a TS compile error).
 *
 * Internally allocates a `seenNames` Set per call (optionally seeded) so that
 * re-assigned variables within a single function body emit `let` + bare
 * assignment rather than `const` + `const` (which would be a TS compile error
 * for re-assignment). (#940 / DEC-940-001)
 *
 * @decision DEC-948-001 — renderBody accepts seedNames to pre-populate seenNames
 * @title Seed seenNames with function param names to prevent let-shadowing
 * @status accepted (#948)
 * @rationale Python allows re-assignment to a parameter in the same scope
 *   (`value = value.upper()`).  The #940 seenNames Set starts empty, so the
 *   first body-level assignment to a param emits `let param = expr` which
 *   re-declares the parameter and causes a TS compile error (Cannot redeclare
 *   block-scoped variable).  Seeding seenNames with all param names before
 *   walking the body treats the first such assignment as a re-assignment
 *   (bare `param = expr;`) — correct, idiomatic TS.  The seed does NOT affect
 *   assignments to new local names (those still get `let`).
 *   Cross-reference: #940, #948.
 */
export function renderBody(
  stmts: readonly WireStmt[],
  indent = "  ",
  fnName?: string,
  seedNames?: ReadonlySet<string>,
): string {
  // #940: seenNames tracks which variables have been let-declared.
  // #948: optionally pre-populate with param names so param re-assignment
  //   emits bare `param = expr;` instead of `let param = expr;`.
  const seenNames = seedNames ? new Set<string>(seedNames) : new Set<string>();
  return stmts.map((s) => renderStmt(s, indent, fnName, seenNames)).join("\n");
}
