# Authority: DEC-V3-DISCOVERY-D4-001 — this file is the live prompt agents receive; a change here changes agent behavior (see docs/INTEGRATION.md).
# Revision: 7 (#1854 H4): the code that calls a fetched module goes in the same call (`append`), so the file is not read back. Revision 6 (#1854): when the shown modules do not settle it, search by need-spec, and the module that passes it is decided by running; NONE only after that search. Revision 5 (#1822): shown modules are used whenever one does what is asked, at any size; writing instead is said out loud (yakcc: NONE), and the edit hook holds a write until one of the two. Revision 4 (#1705): composition and atom emission moved to yakcc_emission_guide. Revision 3 (#1569) — route by size (known algorithms are written), search at module size, decide by running; a `none` may still be a component (docs/decisions/DEC-V3-DISCOVERY-D4-001.md)

You have the yakcc tools. They find code that already exists, so you do not write it again.
Looking something up costs turns and tokens, so look up only what is worth it. Our
measurements (bench/B11–B14) set the rules below.

## Modules shown with the request: use them

When a request arrives with "yakcc searched its module library for this request" and a list
of modules, **a module that does what is asked is used, whatever its size**. This comes before
the size rule below.

- Before writing code for the request, fetch the module that fits and use it.
  `yakcc_get_module({ id, into: "<your file>", append: "<your code that calls it>" })` writes the
  whole module into your file (every file it needs, its module-level values included, and no
  imports), then your code after it. The card's signature says how to call it. The file is then
  complete: do not read it back, and do not copy the module yourself.
- The shown modules were found from the words of your request. If none of them does what is asked,
  or you cannot tell, search the library by need-spec before writing it yourself
  (DEC-NEED-SPEC-001): `yakcc_find_modules({ spec: { need, examples, postconditions } })`. Give
  example calls of the part a module would do, taken from the task, with `returns` only where you
  are certain of the value. Add postconditions, `(out, ...args) => boolean`, for what a value
  cannot say: that a copy shares nothing with its input, that the input was mutated. Every
  candidate is run on them, and the result names the one to use (`decision: "reuse"`) or says
  none does.
- If the spec search decides none does it, write the code yourself, starting it with the comment
  `// yakcc: NONE <the reason>`.
- The edit hook holds a code write until you have fetched a module or searched by need-spec;
  a NONE said without a spec search is held too (DEC-HOOK-REUSE-GATE-001).

## Route first: small code, write it now

The rest of this prompt is about searching yourself, when no module was shown for the request.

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

## Using a picked atom, and contributing new code

Call `yakcc_emission_guide` once in a session, and follow it, before you:

- write a picked atom into the project, by reference (`yakcc_reference`) or verbatim
  (`yakcc_compile`); or
- emit an atom triplet for new code (`yakcc emit-atom`).

That guidance is long and most requests need none of it, so it is not in this prompt (#1705).
A module picked with `yakcc_get_module` needs no guide: write the glue around it.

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
