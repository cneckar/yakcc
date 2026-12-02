// SPDX-License-Identifier: Apache-2.0
// The shaved C and C++ the native boot's bindings are over (#1367, #1361 P2), each a module of
// atoms the bindings require: Node's url binding (node_url.cc's functions over ada, as
// __fixtures__/cxx/node-url.cpp gives them) with the C library it calls, shaved from musl.
import { fileURLToPath } from "node:url";
import type { NativeModule } from "../../emit-llvm-boxed.js";
import { atomsModule } from "../../program.js";
import { shaveCUnit } from "../../raise-c.js";
import { shaveMusl, withMuslInit } from "../c-musl.js";

const here = (p: string): string => fileURLToPath(new URL(p, import.meta.url));

/** The url binding's functions (node-url.cpp's), the module `yakcc:node-url` the bindings require. */
export const NODE_URL = "yakcc:node-url";
const URL_FUNCTIONS = [
  "yk_url_parse",
  "yk_url_update",
  "yk_url_can_parse",
  "yk_url_path_to_file",
  "yk_url_domain",
  "yk_url_origin",
  "yk_url_format",
];

/** node-url.cpp over ada and musl, shaved, as the module `yakcc:node-url`. */
export function nodeUrlModule(): NativeModule {
  const ARGS = [
    "-std=c++17",
    "-DNDEBUG",
    "-D_GLIBCXX_ASSERTIONS",
    `-I${here("../../../vendor/ada/")}`,
  ];
  const unit = shaveCUnit(
    here("../cxx/node-url.cpp"),
    URL_FUNCTIONS,
    ARGS,
    "clang++",
    "node-url.cpp",
  );
  const externals = [...new Set([...unit.atoms.values()].flatMap((a) => a.externals))].filter(
    (x) => !unit.atoms.has(x),
  );
  const musl = withMuslInit(shaveMusl(externals));
  const refused = [...unit.refused, ...musl.refused, ...musl.missing];
  if (refused.length > 0)
    throw new Error(`node-url.cpp does not shave: ${JSON.stringify(refused).slice(0, 2000)}`);
  const statics = new Map([...musl.units, unit].flatMap((u) => [...u.statics]));
  return atomsModule(
    NODE_URL,
    new Map([...musl.atoms, ...unit.atoms]),
    [...URL_FUNCTIONS, "yk_musl_init"],
    statics,
  );
}
