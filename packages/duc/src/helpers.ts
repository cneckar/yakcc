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
  /**
   * Babel's interop on a `require` (#2128): given, as its first argument, a module's exports that
   * can have no accessor, it runs no code of the program's, writes nothing another module sees,
   * and returns those exports or a new object with no accessor. Its other arguments must be
   * primitives.
   */
  readonly interop?: true;
  /**
   * Babel's interop on a `require` as `interop` says, but only where each module binding named
   * here is the known helper of that name (by its graph or its source), declared once and assigned
   * by nothing but its own body: the helper calls them (DEC-SHAVE-INTEROP-WILDCARD-001).
   */
  readonly interopNeeds?: readonly string[];
}

interface HelperSource extends KnownHelper {
  /** The helper's source as compilers emit it, one per form that lifts to a different graph. */
  readonly sources: readonly string[];
}

/** @babel/helpers 7.x's `_interopRequireWildcard`, as validator 13.15 ships it. */
const SOURCE_WILDCARD =
  'function _interopRequireWildcard(e, t) { if ("function" == typeof WeakMap) var r = new WeakMap(), n = new WeakMap(); return (_interopRequireWildcard = function _interopRequireWildcard(e, t) { if (!t && e && e.__esModule) return e; var o, i, f = { __proto__: null, default: e }; if (null === e || "object" != _typeof(e) && "function" != typeof e) return f; if (o = t ? n : r) { if (o.has(e)) return o.get(e); o.set(e, f); } for (var _t in e) "default" !== _t && {}.hasOwnProperty.call(e, _t) && ((i = (o = Object.defineProperty) && Object.getOwnPropertyDescriptor(e, _t)) && (i.get || i.set) ? o(f, _t, i) : f[_t] = e[_t]); return f; })(e, t); }';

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
    interop: true,
    run: (e) =>
      e !== null && e !== undefined && (e as { __esModule?: unknown }).__esModule
        ? e
        : { default: e },
    sources: [
      // @babel/helpers 7.x (validator 13.15).
      "function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }",
    ],
  },
  {
    // `import * as m from "./m"` compiled: `m` itself when it is an ES module's exports, else a
    // fresh object (no prototype) holding `default: m` and m's own keys, an accessor copied as one.
    // It writes only that object, its WeakMap caches and its own binding (the same function again).
    // An interop helper for load-time purity only where the module's `_typeof`, which it calls, is
    // Babel's (DEC-SHAVE-INTEROP-WILDCARD-001; the held-out census had removed the rule, #2128).
    name: "_interopRequireWildcard",
    writes: [],
    interopNeeds: ["_typeof"],
    run: (e, t) => {
      const m = e as Record<string, unknown> | null | undefined;
      if (!t && m && m.__esModule) return m;
      const f: Record<string, unknown> = Object.create(null);
      f.default = m;
      if (m === null || (typeof m !== "object" && typeof m !== "function")) return f;
      for (const k in m) {
        if (k === "default" || !Object.prototype.hasOwnProperty.call(m, k)) continue;
        const d = Object.getOwnPropertyDescriptor(m, k);
        if (d && (d.get || d.set)) Object.defineProperty(f, k, d);
        else f[k] = m[k];
      }
      return f;
    },
    sources: [
      // @babel/helpers 7.x (validator 13.15).
      SOURCE_WILDCARD,
    ],
  },
];

let byIdentity: Map<string, KnownHelper> | undefined;

/**
 * The helper a function declaration's source is, exactly (whitespace aside); undefined when none.
 * For reading another module's source without lifting it (#2128): the same sources as the graphs.
 */
export function knownHelperSource(source: string): KnownHelper | undefined {
  const norm = (t: string) => t.replace(/\s+/g, " ").trim();
  const text = norm(source);
  for (const { sources, ...helper } of HELPERS)
    if (sources.some((x) => norm(x) === text)) return helper;
  return undefined;
}

/** The known helpers, by the identity of their graph. */
function table(): Map<string, KnownHelper> {
  if (byIdentity !== undefined) return byIdentity;
  const map = new Map<string, KnownHelper>();
  for (const { sources, ...helper } of HELPERS)
    for (const source of sources) {
      // A source this lifter refuses is known by its text alone (knownHelperSource).
      try {
        liftAtom(source);
      } catch {
        continue;
      }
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
