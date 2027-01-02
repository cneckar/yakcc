// SPDX-License-Identifier: Apache-2.0
/**
 * @decision DEC-MCP-FIND-ASKS-001
 * title: yakcc_find_modules asks one question when it cannot decide (#2023)
 * status: accepted (the owner approved the contract change, 2026-12-13)
 * rationale:
 *   B22 (#2008) found that a model's spec is too loose to pick the least module (stage 2: best 3 of
 *   7), that a session never searches a narrow part of a job by itself (stage 4: 0 of 7), and that
 *   deciding the least of several passing modules gives false reuse (`_isIndex` for is-digits).
 *   A prompt revision and a per-sentence hook search were measured and did not help. What is left
 *   is the tool asking:
 *   - When several candidates pass and none calls the others, it runs them on generated inputs of
 *     the spec's types and shows the few inputs on which their results differ. The model answers
 *     with examples, and the same call decides. When no generated input tells them apart, they are
 *     equivalent on that evidence, and the smallest is decided, saying so.
 *   - When the need reads as a job of several parts, it names the parts it sees and asks for each
 *     part's signature and examples, so each part is decided by running, never from wording.
 *   - One extra round at most: a call with `round: 2` asks nothing. The tool keeps no state.
 */
import { type Loaded, call } from "../behavior.js";
import type { ModuleExample } from "./modules.js";

/** The most generated inputs a distinguishing run tries. */
export const MAX_GENERATED = 200;
/** The most distinguishing inputs an ask shows. */
export const MAX_DISTINGUISH = 3;

const EDGE_STRINGS = ["", " ", "0", "01", " 1", "1.5", "-1", "abc", "ABC", "a b", "a,b", "\n", "é"];
const EDGE_NUMBERS: unknown[] = [0, 1, -1, 0.5, 2 ** 53, -(2 ** 31), { $type: "NaN" }];

type Kind = "string" | "number" | "boolean" | "array" | "object" | "null" | "other";

const kindOfValue = (v: unknown): Kind =>
  v === null
    ? "null"
    : Array.isArray(v)
      ? "array"
      : typeof v === "string" || typeof v === "number" || typeof v === "boolean"
        ? (typeof v as Kind)
        : typeof v === "object"
          ? "object"
          : "other";

/** A spec type's kind, when it names one plainly: "string", "number[]", "Record<..>", "{ a: .. }". */
export function kindOfType(type: string | undefined): Kind | undefined {
  if (type === undefined) return undefined;
  const t = type.trim();
  if (/\[\]$|^(readonly\s+)?(Array|ReadonlyArray)</.test(t)) return "array";
  if (/^(string)$/i.test(t)) return "string";
  if (/^(number|integer|bigint)$/i.test(t)) return "number";
  if (/^boolean$/i.test(t)) return "boolean";
  if (/^\{|^Record</.test(t) || /^object$/i.test(t)) return "object";
  return undefined;
}

/** Values of a kind: edge values, then edits of the example's own value. */
function valuesOf(kind: Kind, own: unknown): unknown[] {
  switch (kind) {
    case "string": {
      const s = typeof own === "string" ? own : "";
      const edits =
        s.length > 0
          ? [
              s.slice(1),
              s.slice(0, -1),
              `${s}x`,
              `${s}0`,
              ` ${s}`,
              `${s} `,
              s.toUpperCase(),
              s.toLowerCase(),
              `${s}${s}`,
            ]
          : [];
      return [...EDGE_STRINGS, ...edits];
    }
    case "number": {
      const n = typeof own === "number" ? own : 0;
      return [...EDGE_NUMBERS, n + 1, n - 1, -n, n + 0.5, n * 10];
    }
    case "boolean":
      return [true, false];
    case "array": {
      const xs = Array.isArray(own) ? own : [];
      return [[], xs.slice(0, 1), [...xs].reverse(), [...xs, ...xs], xs.slice(1)];
    }
    case "object": {
      const o = own !== null && typeof own === "object" && !Array.isArray(own) ? own : {};
      const keys = Object.keys(o);
      const dropped = keys.length > 0 ? Object.fromEntries(Object.entries(o).slice(1)) : {};
      return [{}, dropped, { ...o, extra: 1 }, { nested: { ...o } }];
    }
    default:
      return [];
  }
}

const argsKey = (args: readonly unknown[]): string => JSON.stringify(args);

/** The most same-class substitutions generated in all (#2960 row 1). */
export const MAX_SUBSTITUTIONS = 320;

/**
 * Strings like the example, one character changed to another of its class (#2960 row 1): a digit
 * to each other digit, a hex letter to each other hex letter of its case, another letter to a few
 * of its case. A validator's one valid example then yields other valid members of the wider
 * domains its candidates may state: a v1 UUID yields v4 UUIDs, which a v1-only validator rejects
 * and a UUID validator accepts. Random edits alone (a dropped or added character) leave nothing
 * valid, so they could not tell such candidates apart.
 */
export function substitutions(s: string): string[] {
  const out: string[] = [];
  const hexy = /^[0-9a-f-]*$/i.test(s) || /[0-9a-f]{8}/i.test(s);
  const classOf = (c: string): string => {
    if (/[0-9]/.test(c)) return "0123456789";
    if (/[a-f]/.test(c) && hexy) return "abcdef";
    if (/[A-F]/.test(c) && hexy) return "ABCDEF";
    if (/[a-z]/.test(c)) return "aqz";
    if (/[A-Z]/.test(c)) return "AQZ";
    return "";
  };
  for (let i = 0; i < s.length && out.length < MAX_SUBSTITUTIONS; i++) {
    const c = s[i] as string;
    for (const d of classOf(c)) {
      if (d === c) continue;
      out.push(s.slice(0, i) + d + s.slice(i + 1));
      if (out.length >= MAX_SUBSTITUTIONS) break;
    }
  }
  return out;
}

/**
 * Inputs of the spec's types (#2023): each is one of the examples with one argument replaced by a
 * value of that argument's kind (from `inputs[i].type` when it names one, else from the example's
 * own value), plus null. Examples' own arguments are left out. At most MAX_GENERATED.
 */
export function generateInputs(
  examples: readonly ModuleExample[],
  inputs: readonly { readonly type: string }[] = [],
  /** With each string's same-class substitutions (#2960 row 1); off, the edits alone. */
  substitute = true,
): unknown[][] {
  const seen = new Set(examples.map((e) => argsKey(e.args)));
  const out: unknown[][] = [];
  for (const ex of examples) {
    ex.args.forEach((own, i) => {
      const kind = kindOfType(inputs[i]?.type) ?? kindOfValue(own);
      for (const v of [...valuesOf(kind, own), null]) {
        const args = ex.args.map((a, j) => (j === i ? v : a));
        const key = argsKey(args);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(args);
      }
    });
  }
  const edits = out.slice(0, MAX_GENERATED);
  if (!substitute) return edits;
  // Then each string argument's same-class substitutions (#2960 row 1), past the edits' cap and
  // at most MAX_SUBSTITUTIONS in all.
  const cap = edits.length + MAX_SUBSTITUTIONS;
  for (const ex of examples)
    ex.args.forEach((own, i) => {
      if (typeof own !== "string") return;
      for (const v of substitutions(own)) {
        if (edits.length >= cap) return;
        const args = ex.args.map((a, j) => (j === i ? v : a));
        const key = argsKey(args);
        if (seen.has(key)) continue;
        seen.add(key);
        edits.push(args);
      }
    });
  return edits;
}

/** One distinguishing input: its arguments and which candidates give which result. */
export interface Distinguishing {
  readonly args: readonly unknown[];
  readonly results: readonly ({ readonly returns: unknown } | { readonly throws: true })[] &
    readonly { readonly ids: readonly string[] }[];
}

/** A tagged value as the model reads it: NaN, undefined and the like by name. */
export function shown(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(shown);
  if (v === null || typeof v !== "object") return v;
  const t = (v as { $type?: string }).$type;
  if (t !== undefined) return t;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shown(x)]));
}

const resultOf = (key: string): unknown => {
  if (key.startsWith("#")) return `(a long value, ${key})`;
  try {
    return shown(JSON.parse(key));
  } catch {
    return key;
  }
};

/**
 * Run each candidate on each input, and pick up to MAX_DISTINGUISH inputs on which their results
 * differ, greedily: each next input is the one that splits the candidates into the most groups not
 * yet told apart. An input on which every candidate throws or times out tells nothing.
 */
export function distinguish(
  loaded: ReadonlyMap<string, Loaded>,
  inputs: readonly unknown[][],
): { picked: Distinguishing[]; tried: number; accepted: number; booleans: boolean } {
  const ids = [...loaded.keys()];
  const rows: { args: unknown[]; keys: string[] }[] = [];
  // For validators (#2960 row 1): inputs some candidate accepted (returned true), and whether every
  // result was a boolean (and there was at least one).
  let accepted = 0;
  let booleans = true;
  let returned = false;
  for (const args of inputs) {
    const keys = ids.map((id) => {
      const r = call(loaded.get(id) as Loaded, args);
      return r.ok ? `=${r.key}` : r.error === "timeout" ? "!timeout" : "!throws";
    });
    if (keys.every((k) => k.startsWith("!"))) continue;
    returned = true;
    if (keys.some((k) => k.startsWith("=") && k !== "=true" && k !== "=false")) booleans = false;
    if (keys.includes("=true")) accepted++;
    if (new Set(keys).size > 1) rows.push({ args, keys });
  }
  // Groups of candidates not yet told apart, as a key per candidate.
  let group = ids.map(() => "");
  const picked: Distinguishing[] = [];
  while (picked.length < MAX_DISTINGUISH) {
    let best: { row: (typeof rows)[number]; groups: number } | undefined;
    for (const row of rows) {
      const groups = new Set(group.map((g, i) => `${g}|${row.keys[i]}`)).size;
      if (groups > new Set(group).size && (best === undefined || groups > best.groups))
        best = { row, groups };
    }
    if (best === undefined) break;
    const row = best.row;
    group = group.map((g, i) => `${g}|${row.keys[i]}`);
    const byKey = new Map<string, string[]>();
    row.keys.forEach((k, i) => byKey.set(k, [...(byKey.get(k) ?? []), ids[i] as string]));
    picked.push({
      args: shown(row.args) as unknown[],
      results: [...byKey].map(([k, who]) =>
        k.startsWith("=")
          ? { returns: resultOf(k.slice(1)), ids: who }
          : { throws: true as const, ids: who },
      ),
    } as Distinguishing);
  }
  return { picked, tried: inputs.length, accepted, booleans: booleans && returned };
}

/**
 * The parts a need reads as, from its wording only (#2023, fixed before measuring): split at
 * sentence ends, ";", "then" / "and then", ", and ", and at " and " when both sides have at least 4
 * words. A piece under 3 words joins its neighbor. One piece means the need is not several parts.
 */
export function splitParts(need: string): string[] {
  const words = (s: string): number => s.trim().split(/\s+/).filter(Boolean).length;
  let pieces = need
    .split(/(?<=[.!?])\s+|\s*;\s*|,?\s+and then\s+|,?\s+then\s+|,\s+and\s+/i)
    .flatMap((p) => {
      const halves = p.split(/\s+and\s+/i);
      if (halves.length < 2) return [p];
      // Only where every side is a clause of its own (at least 4 words).
      return halves.every((h) => words(h) >= 4) ? halves : [p];
    })
    .map((p) =>
      p
        .trim()
        .replace(/^(and\s+)?then\s+/i, "")
        .replace(/[.!?]+$/, ""),
    )
    .filter((p) => p.length > 0);
  const merged: string[] = [];
  for (const p of pieces) {
    if (words(p) < 3 && merged.length > 0) merged[merged.length - 1] += ` ${p}`;
    else merged.push(p);
  }
  // A short first piece joins the next.
  if (merged.length > 1 && words(merged[0] as string) < 3) {
    const [first, second, ...rest] = merged;
    pieces = [`${first} ${second}`, ...rest];
    return pieces;
  }
  return merged;
}
