#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// #2232 order 2, the lookup's first step: candidates to RUN for each committed session function.
// It decides nothing; a function's column is decided only by running it against a candidate.
//   (a) project at the parent commit: definitions of the same name, and the parent's files that
//       share most of the function's rarer identifiers (git grep on the blobless bare clone).
//   (b) the corpus: B18's 18-package registry (read only), searched with yakcc_find_modules'
//       own search (searchModules) for the function's name, signature and leading comment.
//
//   node harness/session-candidates.mjs <functions.jsonl> <out.jsonl> [--work /tmp/b3v2-sessfn]
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  REPO,
  catalogKey,
  embed,
  readCachedIndex,
  readCatalog,
  searchModules,
} from "../hook-scores/lib.mjs";

const argv = process.argv.slice(2);
const [fnFile, outFile] = argv;
const wi = argv.indexOf("--work");
const WORK = wi >= 0 ? argv[wi + 1] : "/tmp/b3v2-sessfn";
const fns = readFileSync(fnFile, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);

const cache = join(REPO, "bench/B18-claude-code-session/.cache");
const roots = readCatalog(join(cache, "registry.sqlite"));
const model = (await embed("model")).model;
const index = readCachedIndex(join(cache, "module-index.cache.json"), catalogKey(roots, model));
if (index === null) throw new Error("B18's index cache does not match its registry");

// A full (not blobless) shallow clone per repository: git grep on a blobless one fetches each blob
// on its own.
const fetched = new Set();
function full(repo, sha) {
  const dir = join(WORK, `${repo.replace("/", "__")}.full.git`);
  if (!existsSync(join(dir, "HEAD"))) {
    mkdirSync(dir, { recursive: true });
    execFileSync("git", ["-C", dir, "init", "--quiet", "--bare"]);
    execFileSync("git", ["-C", dir, "remote", "add", "origin", `https://github.com/${repo}`]);
    execFileSync("git", ["-C", dir, "config", "gc.auto", "0"]);
  }
  if (!fetched.has(`${repo}@${sha}`)) {
    execFileSync("git", ["-C", dir, "fetch", "--quiet", "--depth", "1", "origin", sha], {
      stdio: "ignore",
      timeout: 30 * 60 * 1000,
    });
    fetched.add(`${repo}@${sha}`);
  }
  return dir;
}

const SRC = ["*.ts", "*.tsx", "*.js", "*.jsx", "*.mjs", "*.cjs", "*.mts", "*.cts"];
const grep = (dir, sha, args) => {
  try {
    return execFileSync("git", ["-C", dir, "grep", "-I", ...args, sha, "--", ...SRC], {
      encoding: "utf8",
      maxBuffer: 1 << 28,
      timeout: 10 * 60 * 1000,
    });
  } catch (e) {
    if (e.status === 1) return "";
    throw e;
  }
};
const KEYWORDS = new Set(
  "const let var function return if else for while of in new this true false null undefined typeof instanceof await async export import from default class extends switch case break continue try catch finally throw void delete string number boolean any unknown never type interface readonly as keyof".split(
    " ",
  ),
);

const out = [];
for (const f of fns) {
  const dir = full(f.repo, f.parent);
  const prefix = `${f.parent}:`;
  // (a) same name, defined anywhere in the parent's source.
  const named =
    f.name === "(anonymous)"
      ? []
      : String(
          grep(dir, f.parent, [
            "-n",
            "-E",
            `(function\\s+${f.name}\\b|\\b${f.name}\\s*[=:]\\s*(async\\s*)?(\\(|function)|^\\s*((public|private|protected|static|async|get|set)\\s+)*${f.name}\\s*\\(.*\\)\\s*(:.*)?\\{\\s*$)`,
          ]),
        )
          .split("\n")
          .filter(Boolean)
          .map((l) => l.slice(prefix.length))
          .filter((l) => !/(\.test\.|\.spec\.|__tests__\/)/.test(l))
          .slice(0, 20);
  // (a) the parent's files sharing the most of the function's eight rarest identifiers.
  const ids = [...new Set(f.source.match(/[A-Za-z_$][A-Za-z0-9_$]{3,}/g) ?? [])].filter(
    (w) => !KEYWORDS.has(w),
  );
  const freq = ids.map((w) => {
    const files = String(grep(dir, f.parent, ["-l", "-w", "-F", w]))
      .split("\n")
      .filter(Boolean)
      .map((l) => l.slice(prefix.length));
    return { w, files };
  });
  const rare = freq
    .filter((x) => x.files.length > 0)
    .sort((a, b) => a.files.length - b.files.length)
    .slice(0, 8);
  const hits = new Map();
  for (const x of rare) for (const file of x.files) hits.set(file, (hits.get(file) ?? 0) + 1);
  const sharing = [...hits]
    .filter(([file, n]) => n >= 3 && file !== f.file)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([file, n]) => ({ file, shared: n }));
  // (b) the corpus, by the search the product uses.
  const head = f.source.split("\n").slice(0, 3).join(" ");
  const comment = (f.source.match(/\/\*\*[\s\S]*?\*\//) ?? [""])[0].replace(/[/*]/g, " ");
  const need = `${f.name} ${comment} ${head}`.replace(/\s+/g, " ").trim().slice(0, 600);
  const corpus = (await searchModules(index, await embed(need), need, { k: 5 })).map((h) => ({
    id: h.id ?? h.entry?.id,
    name: h.name ?? h.entry?.name,
    score: h.score,
  }));
  out.push({
    task: f.task,
    file: f.file,
    name: f.name,
    line: f.line,
    named,
    rareIdentifiers: rare.map((x) => x.w),
    sharing,
    corpus,
  });
  console.error(
    `${f.task} ${f.name}: ${named.length} named, ${sharing.length} sharing, corpus ${corpus.map((c) => c.name).join(", ")}`,
  );
}
writeFileSync(outFile, out.map((r) => JSON.stringify(r)).join("\n") + (out.length ? "\n" : ""));
