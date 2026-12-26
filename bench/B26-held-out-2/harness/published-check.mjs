// SPDX-License-Identifier: Apache-2.0
// Held-out set 2's fit cases against the published packages (the steward's 03:45 question on #2348):
// each case run through the package from npm, with the task's reference glue, without yakcc.
//   node bench/B26-held-out-2/harness/published-check.mjs <dir>
// <dir> holds one `npm pack` per fit root, unpacked: <dir>/<package@version with / and @ as _>/package/.
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const bench = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(bench, "..", "..");
const { transpile } = await import(
  pathToFileURL(join(repo, "bench", "B11-reuse-economics", "harness", "lib.mjs")).href
);
const { tasks } = await import(pathToFileURL(join(bench, "tasks.mjs")).href);
const D = resolve(process.argv[2] ?? ".");
for (const t of tasks.filter((x) => x.class === "fit" && x.retired === undefined)) {
  const at = t.lib.id.indexOf("/", t.lib.id.startsWith("@") ? t.lib.id.indexOf("/") + 1 : 0);
  const pkg = t.lib.id.slice(0, at);
  const file = t.lib.id.slice(at + 1).split("#")[0];
  const path = join(D, pkg.replace(/[/@]/g, "_"), "package", file);
  let mod;
  try {
    mod = require(path);
  } catch {
    mod = await import(pathToFileURL(path).href);
  }
  const fn = mod[t.lib.name] ?? mod.default?.[t.lib.name];
  if (typeof fn !== "function") {
    console.log(t.id, `not exported: ${t.lib.name}`);
    continue;
  }
  const ctx = vm.createContext({ lib: { [t.lib.name]: fn } });
  vm.runInContext(
    `var module={exports:{}};var exports=module.exports;${transpile(t.referenceGlue)}\n;globalThis.__solve=module.exports.solve;`,
    ctx,
  );
  let bad = 0;
  for (const c of t.cases) {
    let r;
    let threw = false;
    try {
      r = ctx.__solve(...structuredClone(c.args));
    } catch {
      threw = true;
    }
    const ok = c.throws ? threw : !threw && JSON.stringify(r) === JSON.stringify(c.returns);
    if (!ok) {
      bad++;
      console.log("  differs:", t.id, JSON.stringify(c.args).slice(0, 60));
    }
  }
  console.log(
    t.id,
    `${t.cases.length - bad}/${t.cases.length} cases agree with the published package`,
  );
}
