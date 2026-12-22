#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// published-seeds.mjs: the seed every published @yakcc/cli version pins still downloads and
// matches its hash (#2346, the steward on #1667 at 00:55 UTC 12-22).
//
// 0.7.0-alpha.3 pins bootstrap-registry-2026-12-06-47691865614, which the nightly prune deleted
// before it kept published pins; its `init` cannot fetch a seed. This check reads each published
// version's tarball for the seed asset it pins (tag, url, compressedSha256), downloads the asset
// and compares the hash. Versions that pin no seed asset are listed and pass.
//
//   node bench/v0-release-smoke/published-seeds.mjs [--package @yakcc/cli] [--known-lost <version,...>]
//
// A version named in --known-lost is reported, not failed: a loss already recorded (the DEC says
// which) does not hide a new one. Exit 1 if any other pinned seed fails.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    package: { type: "string", default: "@yakcc/cli" },
    "known-lost": { type: "string", default: "" },
  },
});
const knownLost = new Set(values["known-lost"].split(",").filter(Boolean));
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const versions = JSON.parse(
  execFileSync(npm, ["view", values.package, "versions", "--json"], { encoding: "utf8" }),
);
const work = mkdtempSync(join(tmpdir(), "published-seeds-"));
const pinRe =
  /tag:\s*"(bootstrap-registry-[^"]+|starter-pack-[^"]+)",\s*url:\s*"([^"]+)",\s*compressedSha256:\s*"([0-9a-f]{64})"/;

let failed = 0;
for (const version of [versions].flat()) {
  const file = execFileSync(npm, ["pack", "-q", `${values.package}@${version}`], {
    cwd: work,
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .at(-1);
  const text = execFileSync("tar", ["-xzOf", file], {
    cwd: work,
    maxBuffer: 512 * 1024 * 1024,
  }).toString("latin1");
  rmSync(join(work, file));
  const pin = pinRe.exec(text);
  if (pin === null) {
    console.log(`${version}: pins no seed asset`);
    continue;
  }
  const [, tag, url, want] = pin;
  let why;
  const res = await fetch(url);
  if (!res.ok) why = `${url} answered ${res.status}`;
  else {
    const hash = createHash("sha256");
    for await (const chunk of res.body) hash.update(chunk);
    const got = hash.digest("hex");
    if (got !== want) why = `sha256 ${got}, pinned ${want}`;
  }
  if (why === undefined) console.log(`${version}: ${tag} downloads and matches`);
  else if (knownLost.has(version)) console.log(`${version}: ${tag} LOST (known, recorded): ${why}`);
  else {
    failed++;
    console.log(`${version}: ${tag} FAIL: ${why}`);
  }
}
rmSync(work, { recursive: true, force: true });
if (failed > 0) {
  console.error(`${failed} published version(s) cannot fetch the seed they pin`);
  process.exit(1);
}
