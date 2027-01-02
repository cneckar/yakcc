// SPDX-License-Identifier: Apache-2.0
// One project session of the 100-project experiment (#2793): a project set up as a user's is
// (`npx @yakcc/cli@0.9.0-rc.1 init --local`, copied from the run's template) and pointed at the
// wave's registry, or an empty repository for `plain`; a real `claude -p` session on the brief,
// capped in dollars and time; then the brief's hidden tests, copied in after the session.
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

export const TOOLS = {
  common: ["Read", "Write", "Edit", "Glob", "Grep", "Bash(node:*)", "Bash(mkdir:*)", "Bash(ls:*)"],
  typescript: [],
  python: ["Bash(python3:*)"],
  c: ["Bash(gcc:*)", "Bash(./*)"],
  go: ["Bash(go:*)"],
  rust: ["Bash(cargo:*)"],
};
const SOURCE = { typescript: /\.(ts|mts|js|mjs)$/, python: /\.py$/, c: /\.[ch]$/, go: /\.go$/, rust: /\.rs$/ };

/** The files a session wrote: source files outside the set-up's own, with their line counts. */
export function writtenFiles(dir, language) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      if ([".git", ".yakcc", ".claude", "node_modules", "target", ".yakcc-telemetry"].includes(name)) continue;
      const p = join(d, name);
      const s = statSync(p);
      if (s.isDirectory()) walk(p);
      else if (SOURCE[language].test(name) && !/^hidden/.test(relative(dir, p)))
        out.push({ file: relative(dir, p), lines: readFileSync(p, "utf8").split("\n").length });
    }
  };
  walk(dir);
  return out;
}

/** Runs the brief's hidden tests in the project: copies them in as the brief's check.sh does. */
export function hiddenTests(dir, briefDir, language) {
  const copy = {
    typescript: () => {
      mkdirSync(join(dir, "hidden"), { recursive: true });
      for (const f of readdirSync(join(briefDir, "hidden"))) copyFileSync(join(briefDir, "hidden", f), join(dir, "hidden", f));
      return ["node", ["--test", "--test-reporter=tap", "hidden/**/*.test.ts"]];
    },
    python: () => {
      mkdirSync(join(dir, "hidden"), { recursive: true });
      for (const f of readdirSync(join(briefDir, "hidden"))) copyFileSync(join(briefDir, "hidden", f), join(dir, "hidden", f));
      return ["python3", ["-m", "unittest", "discover", "-s", "hidden", "-v"]];
    },
    c: () => {
      mkdirSync(join(dir, "hidden"), { recursive: true });
      copyFileSync(join(briefDir, "hidden", "test.c"), join(dir, "hidden", "test.c"));
      const srcs = existsSync(join(dir, "src")) ? readdirSync(join(dir, "src")).filter((f) => f.endsWith(".c")).map((f) => `src/${f}`) : [];
      return ["bash", ["-c", `gcc -std=c11 -Isrc ${srcs.join(" ")} hidden/test.c -o hidden/t -lm && ./hidden/t`]];
    },
    go: () => {
      mkdirSync(join(dir, "core"), { recursive: true });
      // The session's own tests are set aside first: they share the package with the hidden ones,
      // and one of the same name stops `go test` compiling (wave 1's reverse-proxy-load-balancer-1,
      // "TestForwardHeaders redeclared"). The brief's check.sh has no session tests beside it.
      for (const f of readdirSync(join(dir, "core")))
        if (f.endsWith("_test.go") && f !== "hidden_test.go") renameSync(join(dir, "core", f), join(dir, "core", `${f}.session`));
      copyFileSync(join(briefDir, "hidden", "hidden_test.go"), join(dir, "core", "hidden_test.go"));
      return ["bash", ["-c", "GOFLAGS=-mod=mod GOPROXY=off go test -v ./core/"]];
    },
    rust: () => {
      mkdirSync(join(dir, "tests"), { recursive: true });
      copyFileSync(join(briefDir, "hidden", "hidden.rs"), join(dir, "tests", "hidden.rs"));
      return ["cargo", ["test", "--offline", "--", "--test-threads=1"]];
    },
  }[language];
  const [cmd, args] = copy();
  const r = spawnSync(cmd, args, { cwd: dir, encoding: "utf8", timeout: 300_000, maxBuffer: 1 << 26 });
  const text = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
  // Failure counts as each runner prints them; a run that does not build counts as all failing.
  const count = (re) => [...text.matchAll(re)].length;
  const failed =
    language === "typescript" ? Number(/^# fail (\d+)/m.exec(text)?.[1] ?? NaN)
    : language === "python" ? count(/\.\.\. (FAIL|ERROR)$/gm)
    : language === "go" ? count(/^\s*--- FAIL/gm)
    : language === "rust" ? count(/^test .* \.\.\. FAILED$/gm)
    : r.status === 0 ? 0 : NaN;
  return { pass: r.status === 0, status: r.status, failed: Number.isNaN(failed) ? null : failed, tail: text.slice(-1500) };
}

/** Sets up one project and runs one session. Resolves to the session's row. */
export async function runSession({ brief, briefDir, arm, model, capUsd, dir, template, registryDir, tags, repo, timeoutMs = 20 * 60_000 }) {
  mkdirSync(dir, { recursive: true });
  spawnSync("git", ["init", "-q"], { cwd: dir });
  let mcpConfig = join(dir, ".bench-mcp.json");
  if (arm === "plain") writeFileSync(mcpConfig, JSON.stringify({ mcpServers: {} }));
  else {
    for (const f of [".claude", ".mcp.json", ".yakccrc.json", "CLAUDE.md", ".yakcc", "package.json"])
      cpSync(join(template, f), join(dir, f), { recursive: true });
    symlinkSync(join(template, "node_modules"), join(dir, "node_modules"), "junction");
    for (const f of ["registry.sqlite", "module-index.cache.json", "readable-seed.json"])
      if (existsSync(join(registryDir, f))) copyFileSync(join(registryDir, f), join(dir, ".yakcc", f));
    mcpConfig = join(dir, ".mcp.json");
  }
  if (arm === "plain" && brief.language === "typescript") writeFileSync(join(dir, "package.json"), '{ "type": "module" }\n');
  const prompt = readFileSync(join(briefDir, "brief.md"), "utf8");
  const telemetry = join(dir, ".yakcc-telemetry");
  const args = [
    "-p", prompt, "--model", model, "--output-format", "stream-json", "--verbose",
    "--setting-sources", "project", "--strict-mcp-config", "--mcp-config", mcpConfig,
    "--allowedTools", ...TOOLS.common, ...TOOLS[brief.language], ...(arm === "plain" ? [] : ["mcp__yakcc"]),
    // The session is persisted: the reuse gate and the session-end counts read its transcript, and
    // with --no-session-persistence the hook is handed a transcript path that does not exist, so the
    // gate sees no cards and holds nothing (#2793 wave 1; B18 persists for the same reason, #1822).
    "--max-budget-usd", String(capUsd), "--max-turns", "60",
    // The bench itself (briefs with their references and hidden tests, earlier waves' projects and
    // rows) is out of the session's file tools (#2793 wave 1: a session wrote a file at the
    // repository's root, above its project). The project is outside the repository too (run-wave).
    "--disallowedTools", ...["Read", "Edit", "Write", "Glob", "Grep"].map((t) => `${t}(/${join(repo, "bench")}/**)`),
  ];
  const env = { ...process.env, YAKCC_TELEMETRY_DIR: telemetry, ...tags };
  delete env.YAKCC_REGISTRY_PATH;
  const t0 = Date.now();
  const out = await new Promise((done) => {
    const p = spawn("claude", args, { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] });
    let s = "";
    p.stdout.on("data", (d) => (s += d));
    p.stderr.on("data", () => {});
    const timer = setTimeout(() => p.kill("SIGTERM"), timeoutMs);
    p.on("close", (code) => {
      clearTimeout(timer);
      done({ text: s, code });
    });
  });
  const ms = Date.now() - t0;
  const h = join(repo, "bench", "B18-claude-code-session", "harness", "session.mjs");
  const { readStream } = await import(pathToFileURL(h).href);
  const { readFunnelEnvelopes } = await import(pathToFileURL(join(repo, "packages", "hooks-base", "dist", "index.js")).href).catch(() => ({}));
  // The session's own stream, kept beside its project, so what it read and ran can be audited.
  writeFileSync(join(dir, ".session-stream.jsonl"), out.text);
  // And its transcript, as the hooks read it.
  const sid = /"session_id":"([^"]+)"/.exec(out.text)?.[1];
  const transcript = sid === undefined ? undefined : join(homedir(), ".claude", "projects", realpathSync(dir).replace(/[^A-Za-z0-9]/g, "-"), `${sid}.jsonl`);
  if (transcript !== undefined && existsSync(transcript)) copyFileSync(transcript, join(dir, ".session-transcript.jsonl"));
  const stream = readStream(out.text);
  const funnel = readFunnelEnvelopes && existsSync(telemetry) ? readFunnelEnvelopes(telemetry).envelopes : [];
  const files = writtenFiles(dir, brief.language);
  const sources = files.map((f) => `// ${f.file}\n${readFileSync(join(dir, f.file), "utf8")}`).join("\n");
  const tests = hiddenTests(dir, briefDir, brief.language);
  return {
    brief: brief.id, type: brief.type, family: brief.family, language: brief.language, arm, model, capUsd,
    ms, timedOut: ms >= timeoutMs, exit: out.code,
    capped: /budget/i.test(String(stream.status ?? "")) || /max.budget/i.test(out.text.slice(-3000)),
    pass: tests.pass, failed: tests.failed, testsTail: tests.tail,
    linesWritten: files.reduce((a, f) => a + f.lines, 0), files,
    ...stream, funnel, code: sources, denied: out.text.split("\n").filter((l) => l.includes("permission_denied")).map((l) => l.slice(0, 400)),
  };
}
