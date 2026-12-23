// SPDX-License-Identifier: Apache-2.0
/**
 * Whether a root is the project's own code (the steward's ruling 3, #1667 12-23 14:40): a
 * self-fetch is not reuse, and it must not appear in any reuse rate, in the lab or the field.
 *
 * The project's own roots come in two forms. A file shaved as the project carries no version
 * (`<project>/<path>#<name>`). A package of the project shaved as a package carries one, as a
 * dependency's does: calcom's monorepo root was shaved as `calcom-monorepo@0.0.0/…` and its
 * workspaces as `@calcom/lib@…/…`. Before this, those counted as public roots, so a session that
 * fetched the function it was fixing (to get past the gate, calcom) was counted as a reuse. A
 * versioned root is the project's own when a package.json in the project names its package.
 */

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** Directories below the project root searched for package.json, and how many at most. */
const MAX_DEPTH = 4;
const MAX_DIRS = 5000;

const names = new Map<string, Set<string>>();

/** The names every package.json in the project gives, outside node_modules and dot-directories. */
export function projectPackageNames(projectRoot: string): ReadonlySet<string> {
  const cached = names.get(projectRoot);
  if (cached !== undefined) return cached;
  const found = new Set<string>();
  const queue: Array<[string, number]> = [[projectRoot, 0]];
  let seen = 0;
  while (queue.length > 0 && seen < MAX_DIRS) {
    const [dir, depth] = queue.shift() as [string, number];
    seen++;
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isFile() && e.name === "package.json") {
        try {
          const name = (JSON.parse(readFileSync(join(dir, e.name), "utf8")) as { name?: unknown })
            .name;
          if (typeof name === "string" && name !== "") found.add(name);
        } catch {
          // An unreadable manifest names nothing.
        }
      } else if (
        e.isDirectory() &&
        depth < MAX_DEPTH &&
        e.name !== "node_modules" &&
        !e.name.startsWith(".")
      )
        queue.push([join(dir, e.name), depth + 1]);
    }
  }
  names.set(projectRoot, found);
  return found;
}

/** The package a root id names (`@scope/name` or `name`) and whether it carries a version. */
export function rootPackage(id: string): { name: string; versioned: boolean } | undefined {
  const at = id.lastIndexOf("#");
  const parts = (at < 0 ? id : id.slice(0, at)).split("/");
  const pkgParts = parts[0]?.startsWith("@") ? 2 : 1;
  if (parts.length <= pkgParts) return undefined;
  const pkg = parts.slice(0, pkgParts).join("/");
  const v = pkg.lastIndexOf("@");
  if (v <= 0) return { name: pkg, versioned: false };
  return { name: pkg.slice(0, v), versioned: true };
}

/**
 * Whether the root `id` is the project's own: unversioned (shaved as the project), or versioned
 * with a package the project's own package.json files name. Never throws.
 */
export function isOwnPackage(projectRoot: string | undefined, id: string): boolean {
  const pkg = rootPackage(id);
  if (pkg === undefined) return false;
  if (!pkg.versioned) return true;
  if (projectRoot === undefined) return false;
  try {
    return projectPackageNames(projectRoot).has(pkg.name);
  } catch {
    return false;
  }
}

/** For tests: forget what was read. */
export function forgetProjectPackageNames(): void {
  names.clear();
}
