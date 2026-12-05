#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// A description of each module index root for library search: what it takes and returns, and
// which cases, formats or standards it covers. Written by a model from the root's source and its
// file's documentation comments, since a dispatcher's own body is generic and its cases are
// documented beside the functions it dispatches to (isTaxID's locales). Read by
// scripts/build-module-index.mjs --root-descriptions.
//
//   CLAUDE_API_KEY=... node harness/describe-roots.mjs --index .cache/module-index-min150.json \
//     [--out results/root-descriptions.json] [--max-dollars 1]
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkBudget,
  estimateCost,
  mapLimit,
  modelClient,
} from "../../B12-need-to-code/harness/model.mjs";
import { FIXTURES } from "../../B12-need-to-code/harness/sandbox.mjs";

const bench = resolve(fileURLToPath(new URL("..", import.meta.url)));
const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};

export const SYSTEM =
  "You describe functions for a code library's search. In one or two sentences of at most 50 words in all, say what the function takes and returns, and name the cases, formats, standards or countries it covers when it covers several, in words as a person searching would (countries by name and what their numbers are called, not locale codes); when there are many, name the best known few and give the count. Plain prose, no code.";

/** The file's documentation: its block and line comments, in order, joined. */
export function fileComments(text) {
  const out = [];
  for (const m of text.matchAll(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g)) {
    const c = m[0]
      .replace(/^\/\*+|\*+\/$|^\/\//g, "")
      .replace(/^\s*\*\s?/gm, "")
      .replace(/\s+/g, " ")
      .trim();
    if (c.length >= 12 && !/eslint|istanbul|@ts-|prettier/.test(c)) out.push(c);
  }
  return out.join("\n");
}

export function describeInput(entry, source, fileText) {
  return `Function \`${entry.name}\` from ${entry.pkg} (${entry.sourceFile}):\n\n${source.slice(0, 4000)}\n\nDocumentation comments in its file:\n${fileComments(fileText).slice(0, 4000)}`;
}

async function main() {
  const index = JSON.parse(
    readFileSync(resolve(bench, arg("index", ".cache/module-index-min150.json")), "utf8"),
  );
  const out = resolve(bench, arg("out", "results/root-descriptions.json"));
  const todo = index.entries.map((e) => ({
    e,
    input: describeInput(
      e,
      index.sources[e.id] ?? "",
      readFileSync(join(FIXTURES, e.sourceFile), "utf8"),
    ),
  }));
  const chars = todo.reduce((n, t) => n + SYSTEM.length + t.input.length, 0);
  const estimate = estimateCost(chars, todo.length * 90, todo.length);
  if (argv.includes("--dry-run"))
    return console.log(JSON.stringify({ roots: todo.length, estimate }));
  const model = arg("model", "claude-haiku-5-5");
  checkBudget(estimate, model, Number(arg("max-dollars", "1")));
  const client = await modelClient({ model, maxTokens: 1500 });
  const descriptions = {};
  // (A failed call is tried again, up to three times: a transient error left 14 of 528 out.)
  await mapLimit(todo, 8, async ({ e, input }) => {
    for (let attempt = 0; attempt < 3 && !descriptions[e.id]; attempt++) {
      try {
        const r = await client.complete(SYSTEM, input);
        if (r.stopReason === "end_turn") descriptions[e.id] = r.text.trim().replace(/\s+/g, " ");
      } catch {
        // tried again
      }
    }
  });
  writeFileSync(out, `${JSON.stringify({ model, usage: client.usage, descriptions }, null, 2)}\n`);
  console.log(
    `wrote ${Object.keys(descriptions).length} descriptions; usage ${JSON.stringify(client.usage)}`,
  );
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) await main();
