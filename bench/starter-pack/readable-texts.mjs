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
import { availableParallelism } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const load = (pkg) => import(pathToFileURL(join(repo, "packages", pkg, "dist", "index.js")).href);

/** One root's text and key, or why it has none. */
async function textOf(reg, compile, duc, root) {
  const name = root.slice(root.lastIndexOf("#") + 1);
  const closure = await compile.collectClosure(reg, [await compile.resolveGraphRoot(reg, root)]);
  const [lowered] = duc.emitClosure(closure, "ts", { name });
  if (lowered === undefined || typeof lowered.contents !== "string") return { skipped: true };
  const stored = duc.storedFunctions(lowered.from ?? closure);
  try {
    const text = duc.readableText(lowered.contents, lowered.path, stored, true);
    return { key: duc.readableKey(name, lowered.contents, stored, closure), text };
  } catch (e) {
    return { refused: `${root}: ${e.message}` };
  }
}

// A worker: opens the registry once, then makes the text of each root it is handed.
if (!isMainThread && workerData?.readableTexts === true) {
  const [{ openRegistry }, compile, duc] = await Promise.all([
    load("registry"),
    load("compile"),
    load("duc"),
  ]);
  const reg = await openRegistry(workerData.registryPath);
  parentPort.on("message", async (m) => {
    if (m === null) {
      await reg.close();
      parentPort.close();
      return;
    }
    let out;
    try {
      out = await textOf(reg, compile, duc, m.root);
    } catch (e) {
      out = { error: e instanceof Error ? (e.stack ?? e.message) : String(e) };
    }
    parentPort.postMessage({ i: m.i, ...out });
  });
  parentPort.postMessage({ ready: true });
}

/**
 * Each root's result, in the roots' order. With more than one worker the roots are handed out one
 * at a time to whichever worker is free (one package's roots can take minutes each, 12-26); the
 * texts do not depend on which worker made them, and they are written in the roots' order, so the
 * seed is the same whatever the number of workers.
 */
async function results(registryPath, roots, workers) {
  if (workers <= 1) {
    const [{ openRegistry }, compile, duc] = await Promise.all([
      load("registry"),
      load("compile"),
      load("duc"),
    ]);
    const reg = await openRegistry(registryPath);
    try {
      const out = [];
      for (const r of roots) out.push(await textOf(reg, compile, duc, r.root));
      return out;
    } finally {
      await reg.close();
    }
  }
  const out = new Array(roots.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: workers }, () => {
      const w = new Worker(fileURLToPath(import.meta.url), {
        workerData: { readableTexts: true, registryPath },
      });
      return new Promise((done, fail) => {
        const give = () => {
          if (next < roots.length) {
            const i = next++;
            w.postMessage({ i, root: roots[i].root });
          } else w.postMessage(null);
        };
        w.on("message", (m) => {
          if (m.ready !== true) {
            if (m.error !== undefined) {
              w.terminate();
              fail(new Error(`${roots[m.i].root}: ${m.error}`));
              return;
            }
            const { i, ...r } = m;
            out[i] = r;
          }
          give();
        });
        w.on("error", fail);
        w.on("exit", (code) => (code === 0 ? done() : fail(new Error(`a worker exited ${code}`))));
      });
    }),
  );
  return out;
}

/**
 * Record each root's readable text in the registry at `registryPath`, in `seed_readable_texts`.
 * YAKCC_READABLE_WORKERS sets how many worker threads make them (default: the machine's
 * parallelism, at most 4: each holds the emitter and a registry, about 3 GB at the largest roots).
 * @param {string} registryPath
 * @param {readonly { root: string }[]} roots
 * @param {{ workers?: number }} [opts]
 * @returns {Promise<{ count: number, refused: string[], version: string }>}
 */
export async function recordReadableTexts(registryPath, roots, opts = {}) {
  const workers = Math.min(
    roots.length,
    opts.workers ??
      (Number(process.env.YAKCC_READABLE_WORKERS) || Math.min(4, availableParallelism())),
  );
  const duc = await load("duc");
  const texts = [];
  const refused = [];
  (await results(registryPath, roots, workers)).forEach((r, i) => {
    if (r.refused !== undefined) refused.push(r.refused);
    else if (r.skipped !== true) texts.push([r.key, roots[i].root, r.text]);
  });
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
