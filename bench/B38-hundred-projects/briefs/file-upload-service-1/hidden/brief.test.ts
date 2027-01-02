import { test } from "node:test";
import assert from "node:assert/strict";
import {
  planChunks, parseContentRange, addRange, detectFileType, sanitizeFilename,
  fitThumbnail, createSignedLink, verifySignedLink,
} from "../src/index.ts";

const sign = (m: string) => `k/${m.length}`;
const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

test("planChunks", () => {
  assert.deepEqual(planChunks(10, 4), [
    { index: 0, start: 0, end: 3 }, { index: 1, start: 4, end: 7 }, { index: 2, start: 8, end: 9 },
  ]);
  assert.deepEqual(planChunks(0, 4), []);
  assert.throws(() => planChunks(10, 0), RangeError);
  assert.throws(() => planChunks(-1, 4), RangeError);
});

test("parseContentRange", () => {
  assert.deepEqual(parseContentRange("bytes 0-499/1234"), { start: 0, end: 499, total: 1234 });
  assert.deepEqual(parseContentRange("bytes 007-9/10"), { start: 7, end: 9, total: 10 });
  const bad = ["bytes 5-4/10", "bytes 0-10/10", "bytes 0-1/*", " bytes 0-1/2", "Bytes 0-1/2",
    "bytes  0-1/2", "bytes 0-1/99999999999999999999"];
  assert.deepEqual(bad.map(parseContentRange), bad.map(() => null));
});

test("addRange", () => {
  assert.deepEqual(addRange([], { start: 5, end: 9 }, 20), {
    received: [{ start: 5, end: 9 }],
    missing: [{ start: 0, end: 4 }, { start: 10, end: 19 }],
    nextOffset: 0, complete: false,
  });
  const input = [{ start: 10, end: 14 }, { start: 0, end: 4 }];
  assert.deepEqual(addRange(input, { start: 5, end: 7 }, 20), {
    received: [{ start: 0, end: 7 }, { start: 10, end: 14 }],
    missing: [{ start: 8, end: 9 }, { start: 15, end: 19 }],
    nextOffset: 8, complete: false,
  });
  assert.deepEqual(input, [{ start: 10, end: 14 }, { start: 0, end: 4 }]);
  assert.deepEqual(addRange([{ start: 0, end: 6 }, { start: 3, end: 4 }], { start: 2, end: 9 }, 10), {
    received: [{ start: 0, end: 9 }], missing: [], nextOffset: 10, complete: true,
  });
  assert.throws(() => addRange([], { start: 0, end: 10 }, 10), RangeError);
  assert.throws(() => addRange([], { start: 3, end: 2 }, 10), RangeError);
});

test("detectFileType", () => {
  assert.equal(detectFileType(bytes("\xFF\xD8\xFF\xE0")), "image/jpeg");
  assert.equal(detectFileType(bytes("\x89PNG\r\n\x1A\n")), "image/png");
  assert.deepEqual(["GIF87a..", "GIF89a"].map((s) => detectFileType(bytes(s))), ["image/gif", "image/gif"]);
  assert.equal(detectFileType(bytes("RIFF\x01\x02\x03\x04WEBPVP8 ")), "image/webp");
  assert.equal(detectFileType(bytes("%PDF-1.7")), "application/pdf");
  assert.equal(detectFileType(bytes("RIFF\x01\x02\x03\x04WAVE")), null);
  assert.deepEqual(["\x89PNG", ""].map((s) => detectFileType(bytes(s))), [null, null]);
});

test("sanitizeFilename", () => {
  assert.equal(sanitizeFilename("C:\\tmp/dir\\my:photo?.jpg"), "my_photo_.jpg");
  assert.equal(sanitizeFilename(" ..re\x00po\x7Frt.pdf. "), "report.pdf");
  assert.equal(sanitizeFilename("uploads/ .. "), "file");
  assert.equal(sanitizeFilename("a".repeat(120) + ".jpeg"), "a".repeat(95) + ".jpeg");
  assert.equal(sanitizeFilename("a".repeat(120) + "." + "b".repeat(15)), "a".repeat(100));
});

test("fitThumbnail", () => {
  const full = (width: number, height: number) => ({ x: 0, y: 0, width, height });
  const box = { width: 200, height: 200 };
  assert.deepEqual(fitThumbnail({ width: 800, height: 600 }, box, "contain"),
    { width: 200, height: 150, crop: full(800, 600) });
  assert.deepEqual(fitThumbnail({ width: 201, height: 400 }, box, "contain"),
    { width: 101, height: 200, crop: full(201, 400) });
  assert.deepEqual(fitThumbnail({ width: 50, height: 40 }, box, "contain"),
    { width: 50, height: 40, crop: full(50, 40) });
  assert.deepEqual(fitThumbnail({ width: 1000, height: 1 }, box, "contain"),
    { width: 200, height: 1, crop: full(1000, 1) });
  assert.deepEqual(fitThumbnail({ width: 801, height: 600 }, box, "cover"),
    { width: 200, height: 200, crop: { x: 100, y: 0, width: 600, height: 600 } });
  assert.deepEqual(fitThumbnail({ width: 300, height: 100 }, box, "cover"),
    { width: 100, height: 100, crop: { x: 100, y: 0, width: 100, height: 100 } });
  assert.throws(() => fitThumbnail({ width: 0, height: 10 }, box, "contain"), RangeError);
});

test("createSignedLink", () => {
  assert.equal(createSignedLink({ fileId: "abc", expiresAt: 1000 }, sign),
    "/files/abc?expires=1000&sig=k%2F23");
  assert.equal(createSignedLink({ fileId: "a b", expiresAt: 5, filename: "x&y.png" }, sign),
    "/files/a%20b?expires=5&name=x%26y.png&sig=k%2F37");
  assert.throws(() => createSignedLink({ fileId: "", expiresAt: 1 }, sign), RangeError);
});

test("verifySignedLink", () => {
  const link = "/files/a%20b?expires=5&name=x%26y.png&sig=k%2F37";
  assert.deepEqual(verifySignedLink(link, 4, sign), { ok: true, fileId: "a b", filename: "x&y.png" });
  assert.deepEqual(verifySignedLink("/files/abc?expires=1000&sig=k%2F23", 0, sign),
    { ok: true, fileId: "abc", filename: null });
  assert.deepEqual(verifySignedLink(link, 5, sign), { ok: false, reason: "expired" });
  assert.deepEqual(verifySignedLink(link.replace("=5&", "=50&"), 100, sign), { ok: false, reason: "bad_signature" });
  const bad = ["/files/abc?expires=1000", "/files/abc?sig=x&expires=1", link + "&z=1",
    "/files/%zz?expires=5&sig=a"];
  assert.deepEqual(bad.map((l) => verifySignedLink(l, 0, sign)), bad.map(() => ({ ok: false, reason: "malformed" })));
});
