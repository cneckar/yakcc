// SPDX-License-Identifier: Apache-2.0
//
// seeded-check.mjs: the pinned seed's pack against the pack (#2348, the steward 12-25 17:40).
//
//   node bench/starter-pack/seeded-check.mjs [--equal]
//
// `seeded.json` is `admitted.json` as it was at the commit the pinned seed was built from
// (starter-seed, DEC-STARTER-SEED-001): the roots the seed `init` installs holds. Its sha256 is
// recorded beside the pin (`seededSha256` in packages/cli/src/seed-asset.ts), so the file and the
// pin move together, in the pin's pull request. This checks that sha256; with `--equal` (the
// nightly) it also requires `seeded.json` to equal `admitted.json` byte for byte, and names the
// roots that differ. A change to the pack is published only from main, so the two differ from the
// pack's merge until the pin moves; the nightly makes that lag a red run, not a quiet state. With
// `--equal` it also requires the pin's readableVersion to be the build's READABLE_VERSION.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");
const seededText = readFileSync(join(here, "seeded.json"), "utf8");
const admittedText = readFileSync(join(here, "admitted.json"), "utf8");
const pin = readFileSync(join(repo, "packages", "cli", "src", "seed-asset.ts"), "utf8");
const recorded = /seededSha256: "([0-9a-f]{64})"/.exec(pin)?.[1];
const tag = /tag: "([^"]+)"/.exec(pin)?.[1];
const sha = createHash("sha256").update(seededText).digest("hex");

const failures = [];
if (recorded === undefined) failures.push(`the pin (${tag}) records no seededSha256`);
else if (recorded !== sha)
  failures.push(
    `seeded.json is ${sha.slice(0, 12)}, the pin (${tag}) records ${recorded.slice(0, 12)}`,
  );
// The pinned seed's readable texts are the build's (the steward, #1667 12-26 12:30): a readable
// change runs ahead of its pin from its merge until the pin moves, as admitted.json does.
const readable = /READABLE_VERSION = "([0-9a-f]{64})"/.exec(
  readFileSync(join(repo, "packages", "duc", "src", "readable-version.ts"), "utf8"),
)?.[1];
const pinnedReadable = /readableVersion: "([0-9a-f]{64})"/.exec(pin)?.[1];
if (process.argv.includes("--equal") && pinnedReadable !== readable)
  failures.push(
    `the pinned seed's (${tag}) readable texts are READABLE_VERSION ${pinnedReadable?.slice(0, 12) ?? "(none recorded)"}, the build's is ${readable?.slice(0, 12)}: move the pin to the starter-pack release starter-seed published for this READABLE_VERSION, with readableVersion beside it (DEC-BOOTSTRAP-SEED-ASSET-001).`,
  );
if (process.argv.includes("--equal") && seededText !== admittedText) {
  const key = (r) => `${r.root} ${r.lock?.sha256 ?? ""}`;
  const seeded = new Set(JSON.parse(seededText).roots.map(key));
  const admitted = new Set(JSON.parse(admittedText).roots.map(key));
  const added = [...admitted].filter((k) => !seeded.has(k));
  const gone = [...seeded].filter((k) => !admitted.has(k));
  failures.push(
    `admitted.json is not the pack the pinned seed (${tag}) holds: ${added.length} root(s) or lock(s) in admitted.json and not in the seed, ${gone.length} in the seed and not in admitted.json (${[...added.slice(0, 3), ...gone.slice(0, 3)].join("; ")}). Move the pin to the starter-pack release starter-seed published for admitted.json, and copy admitted.json to seeded.json with its sha256 beside the pin (DEC-BOOTSTRAP-SEED-ASSET-001).`,
  );
}
if (failures.length > 0) {
  for (const f of failures) console.error(f);
  process.exit(1);
}
console.log(
  `seeded.json matches the pin (${tag})${process.argv.includes("--equal") ? ", equals admitted.json, and its readable texts are this build's" : ""}.`,
);
