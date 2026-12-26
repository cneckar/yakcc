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

// What a function reads of the machine refuses it, at every node it reaches (#2348, the steward's
// ruling of 22:15 UTC 12-24): fixtures/ambient/machine names each function ok… or no….
const machineRoot = join(here, "fixtures", "ambient", "machine");
const machine = ambientOf(
  moduleImplementations(
    "machine",
    [
      {
        file: "index.js",
        path: join(machineRoot, "index.js"),
        source: readFileSync(join(machineRoot, "index.js"), "utf8"),
      },
    ],
    machineRoot,
    { split: true },
  ),
);
const machineStatements = machine.byId.get("machine/index.js")?.statements ?? [];

test("the clock, local time and the default locale refuse a function wherever it reads them", () => {
  const named = machineStatements.filter((st) => st.kind === "function");
  assert.ok(named.length >= 20, `${named.length} functions`);
  for (const st of named) {
    const name = st.declares[0];
    const reason = machine.why.get(st);
    if (name.startsWith("no")) assert.ok(reason !== undefined, `${name} is admitted`);
    else assert.equal(reason, undefined, `${name}: ${reason}`);
  }
});

test("the reason names what is read", () => {
  const why = (name) =>
    machine.why.get(machineStatements.find((st) => st.declares.includes(name))) ?? "";
  assert.match(why("noClockDeep"), /the clock \(Date\.now\)/);
  assert.match(why("noClockInLoop"), /the clock \(Date\.now\)/);
  assert.match(why("noClockNew"), /the clock \(new Date\(\)\)/);
  assert.match(why("noRandomInCallback"), /Math\.random/);
  assert.match(why("noDateOfString"), /local time/);
  assert.match(why("noLocaleFromArgument"), /the default locale \(toLocaleString\)/);
  assert.match(why("noIntlDefault"), /the default locale \(Intl\.NumberFormat\)/);
});
