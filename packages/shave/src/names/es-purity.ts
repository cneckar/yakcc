// SPDX-License-Identifier: Apache-2.0
/**
 * @decision DEC-SHAVE-ES-PURITY-001
 * title: What an ES module's statement does with what it imports, shown from the package's sources
 * status: accepted (#2128, the steward's order of 2026-12-17: an import through a package's entry
 *   keeps what the imported name reaches)
 * rationale:
 *   A module that runs keeps every statement that may have an effect (#1958). A statement that
 *   reads what it imports, extends an imported class, constructs one, or calls an imported helper
 *   (date-fns's `parsers = { G: new EraParser(), … }`, its locale's `buildMatchFn({ … })`) was
 *   taken to have one, so a package's entry that requests every module ran, and kept, all of them.
 *   These are shown, from the sources of the package being shaved, and refused otherwise:
 *
 *   - Reading an import has no effect when the module it comes from is not in an import cycle with
 *     the reader: that module has run, its binding is set (a cycle could read it before it is: a
 *     TDZ error).
 *   - A call of a function declaration has none when its body only declares constants of pure
 *     values and returns one, its parameters' defaults pure: it makes values, it does nothing.
 *   - A `new` of a class has none when its instance fields' initializers are pure, its constructor
 *     only calls `super` and sets fields of `this` with pure values, no class of its chain has a
 *     setter, and its base, if any, is such a class.
 *
 *   Only a package's own ES modules are read; a name another package gives, a global, or anything
 *   else is not shown pure. Purity is used to decide a statement's `effect` and nothing else: what a
 *   statement reads and links is unchanged.
 */
import { Node, Project, ScriptKind, type SourceFile, SyntaxKind } from "ts-morph";

/** A module's ESM record as the shave reads it. */
export interface EsmFacts {
  readonly imports: readonly { local: string; module: string; name: string }[];
  readonly exports: Readonly<Record<string, string | { module: string; name: string }>>;
  readonly exportStar: readonly string[];
}

/** The names a statement's effect check may take as pure, beyond the module's own. */
export interface PureNames {
  /** Imported names read without effect. */
  readonly reads: ReadonlySet<string>;
  /** Names a call of which, with pure arguments, has no effect. */
  readonly calls: ReadonlySet<string>;
  /** Names a `new` of which, with pure arguments, has no effect. */
  readonly news: ReadonlySet<string>;
}

type Declared = { kind: "function"; node: Node } | { kind: "class"; node: Node } | undefined;

/**
 * The purity of a package's ES modules' exports, from their sources: `source(id)` gives a module's
 * text, `esm(id)` its record; both undefined for a module that is not the package's.
 */
export function esPurity(
  source: (id: string) => string | undefined,
  esm: (id: string) => EsmFacts | undefined,
): { namesFor(id: string): PureNames } {
  const files = new Map<string, SourceFile | null>();
  const fileOf = (id: string): SourceFile | undefined => {
    if (!files.has(id)) {
      const text = source(id);
      files.set(
        id,
        text === undefined
          ? null
          : new Project({ useInMemoryFileSystem: true }).createSourceFile("m.ts", text, {
              scriptKind: ScriptKind.TS,
            }),
      );
    }
    return files.get(id) ?? undefined;
  };

  // --- import cycles: modules in one strongly connected component may read each other early ----
  const sccOf = new Map<string, number>();
  const edges = (id: string): string[] => {
    const e = esm(id);
    if (e === undefined) return [];
    return [
      ...e.imports.map((i) => i.module),
      ...e.exportStar,
      ...Object.values(e.exports).flatMap((x) => (typeof x === "string" ? [] : [x.module])),
    ];
  };
  const tarjan = (start: string): void => {
    // Iterative Tarjan over the modules reachable from `start`.
    let index = 0;
    const idx = new Map<string, number>();
    const low = new Map<string, number>();
    const stack: string[] = [];
    const on = new Set<string>();
    const work: { id: string; next: string[]; i: number }[] = [];
    const push = (id: string) => {
      idx.set(id, index);
      low.set(id, index);
      index++;
      stack.push(id);
      on.add(id);
      work.push({ id, next: edges(id), i: 0 });
    };
    push(start);
    while (work.length > 0) {
      const top = work[work.length - 1] as (typeof work)[number];
      if (top.i < top.next.length) {
        const w = top.next[top.i++] as string;
        if (sccOf.has(w)) continue;
        if (!idx.has(w)) push(w);
        else if (on.has(w))
          low.set(top.id, Math.min(low.get(top.id) as number, idx.get(w) as number));
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent !== undefined)
        low.set(parent.id, Math.min(low.get(parent.id) as number, low.get(top.id) as number));
      if (low.get(top.id) === idx.get(top.id)) {
        const component = sccOf.size;
        for (;;) {
          const x = stack.pop() as string;
          on.delete(x);
          sccOf.set(x, component);
          if (x === top.id) break;
        }
      }
    }
  };
  const sameCycle = (a: string, b: string): boolean => {
    if (!sccOf.has(a)) tarjan(a);
    if (!sccOf.has(b)) tarjan(b);
    return a === b || sccOf.get(a) === sccOf.get(b);
  };

  // --- what an export is: a function or class declaration of the module that binds it ----------
  const declarationOf = (id: string, local: string): Declared => {
    const f = fileOf(id);
    if (f === undefined) return undefined;
    for (const st of f.getStatements()) {
      if (Node.isFunctionDeclaration(st) && st.getName() === local && st.getBody() !== undefined)
        return { kind: "function", node: st };
      if (Node.isClassDeclaration(st) && st.getName() === local) return { kind: "class", node: st };
    }
    return undefined;
  };
  /** The module and local an export of `name` is, through re-exports and `export *`. */
  const resolve = (
    id: string,
    name: string,
    depth = 0,
  ): { id: string; local: string } | undefined => {
    const e = esm(id);
    if (e === undefined || depth > 32) return undefined;
    const own = e.exports[name];
    if (typeof own === "string") {
      // An exported name the module imports is the binding it imports.
      const imp = e.imports.find((i) => i.local === own);
      return imp !== undefined ? resolve(imp.module, imp.name, depth + 1) : { id, local: own };
    }
    if (own !== undefined) return resolve(own.module, own.name, depth + 1);
    if (name === "default") return undefined;
    const found = e.exportStar.flatMap((s) => {
      const r = resolve(s, name, depth + 1);
      return r === undefined ? [] : [r];
    });
    const [one, ...rest] = found;
    return one !== undefined && rest.every((r) => r.id === one.id && r.local === one.local)
      ? one
      : undefined;
  };
  /** A name as it is read in module `id`: its own declaration, or what it imports. */
  const binding = (id: string, local: string): { id: string; local: string } | undefined => {
    const imp = esm(id)?.imports.find((i) => i.local === local);
    return imp !== undefined ? resolve(imp.module, imp.name) : { id, local };
  };

  /** The names a function or class body may read without effect: the module's own and imports. */
  const scopeNames = (id: string): Set<string> => {
    const out = new Set<string>();
    const f = fileOf(id);
    if (f === undefined) return out;
    for (const st of f.getStatements()) {
      if (Node.isFunctionDeclaration(st) || Node.isClassDeclaration(st)) {
        const n = st.getName();
        if (n !== undefined) out.add(n);
      } else if (Node.isVariableStatement(st))
        for (const d of st.getDeclarations()) {
          const n = d.getNameNode();
          if (Node.isIdentifier(n)) out.add(n.getText());
        }
    }
    for (const i of esm(id)?.imports ?? []) out.add(i.local);
    return out;
  };

  const callMemo = new Map<string, boolean>();
  const newMemo = new Map<string, boolean>();
  /** Whether a call of `local` in module `id` has no effect, its arguments pure. */
  const callPure = (id: string, local: string): boolean => {
    const b = binding(id, local);
    if (b === undefined) return false;
    const key = `${b.id}#${b.local}`;
    const memo = callMemo.get(key);
    if (memo !== undefined) return memo;
    callMemo.set(key, false);
    const d = declarationOf(b.id, b.local);
    let ok = false;
    if (d?.kind === "function" && Node.isFunctionDeclaration(d.node)) {
      const fn = d.node;
      const names = scopeNames(b.id);
      const pure = (e: Node) => pureValue(e, names);
      ok =
        !fn.isAsync() &&
        !fn.isGenerator() &&
        fn.getParameters().every((p) => {
          const n = p.getNameNode();
          if (!Node.isIdentifier(n)) return false;
          const init = p.getInitializer();
          if (init !== undefined && !pure(init)) return false;
          names.add(n.getText());
          return true;
        }) &&
        (fn.getBody() as Node)
          .getChildSyntaxListOrThrow()
          .getChildren()
          .every((st) => {
            if (Node.isReturnStatement(st)) {
              const e = st.getExpression();
              return e === undefined || pure(e);
            }
            if (Node.isVariableStatement(st))
              return st.getDeclarations().every((v) => {
                const n = v.getNameNode();
                const init = v.getInitializer();
                if (!Node.isIdentifier(n) || (init !== undefined && !pure(init))) return false;
                names.add(n.getText());
                return true;
              });
            return false;
          });
    }
    callMemo.set(key, ok);
    return ok;
  };
  /** Whether `new local(…)` in module `id` has no effect, its arguments pure. */
  const newPure = (id: string, local: string): boolean => {
    const b = binding(id, local);
    if (b === undefined) return false;
    const key = `${b.id}#${b.local}`;
    const memo = newMemo.get(key);
    if (memo !== undefined) return memo;
    newMemo.set(key, false);
    const d = declarationOf(b.id, b.local);
    let ok = false;
    if (d?.kind === "class" && Node.isClassDeclaration(d.node)) {
      const c = d.node;
      const names = scopeNames(b.id);
      const heritage = c.getHeritageClauses().flatMap((h) => h.getTypeNodes());
      const base = heritage[0]?.getExpression();
      ok =
        heritage.length <= 1 &&
        (base === undefined ||
          (Node.isIdentifier(base) &&
            newPure(b.id, base.getText()) &&
            !hasSetter(b.id, base.getText()))) &&
        c.getMembers().every((m) => {
          if (Node.isSetAccessorDeclaration(m)) return false;
          if (Node.isClassStaticBlockDeclaration(m)) return true;
          if (Node.isPropertyDeclaration(m) && !m.isStatic()) {
            const init = m.getInitializer();
            return init === undefined || pureValue(init, names);
          }
          if (Node.isConstructorDeclaration(m)) return pureConstructor(m, names);
          return true;
        });
    }
    newMemo.set(key, ok);
    return ok;
  };
  /** Whether a class (through its chain) defines a setter: `this.x = v` may run it. */
  const hasSetter = (id: string, local: string, depth = 0): boolean => {
    const b = binding(id, local);
    const d = b === undefined ? undefined : declarationOf(b.id, b.local);
    if (b === undefined || d?.kind !== "class" || !Node.isClassDeclaration(d.node) || depth > 32)
      return true;
    if (d.node.getMembers().some((m) => Node.isSetAccessorDeclaration(m))) return true;
    const base = d.node.getHeritageClauses()[0]?.getTypeNodes()[0]?.getExpression();
    return (
      base !== undefined && (!Node.isIdentifier(base) || hasSetter(b.id, base.getText(), depth + 1))
    );
  };
  /** A constructor that calls `super` and sets fields of `this`, with pure values only. */
  const pureConstructor = (ctor: Node, outer: ReadonlySet<string>): boolean => {
    if (!Node.isConstructorDeclaration(ctor)) return false;
    const names = new Set(outer);
    for (const p of ctor.getParameters()) {
      const n = p.getNameNode();
      if (!Node.isIdentifier(n) || p.getScope() !== undefined || p.isReadonly()) return false;
      const init = p.getInitializer();
      if (init !== undefined && !pureValue(init, names)) return false;
      names.add(n.getText());
    }
    const body = ctor.getBody();
    if (body === undefined) return false;
    return body
      .getChildSyntaxListOrThrow()
      .getChildren()
      .every((st) => {
        if (!Node.isExpressionStatement(st)) return false;
        const e = st.getExpression();
        if (Node.isCallExpression(e) && e.getExpression().getKind() === SyntaxKind.SuperKeyword)
          return e.getArguments().every((a) => !Node.isSpreadElement(a) && pureValue(a, names));
        if (
          Node.isBinaryExpression(e) &&
          e.getOperatorToken().getKind() === SyntaxKind.EqualsToken
        ) {
          const left = e.getLeft();
          return (
            Node.isPropertyAccessExpression(left) &&
            left.getExpression().getKind() === SyntaxKind.ThisKeyword &&
            pureValue(e.getRight(), names)
          );
        }
        return false;
      });
  };
  /** A value whose evaluation has no effect: a literal, a name in scope, a function, a literal object. */
  const pureValue = (e: Node, names: ReadonlySet<string>): boolean => {
    if (Node.isParenthesizedExpression(e)) return pureValue(e.getExpression(), names);
    if (
      Node.isStringLiteral(e) ||
      Node.isNumericLiteral(e) ||
      Node.isNoSubstitutionTemplateLiteral(e) ||
      Node.isTrueLiteral(e) ||
      Node.isFalseLiteral(e) ||
      Node.isNullLiteral(e) ||
      Node.isRegularExpressionLiteral(e)
    )
      return true;
    if (Node.isIdentifier(e)) return e.getText() === "undefined" || names.has(e.getText());
    if (Node.isPrefixUnaryExpression(e))
      return (
        (e.getOperatorToken() === SyntaxKind.MinusToken ||
          e.getOperatorToken() === SyntaxKind.PlusToken) &&
        Node.isNumericLiteral(e.getOperand())
      );
    if (Node.isFunctionExpression(e) || Node.isArrowFunction(e)) return true;
    if (Node.isArrayLiteralExpression(e))
      return e.getElements().every((x) => !Node.isSpreadElement(x) && pureValue(x, names));
    if (Node.isObjectLiteralExpression(e))
      return e.getProperties().every((p) => {
        const name = (p as Node & { getNameNode?(): Node }).getNameNode?.();
        if (name !== undefined && Node.isComputedPropertyName(name)) return false;
        if (Node.isPropertyAssignment(p)) {
          const init = p.getInitializer();
          return init !== undefined && pureValue(init, names);
        }
        if (Node.isShorthandPropertyAssignment(p)) return names.has(p.getName());
        return Node.isMethodDeclaration(p);
      });
    return false;
  };

  return {
    namesFor(id: string): PureNames {
      const reads = new Set<string>();
      const calls = new Set<string>();
      const news = new Set<string>();
      for (const i of esm(id)?.imports ?? []) {
        const from = binding(id, i.local);
        if (from === undefined || source(from.id) === undefined || sameCycle(id, from.id)) continue;
        reads.add(i.local);
        if (callPure(id, i.local)) calls.add(i.local);
        if (newPure(id, i.local)) news.add(i.local);
      }
      return { reads, calls, news };
    },
  };
}
