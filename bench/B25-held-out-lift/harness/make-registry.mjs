// SPDX-License-Identifier: Apache-2.0
// B25's registry, as a user's fresh install has it (#2347 item 4): `yakcc init` in an empty git
// project, seeded from the pinned starter pack, then the module index the prompt hook builds.
// Both files go to bench/B25-held-out-lift/.cache/, where run.sh hands them to B18's runner.
//   node harness/make-registry.mjs --seed-file <yakcc.registry.sqlite.br>
// The seed file must match the pin in packages/cli/src/seed-asset.ts (init checks both sha256s);
// passing it keeps the install offline, as B18's sessions are.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const bench = resolve(here, "..");
const repo = resolve(bench, "..", "..");
const cli = join(repo, "packages", "cli", "dist", "bin.js");
const i = process.argv.indexOf("--seed-file");
if (i < 0 || !process.argv[i + 1]) throw new Error("--seed-file <starter pack .br> is required");
const seedFile = resolve(process.argv[i + 1]);

const dir = mkdtempSync(join(tmpdir(), "b25-init-"));
try {
  const env = { ...process.env, YAKCC_SEED_FILE: seedFile, YAKCC_AIRGAP: "1" };
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync(process.execPath, [cli, "init", "--skip-polyglot-hints", "--ide", "claude-code"], {
    cwd: dir,
    env,
    stdio: "inherit",
  });
  const registry = join(dir, ".yakcc", "registry.sqlite");
  if (!existsSync(registry)) throw new Error("init wrote no .yakcc/registry.sqlite");
  execFileSync(process.execPath, [cli, "hook-prompt", "--build"], {
    cwd: dir,
    env: { ...env, YAKCC_REGISTRY_PATH: registry },
    stdio: "inherit",
  });
  const index = join(dir, ".yakcc", "module-index.cache.json");
  if (!existsSync(index)) throw new Error("hook-prompt --build wrote no module-index.cache.json");
  // --out <dir>: where to write the two files (held-out set 2 reuses this script). Default: B25's .cache.
  const o = process.argv.indexOf("--out");
  const out = o >= 0 && process.argv[o + 1] ? resolve(process.argv[o + 1]) : join(bench, ".cache");
  mkdirSync(out, { recursive: true });
  copyFileSync(registry, join(out, "registry.sqlite"));
  copyFileSync(index, join(out, "module-index.cache.json"));
  // The seed's readable texts, which init writes beside the registry (#2348 12-26 01:10): without
  // them every first fetch computes its text where a fresh install reads it. Until 12-27 this
  // script left them out, and so did every held-out run over its registry.
  const texts = join(dir, ".yakcc", "readable-seed.json");
  if (existsSync(texts)) copyFileSync(texts, join(out, "readable-seed.json"));
  else console.log("note: init wrote no readable-seed.json (a seed without readable texts)");
  console.log(`B25 registry and module index in ${out}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
