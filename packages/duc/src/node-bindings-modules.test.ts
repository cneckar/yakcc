// SPDX-License-Identifier: Apache-2.0
// Node's modules binding (vendor/node/src/node_modules.cc) as the native boot's bindings give it
// (__fixtures__/node/bindings.js), over the system-call leaf: what Node's own gives for the same
// package.json files: readPackageJSON's serialized configs, the nearest parent's type, a file URL's
// package scope, and the errors of an invalid config (#1361 P2: require.resolve natively).
import { execFileSync } from "node:child_process";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { createCMemory } from "./raise-c.js";

const work = mkdtempSync(join(tmpdir(), "yakcc-modules-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

type Fn = (...args: unknown[]) => unknown;

/** The bindings, their system calls (openat, read, close) the host's over a C memory. */
function nativeModulesBinding(): Record<string, Fn> {
  const memory = createCMemory();
  const L = memory.leaves as unknown as Record<string, Fn>;
  const fds = new Map<number, number>();
  let next = 3;
  const n = (x: bigint): number => Number(BigInt.asIntN(64, x));
  const syscall = (nr: bigint, a: bigint, b: bigint, c: bigint): bigint => {
    switch (n(nr)) {
      case 257: {
        // openat(dirfd, path, flags)
        let path = "";
        for (let p = n(b); ; p++) {
          const ch = L.__ykLoad8?.(p) as number;
          if (ch === 0) break;
          path += String.fromCharCode(ch);
        }
        try {
          const fd = next++;
          fds.set(fd, openSync(Buffer.from(path, "latin1").toString("utf8"), "r"));
          return BigInt(fd);
        } catch (e) {
          return (e as { code?: string }).code === "ENOENT" ? -2n : -13n;
        }
      }
      case 0: {
        // read(fd, buf, count)
        const host = fds.get(n(a));
        if (host === undefined) return -9n;
        const buf = Buffer.alloc(n(c));
        const got = readSync(host, buf, 0, buf.length, null);
        for (let i = 0; i < got; i++) L.__ykStore8?.(n(b) + i, buf[i]);
        return BigInt(got);
      }
      case 3: {
        const host = fds.get(n(a));
        if (host !== undefined) closeSync(host);
        fds.delete(n(a));
        return 0n;
      }
      default:
        return -38n;
    }
  };
  const module = { exports: {} as Record<string, Record<string, Fn>> };
  const leaves = { ...L, __yk_syscall: syscall };
  new Function(
    "module",
    "exports",
    ...Object.keys(leaves),
    readFileSync(new URL("./__fixtures__/node/bindings.js", import.meta.url), "utf8"),
  )(module, module.exports, ...Object.values(leaves));
  return module.exports.modules as Record<string, Fn>;
}

/** Each call's result (or its error's name, code and message), from a binding. */
const outcomes = (binding: Record<string, Fn>, calls: [string, unknown[]][]): unknown[] =>
  calls.map(([name, args]) => {
    try {
      return binding[name]?.(...args) ?? null;
    } catch (e) {
      const err = e as { name: string; code?: string; message: string };
      return ["error", err.name, err.code, err.message];
    }
  });

describe("Node's modules binding over the system-call leaf (#1361 P2)", () => {
  it("gives what Node's gives for the same package.json files", () => {
    const pkg = join(work, "pkg");
    mkdirSync(join(pkg, "lib", "deep"), { recursive: true });
    mkdirSync(join(pkg, "node_modules", "dep", "src"), { recursive: true });
    mkdirSync(join(work, "bad"), { recursive: true });
    mkdirSync(join(work, "worse"), { recursive: true });
    writeFileSync(
      join(pkg, "package.json"),
      `﻿{"name":"pkg","main":"./lib/index.js","type":"module","exports":{".":{"import":"./a.mjs","require":"./a.cjs"}},"imports":{"#x":"./x.js"},"scripts":{"t":"x"},"main":"./lib/again.js"}`,
    );
    writeFileSync(
      join(pkg, "node_modules", "dep", "package.json"),
      `{"name":"dep","main":5,"type":"wasm","exports":"./src/i.js","imports":7}`,
    );
    writeFileSync(join(work, "bad", "package.json"), `{"name": 3}`);
    writeFileSync(join(work, "worse", "package.json"), "[1, 2");
    const url = (p: string): string => pathToFileURL(p).href;
    const calls: [string, unknown[]][] = [
      ["readPackageJSON", [join(pkg, "package.json")]],
      ["readPackageJSON", [join(pkg, "node_modules", "dep", "package.json")]],
      ["readPackageJSON", [join(pkg, "missing", "package.json")]],
      ["readPackageJSON", [join(work, "bad", "package.json")]],
      ["readPackageJSON", [join(work, "worse", "package.json"), true, url(join(pkg, "a.js")), "x"]],
      ["getNearestParentPackageJSONType", [join(pkg, "lib", "deep", "f.js")]],
      ["getNearestParentPackageJSONType", [join(pkg, "node_modules", "dep", "src", "i.js")]],
      ["getNearestParentPackageJSONType", [join(pkg, "node_modules", "f.js")]],
      ["getPackageScopeConfig", [url(join(pkg, "lib", "deep", "f.js"))]],
      ["getPackageScopeConfig", [url(join(pkg, "node_modules", "dep", "src", "i.js"))]],
      ["getPackageScopeConfig", [url(join(pkg, "node_modules", "f.js"))]],
      ["getPackageScopeConfig", [url("/nowhere/at/all.js")]],
      ["getPackageType", [url(join(pkg, "lib", "f.js"))]],
      ["getPackageType", [url("/nowhere/at/all.js")]],
    ];
    const want = JSON.parse(
      execFileSync(
        process.execPath,
        [
          "--expose-internals",
          "-e",
          `const b = require("internal/test/binding").internalBinding("modules");
const calls = ${JSON.stringify(calls)};
process.stdout.write(JSON.stringify(calls.map(([name, args]) => {
  try { return b[name](...args) ?? null; }
  catch (e) { return ["error", e.name, e.code, e.message]; }
})));`,
        ],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      ),
    );
    expect(JSON.parse(JSON.stringify(outcomes(nativeModulesBinding(), calls)))).toEqual(want);
  });
});
