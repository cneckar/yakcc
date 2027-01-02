/**
 * Which files `yakcc shave <dir>` reads (DEC-CLI-SHAVE-DIR-001): the project's own sources, never
 * dependencies or build output beside them; and a published package that ships only its build
 * output is read from it (#1658: uuid and lru-cache ship only dist/).
 */

import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  NOTICE_TEXT_MAX,
  collectShaveSources,
  packageLicence,
  packageNotice,
  sourceIdentity,
} from "./shave-dir.js";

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

  it("reads the build output its manifest names as its entry, and what that requires (#2128: schema-utils)", () => {
    // `bin/` beside `dist/`: nothing under `bin/` requires the package's `main`.
    const dir = tree("su", ["dist/cli.js", "dist/unused.js"]);
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(join(dir, "bin", "cli.js"), 'require("../dist/cli");\n');
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "su",
        main: "dist/index.js",
        exports: {
          ".": { types: "./declarations/index.d.ts", default: "./dist/index.js" },
          "./runtime": { require: "./dist/runtime.js" },
          "./package.json": "./package.json",
          "./extra/*": "./dist/extra/*.js",
        },
      }),
    );
    writeFileSync(join(dir, "dist", "index.js"), 'module.exports = require("./validate");\n');
    writeFileSync(join(dir, "dist", "validate.js"), "module.exports = {};\n");
    writeFileSync(join(dir, "dist", "runtime.js"), "module.exports = {};\n");
    expect(rel(dir, collectShaveSources(dir).ts)).toEqual([
      "bin/cli.js",
      "dist/cli.js",
      "dist/index.js",
      "dist/runtime.js",
      "dist/validate.js",
    ]);
  });

  it("does not read a TypeScript project's build output for its entry: it is its sources compiled", () => {
    const dir = tree("tsapp", ["src/index.ts", "dist/index.js"]);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "t", main: "dist/index.js" }));
    expect(rel(dir, collectShaveSources(dir).ts)).toEqual(["src/index.ts"]);
  });

  it("reads only what an installed package's `exports` reach, its TypeScript beside them not (ajv's lib/ and dist/)", () => {
    const dir = tree("node_modules/ajvish", ["lib/ajv.ts", "dist/ajv.js", "dist/other.js"]);
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "a", main: "dist/ajv.js", exports: { ".": "./dist/ajv.js" } }),
    );
    expect(rel(dir, collectShaveSources(dir).ts)).toEqual(["dist/ajv.js"]);
  });

  it("expands an `exports` pattern over the files there, under each condition, and follows their requires (#2128: @ant-design/icons)", () => {
    const dir = tree("node_modules/iconsish", [
      "lib/icons/A.js",
      "lib/icons/B.js",
      "es/icons/A.js",
      "lib/components/Icon.js",
      "A.js",
      "B.js",
    ]);
    writeFileSync(join(dir, "lib", "index.js"), 'module.exports = require("./icons/A");\n');
    writeFileSync(
      join(dir, "lib", "icons", "A.js"),
      'module.exports = require("../components/Icon");\n',
    );
    writeFileSync(join(dir, "es", "index.js"), 'export { default } from "./icons/A.js";\n');
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "icons",
        main: "./lib/index.js",
        exports: {
          ".": { types: "./lib/index.d.ts", import: "./es/index.js", require: "./lib/index.js" },
          "./*": {
            types: "./lib/icons/*.d.ts",
            import: "./es/icons/*.js",
            require: "./lib/icons/*.js",
          },
        },
      }),
    );
    // The root stubs (`A.js`, `B.js`) are no file Node loads through `exports`.
    expect(rel(dir, collectShaveSources(dir).ts)).toEqual([
      "es/icons/A.js",
      "es/index.js",
      "lib/components/Icon.js",
      "lib/icons/A.js",
      "lib/icons/B.js",
      "lib/index.js",
    ]);
  });

  it("reads all of an installed package's build output when it has no `exports`: any file can be required", () => {
    const dir = tree("node_modules/ajvopen", [
      "lib/ajv.ts",
      "dist/ajv.js",
      "dist/standalone/index.js",
    ]);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "a", main: "dist/ajv.js" }));
    expect(rel(dir, collectShaveSources(dir).ts)).toEqual([
      "dist/ajv.js",
      "dist/standalone/index.js",
      "lib/ajv.ts",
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

describe("packageLicence (#2130 ask 3)", () => {
  const pkgDir = (pj: unknown): string => {
    const d = mkdtempSync(join(tmpdir(), "yakcc-licence-"));
    if (pj !== undefined) writeFileSync(join(d, "package.json"), JSON.stringify(pj));
    return d;
  };

  it("reads the SPDX string, the legacy object and the legacy list", () => {
    expect(packageLicence(pkgDir({ license: "MIT" }))).toBe("MIT");
    expect(packageLicence(pkgDir({ license: "(MIT OR Apache-2.0)" }))).toBe("(MIT OR Apache-2.0)");
    expect(packageLicence(pkgDir({ license: { type: "BSD-3-Clause" } }))).toBe("BSD-3-Clause");
    expect(packageLicence(pkgDir({ licenses: [{ type: "MIT" }] }))).toBe("MIT");
    expect(packageLicence(pkgDir({ licenses: [{ type: "MIT" }, { type: "GPL-2.0" }] }))).toBe(
      "(MIT OR GPL-2.0)",
    );
  });

  it("is null when the package declares none or has no package.json", () => {
    expect(packageLicence(pkgDir({ name: "x" }))).toBeNull();
    expect(packageLicence(pkgDir({ license: "" }))).toBeNull();
    expect(packageLicence(pkgDir(undefined))).toBeNull();
  });

  it("goes on every source row of the package", () => {
    const d = pkgDir({ version: "1.2.3", license: "ISC" });
    writeFileSync(join(d, "a.js"), "module.exports = 1;\n");
    const [row] = sourceIdentity(d, "p", [join(d, "a.js")], 7);
    expect(row).toMatchObject({ pkg: "p", file: "a.js", version: "1.2.3", licence: "ISC" });
  });
});

describe("packageNotice (#2960 row 6)", () => {
  const pkg = (files: Record<string, string>): string => {
    const d = mkdtempSync(join(tmpdir(), "yakcc-notice-"));
    for (const [n, body] of Object.entries(files)) writeFileSync(join(d, n), body);
    return d;
  };
  const MIT =
    "MIT License\n\nCopyright (c) 2021 Ada Lovelace\nCopyright (c) 2023 Grace Hopper\n\nPermission is hereby granted, free of charge, ...\n";

  it("keeps the licence file's text and each copyright line in it", () => {
    const n = packageNotice(pkg({ LICENSE: MIT, "package.json": '{"author":"Ada <ada@x>"}' }));
    expect(n.file).toBe("LICENSE");
    expect(n.text).toBe(MIT);
    expect(n.copyright).toEqual([
      "Copyright (c) 2021 Ada Lovelace",
      "Copyright (c) 2023 Grace Hopper",
    ]);
    expect(n.author).toBe("Ada <ada@x>");
  });

  it("finds LICENCE.md, license.txt and COPYING in that order, and reads NOTICE for copyright only", () => {
    expect(packageNotice(pkg({ "license.txt": "x", COPYING: "y" })).file).toBe("license.txt");
    expect(packageNotice(pkg({ "LICENCE.md": "© 2020 Someone" })).copyright).toEqual([
      "© 2020 Someone",
    ]);
    const withNotice = packageNotice(
      pkg({ COPYING: "GPL text", NOTICE: "Copyright 2019 The Authors" }),
    );
    expect(withNotice.file).toBe("COPYING");
    expect(withNotice.copyright).toEqual(["Copyright 2019 The Authors"]);
  });

  it("makes nothing up: no file gives no text and no copyright line, and the author stays apart", () => {
    const n = packageNotice(pkg({ "package.json": '{"author":{"name":"Bob"}}' }));
    expect(n).toEqual({ file: null, text: null, copyright: [], author: "Bob" });
    expect(packageNotice(pkg({ LICENSE: "Permission is granted." })).copyright).toEqual([]);
  });

  it("bounds the kept text", () => {
    const long = `Copyright 2020 X\n${"a".repeat(NOTICE_TEXT_MAX * 2)}`;
    const n = packageNotice(pkg({ LICENSE: long }));
    expect(n.text?.length).toBe(NOTICE_TEXT_MAX);
    expect(n.copyright).toEqual(["Copyright 2020 X"]);
  });
});
