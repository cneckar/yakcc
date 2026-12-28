// SPDX-License-Identifier: Apache-2.0
// The CLI bundles transformers with `sharp` replaced by this stub (the steward, #1667 12-28 07:10,
// on cneckar/yakcc#2769): an image request fails by name, and the bundle's third-party code is
// named in the notices that ship with the package.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import sharp, { ImageProcessingUnavailableError } from "./sharp-stub.js";

const pkgRoot = new URL("../../", import.meta.url);

describe("sharp stub", () => {
  it("is a function, so transformers' image module loads", () => {
    expect(typeof sharp).toBe("function");
  });

  it("refuses an image request by name", () => {
    expect(() => (sharp as (input: unknown) => unknown)(Buffer.alloc(4))).toThrow(
      ImageProcessingUnavailableError,
    );
    try {
      sharp();
    } catch (err) {
      expect((err as Error).name).toBe("ImageProcessingUnavailableError");
      expect((err as Error).message).toMatch(/does not include sharp/);
    }
  });

  it("is what the bundles resolve `sharp` to, and sharp is no dependency", () => {
    const config = readFileSync(new URL("tsup.config.ts", pkgRoot), "utf8");
    const aliases = config.match(/sharp: fileURLToPath\(new URL\("\.\/src\/lib\/sharp-stub\.ts"/g);
    expect(aliases?.length).toBe(2); // the CLI's bundle and the hooks' bundle
    const pkg = JSON.parse(readFileSync(new URL("package.json", pkgRoot), "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(Object.keys(pkg.dependencies)).not.toContain("sharp");
    expect(Object.keys(pkg.dependencies)).not.toContain("@xenova/transformers");
  });
});

describe("third-party notices", () => {
  it("name every third-party package the bundles take in, and ship", () => {
    const config = readFileSync(new URL("tsup.config.ts", pkgRoot), "utf8");
    const bundled = new Set<string>();
    for (const m of config.matchAll(/noExternal:\s*\[([^\]]*)\]/g)) {
      for (const name of m[1]?.matchAll(/"([^"]+)"/g) ?? []) bundled.add(name[1] as string);
    }
    // ts-morph is listed in the hooks' bundle only for its lazy plugin, which resolves it to a
    // stand-in that requires the installed dependency: none of its code is bundled.
    bundled.delete("ts-morph");
    expect([...bundled].sort()).toEqual([
      "@huggingface/jinja",
      "@noble/hashes",
      "@xenova/transformers",
    ]);
    const notices = readFileSync(new URL("THIRD-PARTY-NOTICES.md", pkgRoot), "utf8");
    for (const name of bundled) expect(notices).toContain(`## ${name} `);
    const pkg = JSON.parse(readFileSync(new URL("package.json", pkgRoot), "utf8")) as {
      files: string[];
    };
    expect(pkg.files).toContain("THIRD-PARTY-NOTICES.md");
  });
});
