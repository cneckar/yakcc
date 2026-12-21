// SPDX-License-Identifier: Apache-2.0
//
// bench/load-purity-census/outcome.mjs
//
// What a call does, as plain data both sides of the census check compare: check.mjs, and the worker
// a package's use-shaped call runs in (use-worker.mjs).

/** A value as it can be compared across two loads: functions by name and length. */
export function shape(v, seen = new Set()) {
  if (typeof v === "function") return `function ${v.name}/${v.length}`;
  if (v === null || typeof v !== "object") return v;
  if (seen.has(v)) return "[cycle]";
  seen.add(v);
  if (Array.isArray(v)) return v.map((x) => shape(x, seen));
  const o = {};
  for (const k of Object.keys(v).sort()) o[k] = shape(v[k], seen);
  return o;
}

/** What a call does: its value (a promise's, awaited) or what it throws (or rejects with). */
export const outcome = async (f) => {
  const thrown = (err) => ({ throws: `${err?.constructor?.name}: ${err?.message}` });
  try {
    const v = f();
    if (v !== null && typeof v?.then === "function") {
      try {
        return { resolves: shape(await v) };
      } catch (err) {
        return thrown(err);
      }
    }
    return { returns: shape(v) };
  } catch (err) {
    return thrown(err);
  }
};
