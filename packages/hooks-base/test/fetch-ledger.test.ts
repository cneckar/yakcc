// SPDX-License-Identifier: Apache-2.0
// What became of a fetched module (#2031): each verdict on a fixture project, settled once.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  FETCH_LEDGER,
  FETCH_LEDGER_TTL_MS,
  fetchEntry,
  keptVerdict,
  recordFetch,
  settleFetches,
} from "../src/fetch-ledger.js";

const BUNDLE = [
  "const TABLE = [1, 2, 3];",
  "function compare(a: number, b: number): number {",
  "  return a < b ? -1 : a > b ? 1 : compare(b, a) * 0;",
  "}",
].join("\n");
const ROOT = "semver@7.8.0/functions/compare.js#compare";

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), "fetch-ledger-"));
  mkdirSync(join(dir, "src"), { recursive: true });
  return dir;
}

describe("keptVerdict (#2031)", () => {
  const entry = fetchEntry(BUNDLE, "compare", { file: "src/a.ts", root: ROOT });

  it("unchanged and called: the text as written, and a call outside it", () => {
    const file = `${BUNDLE}\nexport const r = compare(1, 2);\n`;
    expect(keptVerdict(file, entry)).toEqual({ verdict: "unchanged", called: true });
  });

  it("unchanged and not called: a call inside what was written does not count", () => {
    expect(keptVerdict(`${BUNDLE}\n`, entry)).toEqual({ verdict: "unchanged", called: false });
  });

  it("changed: the name is still declared, and its uses are calls", () => {
    const edited = BUNDLE.replace("return a < b", "return a <= b");
    expect(keptVerdict(`${edited}\nconsole.log(compare(2, 1));\n`, entry)).toEqual({
      verdict: "changed",
      called: true,
    });
    const renamedCall = `${edited.replace("compare(b, a)", "0")}\n`;
    expect(keptVerdict(renamedCall, entry)).toEqual({ verdict: "changed", called: false });
  });

  it("gone: no such file, or the file no longer declares the name", () => {
    expect(keptVerdict(null, entry)).toEqual({ verdict: "gone", called: false });
    expect(keptVerdict("export const x = obj.compare(1, 2);\n", entry)).toEqual({
      verdict: "gone",
      called: false,
    });
  });

  it("a method or property of the same name is not a call", () => {
    const file = `${BUNDLE}\nexport const r = other.compare(1, 2);\n`;
    expect(keptVerdict(file, entry)).toEqual({ verdict: "unchanged", called: false });
  });
});

describe("the fetch ledger (#2031)", () => {
  it("records once per text and file, settles each entry once, and keeps no source", () => {
    const dir = project();
    writeFileSync(join(dir, "src", "a.ts"), `${BUNDLE}\ncompare(1, 2);\n`);
    const entry = fetchEntry(BUNDLE, "compare", { file: "src/a.ts", root: ROOT });
    recordFetch(dir, entry);
    recordFetch(dir, entry);
    const ledger = readFileSync(join(dir, FETCH_LEDGER), "utf8");
    expect(ledger.trim().split("\n")).toHaveLength(1);
    expect(ledger).not.toContain("return a < b");
    expect(settleFetches(dir)).toEqual([{ root: ROOT, verdict: "unchanged", called: true }]);
    expect(settleFetches(dir)).toEqual([]);
    rmSync(dir, { recursive: true, force: true });
  });

  it("a module the model wrote itself is looked for in the files the session wrote", () => {
    const dir = project();
    writeFileSync(join(dir, "src", "b.ts"), "export const unrelated = 1;\n");
    writeFileSync(join(dir, "src", "c.ts"), `${BUNDLE.replace("-1", "-2")}\n`);
    recordFetch(dir, fetchEntry(BUNDLE, "compare", { own: true }));
    // Without the session's writes it waits for a settler that has them.
    expect(settleFetches(dir)).toEqual([]);
    // Changed, so its own recursive call can no longer be told apart from a caller's.
    expect(settleFetches(dir, { written: [join(dir, "src", "b.ts"), "src/c.ts"] })).toEqual([
      { own: true, verdict: "changed", called: true },
    ]);
    rmSync(dir, { recursive: true, force: true });
  });

  it("a module never written is gone; an entry left too long is dropped", () => {
    const dir = project();
    recordFetch(dir, fetchEntry(BUNDLE, "compare", { root: ROOT }));
    expect(settleFetches(dir, { written: [] })).toEqual([
      { root: ROOT, verdict: "gone", called: false },
    ]);
    recordFetch(dir, fetchEntry(BUNDLE, "compare", { root: ROOT, t: 0 }));
    expect(settleFetches(dir, { now: FETCH_LEDGER_TTL_MS + 1 })).toEqual([]);
    expect(readFileSync(join(dir, FETCH_LEDGER), "utf8")).toBe("");
    rmSync(dir, { recursive: true, force: true });
  });

  it("a file outside the project is never read", () => {
    const dir = project();
    const outside = mkdtempSync(join(tmpdir(), "fetch-outside-"));
    writeFileSync(join(outside, "x.ts"), BUNDLE);
    recordFetch(dir, fetchEntry(BUNDLE, "compare", { file: "../x.ts" }));
    expect(settleFetches(dir, { written: [join(outside, "x.ts")] })).toEqual([
      { verdict: "gone", called: false },
    ]);
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });
});

describe("settling claims the ledger (#2763's kept: none, 12-28)", () => {
  const ledger = (dir: string) => join(dir, FETCH_LEDGER);

  it("a second settler while the first holds the claim settles nothing, and nothing is lost", () => {
    const dir = project();
    writeFileSync(join(dir, "src", "a.ts"), `${BUNDLE}\nexport const r = compare(1, 2);\n`);
    recordFetch(dir, fetchEntry(BUNDLE, "compare", { file: "src/a.ts", root: ROOT }));
    let inner: unknown[] | undefined;
    const outer = settleFetches(dir, {
      emit: () => {
        inner = settleFetches(dir); // the other settler, at the same moment
      },
    });
    expect(outer).toEqual([{ root: ROOT, verdict: "unchanged", called: true }]);
    expect(inner).toEqual([]);
    expect(settleFetches(dir)).toEqual([]);
    rmSync(dir, { recursive: true, force: true });
  });

  it("emit sees what was settled before the ledger loses it", () => {
    const dir = project();
    writeFileSync(join(dir, "src", "a.ts"), `${BUNDLE}\n`);
    recordFetch(dir, fetchEntry(BUNDLE, "compare", { file: "src/a.ts", root: ROOT }));
    let atEmit = "";
    settleFetches(dir, {
      emit: (kept) => {
        expect(kept).toHaveLength(1);
        // The entry is held in the claim, not dropped: no settler finds it, none has lost it.
        atEmit = String(readFileSync(ledger(dir), { flag: "a+" }));
      },
    });
    expect(atEmit).toBe("");
    rmSync(dir, { recursive: true, force: true });
  });

  it("a fetch noted while a settle holds the claim is kept for the next settler", () => {
    const dir = project();
    writeFileSync(join(dir, "src", "a.ts"), `${BUNDLE}\n`);
    recordFetch(dir, fetchEntry(BUNDLE, "compare", { file: "src/a.ts", root: ROOT }));
    settleFetches(dir, {
      emit: () => recordFetch(dir, fetchEntry(BUNDLE, "compare", { file: "src/b.ts", root: ROOT })),
    });
    const next = settleFetches(dir);
    expect(next).toEqual([{ root: ROOT, verdict: "gone", called: false }]);
    rmSync(dir, { recursive: true, force: true });
  });

  it("a claim left by a settler that was killed is settled by the next one (lane:c, 12-28)", () => {
    const dir = project();
    writeFileSync(join(dir, "src", "a.ts"), `${BUNDLE}\nexport const r = compare(1, 2);\n`);
    recordFetch(dir, fetchEntry(BUNDLE, "compare", { file: "src/a.ts", root: ROOT }));
    // As a server ended by SIGKILL while it held the claim leaves it: its process is gone.
    const dead = 2 ** 22 + 12345;
    renameSync(ledger(dir), `${ledger(dir)}.settling.${dead}.1`);
    expect(settleFetches(dir)).toEqual([{ root: ROOT, verdict: "unchanged", called: true }]);
    expect(readdirSync(join(dir, ".yakcc")).filter((f) => f.includes(".settling."))).toEqual([]);
    rmSync(dir, { recursive: true, force: true });
  });

  it("a claim held by a running settler is left to it", () => {
    const dir = project();
    writeFileSync(join(dir, "src", "a.ts"), `${BUNDLE}\n`);
    recordFetch(dir, fetchEntry(BUNDLE, "compare", { file: "src/a.ts", root: ROOT }));
    // This test's parent process stands for another settler that is still running.
    const held = `${ledger(dir)}.settling.${process.ppid}.1`;
    renameSync(ledger(dir), held);
    expect(settleFetches(dir)).toEqual([]);
    expect(readFileSync(held, "utf8")).toContain('"compare"');
    rmSync(dir, { recursive: true, force: true });
  });
});
