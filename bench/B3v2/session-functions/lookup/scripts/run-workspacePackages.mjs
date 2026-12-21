// Row 33: session workspacePackages(root) vs @manypkg/get-packages@3 (npm, outside corpus) + a dependency-field wrapper.
// Inputs: (1) the real reactive-resume manifests at parent 22449107 (all tracked apps/**, packages/**, tooling package.json,
// root package.json, pnpm-workspace.yaml) extracted into a temp git repo; (2) synthetic workspaces.
import { spawnSync } from "node:child_process";
import { readFileSync, mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";
const require = createRequire("/tmp/b3v2-lookup/B/manypkg/package.json");
const { getPackagesSync } = require("@manypkg/get-packages");

const dependencyFields = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
function workspacePackages(root) {
	const result = spawnSync("git", ["ls-files", "--", "apps/**/package.json", "packages/**/package.json", "tooling/package.json"], { cwd: root, encoding: "utf8" });
	if (result.status !== 0) throw new Error(`git ls-files failed: ${result.stderr.trim()}`);
	const manifests = result.stdout.split("\n").filter(Boolean)
		.map((file) => ({ file, json: JSON.parse(readFileSync(join(root, file), "utf8")) }))
		.map(({ file, json }) => ({ name: json.name, dir: file.replace(/\/?package\.json$/, ""), json }));
	const names = new Set(manifests.map((manifest) => manifest.name));
	return manifests.map(({ name, dir, json }) => ({ name, dir,
		workspaceDependencies: dependencyFields.flatMap((field) => Object.keys(json[field] ?? {})).filter((dep) => names.has(dep) && dep !== name),
		runtimeDependencies: ["dependencies", "devDependencies", "optionalDependencies"].flatMap((field) => Object.keys(json[field] ?? {})).filter((dep) => names.has(dep) && dep !== name),
	}));
}
// wrapper: 8 lines
function candidate(root) {
	const { packages } = getPackagesSync(root);
	const names = new Set(packages.map((p) => p.packageJson.name));
	const deps = (json, fields) => fields.flatMap((f) => Object.keys(json[f] ?? {})).filter((d) => names.has(d) && d !== json.name);
	return packages.map(({ packageJson: json, relativeDir }) => ({ name: json.name, dir: relativeDir.split("\\").join("/"),
		workspaceDependencies: deps(json, dependencyFields),
		runtimeDependencies: deps(json, ["dependencies", "devDependencies", "optionalDependencies"]) }));
}
const sortByDir = (list) => [...list].sort((a, b) => a.dir.localeCompare(b.dir));
const git = (cwd, args) => { const r = spawnSync("git", args, { cwd, encoding: "utf8" }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout; };
const ws = "/tmp/b3v2-lookup/B/wsp";
function build(files) {
	if (existsSync(ws)) rmSync(ws, { recursive: true, force: true });
	for (const [f, c] of Object.entries(files)) { mkdirSync(dirname(join(ws, f)), { recursive: true }); writeFileSync(join(ws, f), c); }
	git(ws, ["init", "-q"]); git(ws, ["add", "-A"]);
}
const cases = {};
// (1) real repo manifests
{
	const G = "/tmp/b3v2-sessfn/reactive-resume__reactive-resume.full.git", P = "22449107d00b983989ddeb3a8705ef8d95957878";
	const list = git(G, ["ls-tree", "-r", "--name-only", P]).split("\n").filter((f) => /^(apps|packages)\/.*package\.json$|^tooling\/package\.json$|^package\.json$|^pnpm-workspace\.yaml$/.test(f));
	cases["reactive-resume@parent"] = Object.fromEntries(list.map((f) => [f, git(G, ["show", `${P}:${f}`])]));
}
const pj = (o) => JSON.stringify(o);
const wsYaml = "packages:\n  - apps/*\n  - packages/*\n  - tooling\n";
cases["simple"] = { "package.json": pj({ name: "r", private: true }), "pnpm-workspace.yaml": wsYaml,
	"packages/a/package.json": pj({ name: "a" }), "packages/b/package.json": pj({ name: "b", dependencies: { a: "workspace:*", lodash: "1" } }),
	"apps/web/package.json": pj({ name: "web", devDependencies: { b: "workspace:*" }, peerDependencies: { a: "*" } }), "tooling/package.json": pj({ name: "tooling", optionalDependencies: { web: "*" } }) };
cases["nested fixture manifest"] = { ...cases["simple"], "packages/a/test/fixture/package.json": pj({ name: "fixture" }) };
cases["self dependency"] = { "package.json": pj({ name: "r" }), "pnpm-workspace.yaml": wsYaml, "packages/a/package.json": pj({ name: "a", devDependencies: { a: "*" } }), "packages/b/package.json": pj({ name: "b", peerDependencies: { a: "*" } }) };
cases["no tooling"] = { "package.json": pj({ name: "r" }), "pnpm-workspace.yaml": "packages:\n  - apps/*\n  - packages/*\n", "apps/x/package.json": pj({ name: "x", dependencies: { y: "*" } }), "packages/y/package.json": pj({ name: "y" }) };
let agree = 0, n = 0;
for (const [name, files] of Object.entries(cases)) {
	build(files); n++;
	const s = sortByDir(workspacePackages(ws)); let c; try { c = sortByDir(candidate(ws)); } catch (e) { c = "ERR " + e.message; }
	const ok = isDeepStrictEqual(s, c); if (ok) agree++;
	console.log(ok ? "ok  " : "DIFF", name, "session dirs:", s.map((p) => p.dir).join(","), ok ? "" : "| candidate dirs: " + (Array.isArray(c) ? c.map((p) => p.dir).join(",") : c));
}
rmSync(ws, { recursive: true, force: true });
console.log(`agree ${agree}/${n}`);
