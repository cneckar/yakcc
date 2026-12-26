// SPDX-License-Identifier: Apache-2.0
//
// readable-texts.mjs: each admitted root's readable text, recorded in the seed (the steward, #2348
// 12-26 01:10). It is what `yakcc emit --target ts --strict` writes, made by the same function
// (readableText) from the seed as it stands, under the key of everything it is made from
// (readableKey). `yakcc init` copies the texts beside the registry, and a fetch serves one only
// when it computes the same key, so a first fetch of a pinned root is a read. Each text passed the
// lift-back check when it was made here (readableText refuses otherwise: `lift_checked` says so);
// a root it refuses gets no text, and its fetch refuses as `emit` does.

import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const load = (pkg) => import(pathToFileURL(join(repo, "packages", pkg, "dist", "index.js")).href);

/**
 * Record each root's readable text in the registry at `registryPath`, in `seed_readable_texts`.
 * @param {string} registryPath
 * @param {readonly { root: string }[]} roots
 * @returns {Promise<{ count: number, refused: string[], version: string }>}
 */
export async function recordReadableTexts(registryPath, roots) {
  const { openRegistry } = await load("registry");
  const { collectClosure, resolveGraphRoot } = await load("compile");
  const duc = await load("duc");
  const texts = [];
  const refused = [];
  const reg = await openRegistry(registryPath);
  try {
    for (const r of roots) {
      const name = r.root.slice(r.root.lastIndexOf("#") + 1);
      const closure = await collectClosure(reg, [await resolveGraphRoot(reg, r.root)]);
      const [lowered] = duc.emitClosure(closure, "ts", { name });
      if (lowered === undefined || typeof lowered.contents !== "string") continue;
      const stored = duc.storedFunctions(lowered.from ?? closure);
      try {
        const text = duc.readableText(lowered.contents, lowered.path, stored, true);
        texts.push([duc.readableKey(name, lowered.contents, stored, closure), r.root, text]);
      } catch (e) {
        refused.push(`${r.root}: ${e.message}`);
      }
    }
  } finally {
    await reg.close();
  }
  const sql = createRequire(join(repo, "packages", "registry", "package.json"));
  const db = new (sql("better-sqlite3"))(registryPath);
  try {
    db.exec(
      "CREATE TABLE IF NOT EXISTS seed_readable_texts (key TEXT PRIMARY KEY, root TEXT NOT NULL, text TEXT NOT NULL, readable_version TEXT NOT NULL, lift_checked INTEGER NOT NULL)",
    );
    db.exec("DELETE FROM seed_readable_texts");
    const put = db.prepare(
      "INSERT OR REPLACE INTO seed_readable_texts (key, root, text, readable_version, lift_checked) VALUES (?, ?, ?, ?, 1)",
    );
    for (const [key, root, text] of texts) put.run(key, root, text, duc.READABLE_VERSION);
    db.exec("VACUUM");
  } finally {
    db.close();
  }
  return { count: texts.length, refused, version: duc.READABLE_VERSION };
}
