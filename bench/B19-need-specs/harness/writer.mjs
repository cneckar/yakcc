// SPDX-License-Identifier: MIT
// B19's need-spec writer prompts (#1854), shared with B22 stage 2 (#2008). v1 is the format and a
// worked example; v2 adds rules from B18 S3's transcripts; v3 adds one rule from B20's rows.
/** The spec writer's instructions. The format and a worked example on an unrelated need. */
export function writerPrompt(task) {
  return `You are about to implement this task:

<task>
${task.spec}
</task>

Before writing code, you will search a library of existing JavaScript modules (published npm packages) for a module that does the hard part of it. The search runs every candidate module on a need-spec you write and keeps only the ones that satisfy it, so the spec must state exactly the behavior you need from that module.

Reply with only a JSON object (no prose, no code fence) of this form:
{
  "need": "one or two sentences: what the module takes, what it returns, the behavior that matters",
  "inputs": [{ "name": "...", "type": "TypeScript type" }],
  "output": "TypeScript type",
  "effects": [],
  "examples": [{ "args": [...], "returns": ... }, { "args": [...], "throws": true }, { "args": [...] }],
  "postconditions": ["(out, ...args) => boolean"]
}

Rules:
- Spec the module you want to call, not the whole task: the task's own glue (looping over a list, sorting, filtering) is yours to write.
- examples: 2 to 5 calls. Give "returns" only when you are certain of the exact value; otherwise give args alone and let postconditions say what must hold. Values are JSON; a Date is {"$date": "ISO string"}, a Map {"$map": [[k, v]]}, a Set {"$set": [...]}, bytes {"$bytes": [...]}.
- postconditions: JavaScript function expressions (out, ...args) => boolean, checked on every example that does not throw; args are the very objects passed. Use them for what a value cannot say (identity, mutation, shape). Optional.
- effects: host APIs the module may use: "time" (any use of Date), "random", "io", "timers", "node:crypto", "node:buffer". [] for none. Omit the field if any is fine.

Example, for an unrelated need ("turn a title into a URL slug"):
{"need":"Turn a title into a lowercase URL slug: words joined by hyphens, punctuation dropped.","inputs":[{"name":"title","type":"string"}],"output":"string","effects":[],"examples":[{"args":["Hello, World!"],"returns":"hello-world"},{"args":["  Two  spaces "],"returns":"two-spaces"}],"postconditions":["(out) => /^[a-z0-9-]*$/.test(out)"]}`;
}

/**
 * Writer v2 (#1854 step 4): v1's prompt with the rules B18 S3's sessions showed a writer needs, and
 * one revision round on the tool's answer. Not blind: the rules come from transcripts of the same
 * 13 tasks.
 */
export function writerPromptV2(task) {
  return `${writerPrompt(task)}

More rules, from specs that failed:
- Every postcondition is checked on every example. Guard what an example may lack: "(out, v) => !v.nested || out.nested !== v.nested", not "(out, v) => out.nested !== v.nested".
- One item, not the list. If the task filters, maps, dedupes or sorts a list, spec the call on one element ("is this one URL valid", "canonicalize this one address"); the search also tries your examples elementwise.
- Give "throws": true only for a call you are sure throws. Library functions often return null, false or an invalid Date instead; when unsure, leave that case out.
- Dates: give date-times with an offset or "Z". A date without one is local time in many libraries.
- Prefer the library's usual argument order and names (object first, then path; value first, then options).
- 3 to 5 examples that a near-miss module would fail: include the case that tells your need from a similar one.`;
}

/**
 * Writer v3 (#1854, from B20's rows): v2 plus one rule. Both of v2's held-out misses specced the
 * whole task where the module does one call of it (a 4 / 6 / 0 classification from two boolean
 * calls; a lookup plus the task's fallback value). B20 is no longer held out for v3; B21 is.
 */
export function writerPromptV3(task) {
  return `${writerPromptV2(task)}
- Spec one call of the module, not the task built on it. Choosing between two calls' results, a default when nothing is found, a count or a format around the result: that is your glue. For "return the number of days in a month", spec "is this year a leap year" (year in, boolean out), not the days.`;
}
