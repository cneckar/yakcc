import { describe, expect, it } from "vitest";
import { liftAtom } from "./lift.js";
import { isHeapToken, loweringView } from "./ordering.js";
import type { DucGraph, ValueId } from "./types.js";

/**
 * The walk `loweringView` did before each token was resolved once (#1652): every heap operation's
 * token walked again, through every select before it. The order it gives is the reference.
 */
function walkedAfter(g: DucGraph): Map<string, ValueId[]> {
  const producer = new Map(g.nodes.flatMap((n) => n.outputs.map((v) => [v, n] as const)));
  const heapCarries = new Map<string, Set<number>>();
  for (const n of g.nodes) {
    if (n.loop === undefined) continue;
    const idx = new Set<number>();
    n.loop.carry.forEach((v, i) => {
      const p = producer.get(v);
      if (p !== undefined && isHeapToken(p)) idx.add(i);
    });
    if (idx.size > 0) heapCarries.set(n.id, idx);
  }
  const resolve = (v: ValueId, seen: Set<ValueId>): ValueId[] => {
    if (seen.has(v)) return [];
    seen.add(v);
    const p = producer.get(v);
    if (p === undefined || p.kind === "literal-source") return [];
    if (p.kind === "sel" && p.label === "heap")
      return [...resolve(p.inputs[1] as ValueId, seen), ...resolve(p.inputs[2] as ValueId, seen)];
    if (p.kind === "carry-source" && isHeapToken(p)) return [];
    if (p.kind === "loop" && p.loop !== undefined) {
      const i = p.outputs.indexOf(v);
      const carries = heapCarries.get(p.id);
      if (carries?.has(i) === true) {
        const inside = resolve(p.loop.next[i] as ValueId, seen);
        if (inside.length > 0) return inside;
        const kept = p.outputs.filter((_, j) => !carries.has(j));
        const within = kept[0] ?? p.loop.iterate?.element ?? p.loop.cond;
        if (within !== undefined) return [within];
        return [...carries].flatMap((j) => resolve(p.inputs[j] as ValueId, seen));
      }
    }
    return [v];
  };
  const after = new Map<string, ValueId[]>();
  for (const n of g.nodes) {
    if (isHeapToken(n)) continue;
    if (n.order === 1) {
      const deps = [...new Set(resolve(n.inputs[n.inputs.length - 1] as ValueId, new Set()))];
      if (deps.length > 0) after.set(n.id, deps);
    }
    const drop = heapCarries.get(n.id);
    if (drop !== undefined && n.loop !== undefined) {
      const starts = [...drop].flatMap((i) => resolve(n.inputs[i] as ValueId, new Set()));
      if (starts.length > 0) after.set(n.id, [...new Set(starts)]);
    }
  }
  return after;
}

/** A dispatch like llhttp's: a switch in a loop, each case writing the state, then more writes. */
function dispatch(cases: number): string {
  const arms = Array.from(
    { length: cases },
    (_, i) =>
      `      case ${i}: if (s.buf[s.i] === ${i}) { s.state = ${(i + 1) % cases}; s.n += ${i}; } else { s.err = ${i}; } break;`,
  ).join("\n");
  return `export function run(s: { state: number; i: number; n: number; err: number; buf: number[] }): number {
  while (s.i < s.buf.length) {
    switch (s.state) {
${arms}
    }
    s.i = s.i + 1;
    if (s.err !== 0) return s.err;
  }
  s.n = s.n * 2;
  s.err = s.n;
  return s.n;
}`;
}

describe("loweringView's order: each token resolved once (#1652)", () => {
  const sources: Record<string, string> = {
    "writes in branches, then a write": `export function f(o: { a: number; b: number }, c: boolean): number {
  if (c) { o.a = 1; } else { o.b = 2; }
  if (o.a > 0) { o.b = o.a; }
  o.a = o.b + 1;
  return o.a;
}`,
    "a loop with no heap operation of its own, then a write": `export function g(o: { a: number }, xs: number[]): number {
  let t = 0;
  for (const x of xs) { t = t + x; }
  o.a = t;
  return o.a;
}`,
    "nested loops writing": `export function h(o: { a: number[] }, n: number): number {
  for (let i = 0; i < n; i++) { for (let j = 0; j < i; j++) { o.a[j] = o.a[j] + i; } o.a[i] = 0; }
  return o.a.length;
}`,
    "a dispatch of 8 cases": dispatch(8),
    "a dispatch of 60 cases": dispatch(60),
  };
  for (const [name, src] of Object.entries(sources)) {
    it(`gives the order the walk gave: ${name}`, () => {
      const g = liftAtom(src);
      const { after } = loweringView(g);
      expect(after.size).toBeGreaterThan(0);
      expect(new Map(after)).toEqual(walkedAfter(g));
    });
  }

  it("lists each operation once", () => {
    const { after } = loweringView(liftAtom(dispatch(60)));
    for (const deps of after.values()) expect(new Set(deps).size).toBe(deps.length);
  });
});
