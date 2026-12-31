import { existsSync } from "node:fs";
// SPDX-License-Identifier: Apache-2.0
// Held-out set 7's fit cases against the published packages: each case run through the package from npm,
// with the task's reference glue (B27's way: a direct task's glue calls the function as `solve` itself), without
// yakcc, in this realm. Arguments and answers are B12's tagged values.
//   node bench/B33-held-out-7/harness/published-check.mjs <dir>
// <dir> holds one `npm pack` per fit root and equivalent, unpacked:
// <dir>/<package@version with / and @ as _>/package/.
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const bench = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(bench, "..", "..");
const { taggedEqual } = await import(
  pathToFileURL(join(repo, "bench", "B12-need-to-code", "harness", "sandbox.mjs")).href
);
const { tasks } = await import(pathToFileURL(join(bench, "tasks.mjs")).href);
const { transpile } = await import(
  pathToFileURL(join(repo, "bench", "B11-reuse-economics", "harness", "lib.mjs")).href
);
const D = resolve(process.argv[2] ?? ".");

// A root the shave read from TypeScript source is published compiled (route-pattern's
// src/lib/route-pattern/split.ts is dist/lib/route-pattern/split.js); set 7 needs no other mapping.
const PUBLISHED = {};

const dec = (v) => {
  if (Array.isArray(v)) return v.map(dec);
  if (v === null || typeof v !== "object") return v;
  if ("$bytes" in v) return Uint8Array.from(v.$bytes);
  if ("$bigint" in v) return BigInt(v.$bigint);
  if (v.$type === "undefined") return undefined;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, dec(x)]));
};
const enc = (v) => {
  if (v === undefined) return { $type: "undefined" };
  if (typeof v === "number" && !Number.isFinite(v)) return { $type: String(v) };
  if (typeof v === "bigint") return { $bigint: String(v) };
  if (ArrayBuffer.isView(v)) return { $bytes: [...v] };
  if (Array.isArray(v)) return v.map(enc);
  if (v === null || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)]));
};

let differs = 0;
const roots = tasks
  .filter((x) => x.class === "fit")
  .flatMap((t) => [t.lib.id, ...(t.equivalent ?? [])].map((id) => ({ task: t, id })));
for (const { task: t, id } of roots) {
  const at = id.indexOf("/", id.startsWith("@") ? id.indexOf("/") + 1 : 0);
  const pkg = id.slice(0, at);
  let file = id.slice(at + 1).split("#")[0];
  let name = id.slice(id.lastIndexOf("#") + 1);
  if (PUBLISHED[id]) ({ file, name } = PUBLISHED[id]);
  else if (file.endsWith(".ts")) file = file.replace(/^src\//, "dist/").replace(/\.ts$/, ".js");
  const path = join(D, pkg.replace(/[/@]/g, "_"), "package", file);
  if (!existsSync(path)) {
    console.log(`${t.id} (${id}): no ${file} in the published package`);
    differs++;
    continue;
  }
  let mod;
  try {
    mod = require(path);
  } catch {
    mod = await import(pathToFileURL(path).href);
  }
  const fn =
    mod[name] ??
    mod.default?.[name] ??
    (typeof mod.default === "function" ? mod.default : undefined) ??
    (typeof mod === "function" ? mod : undefined);
  if (typeof fn !== "function") {
    console.log(`${t.id} (${id}): ${name} is not exported by ${file}`);
    differs++;
    continue;
  }
  const module = { exports: {} };
  const glue = t.referenceGlue.replaceAll(`lib.${t.lib.name}`, `lib.${name}`);
  new Function("lib", "module", "exports", transpile(glue))({ [name]: fn }, module, module.exports);
  let bad = 0;
  for (const c of t.cases) {
    let r;
    let threw = false;
    try {
      r = enc(module.exports.solve(...dec(c.args)));
    } catch {
      threw = true;
    }
    if (c.throws ? !threw : threw || !taggedEqual(r, c.returns)) {
      bad++;
      console.log(
        "  differs:",
        t.id,
        JSON.stringify(c.args).slice(0, 80),
        "published:",
        threw ? "throws" : JSON.stringify(r)?.slice(0, 80),
      );
    }
  }
  differs += bad;
  console.log(
    `${t.id} (${id}): ${t.cases.length - bad}/${t.cases.length} cases agree with the published package`,
  );
}
process.exitCode = differs ? 1 : 0;
