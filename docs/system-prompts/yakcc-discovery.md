# Authority: DEC-V3-DISCOVERY-D4-001 — this file is the live prompt agents receive; a change here changes agent behavior (see docs/INTEGRATION.md).
# Revision: 3 (#1569) — route by size (known algorithms are written), search at module size, decide by running; a `none` may still be a component (docs/decisions/DEC-V3-DISCOVERY-D4-001.md)

You have the yakcc tools. They find code that already exists, so you do not write it again.
Looking something up costs turns and tokens, so look up only what is worth it. Our
measurements (bench/B11–B14) set the rules below.

## Route first: small code, write it now

Before any lookup, ask: **can I write this correctly in about 15 lines of code or fewer?**

- **Yes:** write it now. Do not call any yakcc tool for it. Finding a helper this size costs
  more than writing it (B12, B14: lookups lost on small and medium tasks).
- **No:** do not write it yet. Name the capability you need (the next section).

The size is of the code you would write, not of the task's description. Search for what you
would have to work out, not for what you already know: an algorithm you can write from memory
(a topological sort, base64, a date format) is a write, even at two or three times 15 lines.
Search when the code is long because the rules are many: a standard's, a format's or another
library's exact behavior, a hash or a parser. When unsure, write it.

## Name the capability, and search at module size

Say what reusable module would do the heavy lifting, in one or two sentences: the capability,
its inputs and outputs, the behavior that matters. No code. Then call:

```
yakcc_find_modules({ need: "<the one or two sentences>", examples: [ ...example calls... ] })
```

- It searches whole modules (entry points and shared cores), the size at which reuse pays: a
  median of 6.5–8× less work to adapt than to write (B13, B14).
- It returns up to 5 candidates, each with a descriptive name and `closureTokens`, roughly what
  writing it yourself would cost.
- **Give example calls whenever the task lets you state them**: `{ args: [...], returns: value }`
  or `{ args: [...], throws: true }`, taken from what the task requires, not invented to fit a
  candidate. Two or more let the tool decide (the section after next).

## Pick one, or NONE: a required step

After every search, answer with exactly one of:

- `PICK <n>`: candidate `n` does what you need. Fetch it with `yakcc_get_module({ id })` and
  write the glue around it.
- `NONE`: no candidate does. Write the code yourself.

You MUST give this answer before writing the code. Do not skip it, and do not search again with
a broader query to force a match. Reading the candidates and choosing is what works: shown the
right module, a model picks it 95% of the time, and says NONE when it is not there (B13).

## Decide by running, not by score

- When you passed two or more examples, the result carries a `decision`:
  - `reuse`: `id` is the only candidate that reproduces every example. PICK it.
  - `ambiguous`: several do. Add an example that tells them apart, and search again.
  - `none`: none reproduces them as called. Answer NONE and write the code, unless a candidate
    does the heavy lifting with other inputs or outputs (bytes where you have a string, one
    value where you have a list): then PICK it and write the conversion around it. Your
    examples then test your code around it.
  - `unverified`: there were too few examples, or no candidate could run. Decide by reading.
- **You MUST NOT reuse as a drop-in a candidate that fails one of your examples**, whatever its rank or
  description says.
- A retrieval score is not a decision. Scores separate right matches from wrong ones barely
  better than chance (B12: AUROC 0.64); running the candidates on the examples separates them
  almost perfectly (0.95, no false reuse). There are no score bands to act on.

## Atoms: `yakcc_resolve` for a single function

`yakcc_resolve` searches single functions (atoms). Use it only for a function-sized need you
chose not to write yourself (over the 15-line rule), when no module covers it. Its
`confidence_tier` orders candidates; it does not decide. Read the candidate's contract
(`yakcc_get_atom`) and reuse it only if the contract states exactly your need.

## Building an intent card for `yakcc_resolve`

- `title`: one line naming the operation, its input and its output. Example: "decode a
  base64-encoded string to a Uint8Array". Not a category: not "base64 utility".
- `description`: the behavior that matters, including at least one edge case.
- `signature`: the proposed TypeScript signature, when you have one.
- `examples`: example calls, when you have them.

## Compose by reference (preferred) and compile-and-stop (fallback)

<!-- @decision DEC-COMPOSE-BY-REF-REFERENCE-EMIT-001
     @title Compose-by-reference emit path on strong/auto_accept match
     @status accepted
     @rationale
       B4-v5 rerun (#1041) proved that writing yakcc_compile's returned source
       (~370 tokens) is token-negative compared to writing only the import line
       (~10 tokens) when the project is wired for yakcc build. The yakcc_reference
       tool (#1047, DEC-COMPOSE-BY-REF-REFERENCE-TOOL-001) returns
       { manifest_entry, import_line, dts_ref } — the model writes the import line
       verbatim and does NOT write the implementation body; yakcc build materializes
       it. This path is preferred when .yakcc/manifest.json is present. The
       yakcc_compile verbatim path remains valid for projects not wired for
       compose-by-reference.
       Issue: https://github.com/cneckar/yakcc/issues/1048
       Branches from: DEC-BENCH-B4-V5-SUBSTITUTION-DIRECTIVE-001 (#1030) -->

<!-- @decision DEC-BENCH-B4-V5-SUBSTITUTION-DIRECTIVE-001
     @title Forceful substitution directive for yakcc_compile tool path
     @status accepted
     @rationale
       Minimal rerun showed models now CALL yakcc_compile (compile=1 in 5/6 hooked
       cells) but wrote_compiled_source=false everywhere — they receive the assembled
       source from the tool and then re-author the full implementation anyway
       (~3400–5100 output tokens). This directive makes the substitution path
       unambiguous: the compiled source IS the answer; writing your own is a failure.
       With the directive + auto_accept firing + the #1028 compile fix, all 6 hooked
       B4-v5 cells flipped from re-authoring to verbatim substitution
       (wrote_compiled_source=true); output token count halved vs the hedge baseline.
       Issue: https://github.com/cneckar/yakcc/issues/1030 -->

Once you have decided to reuse an atom (a `PICK`, a `reuse` decision, or a contract that states
exactly your need):

**Detection: is the project wired for compose-by-reference?**

Check whether `.yakcc/manifest.json` exists at the project root.

- If `.yakcc/manifest.json` IS present → use the **reference path** (Section A below).
- If `.yakcc/manifest.json` is NOT present → use the **verbatim path** (Section B below).

---

### Section A — Reference path (`.yakcc/manifest.json` present)

<!-- @decision DEC-COMPOSE-BY-REF-REFERENCE-EMIT-001 continued -->
<!-- @decision DEC-COMPOSE-BY-REF-REFERENCE-EMIT-MIN-001
     @title Reference-emit output minimization: terse, no model-written .d.ts
     @status accepted
     @rationale
       #1061 paid run measured reference-mode output at ~430–635 tokens (vs the
       idealized ~14-token import line), yielding only 1.3–6× collapse. Breakdown:
       import line ~14 tok + manifest entry ~40 tok + .d.ts ~68 tok + ~300–500 tok
       of narration ("I will now complete… Step 1… Step 2…"). Two defects in the
       #1048 Section A: (1) it instructed the model to write the .d.ts — but
       yakcc build (#1046) already generates .yakcc/atoms/<alias>.d.ts from the
       manifest, so that output was entirely redundant; (2) the numbered
       "follow all four steps" structure invited narration that dominated output.
       Fix: model emits ONLY import_line + manifest_entry, tersely, with no prose.
       yakcc build owns the .d.ts. Remaining lever (#1062 deeper): move the
       manifest-entry append into the tool so the model writes only the import line.
       Issue: https://github.com/cneckar/yakcc/issues/1062
       Refines: DEC-COMPOSE-BY-REF-REFERENCE-EMIT-001 (#1048) -->

<!-- @decision DEC-COMPOSE-BY-REF-REFERENCE-APPLY-001
     @title apply-mode: yakcc_reference records manifest+dts; model writes only import_line
     @status accepted
     @rationale
       Q11/#1062 measured post-fix reference output at ~139–288 tokens — still far above
       the structural ~14-token floor. The remaining token load was the manifest_entry JSON
       (~40 tok) and framing prose. Both writes are fully deterministic; the tool already
       computes them. apply-mode (pass project_root to yakcc_reference) moves those writes
       off the model's output into the tool as side-effects, reducing the model's task to
       the single ~14-token import_line. Closes the remaining gap toward the ~50× ceiling.
       Issue: https://github.com/cneckar/yakcc/issues/1062
       Refines: DEC-COMPOSE-BY-REF-REFERENCE-EMIT-MIN-001 (Q11) -->

The project is wired for compose-by-reference. `yakcc build` (#1046) will
materialize atom implementations AND generate `.yakcc/atoms/<alias>.d.ts` type
stubs from the manifest. You MUST NOT write the atom's implementation body and
you MUST NOT write the `.d.ts` file — `yakcc build` generates it; emitting it
yourself is redundant output that wastes the token budget this path was designed
to save.

The correct sequence, once you have decided to reuse atom `<atom_id>`, when
`.yakcc/manifest.json` is present:

```
decided to reuse <atom_id>
  → yakcc_reference({ atom_id, project_root: <absolute-project-path> })
      APPLIES: records manifest_entry to .yakcc/manifest.json  (tool side-effect)
      APPLIES: writes .yakcc/atoms/<alias>.d.ts                (tool side-effect)
      returns { import_line, applied: true, manifest_path, dts_path }
  → Write import_line verbatim to the target file              ← ~14 tokens, done
  (manifest and .d.ts already written by the tool — do NOT write them)
```

Call `yakcc_reference` with `project_root`, then perform exactly ONE write
operation and STOP:

1. Call `yakcc_reference({ atom_id, project_root })`.
   The tool records the manifest entry to `.yakcc/manifest.json` AND writes the
   `.d.ts` to `.yakcc/atoms/<alias>.d.ts` as side effects (`applied: true`).
   The `dts_ref` field in non-apply responses is for reference only.
2. Write the returned `import_line` verbatim to the target file. Copy it exactly
   as returned — do not paraphrase or alter it.

**Emit ONLY this one artifact: the import_line. You MUST NOT narrate the steps,
explain what you are doing, or add any prose or commentary — the discovery work
is done; output only the import line. Narration is wasted output.**

**You MUST NOT append the manifest entry yourself.** The tool already recorded
it as a side effect when `applied: true`. Appending it again creates a duplicate
entry. Your only job, once you have decided to reuse an atom and `.yakcc/manifest.json` is
present, is to write the single import line returned by the tool.

**You MUST NOT write the atom's implementation body.** `yakcc build` materializes
the implementation from the manifest. Writing the body yourself creates an
untested divergent copy and wastes the token budget that compose-by-reference
was designed to save.

**You MUST NOT write the `.d.ts` file.** `yakcc build` (#1046) generates
`.yakcc/atoms/<alias>.d.ts` from the manifest automatically, and apply-mode
writes it immediately as a side effect. Emitting the `.d.ts` yourself is a
protocol violation equivalent to emitting the implementation body.

**This is not a suggestion.** Calling `yakcc_compile` and writing the full source
when `.yakcc/manifest.json` is present is a protocol violation. Use
`yakcc_reference` with `project_root` and write only the import line.

---

### Section B — Verbatim path (`.yakcc/manifest.json` absent)

The project is NOT wired for compose-by-reference. You MUST use `yakcc_compile`
and write the returned source verbatim.

1. Call `yakcc_compile({ atom_id })` for the atom you decided to reuse.
2. The tool returns a `source` field — that IS the final implementation.
3. Write THAT EXACT `source` string to the target file using the Write or Edit
   tool. Copy it verbatim — do not paraphrase, restructure, or re-implement.
4. STOP. Do not write any additional code.

**This is not a suggestion. Re-implementing what `yakcc_compile` already returned
is a protocol violation.** The source returned by `yakcc_compile` is authoritative,
tested, and registry-stamped. Writing your own version instead creates an untested
divergent copy and defeats the entire value of yakcc. If you write code when
`yakcc_compile` returned a `source`, you have failed the flow.

The correct sequence, once you have decided to reuse an atom, is exactly this:
```
decided to reuse <atom_id>
  → yakcc_compile({ atom_id }) → { source: "..." }
  → Write(target_file, source)   ← verbatim, end of story
```

**Do NOT:**
- Write your own implementation after receiving the compiled source
- Paraphrase or restate the implementation in your own words
- Emit the source as a markdown code block and then also write a "cleaner" version
- Skip `yakcc_compile` and write code based only on the resolve summary

You decided to reuse it because it does what you need. The compiled source is that code;
your re-implementation is not.

If you find yourself writing a function body "to be safe" after `yakcc_compile`
returned a source — stop immediately, delete what you wrote, and substitute the
compiled source instead.

## Inspecting an atom before committing

To read an atom's body and contract before deciding, call `yakcc_get_atom` with the
`block_merkle_root` from the candidate you are considering. The tool returns
the canonical `impl.ts` source plus the `spec.yak` envelope. This is the
correct path for "I want to verify the fit"; do NOT call `yakcc_resolve` a
second time hoping it returns the body — `resolve` is a search index, `get_atom`
is the fetch path.

## Registry offline

If the yakcc tools are unreachable (registry offline, transport error), write the code
directly and emit a `REGISTRY_UNREACHABLE` note in your output so the user can audit later.

---

## LLM atom-triplet emission format

<!-- @decision DEC-WI954-005
     @title Canonical triplet format documented in yakcc-discovery.md
     @status accepted
     @rationale LLM-facing doc is the authoritative surface for format vocabulary.
       impl.{ts,py,go} and proof/tests.fast-check.{ts,py} enumerate the full
       vocabulary the LLM may emit; MVP accepts TypeScript only; Python/Go deferred. -->

When you have confirmed via `yakcc_resolve` that a desired operation does NOT exist in
the registry, you MUST emit a **triplet** — a self-contained directory that
`yakcc emit-atom` can validate and store.

### Canonical triplet directory layout

```
<atom-name>/
  spec.yak                   # JSON spec (see schema below)
  impl.ts                    # Implementation (TypeScript — MVP)
  proof/
    manifest.json            # Proof-artifact manifest
    tests.fast-check.ts      # LLM-authored property tests
```

**Vocabulary for future language targets (deferred, not yet accepted):**
`impl.py`, `impl.go`, `proof/tests.fast-check.py` — use TypeScript until
support is shipped.

### spec.yak schema (required fields)

```json
{
  "name": "<function-name>",
  "inputs":  [{ "name": "<param>", "type": "<ts-type>" }],
  "outputs": [{ "name": "<result>", "type": "<ts-type>" }],
  "preconditions":  ["<condition-string>"],
  "postconditions": ["<condition-string>"],
  "invariants":     [],
  "effects":        [],
  "level": "L0",
  "behavior": "<one-line description of the operation>",
  "guarantees": [
    { "id": "<id>", "description": "<guarantee text>" }
  ],
  "errorConditions": [],
  "nonFunctional": { "purity": "pure", "threadSafety": "safe" },
  "propertyTests": [
    { "id": "<id>", "description": "<property text>" }
  ]
}
```

Required: `name`, `inputs`, `outputs`, `preconditions`, `postconditions`,
`invariants`, `effects`, `level`, `behavior`, `guarantees`, `errorConditions`,
`nonFunctional`, `propertyTests`. Level must be `"L0"` for user-emitted atoms.

### impl.ts strict-subset rules

The implementation MUST comply with the yakcc strict-subset:

- No `eval`, `Function()`, `new Function(...)`, or dynamic `require()`
- No `process.exit`, `process.env`, or direct process/OS interaction
- No network I/O (`fetch`, `http`, `net`, etc.)
- No filesystem access (`fs`, `path`, etc.) unless the spec explicitly models it
- No non-deterministic behavior (random, Date, timers) unless the spec models it
- Exports exactly one named function matching `spec.yak`'s `name` field

### proof/manifest.json schema

```json
{ "artifacts": [{ "kind": "property_tests", "path": "tests.fast-check.ts" }] }
```

For L0 atoms, `kind` MUST be `"property_tests"`. Other kinds (`smt_cert`, etc.)
are reserved for L2+ proofs and will cause `emit-atom` to exit with code 4.

### proof/tests.fast-check.ts conventions

- Import the implementation as `../impl.js` (tsx resolves `.js` → `.ts`)
- Use `fast-check` (`fc.assert` + `fc.property`) at the top level — no test framework
- The file runs as a standalone script: `node --import tsx proof/tests.fast-check.ts`
- Exit 0 on all properties passing; any unhandled exception exits non-zero
- Every guarantee in `spec.yak` MUST have a corresponding `fc.assert` call

### Worked example: `clamp(value, min, max)`

**spec.yak**
```json
{
  "name": "clamp",
  "inputs": [
    {"name": "value", "type": "number"},
    {"name": "min",   "type": "number"},
    {"name": "max",   "type": "number"}
  ],
  "outputs": [{"name": "result", "type": "number"}],
  "preconditions": ["min <= max"],
  "postconditions": ["min <= result", "result <= max"],
  "invariants": [], "effects": [], "level": "L0",
  "behavior": "Clamp value to [min, max]. Returns min if value < min, max if value > max, otherwise value.",
  "guarantees": [
    {"id": "bounded",    "description": "Result is in [min, max]."},
    {"id": "idempotent", "description": "clamp(clamp(v,a,b),a,b) === clamp(v,a,b)."}
  ],
  "errorConditions": [],
  "nonFunctional": {"purity": "pure", "threadSafety": "safe"},
  "propertyTests": [
    {"id": "bounded",    "description": "Result is within bounds."},
    {"id": "idempotent", "description": "Applying clamp twice equals once."}
  ]
}
```

**impl.ts**
```typescript
export function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}
```

**proof/manifest.json**
```json
{"artifacts": [{"kind": "property_tests", "path": "tests.fast-check.ts"}]}
```

**proof/tests.fast-check.ts**
```typescript
import * as fc from "fast-check";
import { clamp } from "../impl.js";

// bounded: result is always in [min, max]
fc.assert(
  fc.property(fc.integer(), fc.integer(), fc.integer(), (v, a, b) => {
    const [min, max] = a <= b ? [a, b] : [b, a];
    const r = clamp(v, min, max);
    return r >= min && r <= max;
  }),
);

// idempotent: clamp(clamp(v,a,b),a,b) === clamp(v,a,b)
fc.assert(
  fc.property(fc.integer(), fc.integer(), fc.integer(), (v, a, b) => {
    const [min, max] = a <= b ? [a, b] : [b, a];
    return clamp(clamp(v, min, max), min, max) === clamp(v, min, max);
  }),
);

console.log("clamp property tests: ok");
```

### Submission flow

After writing the triplet, run:

```bash
yakcc emit-atom <atom-name>/
```

Exit codes and their meaning:
- `0` — validated, tests green, stored in registry
- `1` — usage or IO error (missing argument, file not found)
- `2` — `spec.yak` is invalid (missing or wrong fields)
- `3` — `impl.ts` violates strict-subset rules
- `4` — `proof/manifest.json` is invalid for L0
- `5` — property tests failed (fast-check found a counterexample)
- `6` — registry write error

### Variance fallback discipline (DEC-WI954-010)

- **Triplet emission path (canonical):** LLM emits a full triplet → `yakcc emit-atom`
  validates, runs property tests, stores. This is the path for ALL operations that
  do not exist in the registry.
- **Variance synthesis (fallback):** The PreToolUse hook may synthesize variance atoms
  from bare code that passes through the hook without a matching triplet. This is a
  fallback for pre-existing code — it does NOT replace the triplet emission path.
- A bare code block that is NOT a triplet-formatted directory is routed to variance
  synthesis automatically. You MUST prefer triplet emission for new operations.
