// Fetch each admitted package at its pinned version, verify its sha512 integrity, unpack it.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const roots = JSON.parse(readFileSync(new URL("../admitted.json", import.meta.url), "utf8")).roots;
const pkgs = new Map(roots.map((r) => [r.package, r.integrity]));
let ok = 0;
for (const [pv, integrity] of pkgs) {
  const at = pv.lastIndexOf("@");
  const name = pv.slice(0, at);
  const ver = pv.slice(at + 1);
  const dir = join(process.argv[2], pv.replace(/[^\w.-]+/g, "_"));
  if (existsSync(join(dir, "package", "package.json"))) {
    ok++;
    continue;
  }
  const url = `https://registry.npmjs.org/${name}/-/${name.split("/").pop()}-${ver}.tgz`;
  const res = await fetch(url);
  const bytes = Buffer.from(await res.arrayBuffer());
  const got = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
  if (got !== integrity) {
    console.log(`INTEGRITY ${pv} ${res.status}`);
    continue;
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "p.tgz"), bytes);
  execFileSync("tar", ["xzf", "p.tgz"], { cwd: dir });
  ok++;
}
console.log(`${ok} of ${pkgs.size} packages fetched and verified`);
