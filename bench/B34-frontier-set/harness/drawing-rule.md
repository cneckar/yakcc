# How a task is written (item 1's set, #2876)

You are given one npm package (its README, type declarations and source) and one function of it,
named by its root (`<package>/<file>#<name>`). You write one task for a benchmark of coding agents.
You know nothing about the benchmark's earlier sets or results, and you need nothing beyond the
package and this page.

## The task you write

A task is a JavaScript object:

```js
{
  id: "kebab-case-id",          // names the job, not the package or function
  class: "fit",                 // every task in this set is fit
  shape: "direct",
  size: "small" | "medium" | "large",
  hand: true,
  lib: { id: "<root>", name: "<exported name>" },
  spec: "Write `export function solve(...): ...` that ...\n\nExamples:\n- `solve(...)` returns `...`\n- ...",
  referenceGlue: "export function solve(...a: any[]) { return (lib.<name> as any)(...a); }",
  cases: [{ args: [...], returns: ... } | { args: [...], throws: true }, ...],
}
```

## Rules

1. **The spec states a job a person would ask for**, in plain words, with the signature of
   `solve`. It never names the package, the function or its file.
2. **Fit task:** the function, called as `solve` itself with the task's arguments (`shape:
   "direct"`), returns exactly the answer for every case. Write the spec from what the function
   actually does (read its source), not from what its name suggests. If the function's behaviour
   on a natural input is surprising, either the spec states that behaviour plainly or that input is
   left out of the cases.
3. **Cases:** at least 8 and at most 16. The first four are shown in the spec as JavaScript calls,
   in the form above, and every case, those four included, is a hidden test. Arguments and answers
   are tagged values: bytes as `{ "$bytes": [...] }`, a BigInt as `{ "$bigint": "..." }`,
   `undefined` as `{ "$type": "undefined" }`. An own property whose value is `undefined` is
   encoded, so it differs from a missing one.
4. **Every rule of the spec that a hidden case tests has a case of its kind among the four shown
   examples, or is stated so that it cannot be read two ways.** A spec-only solver passing is not
   enough: if a careful reader could take the rule another way, show it or say it.
5. **Size:** `small` if a competent programmer would write the job correctly in about 15 lines
   or fewer; `medium` or `large` otherwise. Give one sentence saying why, in a comment above the
   object.
6. **No time, locale, randomness or environment** enters any case's answer.
7. **Brief specs** (B16's finding; #2876, accepted 01:26 UTC 01-01). Where the job follows a named standard,
   grammar or published format, the spec names it and states only the function's own choices beside
   it (what it does where the standard leaves room, or where it departs from it). It does not
   restate the algorithm, the tables or the grammar: a reader who knows the standard can write the
   job, one who does not has to find it.
8. Return only the task object, as a JavaScript literal, with the one-sentence size comment.
