// SPDX-License-Identifier: Apache-2.0
/**
 * A raised unit's record (#1652, DEC-DUC-C-UNIT-RECORD-001): what a raised C, C++ or Rust unit's
 * functions read besides each other, stored and mirrored beside them as a module record of kind
 * `c-unit`.
 *
 * @decision DEC-DUC-C-UNIT-RECORD-001
 * @title A raised unit's statics and initializers travel as a module record of kind `c-unit`
 * @status accepted (#1652)
 * @rationale
 *   A raised function reads its unit's statics (zlib's CRC tables) through `__ykStatic`; the
 *   statics' data is the unit's, not any one function's, and was not stored, so a receiver could
 *   not replay the evidence of a function that reads one (zlib: 16 of 44 conforming functions
 *   arrived `claimed`). The unit's record holds its functions (contract, identity, name), its
 *   statics (size, alignment, initial data, with 64-bit values as decimal strings), and the
 *   functions that construct its globals at startup (C++). It is a module record (`duc_modules`,
 *   stored and mirrored by its root) of its own kind, so a receiver's JavaScript-module checks
 *   (a module's `module`, `exports` and `require`, its statements run in order) do not apply to
 *   it. It is metadata beside the graphs: no graph's identity or root depends on it.
 */
import type { StaticDef } from "@yakcc/duc";

/** A static as JSON: an initial value that is a bigint is written `{ "big": "<decimal>" }`. */
type StaticJson = Record<string, unknown>;

/** A raised unit's record, as stored and served (a module record of kind `c-unit`). */
export interface CUnitRecord {
  readonly id: string;
  readonly kind: "c-unit";
  readonly statements: readonly {
    readonly specHash: string;
    readonly identity: string;
    readonly kind: "function";
    readonly declares: readonly string[];
  }[];
  /** The unit's statics, by name (StaticDef, 64-bit values encoded). */
  readonly statics: Readonly<Record<string, StaticJson>>;
  /** The functions that construct the unit's globals at startup, in order (C++). */
  readonly initializers: readonly string[];
}

const encode = (v: unknown): unknown =>
  typeof v === "bigint"
    ? { big: v.toString() }
    : Array.isArray(v)
      ? v.map(encode)
      : v !== null && typeof v === "object"
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encode(x)]))
        : v;

const decode = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(decode);
  if (v !== null && typeof v === "object") {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o);
    if (keys.length === 1 && keys[0] === "big" && typeof o.big === "string") return BigInt(o.big);
    return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, decode(x)]));
  }
  return v;
};

/** A unit's statics as the record holds them. */
export function staticsToJson(statics: ReadonlyMap<string, StaticDef>): Record<string, StaticJson> {
  const out: Record<string, StaticJson> = {};
  for (const [k, d] of [...statics].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    out[k] = encode(d) as StaticJson;
  return out;
}

/** A record's statics as the C memory model takes them. */
export function staticsFromJson(
  statics: Readonly<Record<string, StaticJson>>,
): Map<string, StaticDef> {
  return new Map(Object.entries(statics).map(([k, d]) => [k, decode(d) as StaticDef]));
}

/** Whether a module record is a raised unit's. */
export function isCUnitRecord(record: { readonly kind?: unknown }): record is CUnitRecord {
  return record.kind === "c-unit";
}
