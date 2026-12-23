// SPDX-License-Identifier: Apache-2.0
/**
 * How the user can run this CLI again, for the commands it prints (#2432's walk, 12-23).
 *
 * After the README's `npx @yakcc/cli init` there is no `yakcc` on the PATH: a printed
 * `yakcc query …` fails, and `npx yakcc …` would fetch a different package. So a run from npx's
 * cache names itself `npx @yakcc/cli@<version>` (the pinned form, which npx answers from that
 * cache), a run from the project's own install `npx yakcc`, and any other (a global install, a
 * clone) `yakcc`.
 */
import { resolve, sep } from "node:path";
import pkg from "../../package.json" with { type: "json" };

export function selfCommand(
  argv1: string = process.argv[1] ?? "",
  projectDir: string = process.cwd(),
  version: string = pkg.version,
): string {
  const script = argv1.replaceAll("\\", "/");
  if (script.includes("/_npx/")) return `npx @yakcc/cli@${version}`;
  if (argv1 !== "" && resolve(argv1).startsWith(resolve(projectDir, "node_modules") + sep))
    return "npx yakcc";
  return "yakcc";
}
