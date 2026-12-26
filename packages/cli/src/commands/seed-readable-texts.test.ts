// SPDX-License-Identifier: Apache-2.0
// The seed's readable texts (#2348, the steward 12-26 01:10): `init` reads them from the seed's
// `seed_readable_texts` table and writes them beside the registry; an older seed has none.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { seedReadableTexts } from "./seed-yakcc.js";

describe("seedReadableTexts (#2348)", () => {
  it("reads each text by its key, and nothing from a seed without the table", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-seed-texts-"));
    try {
      const withTexts = join(dir, "a.sqlite");
      const db = new Database(withTexts);
      db.exec(
        "CREATE TABLE seed_readable_texts (key TEXT PRIMARY KEY, root TEXT NOT NULL, text TEXT NOT NULL, readable_version TEXT NOT NULL, lift_checked INTEGER NOT NULL)",
      );
      db.prepare("INSERT INTO seed_readable_texts VALUES (?, ?, ?, ?, 1)").run(
        "k1",
        "p/i.js#f",
        "function f() {}\n",
        "v",
      );
      db.close();
      expect(seedReadableTexts(withTexts)).toEqual({ k1: "function f() {}\n" });
      const without = join(dir, "b.sqlite");
      new Database(without).close();
      expect(seedReadableTexts(without)).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
