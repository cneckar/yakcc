import { test } from "node:test";
import assert from "node:assert/strict";
import {
  sanitizeFilename as s, dedupeFilename as d, detectType,
  parseRange as r, contentDisposition as cd, planThumbnail as p,
} from "../src/index.ts";

const b = (x: string) => Uint8Array.from(x, (c) => c.charCodeAt(0));

test("sanitize: paths and characters", () => {
  assert.equal(s("..\\a/b\\pa\tss?<w>d"), "pass__w_d");
  assert.equal(s("  ..my   photo.jpg. "), "my photo.jpg");
  assert.equal(s("docs/"), "file");
  assert.equal(s(' . :"|* . '), "____");
});

test("sanitize: length", () => {
  assert.equal(s("a".repeat(120) + ".jpeg"), "a".repeat(95) + ".jpeg");
  assert.equal(s("a".repeat(99) + ".abcdefghij"), "a".repeat(99));
  assert.equal(s("a".repeat(94) + " " + "b".repeat(20) + ".jpeg"), "a".repeat(94) + ".jpeg");
  assert.equal(s("😀".repeat(101)), "😀".repeat(100));
});

test("dedupe", () => {
  assert.equal(d("new.txt", ["old.txt"]), "new.txt");
  assert.equal(d("Report.PDF", ["report.pdf", "report (1).pdf"]), "Report (2).PDF");
  assert.equal(d("a (3).txt", ["a (3).txt"]), "a (4).txt");
  assert.equal(d("a (03).txt", ["a (03).txt"]), "a (03) (1).txt");
  assert.equal(d(".env", [".env"]), ".env (1)");
  assert.equal(d("x.verylongextension", ["x.verylongextension"]), "x (1).verylongextension");
});

test("detectType", () => {
  assert.deepEqual(
    ["\x89PNG\r\n\x1a\n", "\xff\xd8\xff\xe0", "GIF87a", "GIF89a", "RIFF\0\0\0\0WEBP", "%PDF-1.7", "PK\x03\x04"]
      .map((x) => detectType(b(x))),
    ["image/png", "image/jpeg", "image/gif", "image/gif", "image/webp", "application/pdf", "application/zip"]);
  assert.deepEqual(["avif", "qt  ", "isom"].map((x) => detectType(b("\0\0\0\x18ftyp" + x))),
    ["image/avif", "video/quicktime", "video/mp4"]);
  assert.deepEqual(["", "hello", "\x89PNG", "RIFF\0\0\0\0WAVE", "\0\0\0\x18ftypav"].map((x) => detectType(b(x))),
    [null, null, null, null, null]);
});

test("parseRange", () => {
  assert.deepEqual(r("bytes=0-499", 1000), { status: 206, start: 0, end: 499 });
  assert.deepEqual(r("bytes=900-5000", 1000), { status: 206, start: 900, end: 999 });
  assert.deepEqual(r("bytes=999-", 1000), { status: 206, start: 999, end: 999 });
  assert.deepEqual(r("bytes=1000-", 1000), { status: 416 });
  assert.deepEqual(r("bytes=1000-1001", 1000), { status: 416 });
  assert.deepEqual(r("bytes=-100", 1000), { status: 206, start: 900, end: 999 });
  assert.deepEqual(r("bytes=-5000", 1000), { status: 206, start: 0, end: 999 });
  assert.deepEqual(r("bytes=-0", 1000), { status: 416 });
  assert.deepEqual(r("bytes=-5", 0), { status: 416 });
  assert.deepEqual(r("bytes=2000-1500", 1000), { status: 200 });
  for (const h of [null, "bytes=-", "bytes=0-1,4-5", "bytes= 0-1", "Bytes=0-1", "items=0-1"]) {
    assert.deepEqual(r(h, 1000), { status: 200 });
  }
});

test("contentDisposition", () => {
  assert.equal(cd("my file.txt", "attachment"), 'attachment; filename="my file.txt"');
  assert.equal(cd("résumé (1).pdf", "inline"),
    "inline; filename=\"r_sum_ (1).pdf\"; filename*=UTF-8''r%C3%A9sum%C3%A9%20%281%29.pdf");
  assert.equal(cd('a"\\😀', "attachment"), "attachment; filename=\"a___\"; filename*=UTF-8''a%22%5C%F0%9F%98%80");
  assert.equal(cd("!#$&+-.^_`|~'*%\n", "inline"),
    "inline; filename=\"!#$&+-.^_`|~'*%_\"; filename*=UTF-8''!#$&+-.^_`|~%27%2A%25%0A");
});

test("planThumbnail", () => {
  const box = { width: 200, height: 200 };
  assert.deepEqual(p({ width: 4000, height: 3000, orientation: 1 }, box),
    { rotate: 0, flip: false, crop: { x: 500, y: 0, width: 3000, height: 3000 }, output: box });
  assert.deepEqual(p({ width: 100, height: 60, orientation: 6 }, { width: 200, height: 100 }),
    { rotate: 90, flip: false, crop: { x: 0, y: 35, width: 60, height: 30 }, output: { width: 60, height: 30 } });
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map((orientation) => {
    const { rotate, flip } = p({ width: 10, height: 10, orientation }, box);
    return `${rotate}${flip ? "f" : ""}`;
  }), ["0", "0f", "180", "180f", "270f", "90", "90f", "270"]);
  assert.deepEqual(p({ width: 10, height: 5, orientation: 1 }, { width: 1, height: 2 }).crop,
    { x: 3, y: 0, width: 3, height: 5 });
  assert.deepEqual(p({ width: 1000, height: 1, orientation: 1 }, { width: 1, height: 10 }).crop,
    { x: 499, y: 0, width: 1, height: 1 });
  assert.throws(() => p({ width: 0, height: 5, orientation: 1 }, box), RangeError);
  assert.throws(() => p({ width: 5, height: 5, orientation: 9 }, box), RangeError);
  assert.throws(() => p({ width: 5, height: 5, orientation: 1 }, { width: 1.5, height: 2 }), RangeError);
});
