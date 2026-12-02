/* SPDX-License-Identifier: Apache-2.0
 * The C better-sqlite3's addon calls that are variadic in SQLite's API, as fixed-argument functions
 * the addon's JavaScript port calls (__fixtures__/node/better-sqlite3.js; #1361 P2). */
#include "sqlite3.h"

/* sqlite3_db_config(db, op, int, int *): an on/off option, as Database's constructor and
   unsafeMode set them. */
int yk_bsq_db_config(sqlite3 *db, int op, int value) { return sqlite3_db_config(db, op, value, (int *)0); }
