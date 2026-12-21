// SPDX-License-Identifier: Apache-2.0
/**
 * `yakcc build --native <entry> [--target <t>] [-o <out>] [--libc | --no-libc]` (#1333): an ECMAScript or
 * TypeScript program built into an executable. The entry module and every module it imports are
 * lifted, linked and lowered to native code with the yakcc runtime, and a generated main: the
 * arguments are `process.argv`, the exit code `process.exitCode` (1 for an exception nothing
 * catches). On a Linux target no C library is linked by default (#2153): the runtime is its stored
 * atoms on Linux's system calls alone. `--libc` links the C library and clang's compile of the
 * runtime instead; `--no-libc` asks for the default explicitly.
 */
import { basename, extname } from "node:path";
import { parseArgs } from "node:util";
import { buildProgram } from "@yakcc/duc";
import type { Logger } from "../index.js";

export async function buildNative(argv: readonly string[], logger: Logger): Promise<number> {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...argv],
      options: {
        native: { type: "boolean" },
        target: { type: "string", default: "x86_64-linux" },
        out: { type: "string", short: "o" },
        root: { type: "string" },
        libc: { type: "boolean" },
        "no-libc": { type: "boolean" },
      },
      allowPositionals: true,
    });
  } catch (e) {
    logger.error(`error: ${(e as Error).message}`);
    return 1;
  }
  const entry = parsed.positionals[0];
  if (entry === undefined) {
    logger.error(
      "error: yakcc build --native needs an entry module: yakcc build --native <entry> [-o <out>]",
    );
    return 1;
  }
  if (parsed.values.libc === true && parsed.values["no-libc"] === true) {
    logger.error("error: --libc and --no-libc ask for opposite builds; give one");
    return 1;
  }
  const out = (parsed.values.out as string | undefined) ?? basename(entry, extname(entry));
  try {
    const built = buildProgram(entry, out, {
      target: parsed.values.target as string,
      ...(parsed.values.root !== undefined ? { root: parsed.values.root as string } : {}),
      ...(parsed.values.libc === true ? { noLibc: false } : {}),
      ...(parsed.values["no-libc"] === true ? { noLibc: true } : {}),
    });
    const t = built.timings;
    const total = t.lift + t.lower + t.compile + t.runtime + t.link;
    const s = (x: number): string => `${x.toFixed(1)} s`;
    logger.log(
      `built ${built.executable} from ${built.modules.length} modules (${parsed.values.target}) in ${s(total)}: lift ${s(t.lift)}, lower ${s(t.lower)}, compile ${s(t.compile)}, runtime ${s(t.runtime)}, link ${s(t.link)}`,
    );
    return 0;
  } catch (e) {
    logger.error(`error: ${(e as Error).message}`);
    return 1;
  }
}
