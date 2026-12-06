// SPDX-License-Identifier: Apache-2.0
//
// @decision DEC-MUTATE-CONTEXT-001 (#1652)
// The mutation gate runs an atom in isolation. When the shave stores a function apart from a
// sibling it calls, or a raised Python function calls one of its lowering's top-level helpers, the
// atom cannot run on its own. The gate is given the module's other top-level functions as context.
// They are compiled to JavaScript, are never mutated, and are evaluated before each mutant. The
// rationale is in packages/variance/src/mutate/run.ts.

import { Node, Project, ScriptKind, SyntaxKind, ts } from "ts-morph";
import { atomDefinedNames } from "./duc-gate.js";

/**
 * Each top-level function declaration of a module, by name, as JavaScript without its `export` or
 * `default` modifiers. A declaration without a body (an overload) is left out. A module that does
 * not parse has none.
 */
export function moduleFunctionsOf(moduleSource: string): ReadonlyMap<string, string> {
  const functions = new Map<string, string>();
  let file: ReturnType<Project["createSourceFile"]>;
  try {
    const project = new Project({ useInMemoryFileSystem: true });
    file = project.createSourceFile("module.ts", moduleSource, { scriptKind: ScriptKind.TS });
  } catch {
    return functions;
  }
  for (const statement of file.getStatements()) {
    if (!Node.isFunctionDeclaration(statement)) continue;
    const name = statement.getName();
    if (name === undefined || !statement.hasBody() || functions.has(name)) continue;
    const keyword = statement.getFirstChildByKind(SyntaxKind.FunctionKeyword);
    if (keyword === undefined) continue;
    const text = `${statement.isAsync() ? "async " : ""}${moduleSource.slice(keyword.getStart(), statement.getEnd())}`;
    const js = ts.transpileModule(text, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        alwaysStrict: false,
      },
      reportDiagnostics: false,
    }).outputText;
    functions.set(name, js);
  }
  return functions;
}

/**
 * The mutation gate's context for one atom: the module's functions the atom does not itself
 * declare, or undefined when there are none.
 */
export function mutationContextFor(
  functions: ReadonlyMap<string, string>,
  atomSource: string,
): string | undefined {
  const own = new Set(atomDefinedNames(atomSource));
  const context = [...functions].filter(([name]) => !own.has(name)).map(([, js]) => js);
  return context.length > 0 ? context.join("\n") : undefined;
}
