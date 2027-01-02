import { test } from "node:test";
import assert from "node:assert/strict";
import {
  UsageError, ConfigError, PaginationError, parseArgs, resolveConfig, buildUrl,
  collectPages, formatTable, renderOutput, authStatus,
} from "../src/index.ts";

const spec = {
  limit: { type: "number" as const, short: "l" },
  json: { type: "boolean" as const, short: "j" },
  org: { type: "string" as const },
};
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));

test("parseArgs: flags and positionals", () => {
  assert.deepEqual(plain(parseArgs(["repos", "list", "--limit", "5", "--json", "-"], spec)),
    { command: "repos", args: ["list", "-"], flags: { limit: 5, json: true } });
  assert.deepEqual(plain(parseArgs(["--org=a=b", "-l", "-2", "--no-json", "--", "--x"], spec)),
    { command: "--x", args: [], flags: { org: "a=b", limit: -2, json: false } });
  assert.deepEqual(plain(parseArgs(["--org", "-z", "-j", "false", "--json=false", "--org="], spec)),
    { command: "false", args: [], flags: { org: "", json: false } });
  assert.deepEqual(plain(parseArgs([], spec)), { command: null, args: [], flags: {} });
});

test("parseArgs: errors", () => {
  const bad = [["--nope"], ["-jl"], ["-l=5"], ["--limit"], ["--org", "--"], ["--limit=1e3"], ["--limit="],
    ["--json=yes"], ["--no-org"], ["--no-json=true"]];
  for (const argv of bad) assert.throws(() => parseArgs(argv, spec), UsageError, argv.join(" "));
});

test("resolveConfig: precedence and defaults", () => {
  assert.deepEqual(resolveConfig({}, {}, null),
    { baseUrl: "https://api.example.com", output: "table", pageSize: 30 });
  assert.deepEqual(
    resolveConfig({ output: "json" }, { API_PAGE_SIZE: "50", API_OUTPUT: "xml" },
      '{"baseUrl":"http://localhost:8080//","pageSize":10,"x":1}'),
    { baseUrl: "http://localhost:8080", output: "json", pageSize: 50 });
  assert.deepEqual(resolveConfig({}, { API_OUTPUT: "" }, '{"output":"json","pageSize":null}'),
    { baseUrl: "https://api.example.com", output: "json", pageSize: 30 });
});

test("resolveConfig: errors", () => {
  for (const text of ["{", "[]", "null"]) {
    assert.throws(() => resolveConfig({ output: "json", pageSize: 1, baseUrl: "http://a" }, {}, text), ConfigError);
  }
  assert.throws(() => resolveConfig({}, {}, '{"pageSize":"10"}'), /pageSize/);
  assert.throws(() => resolveConfig({ pageSize: 101 }, { API_PAGE_SIZE: "5" }, null), /pageSize/);
  assert.throws(() => resolveConfig({}, { API_PAGE_SIZE: "1.0" }, null), ConfigError);
  assert.throws(() => resolveConfig({ baseUrl: "https:///" }, {}, null), /baseUrl/);
  assert.throws(() => resolveConfig({}, { API_OUTPUT: "JSON" }, null), /output/);
});

test("buildUrl", () => {
  assert.equal(buildUrl("https://x.dev/api//", "//repos", { q: "a b&", page: 2 }),
    "https://x.dev/api/repos?page=2&q=a%20b%26");
  assert.equal(buildUrl("https://x.dev", "", { tag: ["b", "a"], n: null, u: undefined, e: [] }),
    "https://x.dev?tag=b&tag=a");
  assert.equal(buildUrl("https://x.dev/", "/", { b: false, a: 0, Z: "" }), "https://x.dev?Z=&a=0&b=false");
});

type Page = { items: number[]; nextCursor?: string | null };
const pager = (pages: Record<string, Page>) => async (c: string | null) => pages[c ?? "start"];
const two = pager({ start: { items: [1, 2], nextCursor: "b" }, b: { items: [3], nextCursor: "" } });
const loop = pager({ start: { items: [1], nextCursor: "a" }, a: { items: [2], nextCursor: "a" } });

test("collectPages: stopping rules", async () => {
  assert.deepEqual(await collectPages(two), { items: [1, 2, 3], pages: 2, truncated: false });
  assert.deepEqual(await collectPages(two, { limit: 2 }), { items: [1, 2], pages: 1, truncated: true });
  assert.deepEqual(await collectPages(two, { limit: 3 }), { items: [1, 2, 3], pages: 2, truncated: false });
  assert.deepEqual(await collectPages(two, { maxPages: 1 }), { items: [1, 2], pages: 1, truncated: true });
  assert.deepEqual(await collectPages(loop, { maxPages: 2 }), { items: [1, 2], pages: 2, truncated: true });
  assert.deepEqual(await collectPages(two, { limit: 0 }), { items: [], pages: 0, truncated: false });
});

test("collectPages: errors", async () => {
  await assert.rejects(collectPages(loop), PaginationError);
  await assert.rejects(collectPages(two, { limit: -1 }), RangeError);
  await assert.rejects(collectPages(two, { maxPages: 0 }), RangeError);
  await assert.rejects(collectPages(async () => { throw new Error("boom"); }), /boom/);
});

test("formatTable", () => {
  const cols = [{ key: "name", header: "NAME" }, { key: "stars", header: "STARS", align: "right" as const }];
  assert.equal(formatTable([{ name: "api", stars: 5 }, { name: "web", stars: 120 }], cols),
    "NAME  STARS\napi       5\nweb     120");
  assert.equal(
    formatTable([{ o: { l: "bartholomew" }, t: ["a"] }],
      [{ key: "o.l", header: "OWNER", maxWidth: 6 }, { key: "t", header: "TAGS" }]),
    'OWNER   TAGS\nbarth…  ["a"]');
  assert.equal(
    formatTable([{ a: "x\r\n\ty", b: false }, { a: null, b: { c: 1 } }, { a: 0 }],
      [{ key: "a", header: "A" }, { key: "b.c", header: "LONG", maxWidth: 3 }]),
    "A    LO…\nx y\n     1\n0");
  assert.equal(formatTable([], cols), "NAME  STARS");
  assert.equal(formatTable([{ name: "a" }], []), "");
});

test("renderOutput", () => {
  const cols = [{ key: "z", header: "Z", maxWidth: 2 }, { key: "a.b", header: "B" }];
  assert.equal(renderOutput([{ a: { b: 1 }, z: "long\nvalue" }, {}], cols, "json"),
    JSON.stringify([{ z: "long\nvalue", "a.b": 1 }, { z: null, "a.b": null }], null, 2));
  assert.equal(renderOutput([{ z: 1 }], cols, "table"), "Z  B\n1");
});

test("authStatus", () => {
  assert.deepEqual(authStatus(null, 0), { state: "logged-out", header: null, maskedToken: null });
  assert.deepEqual(authStatus({ accessToken: "", refreshToken: "r" }, 0),
    { state: "logged-out", header: null, maskedToken: null });
  assert.deepEqual(authStatus({ accessToken: "abcd1234wxyz", expiresAt: null }, 0),
    { state: "valid", header: "Bearer abcd1234wxyz", maskedToken: "abcd****wxyz" });
  assert.deepEqual(authStatus({ accessToken: "short", expiresAt: 100, refreshToken: "r" }, 40000),
    { state: "refresh", header: null, maskedToken: "****" });
  assert.equal(authStatus({ accessToken: "12345678", expiresAt: 100 }, 39999).state, "valid");
  assert.deepEqual(authStatus({ accessToken: "12345678", expiresAt: 100, refreshToken: "" }, 200000),
    { state: "expired", header: null, maskedToken: "****" });
});
