import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseDotenv, formatDotenv, encryptSecret, decryptSecret, resolveStage,
  interpolate, parseArgs, buildEnv, formatList,
} from "../src/index.ts";

const key = new Uint8Array(32).fill(1);
const iv = new Uint8Array(12).fill(2);

test("parseDotenv: basics and comments", () => {
  assert.deepEqual(
    parseDotenv("# c\r\n\r\n  export A = 1  \r\nB=x#y # note\nC= #gone\nD=#kept\nA=2\nE=a=b"),
    { A: "2", B: "x#y", C: "", D: "#kept", E: "a=b" },
  );
});

test("parseDotenv: quotes", () => {
  assert.deepEqual(
    parseDotenv('A="a\\nb\\t\\"c\\" \\\\ \\q" # note\nB=\' x\\n # y \'\nC=""#z'),
    { A: 'a\nb\t"c" \\ \\q', B: " x\\n # y ", C: "" },
  );
});

test("parseDotenv: errors carry line numbers", () => {
  const cases = [["A=1\n\nnonsense", 3], ['A="open', 1], ["# c\nA='x' y", 2], ["1A=2", 1]] as const;
  for (const [text, line] of cases) {
    assert.throws(() => parseDotenv(text), new RegExp("line " + line));
  }
});

test("formatDotenv", () => {
  assert.equal(
    formatDotenv({ b: "two words", B: "", A: "http://u@h:1/p-q_r.s" }),
    'A=http://u@h:1/p-q_r.s\nB=\nb="two words"\n',
  );
  assert.equal(formatDotenv({ X: 'a"b\\c\nd\re\tf' }), 'X="a\\"b\\\\c\\nd\\re\\tf"\n');
  assert.equal(formatDotenv({}), "");
  assert.throws(() => formatDotenv({ "BAD-NAME": "1" }), /BAD-NAME/);
});

test("encryptSecret and decryptSecret", () => {
  const token = encryptSecret("hunter2", key, iv, "prod/DB_PASSWORD");
  assert.equal(token, "v1:AgICAgICAgICAgIC:rjVO4nYtCVdjYq2+7RW/Xw==:b6OnPS8l8w==");
  assert.equal(encryptSecret("", key, iv, "dev/EMPTY"), "v1:AgICAgICAgICAgIC:NwtsnCg2atEz7BEwRF2RUw==:");
  assert.equal(decryptSecret(token, key, "prod/DB_PASSWORD"), "hunter2");
  assert.equal(decryptSecret("v1:AgICAgICAgICAgIC:NwtsnCg2atEz7BEwRF2RUw==:", key, "dev/EMPTY"), "");
  assert.throws(() => decryptSecret(token, key, "dev/DB_PASSWORD"), Error);
  assert.throws(() => decryptSecret(token, new Uint8Array(32), "prod/DB_PASSWORD"), Error);
});

test("encryption errors", () => {
  const [v, i, t, c] = encryptSecret("hi", key, iv, "x").split(":") as [string, string, string, string];
  const short = Buffer.from(t, "base64").subarray(0, 4).toString("base64");
  for (const bad of [[v, i, short, c], ["v2", i, t, c], [v, i, t, c, "z"], [v, t, t, c]]) {
    assert.throws(() => decryptSecret(bad.join(":"), key, "x"), Error);
  }
  for (const [k, n] of [[new Uint8Array(16), iv], [key, new Uint8Array(16)]] as const) {
    assert.throws(() => encryptSecret("a", k, n, "x"), Error);
  }
  assert.throws(() => decryptSecret([v, i, t, c].join(":"), new Uint8Array(16), "x"), Error);
});

test("resolveStage", () => {
  const stages = {
    base: { vars: { A: "1", B: "2", C: "3" } },
    staging: { extends: "base", vars: { B: null, C: "", Z: null } },
    qa: { extends: "staging", vars: { B: "again" } },
    orphan: { extends: "nope", vars: {} },
    x: { extends: "y", vars: {} },
    y: { extends: "x", vars: {} },
  };
  const before = structuredClone(stages);
  assert.deepEqual(resolveStage(stages, "staging"), { A: "1", C: "" });
  assert.deepEqual(resolveStage(stages, "qa"), { A: "1", B: "again", C: "" });
  assert.deepEqual(stages, before);
  assert.throws(() => resolveStage(stages, "toString"), /toString/);
  assert.throws(() => resolveStage(stages, "orphan"), /nope/);
  assert.throws(() => resolveStage(stages, "x"), /cycle/);
});

test("interpolate", () => {
  assert.deepEqual(
    interpolate({ URL: "db://${USER}@${HOST}", USER: "${NAME}", NAME: "al", HOST: "h" }),
    { URL: "db://al@h", USER: "al", NAME: "al", HOST: "h" },
  );
  assert.deepEqual(
    interpolate({ A: "$${B} $B ${1x} ${ $", C: "$$$$", D: "${C}" }),
    { A: "${B} $B ${1x} ${ $", C: "$$", D: "$$" },
  );
  assert.throws(() => interpolate({ A: "${MISSING}" }), /MISSING/);
  assert.throws(() => interpolate({ A: "${B}", B: "${A}" }), /cycle/);
});

test("parseArgs", () => {
  assert.deepEqual(parseArgs(["set", "K", "v"]), { command: "set", stage: "dev", args: ["K", "v"], reveal: false });
  assert.deepEqual(parseArgs(["get", "--reveal", "K", "-s", "prod"]), { command: "get", stage: "prod", args: ["K"], reveal: true });
  assert.deepEqual(parseArgs(["list", "--stage=a", "--stage", "qa-2"]), { command: "list", stage: "qa-2", args: [], reveal: false });
  assert.deepEqual(parseArgs(["set", "-s", "ci", "--", "K", "-v"]).args, ["K", "-v"]);
  assert.deepEqual(
    parseArgs(["run", "--stage", "prod", "--", "node", "-s", "--", "x"]),
    { command: "run", stage: "prod", args: ["node", "-s", "--", "x"], reveal: false },
  );
});

test("parseArgs errors", () => {
  for (const argv of [
    [], ["nope"], ["-s", "dev", "list"], ["get"], ["set", "K"], ["rm", "a", "b"], ["list", "x"],
    ["run"], ["run", "--"], ["run", "node", "--", "x"], ["rm", "K", "--reveal"],
    ["list", "--verbose"], ["list", "--stage"], ["list", "--stage=Prod"], ["list", "-s", "1a"],
  ]) {
    assert.throws(() => parseArgs(argv), Error, JSON.stringify(argv));
  }
});

test("buildEnv", () => {
  const parent = { PATH: "/bin", Z: "old", A: "old", SAME: "s", GONE: undefined };
  const secrets = { Z: "new", A: "new", SAME: "s", GONE: "g" };
  assert.deepEqual(buildEnv(parent, secrets), {
    env: { PATH: "/bin", Z: "new", A: "new", SAME: "s", GONE: "g" },
    conflicts: ["A", "Z"],
  });
  assert.deepEqual(buildEnv(parent, secrets, { preserve: true }), {
    env: { PATH: "/bin", Z: "old", A: "old", SAME: "s", GONE: "g" },
    conflicts: ["A", "Z"],
  });
  assert.equal(parent.Z, "old");
});

test("formatList", () => {
  const vars = { TOKEN: "abcdefghijkl", B: "abcdefghijk", EMPTY: "" };
  assert.equal(formatList(vars, false), "B      ****\nEMPTY  (empty)\nTOKEN  ****ijkl");
  assert.equal(formatList({ K: "a\nb\rc", LONG: "" }, true), "K     a\\nb\\rc\nLONG  (empty)");
  assert.equal(formatList({ E: "😀".repeat(6) }, false), "E  ****");
  assert.equal(formatList({}, false), "");
});
