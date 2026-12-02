// SPDX-License-Identifier: Apache-2.0
// better-sqlite3 over its addon's port (__fixtures__/node/better-sqlite3.js) and SQLite shaved from
// its amalgamation, run as raised C (#1361 P2: yakcc's registry natively). better-sqlite3's own
// JavaScript (lib/) over the port gives what it gives over its compiled addon: rows in each mode,
// run()'s changes and rowids, named and anonymous parameters, BigInts, blobs, transactions,
// pragmas, iterators, columns, serialize, and the errors (SqliteError's codes, the TypeErrors and
// RangeErrors) for the same SQL.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { type Fn, link } from "./__fixtures__/c-link.js";
import { BETTER_SQLITE3, shaveSqlite } from "./__fixtures__/node/natives.js";
import { createCMemory, createCSystem } from "./raise-c.js";

const hasClang = (() => {
  try {
    execFileSync("clang", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

/** sqlite-vec's loadable extension, as its npm package finds it (the registry's dependency). */
const VEC = (
  createRequire(new URL("../../registry/package.json", import.meta.url))("sqlite-vec") as {
    getLoadablePath(): string;
  }
).getLoadablePath();

type Db = {
  prepare(sql: string): {
    run(...a: unknown[]): unknown;
    get(...a: unknown[]): unknown;
    all(...a: unknown[]): unknown;
    iterate(...a: unknown[]): Iterable<unknown>;
    pluck(b?: boolean): unknown;
    raw(b?: boolean): unknown;
    expand(b?: boolean): unknown;
    safeIntegers(b?: boolean): unknown;
    columns(): unknown;
    bind(...a: unknown[]): unknown;
    reader: boolean;
    readonly: boolean;
  };
  exec(sql: string): unknown;
  pragma(sql: string, o?: unknown): unknown;
  transaction(f: (...a: unknown[]) => unknown): (...a: unknown[]) => unknown;
  serialize(): Uint8Array;
  loadExtension(path: string): void;
  close(): void;
  inTransaction: boolean;
  open: boolean;
};

/** A script over a database: each step's result (or its error's name, code and message). */
function script(db: Db): unknown[] {
  const out: unknown[] = [];
  const step = (f: () => unknown): void => {
    try {
      const r = f();
      out.push(
        r instanceof Uint8Array
          ? `bytes:${Buffer.from(r).toString("hex").slice(0, 64)}:${r.length}`
          : r,
      );
    } catch (e) {
      const err = e as { name: string; code?: string; message: string };
      out.push(["error", err.name, err.code, err.message]);
    }
  };
  step(() =>
    db.exec(
      "CREATE TABLE blocks(id INTEGER PRIMARY KEY, hash TEXT UNIQUE NOT NULL, size REAL, body BLOB, n INTEGER)",
    ),
  );
  const insert = db.prepare(
    "INSERT INTO blocks(hash, size, body, n) VALUES (@hash, @size, @body, @n)",
  );
  step(() => [insert.reader, insert.readonly]);
  step(() => insert.run({ hash: "a1", size: 1.5, body: Buffer.from([0, 255, 7]), n: 42 }));
  step(() => insert.run({ hash: "b2", size: 2.25, body: null, n: 2n ** 62n }));
  step(() => insert.run({ hash: "a1", size: 0, body: null, n: 0 }));
  step(() => insert.run({ hash: "c3" }));
  step(() => insert.run({ hash: "c3", size: 1, body: null, n: true }));
  step(() => insert.run({ hash: "d4", size: 1, body: null, n: 2n ** 70n }));
  const many = db.transaction((rows: unknown) => {
    for (const r of rows as [string, number][])
      db.prepare("INSERT INTO blocks(hash, size) VALUES (?, ?)").run(r);
    return db.inTransaction;
  });
  step(() =>
    many([
      ["e5", 5],
      ["f6", 6],
      ["g7", -7],
    ]),
  );
  step(() => db.inTransaction);
  step(() =>
    many([
      ["h8", 8],
      ["e5", 9],
    ]),
  );
  step(() => db.prepare("SELECT count(*) AS c FROM blocks").get());
  step(() => db.prepare("SELECT * FROM blocks ORDER BY id").all());
  step(() => db.prepare("SELECT hash FROM blocks WHERE size > ? ORDER BY size").pluck().all(1));
  step(() => db.prepare("SELECT id, hash, n FROM blocks WHERE id <= 2").raw().all());
  step(() => db.prepare("SELECT n FROM blocks WHERE hash = ?").safeIntegers().get("b2"));
  step(() =>
    db.prepare("SELECT b.hash, x.v FROM blocks b, (SELECT 1 AS v) x WHERE b.id = 1").expand().get(),
  );
  step(() => [
    ...db.prepare("SELECT hash FROM blocks WHERE id > ? ORDER BY id").pluck().iterate(3),
  ]);
  step(() => db.prepare("SELECT id, hash AS h, size + 1 FROM blocks").columns());
  step(() => db.prepare("SELECT ?1, ?2, :x").bind(1, "two", { x: 3 }));
  step(() => db.prepare("SELECT ? AS a").get());
  step(() => db.prepare("SELECT ? AS a").get(1, 2));
  step(() => db.prepare("SELECT 1; SELECT 2"));
  step(() => db.prepare("  -- nothing\n "));
  step(() => db.prepare("SELEKT 1"));
  step(() => db.prepare("UPDATE blocks SET size = size * 2 WHERE hash LIKE ?").run("%5"));
  step(() => db.prepare("DELETE FROM blocks WHERE id = 1").get());
  step(() => db.pragma("user_version = 7"));
  step(() => db.pragma("user_version", { simple: true }));
  step(() => db.pragma("table_info(blocks)"));
  step(() =>
    db
      .prepare(
        "SELECT json_object('k', 1.5, 'b', x'00') AS j, typeof(1.0) AS t, 9007199254740993 AS big",
      )
      .get(),
  );
  // sqlite-vec (the registry's vector search), loaded as the npm package gives it.
  step(() => {
    db.loadExtension(VEC);
    return db.prepare("SELECT vec_version() AS v").get();
  });
  step(() => db.exec("CREATE VIRTUAL TABLE embeddings USING vec0(e float[4])"));
  step(() => {
    const ins = db.prepare("INSERT INTO embeddings(rowid, e) VALUES (?, ?)");
    const rows: [number, number[]][] = [
      [1, [1, 0, 0, 0]],
      [2, [0, 1, 0, 0]],
      [3, [0.9, 0.1, 0, 0]],
      [4, [0, 0, 1, 1]],
    ];
    for (const [id, v] of rows) ins.run(BigInt(id), Buffer.from(new Float32Array(v).buffer));
    return db
      .prepare(
        "SELECT rowid, round(distance, 4) AS d FROM embeddings WHERE e MATCH ? ORDER BY distance LIMIT 3",
      )
      .all(Buffer.from(new Float32Array([1, 0, 0, 0]).buffer));
  });
  step(() =>
    db.prepare("SELECT vec_length(?) AS n, vec_to_json(vec_f32('[1, 2.5]')) AS j").get("[1,2,3]"),
  );
  step(() => db.serialize());
  step(() => {
    db.close();
    return db.open;
  });
  step(() => db.prepare("SELECT 1"));
  return out;
}

describe.skipIf(!hasClang)(
  "better-sqlite3 over its addon's port and shaved SQLite (#1361 P2)",
  () => {
    it("its lib/ gives over the port what it gives over its compiled addon", () => {
      const require = createRequire(import.meta.url);
      const Database = require(BETTER_SQLITE3) as new (p: string, o?: unknown) => Db;
      const want = script(new Database(":memory:"));

      // SQLite, raised, its C library's system calls in JavaScript; the port over it.
      const { atoms, units } = shaveSqlite();
      const memory = createCMemory();
      const system = createCSystem(memory);
      const env = link(atoms, false, memory, units, system.leaves as unknown as Record<string, Fn>);
      env.yk_musl_init?.();
      const L = memory.leaves as unknown as Record<string, Fn>;
      const C = {
        ...env,
        alloc: (n: number, a: number) => L.__ykAlloc?.(n, a),
        free: (p: number) => L.__ykFree?.(p),
        load8: (p: number) => L.__ykLoad8?.(p),
        load32: (p: number) => L.__ykLoad32?.(p),
        load64: (p: number) => L.__ykLoad64?.(p),
        store8: (p: number, v: number) => L.__ykStore8?.(p, v),
        // sqlite-vec, linked: its entry for its loadable extension's path.
        extensions: (file: string) =>
          /vec0\.(so|dylib|dll)$/.test(file)
            ? (db: number, errp: number) => env.sqlite3_vec_init?.(db, errp, 0)
            : undefined,
      };
      const module = { exports: {} as unknown };
      new Function(
        "module",
        "exports",
        "require",
        readFileSync(new URL("./__fixtures__/node/better-sqlite3.js", import.meta.url), "utf8"),
      )(module, module.exports, require);
      const addon = (module.exports as (c: unknown) => unknown)(C);
      const got = script(new Database(":memory:", { nativeBinding: addon }));
      expect(got).toEqual(want);
    }, 1_800_000);
  },
);
