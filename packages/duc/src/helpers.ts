// SPDX-License-Identifier: Apache-2.0
/**
 * Babel's and TypeScript's module helpers, known by their graph (#2022 rule 7, #2128).
 *
 * Compilers put the same few helpers at the top of every module they emit: `_typeof`,
 * `_interopRequireDefault`, and others. Some of them cannot be shown pure by reading their graph:
 * `_typeof` reassigns its own module binding on its first call, a write to module state. Each is
 * stated here once, with what it does, and a stored atom is that helper when its graph is the
 * helper's graph: the identity of the graph its source lifts to, never its name. The sources are
 * lifted when the table is first read, so the table follows the graph format.
 */
import { liftAtom } from "./lift.js";
import { packGraph } from "./store.js";

/** What a known helper does, for the reductions that call it (DEC-SPECIALIZE-001, rule 7). */
export interface KnownHelper {
  /** The helper's name where compilers emit it (for reports; never used to recognise it). */
  readonly name: string;
  /**
   * The argument positions whose objects it may write. Empty: it writes nothing reachable from
   * its arguments, and no state outside them (its own binding's rewrite aside, which changes no
   * result).
   */
  readonly writes: readonly number[];
  /** The helper's behaviour, as the host's own: what a call on these arguments returns. */
  readonly run: (...args: unknown[]) => unknown;
}

interface HelperSource extends KnownHelper {
  /** The helper's source as compilers emit it, one per form that lifts to a different graph. */
  readonly sources: readonly string[];
}

const HELPERS: readonly HelperSource[] = [
  {
    name: "_typeof",
    writes: [],
    run: (o) => typeof o,
    sources: [
      // @babel/helpers 7.x (validator 13.15, date-fns 4.1).
      'function _typeof(o) { "@babel/helpers - typeof"; return _typeof = "function" == typeof Symbol && "symbol" == typeof Symbol.iterator ? function (o) { return typeof o; } : function (o) { return o && "function" == typeof Symbol && o.constructor === Symbol && o !== Symbol.prototype ? "symbol" : typeof o; }, _typeof(o); }',
    ],
  },
  {
    name: "_interopRequireDefault",
    writes: [],
    run: (e) =>
      e !== null && e !== undefined && (e as { __esModule?: unknown }).__esModule
        ? e
        : { default: e },
    sources: [
      // @babel/helpers 7.x (validator 13.15).
      "function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }",
    ],
  },
];

let byIdentity: Map<string, KnownHelper> | undefined;

/** The known helpers, by the identity of their graph. */
function table(): Map<string, KnownHelper> {
  if (byIdentity !== undefined) return byIdentity;
  const map = new Map<string, KnownHelper>();
  for (const { sources, ...helper } of HELPERS)
    for (const source of sources) {
      map.set(packGraph(liftAtom(source)).identity, helper);
      // As a function a module makes (a closure node of the module's graph), where a helper that
      // reassigns its own binding (`_typeof`) captures that binding's cell: another graph.
      const module = liftAtom(`${source}\nexports.__yakccHelper = ${helper.name};\n`);
      const made = module.nodes.find((n) => n.closure !== undefined && n.name === helper.name);
      if (made?.closure !== undefined) map.set(packGraph(made.closure).identity, helper);
    }
  byIdentity = map;
  return map;
}

/** The helper a stored graph is, by its identity; undefined when it is none of them. */
export function knownHelper(graphIdentity: string): KnownHelper | undefined {
  return table().get(graphIdentity);
}
