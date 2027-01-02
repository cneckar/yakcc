import { test } from "node:test";
import assert from "node:assert/strict";
import { buildUrl, parseLinkHeader, retryDelay, authState, describeError, selectFields } from "../src/index.ts";

const B = "https://a.test/v1";

test("buildUrl joins and encodes", () => {
  assert.equal(buildUrl(B + "//", "//u/{id}", { id: "a b/c", extra: 1 }, {}), B + "/u/a%20b%2Fc");
  assert.equal(buildUrl(B + "/", "/", {}, {}), B);
  assert.equal(buildUrl(B, "u/{id}/", { id: 0 }, { a: null, b: undefined, c: [] }), B + "/u/0/");
  assert.equal(
    buildUrl(B, "s", {}, { "k y": "é&", f: false, z: 0, e: "", t: [2, 1] }),
    B + "/s?k%20y=%C3%A9%26&f=false&z=0&e=&t=2&t=1",
  );
});

test("buildUrl missing params", () => {
  assert.throws(() => buildUrl(B, "u/{userId}", {}, {}), /userId/);
  assert.throws(() => buildUrl(B, "u/{userId}", { userId: "" }, {}), /userId/);
});

test("parseLinkHeader", () => {
  assert.deepEqual(parseLinkHeader(""), {});
  assert.deepEqual(parseLinkHeader('<u?a=1,2;3> ; title="x, y; rel=bad" ; REL = "Next Last"'), {
    next: "u?a=1,2;3",
    last: "u?a=1,2;3",
  });
  assert.deepEqual(parseLinkHeader('junk, <a>; title="t", <b>; rel=next, <c>; rel=next'), { next: "b" });
});

const r = (o: object) => retryDelay({ method: "GET", status: 503, attempt: 1, headers: {}, nowMs: 0, ...o });
const now = Date.UTC(2015, 9, 21, 7, 28, 0);
const date = "Wed, 21 Oct 2015 07:28:00 GMT";

test("retryDelay eligibility and backoff", () => {
  assert.equal(r({}), 500);
  assert.equal(r({ method: "delete", status: 502, attempt: 3 }), 2000);
  assert.equal(r({ attempt: 4 }), null);
  assert.equal(r({ method: "POST" }), null);
  assert.equal(r({ method: "PATCH", status: 429, attempt: 2 }), 1000);
  assert.equal(r({ status: 500 }), null);
});

test("retryDelay Retry-After", () => {
  assert.equal(r({ headers: { "RETRY-After": " 60 " } }), 60000);
  assert.equal(r({ headers: { "Retry-After": "61" } }), null);
  assert.equal(r({ headers: { "Retry-After": date }, nowMs: now - 3000 }), 3000);
  assert.equal(r({ headers: { "Retry-After": date }, nowMs: now + 3000 }), 0);
  assert.equal(r({ headers: { "Retry-After": "1.5" }, attempt: 2 }), 1000);
});

test("authState", () => {
  const c = { accessToken: "abc", expiresAt: 1061, refreshToken: "r" };
  assert.deepEqual(authState(c, " env ", 1000000), { action: "use", token: "env", source: "env" });
  assert.deepEqual(authState(c, "  ", 1000000), { action: "use", token: "abc", source: "stored" });
  assert.deepEqual(authState({ ...c, expiresAt: 1060 }, undefined, 1000000), { action: "refresh", refreshToken: "r" });
  assert.deepEqual(authState({ accessToken: "abc" }, undefined, 9e12), { action: "use", token: "abc", source: "stored" });
  assert.deepEqual(authState(null, undefined, 0), { action: "login" });
});

test("describeError exit codes", () => {
  const codes = [403, 404, 429, 422, 500, 302].map((s) => describeError(s, "").exitCode);
  assert.deepEqual(codes, [3, 4, 5, 2, 6, 1]);
  assert.equal(describeError(401, '{"message":"bad"}').message, "HTTP 401: bad (run `login` to authenticate)");
});

test("describeError detail", () => {
  const m = (body: string) => describeError(400, body).message;
  assert.equal(m('{"error":{"message":" A "},"message":"B"}'), "HTTP 400: A");
  assert.equal(m('{"error":{"code":1},"message":"  ","detail":"D"}'), "HTTP 400: D");
  assert.equal(m('{"errors":["x",{"message":" y "},5,{},""]}'), "HTTP 400: x; y");
  assert.equal(m('["x"]'), "HTTP 400");
  assert.equal(m("\n  Bad gateway \nmore"), "HTTP 400: Bad gateway");
  assert.equal(m("\n<html>\n<body>"), "HTTP 400");
  assert.equal(m("a".repeat(201)), "HTTP 400: " + "a".repeat(199) + "…");
});

test("selectFields", () => {
  assert.deepEqual(
    selectFields([{ a: { b: null }, l: [{ n: 1 }] }, {}], " a.b ,,l.0.n,a.b"),
    { columns: ["a.b", "l.0.n"], rows: [[null, 1], [null, null]] },
  );
  assert.deepEqual(selectFields([], "x"), { columns: ["x"], rows: [] });
});

test("selectFields errors", () => {
  assert.throws(() => selectFields([], " , "), Error);
  assert.throws(() => selectFields([], "a..b"), Error);
  assert.throws(() => selectFields([{ id: 1 }], "id,nope"), /nope/);
  assert.throws(() => selectFields([{ s: "hi" }], "s.length"), /s\.length/);
});
