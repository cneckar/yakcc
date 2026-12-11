/**
 * Which files `yakcc shave <dir>` reads (DEC-CLI-SHAVE-DIR-001): the project's own sources, never
 * dependencies or build output beside them; and a published package that ships only its build
 * output is read from it (#1658: uuid and lru-cache ship only dist/).
 */

import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { collectShaveSources } from "./shave-dir.js";

const root = mkdtempSync(join(tmpdir(), "yakcc-shave-dir-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function tree(name: string, files: readonly string[]): string {
  const dir = join(root, name);
  for (const f of files) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), "export const x = 1;\n");
  }
  return dir;
}

const rel = (dir: string, files: readonly string[]) => files.map((f) => relative(dir, f));

describe("collectShaveSources", () => {
  it("reads own sources and skips dependencies, build output and tests beside them", () => {
    const dir = tree("app", ["src/a.ts", "src/a.test.ts", "dist/a.js", "node_modules/d/x.js"]);
    expect(rel(dir, collectShaveSources(dir).ts)).toEqual(["src/a.ts"]);
  });

  it("reads the build output its own code requires, and what that requires (#1832: bcryptjs)", () => {
    const dir = tree("bcrypt", ["src/frag.js", "dist/other.js", "dist/lib/helper.js"]);
    writeFileSync(join(dir, "index.js"), 'module.exports = require("./dist/bcrypt.js");\n');
    writeFileSync(
      join(dir, "dist", "bcrypt.js"),
      'const h = require("./lib/helper"); module.exports = h;\n',
    );
    expect(rel(dir, collectShaveSources(dir).ts)).toEqual([
      "dist/bcrypt.js",
      "dist/lib/helper.js",
      "index.js",
      "src/frag.js",
    ]);
  });

  it("follows those requires when the package is reached through a symlink (pnpm's node_modules)", () => {
    const real = tree("store/bcrypt-real", ["src/frag.js"]);
    writeFileSync(join(real, "index.js"), 'module.exports = require("./dist/bcrypt.js");\n');
    mkdirSync(join(real, "dist"), { recursive: true });
    writeFileSync(join(real, "dist", "bcrypt.js"), "module.exports = {};\n");
    const linked = join(root, "linked-bcrypt");
    symlinkSync(real, linked, "dir");
    // Node resolves the require to the real path, outside the linked directory: still followed,
    // and named under the directory that was asked for.
    expect(rel(linked, collectShaveSources(linked).ts)).toEqual([
      "dist/bcrypt.js",
      "index.js",
      "src/frag.js",
    ]);
  });

  it("reads the build output of a package that ships nothing else, still not its dependencies", () => {
    const dir = tree("pub", ["dist/cjs/index.js", "dist/esm/index.js", "node_modules/d/x.js"]);
    expect(rel(dir, collectShaveSources(dir).ts)).toEqual([
      "dist/cjs/index.js",
      "dist/esm/index.js",
    ]);
  });
});
