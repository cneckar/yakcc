// SPDX-License-Identifier: Apache-2.0
//
// bench/starter-pack/pinned-tarball.mjs
//
// A package's tarball at its pinned integrity, and the `@types` tarball its roots' surface stage
// read (`surface.types` in admitted.json), unpacked where a shave of the package finds it. The
// recipe (build-seed.mjs) and the admission check (emit-check.mjs `--pinned`) both shave with
// these, so the admission checks the graph the seed carries (the steward, #1667 12-30 09:27:
// is-uuid, uuid4, bytes and b2a were admitted from a shave without their `@types`).

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** The tarball at `url`, refused unless its sha512 is `integrity`. */
export async function pinnedTarball(what, url, integrity) {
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

/**
 * Each package's `@types` tarball, where its roots' surface stage read one: the same for every
 * root of a package, or an error.
 */
export function typesOfPackages(roots) {
  const typesOf = new Map();
  for (const r of roots) {
    const t = r.surface?.types;
    if (t === undefined) continue;
    const had = typesOf.get(r.package);
    if (had !== undefined && JSON.stringify(had) !== JSON.stringify(t))
      throw new Error(`${r.package}: its roots name two @types tarballs`);
    typesOf.set(r.package, t);
  }
  return typesOf;
}

/**
 * Fetches `types` ({ name, version, integrity }) at its pinned integrity and unpacks it to
 * `<dir>/node_modules/@types/<name>`: `dir` is the package root's parent, where a project's
 * resolution (and the shave's) looks. `scratch` is a directory to unpack in first.
 */
export async function unpackTypes(pkg, types, dir, scratch) {
  const what = `${pkg}: ${types.name}@${types.version}`;
  const url = `https://registry.npmjs.org/${types.name}/-/${types.name.split("/").pop()}-${types.version}.tgz`;
  const bytes = await pinnedTarball(what, url, types.integrity);
  rmSync(scratch, { recursive: true, force: true });
  mkdirSync(scratch, { recursive: true });
  writeFileSync(join(scratch, "types.tgz"), bytes);
  const t = spawnSync("tar", ["-xzf", "types.tgz"], { cwd: scratch, encoding: "utf8" });
  if (t.status !== 0) throw new Error(`${what}: tar: ${t.stderr}`);
  const [only, ...more] = readdirSync(scratch).filter((f) => f !== "types.tgz");
  if (only === undefined || more.length > 0) throw new Error(`${what}: not one top directory`);
  const at = join(dir, "node_modules", ...types.name.split("/"));
  rmSync(at, { recursive: true, force: true });
  mkdirSync(dirname(at), { recursive: true });
  renameSync(join(scratch, only), at);
}
