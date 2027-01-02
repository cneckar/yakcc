import { test } from "node:test";
import assert from "node:assert/strict";
import { assignAnchors, resolveReference, renderLinks, listMembers, buildSidebar, searchSymbols } from "../src/index.ts";

test("anchors", () => {
  assert.deepEqual(assignAnchors(["Foo.bar", "foo bar", "$$", "__"]), ["foo-bar", "foo-bar-2", "symbol", "symbol-2"]);
  assert.deepEqual(assignAnchors(["a", "a", "a-2", "a"]), ["a", "a-2", "a-2-2", "a-3"]);
  assert.deepEqual(assignAnchors(["  Café<T> "]), ["caf-t"]);
});

test("resolve", () => {
  const s = ["get", "a.get", "a.b.C", "a.b.C.get", "x.y"];
  assert.equal(resolveReference(" get() ", "a.b.C", s), "a.b.C.get");
  assert.equal(resolveReference("get", "a.b", s), "a.get");
  assert.equal(resolveReference("get", "z", s), "get");
  assert.equal(resolveReference("x.y", "a.b", s), "x.y");
  assert.equal(resolveReference("Get", "", s), null);
  assert.equal(resolveReference("()", "a", s), null);
});

test("links", () => {
  const s = ["http.Client", "http.Client.get"];
  assert.deepEqual(renderLinks("See {@link get()} or {@linkcode Client|the client}.", "http.Client", s), {
    text: "See [get()](#http-client-get) or [`the client`](#http-client).",
    broken: [],
  });
  assert.equal(renderLinks("{@link Http Client}", "", ["Http"]).text, "[Client](#http)");
  assert.deepEqual(renderLinks("{@link Http Client|x y}", "", ["Http"]), { text: "x y", broken: ["Http Client"] });
  assert.equal(renderLinks("{@link http.Client |  }", "", s).text, "[http.Client](#http-client)");
  assert.equal(renderLinks("{@link b}", "", ["B", "b"]).text, "[b](#b-2)");
  assert.deepEqual(renderLinks("{@linkcode nope} {@link nope()} {@link nope()} {@link\nhttps://x.dev  the site}", "", []), {
    text: "`nope` nope() nope() [the site](https://x.dev)",
    broken: ["nope", "nope()", "nope()"],
  });
  const raw = "{@link } {@link |x} {@linkfoo a} {@link} `code`";
  assert.deepEqual(renderLinks(raw, "", ["a"]), { text: raw, broken: [] });
  assert.equal(renderLinks("`{@link a}`", "", ["a"]).text, "`[a](#a)`");
});

test("members", () => {
  const types = [
    { name: "Root", extends: "User", members: [{ name: "save", doc: " Saves. " }, { name: "id", doc: "Root id." }] },
    { name: "Base", extends: "Root", members: [{ name: "id", doc: "Identifier." }, { name: "save" }, { name: "save", doc: "second" }] },
    { name: "User", extends: "Base", members: [{ name: "name" }, { name: "id", doc: "  " }] },
    { name: "Lone", extends: "Missing", members: [{ name: "q" }] },
  ];
  const copy = structuredClone(types);
  assert.deepEqual(listMembers(types, "User"), [
    { name: "name", doc: "", declaredIn: "User", overrides: null },
    { name: "id", doc: "Identifier.", declaredIn: "User", overrides: "Base" },
    { name: "save", doc: " Saves. ", declaredIn: "Base", overrides: "Root" },
  ]);
  assert.deepEqual(listMembers(types, "Lone"), [{ name: "q", doc: "", declaredIn: "Lone", overrides: null }]);
  assert.throws(() => listMembers(types, "Missing"), Error);
  assert.deepEqual(types, copy);
});

test("sidebar", () => {
  assert.deepEqual(
    buildSidebar([
      { name: "v", kind: "variable" },
      { name: "run", kind: "function" },
      { name: "T", kind: "type" },
      { name: "I", kind: "interface" },
      { name: "Box", kind: "class" },
      { name: "Add", kind: "function", deprecated: true },
      { name: "run", kind: "function", deprecated: true },
      { name: "zed", kind: "function" },
      { name: "Box", kind: "interface", deprecated: true },
    ]),
    [
      { title: "Classes", items: ["Box"] },
      { title: "Interfaces", items: ["I", "Box"] },
      { title: "Functions", items: ["run", "zed", "Add"] },
      { title: "Types", items: ["T"] },
      { title: "Variables", items: ["v"] },
    ],
  );
  assert.deepEqual(
    buildSidebar([{ name: "b", kind: "type" }, { name: "a", kind: "type" }, { name: "A", kind: "type" }]),
    [{ title: "Types", items: ["A", "a", "b"] }],
  );
  assert.deepEqual(buildSidebar([]), []);
});

test("search", () => {
  assert.deepEqual(searchSymbols(["a.getClient", "a.gc", "gcHelper", "x.magc", "none"], " GC "), ["a.gc", "gcHelper", "a.getClient", "x.magc"]);
  assert.deepEqual(searchSymbols(["http.Client", "http.Server", "http.Client"], "http.", 1), ["http.Client"]);
  assert.deepEqual(searchSymbols(["getHTTPClient"], "ghttpc"), ["getHTTPClient"]);
  assert.deepEqual(searchSymbols(["b.foo", "a.foo", "foo", "foo"], "foo"), ["foo", "a.foo", "b.foo"]);
  const many = Array.from({ length: 12 }, (_, i) => `f${i + 10}`);
  assert.deepEqual(searchSymbols(many, "f"), many.slice(0, 10));
  assert.deepEqual(searchSymbols(many, "f", 0), []);
  assert.deepEqual(searchSymbols(many, "  "), []);
  assert.throws(() => searchSymbols(many, "f", -1), RangeError);
  assert.throws(() => searchSymbols(many, "", 1.5), RangeError);
});
