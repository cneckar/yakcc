// Row 31: session affectedPackages(files, packages) vs pnpm's own selector `--filter "...[<base>]"`
// (pnpm 9, npm package outside corpus), on a synthetic pnpm workspace in git with committed changes.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

const globalFiles = new Set(["package.json","pnpm-lock.yaml","pnpm-workspace.yaml","vite.config.ts","vitest.shared.mts","vitest.setup.ts","run.shared.mts"]);
const affectedPackages = (files, packages) => {
	const everything = files.some((file) => globalFiles.has(file));
	const byDirectory = [...packages].sort((a, b) => b.dir.length - a.dir.length);
	const changed = new Set();
	for (const file of files) { const owner = byDirectory.find(({ dir }) => file === dir || file.startsWith(`${dir}/`)); if (owner) changed.add(owner.name); }
	if (everything) for (const pkg of packages) changed.add(pkg.name);
	const dependents = new Map();
	for (const pkg of packages) for (const dep of pkg.workspaceDependencies) { if (!dependents.has(dep)) dependents.set(dep, []); dependents.get(dep).push(pkg.name); }
	const affected = new Set(changed); const queue = [...changed];
	while (queue.length > 0) for (const dependent of dependents.get(queue.shift()) ?? []) { if (affected.has(dependent)) continue; affected.add(dependent); queue.push(dependent); }
	return [...affected].sort();
};
const dependencyFields = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];

const ws = "/tmp/b3v2-lookup/B/ws";
const manifests = {
	"packages/a": { name: "a" },
	"packages/b": { name: "b", dependencies: { a: "workspace:*" } },
	"packages/c": { name: "c", devDependencies: { b: "workspace:*" } },
	"packages/d": { name: "d", peerDependencies: { a: "workspace:*" } },
	"packages/e": { name: "e", optionalDependencies: { c: "workspace:*" } },
	"packages/f": { name: "f" },
	"packages/f/nested": { name: "fn", dependencies: { f: "workspace:*" } },
	"apps/web": { name: "web", dependencies: { b: "workspace:*", d: "workspace:*" } },
	tooling: { name: "tooling", dependencies: { a: "workspace:*" } },
};
const packages = Object.entries(manifests).map(([dir, json]) => {
	const names = new Set(Object.values(manifests).map((m) => m.name));
	return { name: json.name, dir, workspaceDependencies: dependencyFields.flatMap((f) => Object.keys(json[f] ?? {})).filter((d) => names.has(d) && d !== json.name) };
});
const sh = (cmd, args) => { const r = spawnSync(cmd, args, { cwd: ws, encoding: "utf8" }); if (r.status !== 0) throw new Error(cmd + " " + args.join(" ") + "\n" + r.stderr); return r.stdout; };
function fresh() {
	if (existsSync(ws)) rmSync(ws, { recursive: true, force: true });
	mkdirSync(ws, { recursive: true });
	writeFileSync(join(ws, "package.json"), JSON.stringify({ name: "root", private: true }));
	writeFileSync(join(ws, "pnpm-workspace.yaml"), "packages:\n  - apps/*\n  - packages/*\n  - packages/f/nested\n  - tooling\n");
	writeFileSync(join(ws, "vite.config.ts"), "export default {}\n");
	for (const [dir, json] of Object.entries(manifests)) { mkdirSync(join(ws, dir, "src"), { recursive: true }); writeFileSync(join(ws, dir, "package.json"), JSON.stringify(json)); writeFileSync(join(ws, dir, "src/index.ts"), "x\n"); }
	sh("git", ["init", "-q"]); sh("git", ["-c", "user.email=a@b", "-c", "user.name=t", "add", "-A"]);
	sh("git", ["-c", "user.email=a@b", "-c", "user.name=t", "commit", "-qm", "base"]);
}
function change(files, mode) {
	for (const f of files) { mkdirSync(join(ws, f, ".."), { recursive: true }); writeFileSync(join(ws, f), f.endsWith(".json") ? JSON.stringify({ name: "root", private: true, version: "1.0.1" }) : "changed\n"); }
	if (mode === "untracked" || mode === "working") return;
	sh("git", ["-c", "user.email=a@b", "-c", "user.name=t", "add", "-A"]); sh("git", ["-c", "user.email=a@b", "-c", "user.name=t", "commit", "-qm", "change"]);
}
// wrapper: 5 lines (the global-file line repeats the session's own policy list; pnpm has no such rule)
function pnpmAffected(files, base, withGlobalRule) {
	if (withGlobalRule && files.some((f) => globalFiles.has(f))) return packages.map((p) => p.name).sort();
	const out = sh("pnpm", ["-r", "--filter", `...[${base}]`, "ls", "--depth", "-1", "--json"]);
	return JSON.parse(out || "[]").map((p) => p.name).filter((n) => n !== "root").sort();
}
const scenarios = {
	"leaf a": ["packages/a/src/index.ts"],
	"b": ["packages/b/src/index.ts"],
	"c (devDep chain)": ["packages/c/src/x.ts"],
	"f parent dir of nested": ["packages/f/src/index.ts"],
	"nested pkg": ["packages/f/nested/src/index.ts"],
	"web only": ["apps/web/src/index.ts"],
	"tooling": ["tooling/src/index.ts"],
	"docs outside packages": ["docs/readme.md"],
	"two packages": ["packages/d/src/index.ts", "packages/f/src/y.ts"],
	"root vite.config.ts (global)": ["vite.config.ts"],
	"root package.json (global)": ["package.json"],
	"uncommitted edit in b": { files: ["packages/b/src/index.ts"], mode: "working" },
	"untracked new file in d": { files: ["packages/d/src/new.ts"], mode: "untracked" },
};
for (const withGlobalRule of [false, true]) {
	let agree = 0, n = 0;
	for (const [name, sc] of Object.entries(scenarios)) {
		const { files, mode } = Array.isArray(sc) ? { files: sc, mode: "commit" } : sc;
		fresh(); n++; change(files, mode);
		const s = affectedPackages(files, packages); let p;
		try { p = pnpmAffected(files, mode === "commit" ? "HEAD~1" : "HEAD", withGlobalRule); } catch (e) { p = "ERR " + e.message.split("\n").slice(0, 3).join(" | "); }
		const ok = isDeepStrictEqual(s, p); if (ok) agree++;
		console.log(ok ? "ok  " : "DIFF", name, JSON.stringify(s), ok ? "" : JSON.stringify(p));
	}
	console.log(`${withGlobalRule ? "pnpm + 1-line global-file rule" : "pnpm filter alone"}: agree ${agree}/${n}`);
}
rmSync(ws, { recursive: true, force: true });
