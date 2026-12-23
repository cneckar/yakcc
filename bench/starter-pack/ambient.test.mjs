// The ambient stage follows what a statement requires through its own graph (#2348): a statement
// whose effects the shaver could not list (`__importDefault(require("./base.js"))`) records no
// `runs`, and a check that went by `runs` alone let diff's roots in, though base.js reads the clock.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ambientOf } from "./ambient.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(here, "..", "..");
const { moduleImplementations } = await import(
  pathToFileURL(join(REPO, "packages", "shave", "dist", "names", "root-graphs.js")).href
);

const root = join(here, "fixtures", "ambient", "through-helper");
const sources = readdirSync(root)
  .filter((f) => f.endsWith(".js"))
  .map((f) => ({
    file: relative(root, join(root, f)),
    path: join(root, f),
    source: readFileSync(join(root, f), "utf8"),
  }));
const { byId, why } = ambientOf(
  moduleImplementations("through-helper", sources, root, { split: true }),
);
const statement = (name) =>
  byId.get("through-helper/line.js")?.statements?.find((st) => st.declares.includes(name));

test("a require through TypeScript's helper is followed: what the required module reads is read", () => {
  const st = statement("base_js_1");
  assert.ok(st !== undefined, [...byId.keys()].join(", "));
  assert.equal(st.runs, undefined, "the record lists no runs for it, so the graph must say");
  assert.match(why.get(st) ?? "", /Date/);
});

test("a function that calls the clock's reader is kept out; one that does not stays in", () => {
  assert.match(why.get(statement("same")) ?? "", /Date/);
  assert.equal(why.get(statement("trimmed")), undefined);
});
