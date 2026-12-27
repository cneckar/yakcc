#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// build-seed.mjs: the starter pack's registry, built from `admitted.json` (cneckar/yakcc#2348,
// #2346). This is the recipe the `starter-seed` workflow runs; check-seed.mjs checks what it writes.
//
//   node bench/starter-pack/build-seed.mjs <out.sqlite> [--admitted <admitted.json>] [--work <dir>]
//
// The recipe is lane:native's (#2348, 21:18). For each package `admitted.json` names, in its order:
//   1. fetch the tarball at the pinned version from the npm registry, and refuse it unless its
//      sha512 matches the recorded integrity;
//   2. where its roots' surface stage typed the package from DefinitelyTyped
//      (`surface.types`: name, version, integrity), fetch that `@types` tarball too, refuse
//      it unless its sha512 matches, and unpack it to `node_modules/@types/<name>` beside the
//      package root, where `yakcc shave` reads it (DEC-SHAVE-DECLARED-TYPES-001), as it would in a
//      project that installs it (#1667 cause B1, lane:native's 06:44 on #2348);
//   3. `YAKCC_SPLIT_MODULES=1 yakcc shave <package root>` into one registry, in a project whose
//      `.yakccrc.json` is `{"mode":"local"}` (nothing is sent anywhere).
// Then the root catalog is pruned to the admitted roots. Each admitted root must be in it, with the
// contract and graph its `lock` entry recorded: a root whose shave gives another graph is an error,
// not a seed. Last, everything outside the admitted roots' closures is dropped (blocks, graphs,
// contracts, embeddings), each root must emit the same bytes before and after, and every link of
// every graph left must name a contract the seed implements.
//
// --check-locks runs the recipe as far as the locks and writes nothing (the steward's ruling of
// 21:35 UTC 12-22, CI's `starter-pack-locks` job): every package fetched, checked and shaved, then
// every admitted root checked against its lock entry, its graph, its contract and the sha256 of the
// bytes it emits, and all the roots that moved are listed before it exits 1. A change to the lifter
// or the emitter that moves a root re-records `admitted.json` in the same pull request. With
// `--shard k/n` it checks the k-th of n slices of the packages (every n-th, in admitted.json's
// order) and their roots; the n slices together check every root once.
//
// --commons builds the same registry for the commons, not for a seed (the steward's ruling B,
// #2306 12-22 17:35): the shave runs in global mode, so it feeds the commons as every shave of an
// admitted package does, with the graphs held back (YAKCC_COMMONS_PUSH_MINUTES=0, as the nightly's
// bootstrap step). The blocks go as they are stored; after the prune, what is left queued is the
// admitted roots' closures, which `yakcc commons flush --registry <out>` sends. Nothing stored in
// local mode is sent: these are shaved in global mode from the start. The graphs are the seed's,
// by the same lock check.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    admitted: { type: "string", default: join(here, "admitted.json") },
    work: { type: "string", default: join(tmpdir(), "yakcc-starter-seed") },
    commons: { type: "boolean", default: false },
    "check-locks": { type: "boolean", default: false },
    // With --check-locks: only the k-th of n slices of the packages, in admitted.json's order
    // (CI's starter-pack-locks shards, #2348). Each package's roots are checked with it.
    shard: { type: "string" },
    cli: {
      type: "string",
      default: resolve(here, "..", "..", "packages", "cli", "dist", "bin.js"),
    },
  },
});
const checkLocks = values["check-locks"];
const out = positionals[0];
if (!out && !checkLocks) {
  console.error(
    "usage: build-seed.mjs <out.sqlite> [--admitted <file>] [--work <dir>] [--cli <bin.js>] [--commons]\n       build-seed.mjs --check-locks [--shard k/n] [--admitted <file>] [--work <dir>] [--cli <bin.js>]",
  );
  process.exit(2);
}

const shard = values.shard === undefined ? undefined : /^(\d+)\/(\d+)$/.exec(values.shard);
if (
  shard === null ||
  (shard !== undefined && (!checkLocks || +shard[1] < 1 || +shard[1] > +shard[2]))
) {
  console.error("--shard k/n (1 <= k <= n) goes with --check-locks");
  process.exit(2);
}
const admitted = JSON.parse(readFileSync(values.admitted, "utf8")).roots;
const inShard = new Set(
  [...new Set(admitted.map((r) => r.package))].filter(
    (_, i) => shard === undefined || i % +shard[2] === +shard[1] - 1,
  ),
);
const roots = admitted.filter((r) => inShard.has(r.package));
const packages = [...new Map(roots.map((r) => [r.package, r.integrity])).entries()];
// Each package's `@types` tarball, where its roots' surface stage read one: the same for every root.
const typesOf = new Map();
for (const r of roots) {
  const t = r.surface?.types;
  if (t === undefined) continue;
  const had = typesOf.get(r.package);
  if (had !== undefined && JSON.stringify(had) !== JSON.stringify(t))
    throw new Error(`${r.package}: its roots name two @types tarballs`);
  typesOf.set(r.package, t);
}

/** The tarball at `url`, refused unless its sha512 is `integrity`. */
async function pinned(what, url, integrity) {
  // A connection the registry closed while a long shave ran (`@visulima/string` takes about 18
  // minutes) fails the next fetch with EPIPE on the reused socket (CI, 12-25). A fetch that fails
  // before any answer is tried again on a new connection; what it returns is still refused unless
  // its sha512 is the pinned integrity.
  let res;
  for (let attempt = 1; ; attempt++) {
    try {
      res = await fetch(url);
      break;
    } catch (e) {
      if (attempt === 3) throw new Error(`${what}: ${url}: ${e.cause?.message ?? e.message}`);
    }
  }
  if (!res.ok) throw new Error(`${what}: ${url} answered ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const got = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
  if (got !== integrity)
    throw new Error(`${what}: integrity ${got} is not the pinned ${integrity}`);
  return bytes;
}
const work = resolve(values.work);
rmSync(work, { recursive: true, force: true });
const project = join(work, "project");
mkdirSync(project, { recursive: true });
writeFileSync(
  join(project, ".yakccrc.json"),
  values.commons ? '{"mode":"global"}\n' : '{"mode":"local"}\n',
);
const env = {
  ...process.env,
  YAKCC_SPLIT_MODULES: "1",
  ...(values.commons ? { YAKCC_COMMONS_PUSH_MINUTES: "0" } : {}),
};
const yakcc = (args) =>
  spawnSync(process.execPath, [values.cli, ...args], {
    cwd: project,
    env,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
const must = (r, what) => {
  if (r.status !== 0)
    throw new Error(`${what}: exit ${r.status}\n${(r.stderr || r.stdout).slice(-2000)}`);
};
must(yakcc(["registry", "init"]), "registry init");

for (const [pkg, integrity] of packages) {
  const at = pkg.lastIndexOf("@");
  const name = pkg.slice(0, at);
  const version = pkg.slice(at + 1);
  const url = `https://registry.npmjs.org/${name}/-/${name.split("/").pop()}-${version}.tgz`;
  const bytes = await pinned(pkg, url, integrity);
  const dir = join(work, "pkgs", pkg.replace("/", "__"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.tgz"), bytes);
  const tar = spawnSync("tar", ["-xzf", "package.tgz"], { cwd: dir, encoding: "utf8" });
  if (tar.status !== 0) throw new Error(`${pkg}: tar: ${tar.stderr}`);
  const top = readdirSync(dir).filter((f) => f !== "package.tgz");
  const root = join(dir, top.length === 1 ? top[0] : "package");
  const types = typesOf.get(pkg);
  if (types !== undefined) {
    // `@types/<name>` beside the package root: `node_modules` in its parent, where a project's
    // resolution (and the shave's) looks.
    const what = `${pkg}: ${types.name}@${types.version}`;
    const turl = `https://registry.npmjs.org/${types.name}/-/${types.name.split("/").pop()}-${types.version}.tgz`;
    const tbytes = await pinned(what, turl, types.integrity);
    const unpack = join(work, "types-unpack", pkg.replace("/", "__"));
    mkdirSync(unpack, { recursive: true });
    writeFileSync(join(unpack, "types.tgz"), tbytes);
    const t = spawnSync("tar", ["-xzf", "types.tgz"], { cwd: unpack, encoding: "utf8" });
    if (t.status !== 0) throw new Error(`${what}: tar: ${t.stderr}`);
    const [only, ...more] = readdirSync(unpack).filter((f) => f !== "types.tgz");
    if (only === undefined || more.length > 0) throw new Error(`${what}: not one top directory`);
    const at = join(dir, "node_modules", ...types.name.split("/"));
    mkdirSync(dirname(at), { recursive: true });
    renameSync(join(unpack, only), at);
  }
  const t0 = Date.now();
  must(yakcc(["shave", root]), `${pkg}: shave`);
  console.log(`${pkg}: shaved in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}

// Prune the catalog to the admitted roots, and check each against its lock entry.
const registry = join(project, ".yakcc", "registry.sqlite");
const db = new DatabaseSync(registry);
const want = new Map(roots.map((r) => [r.root, r]));
const rows = db.prepare("SELECT rowid, pkg, id, graph_root FROM root_names").all();
const kept = new Set();
const drop = db.prepare("DELETE FROM root_names WHERE rowid = ?");
// For the commons, a name that is not an admitted root keeps its row while its graph is kept (a
// callee a root links to): the flush reads a graph's module from its catalog file, and without it
// the commons checks the callee's `exports` as a hole (#2306). Those rows go after the prune below.
const deferred = [];
const wrong = [];
const specOf = db.prepare("SELECT spec_hash FROM duc_implementations WHERE graph_root = ?");
for (const row of rows) {
  const unversioned = `${row.pkg.slice(0, row.pkg.lastIndexOf("@"))}/${row.id}`;
  const entry = want.get(unversioned);
  if (entry === undefined || entry.package !== row.pkg) {
    if (values.commons && row.graph_root !== null) deferred.push(row.rowid);
    else drop.run(row.rowid);
    continue;
  }
  const locked = entry.lock.roots.find((r) => r.root === entry.root);
  if (locked !== undefined && locked.graphRoot !== row.graph_root)
    wrong.push(`${entry.root}: graph ${row.graph_root} (locked ${locked.graphRoot})`);
  else if (
    locked?.specHash !== undefined &&
    !specOf
      .all(row.graph_root)
      .map((r) => r.spec_hash)
      .includes(locked.specHash)
  )
    wrong.push(`${entry.root}: contract is not the locked ${locked.specHash}`);
  kept.add(entry.root);
}
db.close();
const missing = roots.map((r) => r.root).filter((r) => !kept.has(r));
if (checkLocks) {
  // Every root's bytes, as the recipe checks them, before any prune (which changes no byte).
  const moved = [...missing.map((m) => `missing: ${m}`), ...wrong.map((w) => `moved: ${w}`)];
  const unmoved = roots.filter(
    (r) => kept.has(r.root) && !wrong.some((w) => w.startsWith(`${r.root}:`)),
  );
  for (const r of unmoved) {
    const dir = join(work, "emit", "check", r.root.replace(/[^\w.-]+/g, "_"));
    const e = yakcc(["emit", r.root, "--target", "ts", "-o", dir]);
    if (e.status !== 0) {
      moved.push(`moved: ${r.root}: emit exit ${e.status}`);
      continue;
    }
    const sha = Object.values(
      JSON.parse(readFileSync(join(dir, "yakcc.lock.json"), "utf8")).files,
    )[0].sha256;
    if (sha !== r.lock.sha256)
      moved.push(
        `moved: ${r.root}: emits ${sha.slice(0, 12)}, locked as ${r.lock.sha256.slice(0, 12)}`,
      );
  }
  if (moved.length > 0) {
    for (const m of moved) console.error(m);
    console.error(
      `${moved.length} of ${roots.length} admitted roots moved from their locks: re-record bench/starter-pack/admitted.json in this change (DEC-STARTER-SEED-001; the steward, #1667 12-22 21:35).`,
    );
    process.exit(1);
  }
  console.log(
    `${roots.length} admitted roots${shard === undefined ? "" : ` (shard ${values.shard} of ${admitted.length})`} match their locks (graph, contract, emitted bytes).`,
  );
  process.exit(0);
}
if (missing.length > 0 || wrong.length > 0) {
  for (const m of missing) console.error(`missing: ${m}`);
  for (const w of wrong) console.error(`wrong graph: ${w}`);
  process.exit(1);
}
// Keep only what the admitted roots need: what a user downloads at `init` is their closures, not
// the whole shaved packages (the steward, #1667 12-22 08:35). Kept: every implementation of each
// contract that emitting a root reads (its closure's atoms, and the contracts emit lists while it
// collects it), their graphs, signatures, annotations and links, the contracts they name, their
// blocks, and the embeddings of what is left. Each root is emitted before and after, and the prune
// must change no byte of any of them.
//
// The emits run YAKCC_EMIT_WORKERS processes at a time (default: the machine's parallelism, at most
// 4). Each writes its own directory and only reads the registry, and the hashes come back in the
// roots' order: 400 emits one at a time were about 37 minutes of the pack's build (#1667 12-26).
const emitWorkers = Math.max(
  1,
  Number(process.env.YAKCC_EMIT_WORKERS) || Math.min(4, availableParallelism()),
);
const emitOne = (args) =>
  new Promise((done) => {
    const child = spawn(process.execPath, [values.cli, ...args], { cwd: project, env });
    let out = "";
    child.stdout.on("data", (d) => {
      out = (out + d).slice(-4000);
    });
    child.stderr.on("data", (d) => {
      out = (out + d).slice(-4000);
    });
    child.on("close", (status) => done({ status, stdout: out, stderr: out }));
  });
const emitAll = async (tag) => {
  const hashes = new Array(roots.length);
  let next = 0;
  const work1 = async () => {
    while (next < roots.length) {
      const i = next++;
      const r = roots[i];
      const dir = join(work, "emit", tag, r.root.replace(/[^\w.-]+/g, "_"));
      must(await emitOne(["emit", r.root, "--target", "ts", "-o", dir]), `emit ${r.root}`);
      hashes[i] = Object.values(
        JSON.parse(readFileSync(join(dir, "yakcc.lock.json"), "utf8")).files,
      )[0].sha256;
    }
  };
  await Promise.all(Array.from({ length: Math.min(emitWorkers, roots.length) }, work1));
  return hashes;
};
const before = await emitAll("before");
const repo = resolve(here, "..", "..");
const { openRegistry } = await import(
  pathToFileURL(join(repo, "packages/registry/dist/index.js")).href
);
const { collectClosure, resolveGraphRoot } = await import(
  pathToFileURL(join(repo, "packages/compile/dist/index.js")).href
);
const specs = new Set();
const blocksRead = new Set();
{
  const reg = await openRegistry(registry);
  const watched = new Proxy(reg, {
    get(target, key) {
      const value = target[key];
      if (typeof value !== "function") return value;
      return (...args) => {
        if (["listDucImplementations", "getDucImplementation", "getDucContract"].includes(key))
          specs.add(args[0]);
        if (key === "getBlock") blocksRead.add(args[0]);
        return value.apply(target, args);
      };
    },
  });
  for (const r of roots) {
    const closure = await collectClosure(watched, [await resolveGraphRoot(watched, r.root)]);
    for (const a of closure.atoms) if (a.specHash !== undefined) specs.add(a.specHash);
  }
  await reg.close();
}
const sql = createRequire(join(repo, "packages/registry/package.json"));
const store = new (sql("better-sqlite3"))(registry);
sql("sqlite-vec").load(store);
store.exec(
  "CREATE TEMP TABLE keep_spec(s TEXT PRIMARY KEY); CREATE TEMP TABLE keep_block(b TEXT PRIMARY KEY)",
);
for (const s of specs) store.prepare("INSERT OR IGNORE INTO keep_spec VALUES (?)").run(s);
for (const b of blocksRead) store.prepare("INSERT OR IGNORE INTO keep_block VALUES (?)").run(b);
// And what those link to, to the end: a receiver closes a graph by its links (#2306), not by what an
// emit reads, so a contract a kept graph links to keeps its implementations. An operation's link
// names an atom of the library every yakcc carries (DEC-DUC-OPERATIONS-AS-ATOMS-001), no contract.
const linked = store.prepare(`INSERT OR IGNORE INTO keep_spec
  SELECT DISTINCT l.target_spec FROM duc_links l JOIN duc_implementations i ON i.graph_root = l.graph_root
  WHERE i.spec_hash IN (SELECT s FROM keep_spec) AND l.target_spec IS NOT NULL AND l.reason != 'operation'
    AND EXISTS (SELECT 1 FROM duc_implementations t WHERE t.spec_hash = l.target_spec)`);
while (linked.run().changes > 0);
store.exec(`
  DELETE FROM duc_implementations WHERE spec_hash NOT IN (SELECT s FROM keep_spec);
  DELETE FROM duc_annotations WHERE NOT EXISTS (SELECT 1 FROM duc_implementations i
    WHERE i.spec_hash = duc_annotations.spec_hash AND i.graph_root = duc_annotations.graph_root);
  DELETE FROM duc_links WHERE graph_root NOT IN (SELECT graph_root FROM duc_implementations);
  DELETE FROM duc_signatures WHERE graph_identity NOT IN (SELECT graph_identity FROM duc_implementations);
  DELETE FROM duc_graphs WHERE graph_identity NOT IN (SELECT graph_identity FROM duc_implementations);
  DELETE FROM duc_contracts WHERE spec_hash NOT IN (SELECT spec_hash FROM duc_implementations)
    AND spec_hash NOT IN (SELECT target_spec FROM duc_links);
  DELETE FROM duc_declarations WHERE spec_hash NOT IN (SELECT spec_hash FROM duc_implementations);
  INSERT OR IGNORE INTO keep_block SELECT block_merkle_root FROM duc_implementations
    WHERE block_merkle_root IS NOT NULL;
  DELETE FROM block_artifacts WHERE block_merkle_root NOT IN (SELECT b FROM keep_block);
  DELETE FROM blocks WHERE block_merkle_root NOT IN (SELECT b FROM keep_block);
`);
const dropUnkept = store.prepare(
  "DELETE FROM root_names WHERE rowid = ? AND graph_root NOT IN (SELECT graph_root FROM duc_implementations)",
);
for (const rowid of deferred) dropUnkept.run(rowid);
const named = new Set(
  store
    .prepare("SELECT spec_hash FROM blocks UNION SELECT spec_hash FROM duc_contracts")
    .all()
    .map((r) => r.spec_hash),
);
const dropEmbedding = store.prepare("DELETE FROM contract_embeddings WHERE spec_hash = ?");
for (const { spec_hash } of store.prepare("SELECT spec_hash FROM contract_embeddings").all())
  if (!named.has(spec_hash)) dropEmbedding.run(spec_hash);
// Every link of every graph left names a contract the seed implements (the steward, #1667 12-23
// 12:45): a receiver closes a graph by its links, not by what an emit can find some other way, so a
// link to a contract nothing here implements is a graph the commons refuses. The bar is none.
const dangling = store
  .prepare(
    `SELECT DISTINCT l.graph_root g, l.symbol s, l.target_spec t FROM duc_links l
      WHERE l.target_spec IS NOT NULL AND l.reason != 'operation'
        AND NOT EXISTS (SELECT 1 FROM duc_implementations i WHERE i.spec_hash = l.target_spec)`,
  )
  .all();
if (dangling.length > 0) {
  for (const d of dangling)
    console.error(
      `graph ${d.g.slice(0, 12)} links ${d.s} to ${d.t.slice(0, 12)}, which nothing implements`,
    );
  console.error(`${dangling.length} links to a contract the seed does not implement (bar: 0)`);
  process.exit(1);
}
store.exec("VACUUM");
store.close();
const after = await emitAll("after");
const moved = roots.filter((_, i) => before[i] !== after[i]).map((r) => r.root);
if (moved.length > 0) {
  for (const m of moved) console.error(`the prune changed the emit of ${m}`);
  process.exit(1);
}
// The lock's file hash is of bytes any registry holding the root writes: the emitted header says
// only what the root's content determines (the steward's ruling of 10:35 UTC 12-22). A root the
// seed emits otherwise is refused, not noted.
const differ = roots.filter((r, i) => after[i] !== r.lock.sha256);
if (differ.length > 0) {
  for (const r of differ)
    console.error(
      `${r.root} emits ${after[roots.indexOf(r)].slice(0, 12)}, locked as ${r.lock.sha256.slice(0, 12)}`,
    );
  process.exit(1);
}

// Each admitted root's readable text (readable-texts.mjs, the steward #2348 12-26 01:10), for a
// seed: `yakcc init` copies them beside the registry. A registry built for the commons sends
// graphs and module records, not these, so it records none: on the runner they took about 20 of
// the 12-26 run's minutes, and the job ran past its limit (#2306).
if (!values.commons) {
  const { recordReadableTexts } = await import("./readable-texts.mjs");
  const recorded = await recordReadableTexts(registry, roots);
  console.log(
    `${recorded.count} of ${roots.length} readable texts recorded (READABLE_VERSION ${recorded.version.slice(0, 12)})`,
  );
}

mkdirSync(dirname(resolve(out)), { recursive: true });
copyFileSync(registry, out);
console.log(`${kept.size} admitted roots from ${packages.length} packages -> ${out}`);
