import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgs, resolveConfig, computeResize, filterFiles, planOutputs, formatBytes, summarize } from "../src/index.ts";

type Fit = "contain" | "cover" | "fill";
const size = (width: number, height: number) => ({ width, height });
const opts = (width: number | null, height: number | null, fit: Fit = "contain", allowUpscale = false) => ({ width, height, fit, allowUpscale });
const files = (...paths: string[]) => paths.map((path) => ({ path, width: 1, height: 1 }));
const defaults = { width: null, height: null, fit: "contain", format: "keep", quality: 80, allowUpscale: false, include: ["**/*"], exclude: [], name: "{name}.{ext}" };

test("parseArgs reads options", () => {
  assert.deepEqual(parseArgs(["photos"]), { input: "photos", dryRun: false });
  assert.deepEqual(parseArgs(["-w", "800", "photos", "--format=JPG", "--dry-run"]), { input: "photos", width: 800, format: "jpeg", dryRun: true });
  assert.deepEqual(parseArgs(["-o", "a", "--out", "b", "-q", "100", "--", "-in"]), { input: "-in", output: "b", quality: 100, dryRun: false });
});

test("parseArgs rejects bad input", () => {
  const bad = [[], ["a", "b"], ["a", "--nope"], ["a", "-w"], ["a", "--out", "--dry-run"], ["a", "--out="], ["a", "-w", "1.5"], ["a", "-q", "101"], ["a", "--dry-run=true"]];
  for (const argv of bad) assert.throws(() => parseArgs(argv), Error, argv.join(" "));
});

test("resolveConfig defaults and overrides", () => {
  for (const raw of [undefined, null]) assert.deepEqual(resolveConfig(raw), defaults);
  assert.deepEqual(resolveConfig({ width: 600, format: "WebP", fit: undefined }, { width: 300, input: "x", dryRun: true }), { ...defaults, width: 300, format: "webp" });
  resolveConfig({}).include.push("zzz");
  assert.deepEqual(resolveConfig({}).include, ["**/*"]);
});

test("resolveConfig validates", () => {
  for (const raw of [[], "x"]) assert.throws(() => resolveConfig(raw), Error);
  const cases: [object, object, RegExp][] = [
    [{ colour: 1 }, {}, /colour/],
    [{ quality: 0 }, { quality: 50 }, /quality/],
    [{ include: [] }, {}, /include/],
    [{ name: "a/{name}" }, {}, /name/],
    [{}, { width: -1 }, /width/],
  ];
  for (const [raw, over, message] of cases) assert.throws(() => resolveConfig(raw, over), message);
});

test("computeResize single side and contain", () => {
  const actual = [
    computeResize(size(4000, 3000), opts(800, null)),
    computeResize(size(200, 100), opts(null, 400, "cover")),
    computeResize(size(200, 100), opts(null, 400, "contain", true)),
    computeResize(size(4000, 3000), opts(500, 500)),
    computeResize(size(2, 5), opts(1, null)),
    computeResize(size(1000, 1), opts(10, null)),
  ];
  const expected = [size(800, 600), size(200, 100), size(800, 400), size(500, 375), size(1, 3), size(10, 1)];
  assert.deepEqual(actual, expected.map((resize) => ({ resize, crop: null })));
});

test("computeResize fill, cover and errors", () => {
  assert.deepEqual(computeResize(size(300, 100), opts(200, 200, "fill")), { resize: size(200, 100), crop: null });
  assert.deepEqual(computeResize(size(4000, 3000), opts(500, 500, "cover")), { resize: size(667, 500), crop: { x: 83, y: 0, width: 500, height: 500 } });
  assert.deepEqual(computeResize(size(300, 100), opts(200, 200, "cover")), { resize: size(300, 100), crop: { x: 50, y: 0, width: 200, height: 100 } });
  assert.deepEqual(computeResize(size(100, 100), opts(50, 50, "cover")), { resize: size(50, 50), crop: null });
  assert.throws(() => computeResize(size(0, 10), opts(null, null)), RangeError);
});

test("filterFiles", () => {
  assert.deepEqual(filterFiles(["b.png", "a.JPG", "notes.txt", ".cache/x.png", "b.png", "d/.h.png"], ["**/*"], []), ["a.JPG", "b.png"]);
  assert.deepEqual(filterFiles(["raw/a.jpg", "web/b.jpg", "web/deep/c.jpg"], ["web/**/*.jpg"], ["c.*"]), ["web/b.jpg"]);
  assert.deepEqual(filterFiles(["a1.png", "a12.png", "x/a2.png", "A3.png"], ["a?.png"], []), ["a1.png", "x/a2.png"]);
  assert.deepEqual(filterFiles(["x/a.png", "x/y/b.png"], ["x/*"], []), ["x/a.png"]);
  assert.deepEqual(filterFiles(["x/a.png", "x/y/b.png", "z/c.png"], ["x/**"], []), ["x/a.png", "x/y/b.png"]);
});

test("planOutputs", () => {
  const webp = resolveConfig({ format: "webp" });
  assert.deepEqual(planOutputs([{ path: "a/cat.png", width: 10, height: 20 }], webp), [{ input: "a/cat.png", output: "a/cat.webp", format: "webp", resize: size(10, 20), crop: null }]);
  assert.deepEqual(planOutputs(files("dog.jpg", "Dog.png", "dog.avif", "s/dog.png"), webp).map((p) => p.output), ["dog.webp", "Dog-2.webp", "dog-3.webp", "s/dog.webp"]);
  const thumbs = resolveConfig({ width: 100, height: 100, fit: "cover", name: "{name}-{width}x{height}.{ext}" });
  const [thumb] = planOutputs([{ path: "p.v2.JPEG", width: 400, height: 300 }], thumbs);
  assert.deepEqual([thumb.output, thumb.format], ["p.v2-100x100.jpg", "jpeg"]);
  assert.deepEqual(planOutputs(files("a.png", "b.png"), resolveConfig({ name: "out" })).map((p) => p.output), ["out", "out-2"]);
  assert.throws(() => planOutputs(files("a.gif"), webp), Error);
  assert.throws(() => planOutputs(files("a.png"), resolveConfig({ name: "{date}.png" })), Error);
});

test("formatBytes", () => {
  const actual = [512, 1024, 1536, 1048575, 2 * 1024 ** 4, -1536].map((n) => formatBytes(n));
  assert.deepEqual(actual, ["512 B", "1.0 KB", "1.5 KB", "1.0 MB", "2048.0 GB", "-1.5 KB"]);
  assert.throws(() => formatBytes(Infinity), RangeError);
});

test("summarize", () => {
  assert.deepEqual(summarize([{ inputBytes: 2048, outputBytes: 1024 }, { inputBytes: 99, outputBytes: 0, error: "corrupt" }]), { processed: 1, failed: 1, inputBytes: 2048, outputBytes: 1024, savedBytes: 1024, savedPercent: 50, line: "1 processed, 1 failed, 2.0 KB -> 1.0 KB (50.0% saved)" });
  assert.deepEqual(summarize([]), { processed: 0, failed: 0, inputBytes: 0, outputBytes: 0, savedBytes: 0, savedPercent: 0, line: "0 processed, 0 failed, 0 B -> 0 B (0.0% saved)" });
  const bigger = summarize([{ inputBytes: 800, outputBytes: 900 }]);
  assert.equal(bigger.savedPercent, -12.5);
  assert.equal(bigger.line, "1 processed, 0 failed, 800 B -> 900 B (12.5% larger)");
});
