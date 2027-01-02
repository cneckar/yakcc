import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseArgs, toCases, validatePackageName, renderTemplate, resolveAnswers, planFiles, mergePackageJson,
} from "../src/index.ts";

test("parseArgs", () => {
  assert.deepEqual(parseArgs(["my-app", "-t", "react", "--var", "port=3000", "-y"]),
    { projectName: "my-app", template: "react", yes: true, force: false, vars: { port: "3000" } });
  assert.deepEqual(parseArgs(["--var=query=a=b", "-f", "--", "-odd"]),
    { projectName: "-odd", template: null, yes: false, force: true, vars: { query: "a=b" } });
  assert.deepEqual(parseArgs(["--template=a", "--template", "b", "--var", "k=1", "--var=k="]),
    { projectName: null, template: "b", yes: false, force: false, vars: { k: "" } });
});

test("parseArgs errors", () => {
  for (const argv of [["-t"], ["-t", "-y"], ["--template="], ["--var", "abc"], ["--var", "=1"], ["-yf"], ["--yes=true"], ["-"], ["a", "b"]]) {
    assert.throws(() => parseArgs(argv), Error, argv.join(" "));
  }
});

test("toCases", () => {
  assert.deepEqual(toCases("My cool_app"),
    { kebab: "my-cool-app", snake: "my_cool_app", camel: "myCoolApp", pascal: "MyCoolApp", constant: "MY_COOL_APP" });
  assert.deepEqual(toCases("XMLParser2Go"),
    { kebab: "xml-parser2-go", snake: "xml_parser2_go", camel: "xmlParser2Go", pascal: "XmlParser2Go", constant: "XML_PARSER2_GO" });
  assert.deepEqual(toCases(" -_ "), { kebab: "", snake: "", camel: "", pascal: "", constant: "" });
  assert.equal(toCases("version2").kebab, "version2");
});

test("validatePackageName", () => {
  assert.deepEqual(validatePackageName("@acme/web-app"), []);
  assert.deepEqual(validatePackageName("_My App"), ["uppercase", "leading-dot-or-underscore", "invalid-characters"]);
  assert.deepEqual(validatePackageName(""), ["empty"]);
  assert.deepEqual(validatePackageName("a".repeat(214)), []);
  assert.deepEqual(validatePackageName("a".repeat(215)), ["too-long"]);
  assert.deepEqual(validatePackageName("@_a/B/c"), ["uppercase", "invalid-scope"]);
  assert.deepEqual(validatePackageName("@_scope/.x"), ["leading-dot-or-underscore"]);
  assert.deepEqual(validatePackageName("node_modules"), ["reserved"]);
});

test("renderTemplate", () => {
  assert.equal(renderTemplate("class {{ name | pascal }} {}", { name: "my app" }), "class MyApp {}");
  assert.equal(renderTemplate("a{{#if ts}}.ts{{else}}.js{{/if}}", { ts: false }), "a.js");
  assert.equal(renderTemplate("${{ github.ref }} {{v}}", { v: "{{v}}" }), "${{ github.ref }} {{v}}");
  assert.equal(
    renderTemplate("{{#if a}}\n{{#if b}}{{nope}}{{else}}{{t}}{{/if}}\n{{/if}}{{#if zz}}x{{/if}}", { a: "y", b: "", t: true }),
    "\ntrue\n");
});

test("renderTemplate errors", () => {
  for (const t of ["{{gone}}", "{{#if no}}{{x|bogus}}{{/if}}", "{{#if x}}", "{{/if}}", "{{else}}", "{{#if x}}{{else}}{{else}}{{/if}}"]) {
    assert.throws(() => renderTemplate(t, { x: "1" }), Error, t);
  }
});

const lang = { name: "lang", type: "select" as const, choices: ["ts", "js"], default: "ts" };
const strict = { name: "strict", type: "confirm" as const, when: { name: "lang", equals: "ts" } };
const qs = [lang, strict];

test("resolveAnswers select and when", () => {
  assert.deepEqual(resolveAnswers(qs, { lang: "1", strict: "Y" }, false),
    { answers: { lang: "ts", strict: true }, missing: [], invalid: [] });
  assert.deepEqual(resolveAnswers(qs, {}, true), { answers: { lang: "ts" }, missing: ["strict"], invalid: [] });
  assert.deepEqual(resolveAnswers(qs, { lang: " js ", strict: "yes", other: "1" }, false),
    { answers: { lang: "js" }, missing: [], invalid: [] });
  assert.deepEqual(resolveAnswers(qs, { lang: "3" }, true), { answers: {}, missing: [], invalid: ["lang"] });
});

test("resolveAnswers defaults", () => {
  const more = [
    { name: "a", type: "confirm" as const, default: false },
    { name: "b", type: "text" as const, default: "" },
    { name: "c", type: "text" as const },
    { name: "d", type: "confirm" as const },
  ];
  assert.deepEqual(resolveAnswers(more, { a: "  ", b: "", d: "maybe" }, false),
    { answers: { a: false, b: "" }, missing: ["c"], invalid: ["d"] });
  assert.deepEqual(resolveAnswers(more, { c: " hi ", d: "NO" }, false),
    { answers: { c: "hi", d: false }, missing: ["a", "b"], invalid: [] });
});

test("planFiles", () => {
  assert.deepEqual(
    planFiles([{ path: "src/{{name}}.ts.tmpl", content: "// {{name}}" }, { path: "_gitignore", content: "dist" }], { name: "app" }, [".gitignore"], false),
    [{ path: ".gitignore", content: "dist", action: "skip" }, { path: "src/app.ts", content: "// app", action: "create" }]);
  assert.deepEqual(
    planFiles([{ path: "{{#if ci}}ci.yml{{/if}}", content: "x" }, { path: "a.txt", content: "{{raw}}" }], { ci: false }, ["a.txt"], true),
    [{ path: "a.txt", content: "{{raw}}", action: "overwrite" }]);
  assert.deepEqual(
    planFiles([{ path: "{{#if no}}d{{/if}}/f.tmpl", content: "{{gone}}" }, { path: "x/_npmrc", content: "" }], {}, [], false),
    [{ path: "x/.npmrc", content: "", action: "create" }]);
  assert.throws(() => planFiles([{ path: "{{d}}/x", content: "" }], { d: ".." }, [], false), Error);
  assert.throws(() => planFiles([{ path: "a", content: "" }, { path: "a.tmpl", content: "" }], {}, [], false), Error);
});

test("mergePackageJson", () => {
  const r = mergePackageJson({ name: "a", dependencies: { zod: "1" } }, { dependencies: { chalk: "5" } });
  assert.deepEqual(r, { name: "a", dependencies: { chalk: "5", zod: "1" } });
  assert.deepEqual(Object.keys(r.dependencies as object), ["chalk", "zod"]);
  const base = { files: ["dist"], scripts: { test: "x", lint: "y" } };
  assert.deepEqual(mergePackageJson(base, { files: ["dist", "bin"], scripts: { lint: null, build: "tsc" } }),
    { files: ["dist", "bin"], scripts: { test: "x", build: "tsc" } });
  assert.deepEqual(base, { files: ["dist"], scripts: { test: "x", lint: "y" } });
  assert.deepEqual(
    mergePackageJson({ k: null, l: [{ a: 1, b: 2 }], m: { n: 1 } }, { l: [{ b: 2, a: 1 }], m: "s", o: { p: null, q: 1 } }),
    { k: null, l: [{ a: 1, b: 2 }], m: "s", o: { q: 1 } });
  const ordered = mergePackageJson({ z: 1, devDependencies: { b: "1", a: "1" } }, { c: 2, a: 3 });
  assert.deepEqual(Object.keys(ordered), ["z", "devDependencies", "c", "a"]);
  assert.deepEqual(Object.keys(ordered.devDependencies as object), ["a", "b"]);
});
