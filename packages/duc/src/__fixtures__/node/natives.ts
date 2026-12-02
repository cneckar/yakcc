// SPDX-License-Identifier: Apache-2.0
// The shaved C and C++ the native boot's bindings are over (#1367, #1361 P2), each a module of
// atoms the bindings require: Node's url binding (node_url.cc's functions over ada, as
// __fixtures__/cxx/node-url.cpp gives them) with the C library it calls, shaved from musl.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { NativeModule } from "../../emit-llvm-boxed.js";
import { atomsModule } from "../../program.js";
import { type ShavedUnit, shaveCUnit } from "../../raise-c.js";
import { shaveCFiles } from "../c-files.js";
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

/** better-sqlite3's own sources (its amalgamation and its build's defines): the registry's SQLite. */
export const BETTER_SQLITE3 = dirname(
  createRequire(here("../../../../registry/package.json")).resolve("better-sqlite3/package.json"),
);
/** deps/defines.gypi's defines, as better-sqlite3 builds SQLite. */
export const SQLITE_DEFINES = [
  "HAVE_INT16_T=1",
  "HAVE_INT32_T=1",
  "HAVE_INT8_T=1",
  "HAVE_STDINT_H=1",
  "HAVE_UINT16_T=1",
  "HAVE_UINT32_T=1",
  "HAVE_UINT8_T=1",
  "HAVE_USLEEP=1",
  "SQLITE_DEFAULT_CACHE_SIZE=-16000",
  "SQLITE_DEFAULT_FOREIGN_KEYS=1",
  "SQLITE_DEFAULT_MEMSTATUS=0",
  "SQLITE_DEFAULT_WAL_SYNCHRONOUS=1",
  "SQLITE_DQS=0",
  "SQLITE_ENABLE_COLUMN_METADATA",
  "SQLITE_ENABLE_DBSTAT_VTAB",
  "SQLITE_ENABLE_DESERIALIZE",
  "SQLITE_ENABLE_FTS3",
  "SQLITE_ENABLE_FTS3_PARENTHESIS",
  "SQLITE_ENABLE_FTS4",
  "SQLITE_ENABLE_FTS5",
  "SQLITE_ENABLE_GEOPOLY",
  "SQLITE_ENABLE_JSON1",
  "SQLITE_ENABLE_MATH_FUNCTIONS",
  "SQLITE_ENABLE_RTREE",
  "SQLITE_ENABLE_STAT4",
  "SQLITE_ENABLE_UPDATE_DELETE_LIMIT",
  "SQLITE_LIKE_DOESNT_MATCH_BLOBS",
  "SQLITE_OMIT_DEPRECATED",
  "SQLITE_OMIT_PROGRESS_CALLBACK",
  "SQLITE_OMIT_SHARED_CACHE",
  "SQLITE_OMIT_TCL_VARIABLE",
  "SQLITE_SOUNDEX",
  "SQLITE_THREADSAFE=2",
  "SQLITE_TRACE_SIZE_LIMIT=32",
  "SQLITE_USE_URI=0",
];
/** The C functions better-sqlite3's addon port calls (__fixtures__/node/better-sqlite3.js). */
export const SQLITE_FUNCTIONS = [
  "sqlite3_bind_blob",
  "sqlite3_bind_double",
  "sqlite3_bind_int64",
  "sqlite3_bind_null",
  "sqlite3_bind_parameter_count",
  "sqlite3_bind_parameter_name",
  "sqlite3_bind_text",
  "sqlite3_busy_timeout",
  "sqlite3_changes",
  "sqlite3_clear_bindings",
  "sqlite3_close",
  "sqlite3_column_blob",
  "sqlite3_column_bytes",
  "sqlite3_column_count",
  "sqlite3_column_database_name",
  "sqlite3_column_decltype",
  "sqlite3_column_double",
  "sqlite3_column_int64",
  "sqlite3_column_name",
  "sqlite3_column_origin_name",
  "sqlite3_column_table_name",
  "sqlite3_column_text",
  "sqlite3_column_type",
  "sqlite3_deserialize",
  "sqlite3_errmsg",
  "sqlite3_errstr",
  "sqlite3_expanded_sql",
  "sqlite3_extended_errcode",
  "sqlite3_extended_result_codes",
  "sqlite3_finalize",
  "sqlite3_free",
  "sqlite3_get_autocommit",
  "sqlite3_last_insert_rowid",
  "sqlite3_limit",
  "sqlite3_load_extension",
  "sqlite3_malloc64",
  "sqlite3_open_v2",
  "sqlite3_prepare_v2",
  "sqlite3_prepare_v3",
  "sqlite3_reset",
  "sqlite3_serialize",
  "sqlite3_sql",
  "sqlite3_step",
  "sqlite3_stmt_readonly",
  "sqlite3_total_changes",
  "sqlite3_vec_init",
  "yk_bsq_db_config",
];

/** SQLite (better-sqlite3's) and the addon's glue, shaved from C over musl. */
export function shaveSqlite(): {
  readonly atoms: ReadonlyMap<string, { readonly source: string }>;
  readonly units: readonly Pick<ShavedUnit, "statics">[];
} {
  const deps = join(BETTER_SQLITE3, "deps/sqlite3");
  const vec = here("../../../vendor/sqlite-vec/");
  // (SQLITE_CORE: sqlite-vec calls SQLite's API directly, one program with it, as a loadable
  // extension would through its routines.)
  const ARGS = [
    "-std=gnu11",
    ...SQLITE_DEFINES.map((d) => `-D${d}`),
    "-DSQLITE_CORE",
    `-I${deps}`,
    `-I${vec}`,
  ];
  const glue = shaveCUnit(
    here("../c/better-sqlite3-glue.c"),
    ["yk_bsq_db_config"],
    ARGS,
    "clang",
    "better-sqlite3-glue.c",
  );
  const roots = [
    ...SQLITE_FUNCTIONS.filter((f) => f.startsWith("sqlite3_")),
    ...[...glue.atoms.values()].flatMap((a) => a.externals),
  ];
  const s = shaveCFiles(
    [join(deps, "sqlite3.c"), join(vec, "sqlite-vec.c")],
    [...new Set(roots)],
    ARGS,
  );
  const libc = [...new Set(s.externals)].filter((x) => !s.atoms.has(x) && !glue.atoms.has(x));
  const musl = withMuslInit(shaveMusl(libc));
  const refused = [...glue.refused, ...s.refused, ...musl.refused, ...musl.missing];
  if (refused.length > 0)
    throw new Error(`SQLite does not shave: ${JSON.stringify(refused).slice(0, 2000)}`);
  return {
    atoms: new Map([...musl.atoms, ...s.atoms, ...glue.atoms]),
    units: [...musl.units, ...s.units, glue],
  };
}

/** better-sqlite3's SQLite, shaved, as the module `yakcc:sqlite` the boot's addon port requires. */
export const NODE_SQLITE = "yakcc:sqlite";
export function sqliteModule(): NativeModule {
  const { atoms, units } = shaveSqlite();
  const statics = new Map(units.flatMap((u) => [...u.statics]));
  return atomsModule(NODE_SQLITE, atoms, [...SQLITE_FUNCTIONS, "yk_musl_init"], statics);
}
