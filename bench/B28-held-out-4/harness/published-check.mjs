// SPDX-License-Identifier: Apache-2.0
// Held-out set 4's fit cases against the published packages: each case run through the package from
// npm, with the task's reference glue, without yakcc. The glue runs in this realm, beside the package,
// so a module's plain-object check sees objects of its own realm.
//   node bench/B28-held-out-4/harness/published-check.mjs <dir>
// <dir> holds one `npm pack` per fit root, unpacked: <dir>/<package@version with / and @ as _>/package/.
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const require = createRequire(import.meta.url);
const bench = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(bench, "..", "..");
const { transpile } = await import(
  pathToFileURL(join(repo, "bench", "B11-reuse-economics", "harness", "lib.mjs")).href
);
const { tasks } = await import(pathToFileURL(join(bench, "tasks.mjs")).href);
const D = resolve(process.argv[2] ?? ".");
let differs = 0;
// Each fit root, and each root a task names as `equivalent`, with the task's glue. A bundled package can
// export a function under another name than its source's (@aegenet/belt-crc32's `l` is `crc32`):
// `published` names it.
const roots = tasks
  .filter((x) => x.class === "fit")
  .flatMap((t) => [
    { ...t, published: t.published?.[t.lib.id] },
    ...(t.equivalent ?? []).map((id) => {
      const name = id.slice(id.lastIndexOf("#") + 1);
      return {
        ...t,
        id: `${t.id} (${id})`,
        lib: { id, name },
        referenceGlue: t.referenceGlue.replaceAll(`lib.${t.lib.name}`, `lib.${name}`),
        published: t.published?.[id],
      };
    }),
  ]);
for (const t of roots) {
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
  const fn =
    mod[t.published ?? t.lib.name] ??
    mod.default?.[t.published ?? t.lib.name] ??
    mod.default?.[t.lib.name] ??
    // A package whose one export is its default (pretty-ms: `export default function prettyMilliseconds`).
    (typeof mod.default === "function" ? mod.default : undefined) ??
    // A CommonJS package whose module.exports is the function (fnv1a: `module.exports = hash`).
    (typeof mod === "function" ? mod : undefined);
  if (typeof fn !== "function") {
    console.log(t.id, `not exported: ${t.lib.name}`);
    differs++;
    continue;
  }
  const module = { exports: {} };
  new Function("lib", "module", "exports", transpile(t.referenceGlue))(
    { [t.lib.name]: fn },
    module,
    module.exports,
  );
  let bad = 0;
  for (const c of t.cases) {
    let r;
    let threw = false;
    try {
      r = module.exports.solve(...structuredClone(c.args));
    } catch {
      threw = true;
    }
    const ok = c.throws
      ? threw
      : !threw && isDeepStrictEqual(JSON.parse(JSON.stringify(r)), c.returns);
    if (!ok) {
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
    t.id,
    `${t.cases.length - bad}/${t.cases.length} cases agree with the published package`,
  );
}
process.exitCode = differs ? 1 : 0;
