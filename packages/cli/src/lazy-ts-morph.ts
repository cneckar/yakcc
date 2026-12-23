// SPDX-License-Identifier: Apache-2.0
/**
 * `ts-morph` for the hook-only entry, loaded on first use (#1667 12-23 22:05, ruling 2).
 *
 * The hooks' modules import ts-morph at their top (the contracts' canonical AST, the source
 * extractors), and loading it, with the TypeScript compiler, costs 0.2 s: most of a hook's start,
 * though a prompt or an end of session never parses code. The hook build (tsup.config.ts) resolves
 * `ts-morph` to this file, whose exports stand for the real ones and load them when first touched.
 * The code is the same and runs the same; only when ts-morph is loaded changes. The full CLI
 * imports ts-morph itself, as before.
 */
import { createRequire } from "node:module";

type TsMorph = typeof import("ts-morph");

let real: TsMorph | undefined;
const load = (): TsMorph => {
  real ??= createRequire(import.meta.url)("ts-morph") as TsMorph;
  return real;
};

/** Stands for ts-morph's export `key`: reads, calls and `new` go to the real one. */
function lazy<K extends keyof TsMorph>(key: K): TsMorph[K] {
  const target = load as unknown as object;
  const it = (): object => load()[key] as unknown as object;
  return new Proxy(function stand() {}, {
    get: (_t, p) => Reflect.get(it(), p),
    has: (_t, p) => Reflect.has(it(), p),
    ownKeys: () => Reflect.ownKeys(it()),
    getOwnPropertyDescriptor: (_t, p) => {
      const d = Reflect.getOwnPropertyDescriptor(it(), p);
      return d === undefined ? undefined : { ...d, configurable: true };
    },
    getPrototypeOf: () => Reflect.getPrototypeOf(it()),
    apply: (_t, self, args) => Reflect.apply(it() as (...a: unknown[]) => unknown, self, args),
    construct: (_t, args) => Reflect.construct(it() as new (...a: unknown[]) => object, args),
  }) as unknown as TsMorph[K];
  void target;
}

export const Node = lazy("Node");
export const NodeFlags = lazy("NodeFlags");
export const Project = lazy("Project");
export const ScriptKind = lazy("ScriptKind");
export const SyntaxKind = lazy("SyntaxKind");
export const ts = lazy("ts");
export const VariableDeclarationKind = lazy("VariableDeclarationKind");
