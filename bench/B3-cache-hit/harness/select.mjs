// SPDX-License-Identifier: Apache-2.0
// B3 task selection (#1666 item 3). The rule, fixed before any session ran:
//   commits on main's first-parent line after the registry snapshot's commit, in merge order;
//   a commit is a task when it changes at least one non-test .ts source file under packages/,
//   at most MAX_SRC of them, and its subject's first #N has a body;
//   one task per #N (its first commit); the first COUNT such commits.
// The task text is #N's title and body. Where #N is an issue, that is what the developer had;
// where it is the pull request itself (no issue behind it), the body describes the change after
// the fact, and may say more about how. Each task records which (`source`), and the report splits
// by it. The session starts from
// the commit's parent. Writes tasks.json; run once, before classification and before any session.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const SNAPSHOT = {
  release: "bootstrap-registry-2026-12-04-47282654705",
  commit: "466a71c8831e6c8f7a6d539cae19619fb49d056a",
  sha256: "f414aed6b7b029b383dda1117337337eb5d93a26e05f94a5b5bfda2d90b2faa7",
};
const MAX_SRC = 10;
const COUNT = 36;
const BODY_CHARS = 8000;

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..", "..");
const git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8" });
const gh = (path) => JSON.parse(execFileSync("gh", ["api", path], { encoding: "utf8" }));

const isSource = (f) =>
  /^packages\/.*\.ts$/.test(f) && !/\.test\.ts$|\.props\.ts$|\/test\//.test(f);

const tasks = [];
const seen = new Set();
const commits = git("rev-list", "--first-parent", "--reverse", `${SNAPSHOT.commit}..origin/main`)
  .trim()
  .split("\n");
for (const sha of commits) {
  if (tasks.length >= COUNT) break;
  const subject = git("log", "-1", "--format=%s", sha).trim();
  const files = git("diff", "--name-only", `${sha}^`, sha).trim().split("\n").filter(isSource);
  if (files.length === 0 || files.length > MAX_SRC) continue;
  const issue = subject.match(/#(\d+)/)?.[1];
  if (!issue || seen.has(issue)) continue;
  seen.add(issue);
  let data;
  try {
    data = gh(`repos/cneckar/yakcc/issues/${issue}`);
  } catch {
    continue;
  }
  if (!data.body?.trim()) continue;
  tasks.push({
    slug: `i${issue}`,
    issue: Number(issue),
    source: data.pull_request ? "pull-request" : "issue",
    commit: sha,
    parent: git("rev-parse", `${sha}^`).trim(),
    subject,
    sourceFiles: files,
    text: `${data.title}\n\n${data.body.slice(0, BODY_CHARS)}`,
  });
}
writeFileSync(
  join(here, "..", "tasks.json"),
  `${JSON.stringify({ snapshot: SNAPSHOT, rule: { MAX_SRC, COUNT, BODY_CHARS }, tasks }, null, 2)}\n`,
);
console.log(`${tasks.length} tasks`);
