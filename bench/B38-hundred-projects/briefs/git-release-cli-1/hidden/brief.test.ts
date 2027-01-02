import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseCommit, findLatestTag, determineBump, bumpVersion,
  renderRelease, updateChangelog, parseArgs,
} from "../src/index.ts";

const c = (type: string, extra: object = {}) => ({
  hash: "abcdef0123", type, scope: null as string | null, description: "d",
  breaking: false, breakingNote: null as string | null, ...extra,
});
const parse = (message: string) => parseCommit({ hash: "h", message });

test("parseCommit reads the header", () => {
  assert.deepEqual(parse("Feat(API):   add search  "), {
    hash: "h", type: "feat", scope: "API", description: "add search", breaking: false, breakingNote: null,
  });
  for (const bad of ["Merge branch 'main'", "feat:no space", "feat(): x", "feat:   ", "oops\n\nBREAKING CHANGE: x"]) {
    assert.equal(parse(bad), null, bad);
  }
});

test("parseCommit detects breaking changes", () => {
  assert.deepEqual(parse("refactor(x)!: y"), {
    hash: "h", type: "refactor", scope: "x", description: "y", breaking: true, breakingNote: null,
  });
  assert.deepEqual(parse("fix: y\r\n\r\nBREAKING-CHANGE:\r\nBREAKING CHANGE:  gone \r\nmore\r\nBREAKING CHANGE: second"), {
    hash: "h", type: "fix", scope: null, description: "y", breaking: true, breakingNote: "gone",
  });
  assert.equal(parse("fix: y\n\n  BREAKING CHANGE: no\nbreaking change: no")?.breaking, false);
});

test("findLatestTag picks the highest release", () => {
  assert.deepEqual(findLatestTag(["v1.9.0", "v1.10.0", "v2.0.0-rc.1", "v03.0.0", "9.0.0"], "v"), {
    tag: "v1.10.0", version: "1.10.0",
  });
  assert.deepEqual(findLatestTag(["1.0.0", "v3.0.0"], ""), { tag: "1.0.0", version: "1.0.0" });
  assert.deepEqual(findLatestTag(["a.1.0.0", "ab2.0.0"], "a."), { tag: "a.1.0.0", version: "1.0.0" });
  assert.equal(findLatestTag(["nightly", "v1.0"], "v"), null);
});

test("determineBump applies the rules in order", () => {
  assert.equal(determineBump([c("fix"), c("feat")], "1.4.2"), "minor");
  assert.equal(determineBump([c("feat"), c("chore", { breaking: true })], "10.0.0"), "major");
  assert.equal(determineBump([c("chore", { breaking: true })], "0.3.0"), "minor");
  assert.equal(determineBump([c("feat")], "0.3.0"), "minor");
  assert.equal(determineBump([c("perf")], "1.0.0"), "patch");
  assert.equal(determineBump([c("docs")], "1.0.0"), null);
  assert.equal(determineBump([], "1.0.0"), null);
});

test("bumpVersion increments versions", () => {
  assert.equal(bumpVersion("v1.4.2", "minor"), "1.5.0");
  assert.equal(bumpVersion("1.4.2+build.5", "patch"), "1.4.3");
  assert.equal(bumpVersion("1.4.2", "major"), "2.0.0");
});

test("bumpVersion handles pre-releases", () => {
  assert.equal(bumpVersion("2.0.0-rc.1", "major"), "2.0.0");
  assert.equal(bumpVersion("2.1.0-rc.1", "major"), "3.0.0");
  assert.equal(bumpVersion("1.3.0-a+b", "minor"), "1.3.0");
  assert.equal(bumpVersion("1.2.3-beta", "minor"), "1.3.0");
  assert.equal(bumpVersion("1.2.3-beta", "patch"), "1.2.3");
});

test("bumpVersion rejects invalid versions", () => {
  for (const bad of ["1.2", "01.2.3", "1.2.3-", "V1.2.3"]) {
    assert.throws(() => bumpVersion(bad, "patch"), Error, bad);
  }
});

test("renderRelease orders sections and entries", () => {
  const out = renderRelease([
    c("perf", { description: "fast" }),
    c("fix", { scope: "b", description: "one" }),
    c("fix", { scope: "Z", description: "two" }),
    c("fix", { description: "three", hash: "abc" }),
    c("fix", { scope: "b", description: "four" }),
    c("feat", { description: "new", breaking: true, breakingNote: "note" }),
    c("chore", { description: "drop", breaking: true }),
    c("docs"),
  ], { version: "2.0.0", date: "2027-01-02" });
  assert.equal(out, [
    "## 2.0.0 (2027-01-02)", "",
    "### Breaking Changes", "", "- note (abcdef0)", "- drop (abcdef0)", "",
    "### Features", "", "- new (abcdef0)", "",
    "### Bug Fixes", "", "- three (abc)", "- **Z:** two (abcdef0)", "- **b:** one (abcdef0)", "- **b:** four (abcdef0)", "",
    "### Performance", "", "- fast (abcdef0)",
  ].join("\n"));
});

test("renderRelease links commits and handles no entries", () => {
  assert.equal(
    renderRelease([c("feat")], { version: "1.0.0", date: "x", repoUrl: "https://example.com/r//" }),
    "## 1.0.0 (x)\n\n### Features\n\n- d ([abcdef0](https://example.com/r/commit/abcdef0123))",
  );
  assert.equal(
    renderRelease([c("docs")], { version: "1.0.1", date: "x", repoUrl: "" }),
    "## 1.0.1 (x)\n\nNo notable changes.",
  );
  assert.equal(
    renderRelease([c("fix")], { version: "1.0.2", date: "x", repoUrl: "" }),
    "## 1.0.2 (x)\n\n### Bug Fixes\n\n- d (abcdef0)",
  );
});

test("updateChangelog inserts the newest release", () => {
  const s = "## 1.2.1 (e)\n\n- b\n\n";
  const added = "## 1.2.1 (e)\n\n- b";
  assert.equal(updateChangelog(" \n", s, "1.2.1"), `# Changelog\n\n${added}\n`);
  assert.equal(
    updateChangelog("# Log\r\n\r\nIntro\r\n\r\n\r\n## 1.2.10 (d)\r\n\r\n### Features\r\n\r\n- a\r\n\r\n", s, "1.2.1"),
    `# Log\n\nIntro\n\n${added}\n\n## 1.2.10 (d)\n\n### Features\n\n- a\n`,
  );
  assert.equal(updateChangelog("## 1.0.0\n- a", s, "1.2.1"), `${added}\n\n## 1.0.0\n- a\n`);
  assert.equal(updateChangelog("# Log\n\n\n", s, "1.2.1"), `# Log\n\n${added}\n`);
});

test("updateChangelog rejects a repeated version", () => {
  assert.throws(() => updateChangelog("# Log\n\n## 1.2.1 (d)\n", "## 1.2.1 (e)", "1.2.1"), Error);
  assert.throws(() => updateChangelog("## 1.2.1", "## 1.2.1 (e)", "1.2.1"), Error);
});

test("parseArgs reads options", () => {
  assert.deepEqual(parseArgs([]), { releaseAs: null, dryRun: false, tag: true, tagPrefix: "v" });
  assert.deepEqual(parseArgs(["-n", "--no-tag", "--release-as", "major", "--release-as=patch", "--tag-prefix="]), {
    releaseAs: "patch", dryRun: true, tag: false, tagPrefix: "",
  });
  assert.deepEqual(parseArgs(["--dry-run", "--tag-prefix", ""]), {
    releaseAs: null, dryRun: true, tag: true, tagPrefix: "",
  });
});

test("parseArgs rejects bad input", () => {
  for (const bad of [["--release-as"], ["--tag-prefix", "--no-tag"], ["--release-as=huge"], ["--dry-run=true"], ["extra"]]) {
    assert.throws(() => parseArgs(bad), Error, bad.join(" "));
  }
});
