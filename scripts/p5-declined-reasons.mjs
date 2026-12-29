// SPDX-License-Identifier: Apache-2.0
// #2793 P5's starting table (the steward, #1667 12-29 22:26). It takes every session in sets 4 and 5's
// yakcc arms that was shown candidates and kept none. For each, it records:
//   - what reason the session gave (the transcript's first text after its lookup);
//   - whether that reason holds when run: the session's own final `solve` and every candidate its
//     lookup listed, on the examples and postconditions the session gave.
//
//   node scripts/p5-declined-reasons.mjs --transcripts <dir> --texts <file> --out <file.jsonl>
//
// --transcripts: Claude Code's projects directory on the machine the sets ran on (one sub-directory
//   per session's working directory, `-tmp-b18-…`, each holding `<session id>.jsonl`).
// --texts: the missed-reuse scan's cache of fetch texts (scripts/missed-reuse-scan.mjs). Every
//   candidate either set listed is in set 5's.
// It prints the table and writes one row per session. It makes no model calls.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..");
const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0 || !process.argv[i + 1]) throw new Error(`--${name} is required`);
  return process.argv[i + 1];
};
const dist = join(repo, "packages/mcp-registry/dist");
const { runModuleExamples } = await import(join(dist, "tools/modules.js"));
const { unreadExamples, loadFunction, call } = await import(join(dist, "behavior.js"));
const texts = JSON.parse(readFileSync(arg("texts"), "utf8"));
const projects = arg("transcripts");

const ROWS = {
  "5:main": "bench/B30-held-out-5/results/held-out-5.main-2749d2b6.jsonl",
  "5:change": "bench/B30-held-out-5/results/held-out-5.change.jsonl",
  "4:built": "bench/B28-held-out-4/results/held-out-4.built.jsonl",
  "4:shipped": "bench/B28-held-out-4/results/held-out-4.shipped.jsonl",
};

const transcriptOf = new Map();
for (const d of readdirSync(projects)) {
  if (!d.startsWith("-tmp-b18-")) continue;
  for (const f of readdirSync(join(projects, d)))
    if (f.endsWith(".jsonl")) transcriptOf.set(f.slice(0, -6), join(projects, d, f));
}

/** The session's yakcc calls with their results, and its text after the first lookup. */
function readTranscript(path) {
  const calls = [];
  const said = [];
  let afterLookup = false;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line) continue;
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      continue;
    }
    const content = m.message?.content;
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (b.type === "tool_use" && b.name.startsWith("mcp__yakcc__")) {
        calls.push({ name: b.name.slice(12), input: b.input, id: b.id });
        if (/lookup|find/.test(b.name)) afterLookup = true;
      }
      if (b.type === "tool_result") {
        const c = calls.find((x) => x.id === b.tool_use_id);
        if (c)
          c.result = Array.isArray(b.content)
            ? b.content.map((x) => x.text ?? "").join("")
            : String(b.content);
      }
      if (afterLookup && m.message.role === "assistant" && b.type === "text" && b.text.trim())
        said.push(b.text);
    }
  }
  return { calls, said: (said[0] ?? "").replace(/\s+/g, " ") };
}

/** What kind of reason the text gives. */
function kindOfReason(t) {
  if (!t) return "nothing";
  const names =
    /`[^`]+`|candidate'?s?\b|module\b|top candidate|closest/i.test(t) &&
    /\b(fails?|keeps?|returns?|doesn'?t|does not|instead|differs?|drops?|adds?|misses|wrong|expects?)\b/i.test(
      t,
    ) &&
    !/^(the )?(yakcc |lookup )?(decided|found no|returned "?none|says no)/i.test(t);
  if (names) return "names a difference";
  if (/lookup|yakcc|candidate|none|unread|reproduce|no reusable|no module/i.test(t))
    return "the lookup's verdict";
  return "other";
}

const load = (code, name) => {
  try {
    return loadFunction(code, name);
  } catch {
    return null;
  }
};
const orders = (n) => {
  const out = [];
  const walk = (p, rest) => {
    if (rest.length === 0) return void out.push(p);
    rest.forEach((x, i) => walk([...p, x], [...rest.slice(0, i), ...rest.slice(i + 1)]));
  };
  walk([], [...Array(n).keys()]);
  return out;
};
/** True when the candidate returns what the session's code returns on every cited input. */
function sameAsOwn(own, cand, argsList) {
  const mine = argsList.map((a) => call(own, a));
  if (mine.some((r) => !r.ok)) return false;
  const n = argsList[0]?.length ?? 0;
  return (n <= 3 ? orders(n) : [[...Array(n).keys()]]).some((order) =>
    argsList.every((a, i) => {
      const r = call(
        cand,
        order.map((j) => a[j]),
      );
      return r.ok && r.key === mine[i].key;
    }),
  );
}

const out = [];
for (const [arm, file] of Object.entries(ROWS)) {
  for (const r of readFileSync(join(repo, file), "utf8").trim().split("\n").map(JSON.parse)) {
    const ev = r.funnel.flatMap((e) => e.events);
    if (!ev.some((e) => e.kind === "search" && (e.recalled ?? 0) > 0)) continue;
    const end = ev.find((e) => e.kind === "session.end") ?? {};
    const kept =
      (end.fetchedKept ?? 0) > 0 ||
      ev.some((e) => e.kind === "kept" && (e.verdict === "unchanged" || e.verdict === "changed"));
    if (kept) continue;
    const path = transcriptOf.get(r.sessionId);
    if (!path || !existsSync(path)) continue;
    const { calls, said } = readTranscript(path);
    const lookup = calls.find((c) => c.name === "yakcc_lookup");
    if (!lookup) continue;
    const E = lookup.input?.examples ?? [];
    const PC = lookup.input?.postconditions ?? [];
    const ans = lookup.result ?? "";
    const ids = [...ans.matchAll(/\n\s+id: (\S+)/g)].map((m) => m[1]);
    const ownRun = E.length > 0 ? runModuleExamples(r.code ?? "", "solve", E, PC) : null;
    const ownF = load(r.code ?? "", "solve");
    const cands = ids.map((id) => {
      const t = texts[id];
      if (!t) return { id, ran: false };
      const name = id.split("#").pop();
      const run = runModuleExamples(t, name, E, PC);
      const f = load(t, name);
      return {
        id,
        ran: run.executable,
        passes: run.executable && run.total > 0 && run.passed === run.total,
        same:
          ownF && f && E.length > 0
            ? sameAsOwn(
                ownF,
                f,
                E.map((e) => e.args),
              )
            : false,
      };
    });
    const unread = E.length > 0 ? unreadExamples(E) : null;
    const ownMeets = ownRun?.executable && ownRun.total > 0 && ownRun.passed === ownRun.total;
    const same = cands.filter((c) => c.same).map((c) => c.id);
    const check =
      E.length === 0
        ? "no examples"
        : unread
          ? same.length > 0
            ? "unreadable, a candidate = own code"
            : "unreadable"
          : !ownMeets
            ? same.length > 0
              ? "false, a candidate = own code"
              : "false"
            : cands.some((c) => c.passes)
              ? "a candidate passes now"
              : "true";
    out.push({
      set: arm[0],
      arm,
      task: r.task,
      seed: r.seed,
      pass: r.pass,
      decision: (ans.match(/^Decision — ([a-z-]+)/) ?? [])[1] ?? "?",
      said: kindOfReason(said),
      check,
      own: ownRun
        ? ownRun.executable
          ? `${ownRun.passed}/${ownRun.total}`
          : "not runnable"
        : null,
      candidates: cands.length,
      sameAsOwn: same,
      // Paths a session named (its scratch directories) are left out of what is kept.
      quote: said.replace(/\/(?:tmp|root|home|Users)\/\S*/g, "<path>").slice(0, 300),
    });
  }
}
writeFileSync(arg("out"), `${out.map((x) => JSON.stringify(x)).join("\n")}\n`);
for (const set of ["4", "5"]) {
  const s = out.filter((x) => x.set === set);
  const t = {};
  for (const x of s) t[x.check] = (t[x.check] ?? 0) + 1;
  console.log(`set ${set}: ${s.length} sessions ${JSON.stringify(t)}`);
}
const named = out.filter((x) => x.said === "names a difference");
console.log(
  `named a difference: ${named.length}, true ${named.filter((x) => x.check === "true").length}`,
);
