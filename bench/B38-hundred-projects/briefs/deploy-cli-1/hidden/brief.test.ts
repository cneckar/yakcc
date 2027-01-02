import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DeployError, parseArgs, resolveConfig, selectArtifacts, planUpload,
  makeReleaseId, selectRollbackTarget, releasesToPrune, formatReleaseTable,
} from "../src/index.ts";

// Each call is one assertion.
const throwsCode = (fn: () => unknown, code: string) =>
  assert.throws(fn, (e: unknown) => e instanceof DeployError && e.code === code, code);
const rel = (id: string, createdAt: number, status: "ready" | "failed" = "ready", sizeBytes = 1, commit = "abcdef1234") =>
  ({ id, createdAt, status, sizeBytes, commit });
const rs = [rel("r2", 2000, "failed"), rel("r3", 3000), rel("r1", 1000)];

test("parseArgs values and forms", () => {
  assert.deepStrictEqual(parseArgs(["deploy", "-e", "prod", "--keep=3", "--dry-run"]),
    { command: "deploy", flags: { env: "prod", keep: 3, dryRun: true } });
  assert.deepStrictEqual(parseArgs(["list", "-c", "a.json", "--env=x", "--env=-y=z"]),
    { command: "list", flags: { config: "a.json", env: "-y=z", dryRun: false } });
});

test("parseArgs errors", () => {
  throwsCode(() => parseArgs([]), "MISSING_COMMAND");
  throwsCode(() => parseArgs(["ship"]), "UNKNOWN_COMMAND");
  throwsCode(() => parseArgs(["list", "--dry-run"]), "UNKNOWN_OPTION");
  throwsCode(() => parseArgs(["deploy", "-e=prod"]), "UNKNOWN_OPTION");
  throwsCode(() => parseArgs(["deploy", "--env", "--dry-run"]), "MISSING_VALUE");
  throwsCode(() => parseArgs(["rollback", "--to="]), "MISSING_VALUE");
  throwsCode(() => parseArgs(["deploy", "--dry-run=true"]), "UNEXPECTED_VALUE");
  throwsCode(() => parseArgs(["deploy", "now", "--bogus"]), "UNEXPECTED_ARGUMENT");
  throwsCode(() => parseArgs(["deploy", "--keep", "0"]), "INVALID_VALUE");
  throwsCode(() => parseArgs(["deploy", "--keep", "2.5"]), "INVALID_VALUE");
});

const base = {
  app: "shop", outputDir: "build", keepReleases: "bad", exclude: ["**/*.map"], defaultEnvironment: "staging",
  environments: {
    staging: { host: "s.example.com", exclude: [], keepReleases: 2 },
    prod: { host: "p.example.com" },
  },
};

test("resolveConfig merging", () => {
  assert.deepStrictEqual(resolveConfig(base, undefined, { DEPLOY_HOST: "" }), {
    app: "shop", environment: "staging", host: "s.example.com", buildCommand: "npm run build",
    outputDir: "build", keepReleases: 2, include: ["**"], exclude: [],
  });
  assert.deepStrictEqual(resolveConfig({ app: "a", environments: { only: {} } }, undefined, { DEPLOY_HOST: "h", DEPLOY_KEEP: "10" }), {
    app: "a", environment: "only", host: "h", buildCommand: "npm run build",
    outputDir: "dist", keepReleases: 10, include: ["**"], exclude: [],
  });
});

test("resolveConfig errors", () => {
  throwsCode(() => resolveConfig(base, "prod", {}), "INVALID_CONFIG");
  throwsCode(() => resolveConfig(base, "toString", {}), "UNKNOWN_ENVIRONMENT");
  throwsCode(() => resolveConfig({ app: "a", environments: { x: { host: "h" }, y: { host: "h" } } }, undefined, {}), "NO_ENVIRONMENT");
  throwsCode(() => resolveConfig(base, "staging", { DEPLOY_KEEP: "1.5" }), "INVALID_CONFIG");
  throwsCode(() => resolveConfig({ app: "My App", environments: { x: { host: "h" } } }, "x", {}), "INVALID_CONFIG");
});

test("selectArtifacts", () => {
  assert.deepStrictEqual(
    selectArtifacts(["a/b", "a/x/y/b", "a/xb", "assets", "assets/.env", "v1.js", "v12.js", "v1xjs", "V1.js"], ["a/**/b", "assets/**", "v?.js"], []),
    ["a/b", "a/x/y/b", "assets", "assets/.env", "v1.js"]);
  assert.deepStrictEqual(
    selectArtifacts(["b.css", "a.css", "a.css", "d/c.css", "d/e.map", "[x]+(1)"], ["*.css", "[x]+(1)", "d/*.map"], ["**/*.map"]),
    ["[x]+(1)", "a.css", "b.css"]);
});

test("planUpload", () => {
  const f = (path: string, hash: string, size: number) => ({ path, hash, size });
  assert.deepStrictEqual(
    planUpload([f("d", "4", 3), f("b", "2", 20), f("a", "1", 11)], [f("a", "1", 10), f("d", "0", 3), f("c", "3", 5)]),
    { upload: ["b", "d"], reuse: ["a"], remove: ["c"], uploadBytes: 23 });
  throwsCode(() => planUpload([], [f("a", "1", 1), f("a", "1", 1)]), "DUPLICATE_PATH");
});

test("makeReleaseId", () => {
  const t = Date.UTC(2026, 0, 5, 9, 7, 3, 999);
  assert.equal(makeReleaseId(t, "ABCDEF1234", []), "20260105-090703-abcdef1");
  const id = "20260105-090703-abcdef1";
  assert.equal(makeReleaseId(t, "abcdef1", [id, `${id}-2`, `${id}-4`]), `${id}-3`);
  throwsCode(() => makeReleaseId(t, "abc123", []), "INVALID_COMMIT");
});

test("selectRollbackTarget", () => {
  assert.equal(selectRollbackTarget(rs, "r3"), "r1");
  assert.equal(selectRollbackTarget([rel("ab", 2), rel("abc", 1)], "abc", "ab"), "ab");
  throwsCode(() => selectRollbackTarget(rs, "r1"), "NO_PREVIOUS_RELEASE");
  throwsCode(() => selectRollbackTarget(rs, "r3", "r"), "AMBIGUOUS_RELEASE");
  throwsCode(() => selectRollbackTarget(rs, "r3", "r2"), "FAILED_RELEASE");
  throwsCode(() => selectRollbackTarget(rs, "r3", "r3"), "ALREADY_CURRENT");
  throwsCode(() => selectRollbackTarget(rs, "r3", "zz"), "UNKNOWN_RELEASE");
  throwsCode(() => selectRollbackTarget(rs, "zz"), "UNKNOWN_CURRENT");
});

test("releasesToPrune", () => {
  assert.deepStrictEqual(releasesToPrune(rs, null, 1), ["r1", "r2"]);
  assert.deepStrictEqual(releasesToPrune([rel("b", 5), rel("old", 1), rel("a", 5), rel("c", 9, "failed")], "old", 1), ["a", "c"]);
  throwsCode(() => releasesToPrune(rs, null, 0), "INVALID_KEEP");
});

test("formatReleaseTable", () => {
  assert.equal(
    formatReleaseTable([rel("r1", 0, "ready", 500, "aaaaaaa111"), rel("r2", 7200000, "failed", 1536, "bbbbbbb")], "r1", 10800000),
    "  ID  COMMIT   AGE    SIZE  STATUS\n  r2  bbbbbbb  1h   1.5 KB  failed\n* r1  aaaaaaa  3h    500 B  ready");
  assert.equal(formatReleaseTable([], null, 0), "  ID  COMMIT  AGE  SIZE  STATUS");
  const now = 200_000_000;
  assert.equal(
    formatReleaseTable([
      rel("a", now + 5000, "ready", 1280),
      rel("b", now - 59_999, "ready", 1048575),
      rel("c", now - 3_599_000, "ready", 1048576),
      rel("d", now - 172_800_000, "ready", 1610612736),
    ], null, now),
    [
      "  ID  COMMIT   AGE       SIZE  STATUS",
      "  a   abcdef1  0s      1.3 KB  ready",
      "  b   abcdef1  59s  1024.0 KB  ready",
      "  c   abcdef1  59m     1.0 MB  ready",
      "  d   abcdef1  2d      1.5 GB  ready",
    ].join("\n"));
});
