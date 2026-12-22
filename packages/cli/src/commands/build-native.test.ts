// SPDX-License-Identifier: Apache-2.0
// `yakcc build --native` (#1333): a two-module program built into an executable and run.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runCli } from "../index.js";

const work = mkdtempSync(join(tmpdir(), "yakcc-build-native-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));
const has = (tool: string): boolean => spawnSync(tool, ["--version"]).status === 0;
const tools =
  has("llc") && has("clang") && has("cc") && process.platform === "linux" && process.arch === "x64";

describe.skipIf(!tools)("yakcc build --native", () => {
  it("builds a program and its imports into an executable: argv in, stdout and the exit code out", async () => {
    writeFileSync(
      join(work, "greet.ts"),
      "export function greet(name: string): string { return `hello, ${name}`; }\n",
    );
    writeFileSync(
      join(work, "main.ts"),
      'import { greet } from "./greet.js";\nconst args = process.argv.slice(2);\nfor (const a of args) console.log(greet(a));\nprocess.exitCode = args.length;\n',
    );
    const out: string[] = [];
    const logger = { log: (m: string) => out.push(m), error: (m: string) => out.push(`E ${m}`) };
    const code = await runCli(
      ["build", "--native", join(work, "main.ts"), "-o", join(work, "main"), "--root", work],
      logger,
    );
    expect([code, out[0]]).toEqual([
      0,
      expect.stringMatching(
        /^built .*main from 2 modules \(x86_64-linux\) in [\d.]+ s: lift [\d.]+ s, lower [\d.]+ s, compile [\d.]+ s, runtime [\d.]+ s, link [\d.]+ s$/,
      ),
    ]);
    const run = spawnSync(join(work, "main"), ["ada", "lovelace"]);
    expect([run.status, run.stdout.toString()]).toEqual([2, "hello, ada\nhello, lovelace\n"]);
  }, 300_000);

  it("declares every name of a declaration list with a function in it, and keeps the function's own name (#2351)", async () => {
    writeFileSync(
      join(work, "decl.js"),
      [
        "const o = { a: 1 }, f = function g(x) { return x + o.a; };",
        "const h = function k() {};",
        "console.log(typeof o, typeof f, f.name, f(2), h.name);",
        "",
      ].join("\n"),
    );
    const out: string[] = [];
    const logger = { log: (m: string) => out.push(m), error: (m: string) => out.push(`E ${m}`) };
    const code = await runCli(
      ["build", "--native", join(work, "decl.js"), "-o", join(work, "decl"), "--root", work],
      logger,
    );
    expect(code, out.join("\n")).toBe(0);
    const run = spawnSync(join(work, "decl"), []);
    // As Node prints it: `o` is declared, and each function keeps its own name.
    expect([run.status, run.stdout.toString()]).toEqual([0, "object function g 3 k\n"]);
  }, 300_000);

  it("refuses without an entry, with the reason", async () => {
    const out: string[] = [];
    const code = await runCli(["build", "--native"], {
      log: (m) => out.push(m),
      error: (m) => out.push(m),
    });
    expect([code, out[0]]).toEqual([1, expect.stringMatching(/needs an entry module/)]);
  });
});
