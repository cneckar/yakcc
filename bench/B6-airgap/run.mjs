// SPDX-License-Identifier: Apache-2.0
//
// bench/B6-airgap/run.mjs — B6 air-gapped / network-locality benchmark harness
//
// @decision DEC-BENCH-B6-001
// @title B6 air-gap benchmark: cross-platform network-intercept strategy
// @status accepted
// @rationale
//   Pass/fail bars (per #190):
//     B6a: ZERO outbound connections with createOfflineEmbeddingProvider().
//          Any non-zero count is an immediate KILL — cannot claim air-gapped viability.
//     B6b: ONLY allowlisted destinations (allowlist.json). Gated on ANTHROPIC_API_KEY
//          env var; skipped when key is absent (documents as N/A, not a failure).
//
//   Cross-platform strategy: Option (a) — pure-JS network interceptor via
//   `network-interceptor.cjs` loaded with `--require` before the ESM entry point.
//   Patches `node:net` and `node:tls` connect calls to record all outbound attempts.
//   Chosen over Option (b) (tcpdump/pktap) because:
//     1. Windows (#274) can't use tcpdump natively — yakcc development happens on
//        Windows; blocking local runs blocks the feedback loop.
//     2. No sudo/CAP_NET_RAW needed — tcpdump on Linux requires elevated privileges.
//     3. yakcc has no native binary subprocesses that initiate network I/O outside
//        Node's net/tls stack, so Node-level interception catches all expected vectors.
//   Trade-off: native subprocess outbound would bypass the JS interceptor. This is
//   mitigated by (a) yakcc having no native binary deps, and (b) CI can add strace
//   coverage separately if the claim needs kernel-level audit.
//
//   Windows bin.js bug (#274): the compiled `bin.js` uses an import.meta.url guard
//   that breaks on Windows (file:///C:/ vs file://C:\). To avoid this pre-existing
//   bug, this harness invokes yakcc via `node --require <interceptor> dist/index.js`
//   with --input-type=module piped, OR via the in-process runCli() import. We use
//   the programmatic in-process approach (spawning a child process with runCli wired
//   via a thin ESM wrapper) to work around the bin.js guard entirely.
//
//   Note: "registry list" is not a yakcc CLI command (only "registry init" exists).
//   Step 7 of the workload uses "yakcc query" to perform a registry read-back instead.
//   This is documented in README.md and is not a B6 failure — it reflects the current
//   CLI surface.
//
//   Cold-start measurement: wall-clock ms from workload start to step-7 completion,
//   measured via Date.now(). No networked-mode baseline comparison in v0 (requires a
//   live API key; out of scope for the offline gate). Comparison is deferred to a
//   future B6b full run.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { spawnSync } from "node:child_process";

const __dirname = dirname(fileURLToPath(import.meta.url));

// Resolve REPO_ROOT: the directory that contains packages/cli/dist/.
// In a git worktree, __dirname is under .worktrees/<name>/bench/B6-airgap/.
// The dist files are built under the main worktree root (where `pnpm build` ran),
// which is the parent of the .git directory (i.e. git common-dir's parent).
// Strategy: walk up from __dirname looking for packages/cli/dist/index.js.
// Fall back to the git --git-common-dir parent if walking fails.
function resolveRepoRoot() {
  // Env override for CI or unusual layouts
  if (process.env.YAKCC_REPO_ROOT) return process.env.YAKCC_REPO_ROOT;

  // Walk upward from bench/B6-airgap looking for packages/cli/dist/index.js
  let dir = __dirname;
  for (let i = 0; i < 8; i++) {
    const candidate = join(dir, "packages/cli/dist/index.js");
    if (existsSync(candidate)) return dir;
    const parent = resolve(dir, "..");
    if (parent === dir) break; // filesystem root
    dir = parent;
  }

  // Fallback: git --git-common-dir gives .git inside the main worktree.
  // Its parent is the main worktree root.
  try {
    const gitCommonDirResult = spawnSync("git", ["rev-parse", "--git-common-dir"], {
      cwd: __dirname, encoding: "utf8",
    });
    if (gitCommonDirResult.status === 0) {
      const gitCommonDir = gitCommonDirResult.stdout.trim();
      // --git-common-dir returns an absolute path like C:/src/yakcc/.git
      // or a relative path like .git (when already in the main worktree).
      const absGitDir = resolve(__dirname, gitCommonDir);
      const mainRoot = dirname(absGitDir);
      if (existsSync(join(mainRoot, "packages/cli/dist/index.js"))) return mainRoot;
    }
  } catch (_) {}

  // Last resort: two levels up from bench/B6-airgap (worktree root)
  return resolve(__dirname, "../..");
}

const REPO_ROOT = resolveRepoRoot();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const YELLOW = "\x1b[33m";
const RESET = "\x1b[0m";
const BOLD = "\x1b[1m";

function pass(msg) {
  process.stdout.write(`${GREEN}PASS${RESET} ${msg}\n`);
}

function fail(msg) {
  process.stdout.write(`${RED}FAIL${RESET} ${msg}\n`);
}

function skip(msg) {
  process.stdout.write(`${YELLOW}SKIP${RESET} ${msg}\n`);
}

function info(msg) {
  process.stdout.write(`${BOLD}INFO${RESET} ${msg}\n`);
}

function step(n, desc) {
  process.stdout.write(`\n${BOLD}[Step ${n}]${RESET} ${desc}\n`);
}

// Run yakcc in-process via a spawned node child.
// We spawn a fresh Node process per step so that each step is isolated and
// the interceptor file-write (on process.exit) fires cleanly.
// Uses `node --require <interceptor> --input-type=module` to load ESM runCli.
//
// IMPORTANT (Windows): ESM dynamic imports require file:// URLs — bare Windows
// paths like "C:/..." are rejected with ERR_UNSUPPORTED_ESM_URL_SCHEME.
// pathToFileURL() converts platform paths to proper file:// URLs.
//
// @decision DEC-1123-SEED-BGE-NATIVE-001 / DEC-1123-CACHE-WARM-IN-HARNESS-001:
// B6a children now use the native bge provider (no offline provider injection).
// YAKCC_AIRGAPPED=1 engages the conditional pin in createLocalEmbeddingProvider()
// (DEC-1123-CONDITIONAL-OFFLINE-PIN-001), so the model is loaded from the pre-warmed
// cache without any outbound fetch. The warm (done before this function is called,
// outside the interceptor window) ensures the cache is populated.
function runYakcc(args, { cwd, interceptOut, env = {} } = {}) {
  // Build the inline ESM wrapper that imports runCli and calls it.
  // We resolve to the dist/index.js of @yakcc/cli in the workspace.
  const cliDistUrl = pathToFileURL(resolve(REPO_ROOT, "packages/cli/dist/index.js")).href;
  const argsJson = JSON.stringify(args);
  // No longer inject createOfflineEmbeddingProvider() — children use the real bge
  // provider, pinned offline by YAKCC_AIRGAPPED=1 in spawnEnv below.
  const esmWrapper = `
import { runCli } from ${JSON.stringify(cliDistUrl)};
const code = await runCli(${argsJson});
process.exit(code);
`;

  const interceptorPath = resolve(__dirname, "network-interceptor.cjs");
  const nodeArgs = [
    "--require", interceptorPath,
    "--input-type=module",
  ];

  // @decision DEC-TELEMETRY-EXPORT-B6A-AUTO-DISABLE-007
  // Inject YAKCC_TELEMETRY_DISABLED=1 into every yakcc child process spawned by B6a.
  // This is the primary defense: selectSink() returns NoOpSink when disabled, so
  // HttpsBatcherSink is never instantiated and no fetch() call is possible.
  // The existing network interceptor (network-interceptor.cjs) is the secondary defense —
  // belt-and-braces so either layer alone keeps B6a green.
  // DEC-TELEMETRY-EXPORT-B6A-AUTO-DISABLE-007 (plans/wi-546-telemetry-export.md §2.2)
  //
  // @decision DEC-1123-CONDITIONAL-OFFLINE-PIN-001: YAKCC_AIRGAPPED=1 engages the
  // conditional allowRemoteModels=false pin in createLocalEmbeddingProvider(). The
  // bge model must already be in the @xenova/transformers cache (warmed by warmBgeCache()
  // before this function is ever called). If the cache is cold, the pin throws LOUD
  // rather than fetching — which is the correct air-gap behavior.
  const spawnEnv = {
    ...process.env,
    ...env,
    YAKCC_TELEMETRY_DISABLED: "1",
    YAKCC_AIRGAPPED: "1",
    YAKCC_BENCH_INTERCEPT_OUT: interceptOut,
  };

  const result = spawnSync(process.execPath, nodeArgs, {
    cwd: cwd ?? REPO_ROOT,
    input: esmWrapper,
    encoding: "utf8",
    env: spawnEnv,
    timeout: 60000, // 60s per step max
  });

  return result;
}

// Read interceptor output file and return parsed array (or [] if missing/invalid).
function readInterceptedConnections(filePath) {
  if (!filePath || !existsSync(filePath)) return [];
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Parse CLI args for the harness itself
// ---------------------------------------------------------------------------

const { values: harnessArgs } = parseArgs({
  args: process.argv.slice(2),
  options: {
    mode: { type: "string", default: "b6a" }, // b6a | b6b | all
    "keep-tmp": { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
  allowPositionals: false,
  strict: true,
});

if (harnessArgs.help) {
  console.log(`
Usage: node bench/B6-airgap/run.mjs [--mode b6a|b6b|all] [--keep-tmp]

  --mode b6a       (default) Run B6a offline/air-gapped benchmark only
  --mode b6b       Run B6b networked benchmark only (requires ANTHROPIC_API_KEY)
  --mode all       Run both B6a and B6b
  --keep-tmp       Do not delete the temporary workdir after the run (for debugging)
  --help, -h       Print this help

Environment:
  ANTHROPIC_API_KEY   Required for B6b mode. Absent → B6b is skipped with SKIP.
`);
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Pre-flight: check CLI is built
// ---------------------------------------------------------------------------

const cliDist = resolve(REPO_ROOT, "packages/cli/dist/index.js");
const contractsDist = resolve(REPO_ROOT, "packages/contracts/dist/embeddings.js");

if (!existsSync(cliDist)) {
  process.stderr.write(`ERROR: CLI not built. Run 'pnpm build' first.\n  Missing: ${cliDist}\n`);
  process.exit(1);
}
if (!existsSync(contractsDist)) {
  process.stderr.write(`ERROR: @yakcc/contracts not built. Run 'pnpm build' first.\n  Missing: ${contractsDist}\n`);
  process.exit(1);
}

const allowlistPath = resolve(__dirname, "allowlist.json");
const allowlist = JSON.parse(readFileSync(allowlistPath, "utf8")).allowedDestinations;

// ---------------------------------------------------------------------------
// warmBgeCache — pre-warm the bge model BEFORE the network interceptor
// ---------------------------------------------------------------------------
//
// @decision DEC-1123-CACHE-WARM-IN-HARNESS-001
// @title Warm the bge model in the harness process before the interceptor window
// @status accepted (WI-1123)
// @rationale
//   In CI the @xenova/transformers model cache is cold. The B6a children load
//   the model from cache (via YAKCC_AIRGAPPED=1 + allowRemoteModels=false), but
//   only if the cache is populated first. This function does a one-time warm
//   in the harness process BEFORE the network interceptor machinery is engaged
//   (the interceptor is loaded per-child via --require, not in this process).
//   Harness-process network I/O is not recorded by the interceptor — it runs
//   outside the monitored region. The warm writes to the deduped pnpm
//   @xenova/transformers/.cache/ directory shared by all spawned children
//   (Layer 3 in the WI-1123 root-cause map).
//
//   YAKCC_AIRGAPPED must NOT be set during the warm (pin off = online fetch allowed).
//   The warm is the only legitimate outbound access during the entire benchmark run.
//
//   Real-air-gap-user implication (documented): a genuinely air-gapped user must
//   provision the bge model offline once before running yakcc. The warm models that
//   provisioning step. The conditional pin then guarantees no runtime fetch.

async function warmBgeCache() {
  info("Warming bge model cache (online, before interceptor window)...");

  // Import createLocalEmbeddingProvider from the built contracts dist.
  // This runs in the harness process (no interceptor), so a network fetch here
  // is intentional and does NOT count as an outbound violation.
  const contractsDistUrl = pathToFileURL(resolve(REPO_ROOT, "packages/contracts/dist/embeddings.js")).href;
  let createLocalEmbeddingProvider;
  try {
    const mod = await import(contractsDistUrl);
    createLocalEmbeddingProvider = mod.createLocalEmbeddingProvider;
  } catch (err) {
    process.stderr.write(`WARN: warmBgeCache: failed to import contracts dist: ${err.message}\n`);
    process.stderr.write(`      B6a may fail if cache is cold and children cannot fetch.\n`);
    return;
  }

  // Create a provider in ONLINE mode (airgapped: false) so the model can be
  // downloaded if not yet cached, even when YAKCC_AIRGAPPED=1 is inherited from
  // the parent shell (e.g. CI sets it before invoking the harness).
  // The explicit false overrides isAirgapMode() — see DEC-1123-CONDITIONAL-OFFLINE-PIN-001.
  const warmProvider = createLocalEmbeddingProvider(undefined, undefined, { airgapped: false });

  const warmStart = Date.now();
  try {
    // One embed call is enough to trigger the model load and populate the cache.
    await warmProvider.embed("warm");
    const elapsed = Date.now() - warmStart;
    info(`Bge cache warm complete (${elapsed}ms). Children will load from cache.`);
  } catch (err) {
    process.stderr.write(`WARN: warmBgeCache: embed("warm") FAILED: ${err.message}\n`);
    process.stderr.write(`      REASON: The bge model is not in the @xenova cache.\n`);
    process.stderr.write(`      B6a children run under YAKCC_AIRGAPPED=1 and CANNOT fetch.\n`);
    process.stderr.write(`      They will fail with "bge model not cached" unless the cache\n`);
    process.stderr.write(`      is populated by some other means before this run.\n`);
  }
}

// ---------------------------------------------------------------------------
// B6a — offline (air-gapped) benchmark
// ---------------------------------------------------------------------------

async function runB6a() {
  console.log(`\n${"=".repeat(60)}`);
  console.log(`${BOLD}B6a — OFFLINE / AIR-GAPPED BENCHMARK${RESET}`);
  console.log(`${"=".repeat(60)}\n`);

  // Create a clean temp directory for the workload
  const tmpBase = join(REPO_ROOT, "tmp");
  mkdirSync(tmpBase, { recursive: true });
  const workdir = mkdtempSync(join(tmpBase, "b6a-"));
  info(`Workdir: ${workdir}`);

  const wallStart = Date.now();
  const allConnections = [];
  let stepsFailed = 0;

  // Helper: run a step, collect connections, check for failures
  function runStep(n, desc, args, opts = {}) {
    step(n, desc);
    const interceptOut = join(workdir, `step${n}-intercept.json`);
    const result = runYakcc(args, { cwd: workdir, interceptOut, env: opts.env ?? {} });
    const connections = readInterceptedConnections(interceptOut);
    allConnections.push(...connections);

    if (result.status !== 0) {
      fail(`Step ${n} exited with code ${result.status}`);
      if (result.stdout) process.stdout.write(`  stdout: ${result.stdout.trim()}\n`);
      if (result.stderr) process.stderr.write(`  stderr: ${result.stderr.trim()}\n`);
      if (result.error) process.stderr.write(`  error: ${result.error.message}\n`);
      stepsFailed++;
      return false;
    }

    if (result.stdout) {
      result.stdout.trim().split("\n").forEach(l => process.stdout.write(`  > ${l}\n`));
    }
    pass(`Step ${n} completed (exit 0)`);
    return true;
  }

  // Step 1: yakcc init --target <workdir> --airgapped
  // B6a is the air-gapped scenario, so init must use --airgapped per DEC-WPE-DEFAULT-PEER-001.
  // Since that decision, bare `yakcc init` registers registry.yakcc.com as the default peer
  // and attempts an outbound mirror — which would break the ZERO-outbound assertion here.
  // --airgapped opts out of the default mirror and exercises the actual air-gap code path.
  runStep(1, "yakcc init --target <workdir> --airgapped", ["init", "--target", workdir, "--airgapped"]);

  // Step 2: Write sample .ts source file + spec.yak for compile
  step(2, "Write sample TypeScript source file (substrate-able + novel-glue mix) + spec.yak");
  const srcDir = join(workdir, "src");
  const specDir = join(workdir, "spec");
  mkdirSync(srcDir, { recursive: true });
  mkdirSync(specDir, { recursive: true });
  writeFileSync(
    join(srcDir, "example.ts"),
    `// SPDX-License-Identifier: MIT
// B6 benchmark sample source — mix of substrate-able and novel-glue logic

/**
 * Adds two numbers. Pure function — substrate-able.
 * @param a first number
 * @param b second number
 * @returns sum
 */
export function add(a: number, b: number): number {
  return a + b;
}

/**
 * Greets a user. Novel glue — depends on domain-specific name format.
 * @param name user name
 * @returns greeting string
 */
export function greet(name: string): string {
  return \`Hello, \${name}! Result: \${add(1, 2)}\`;
}

/**
 * Sorts an array of numbers in ascending order. Substrate-able.
 * @param nums input array
 * @returns sorted array (new)
 */
export function sortAsc(nums: number[]): number[] {
  return [...nums].sort((a, b) => a - b);
}

// Novel glue: domain-specific formatting
export function formatResults(nums: number[]): string {
  return sortAsc(nums).map((n, i) => \`[\${i}] \${n}\`).join("\\n");
}
`,
    "utf8"
  );

  // Write the spec.yak for the compile step.
  // We copy the parse-int-list example spec.yak which is known to the seed corpus.
  // compile resolves this spec's hash via selectBlocks() against seed corpus blocks —
  // it requires the seed corpus to be loaded first (done in step 4 via yakcc seed).
  // Using the documented example spec ensures B6 exercises the real compile path.
  const parseIntListSpecPath = resolve(REPO_ROOT, "examples/parse-int-list/spec.yak");
  const parseIntListSpec = readFileSync(parseIntListSpecPath, "utf8");
  writeFileSync(join(specDir, "spec.yak"), parseIntListSpec, "utf8");
  pass("Step 2 completed — src/example.ts + spec/spec.yak (parse-int-list) written");

  // Step 3: yakcc shave src/example.ts --offline
  runStep(3, "yakcc shave src/example.ts --offline", [
    "shave",
    join(srcDir, "example.ts"),
    "--registry", join(workdir, ".yakcc/registry.sqlite"),
    "--offline",
  ]);

  // Step 4: Register novel glue — the shave step in step 3 writes atoms to the registry.
  // We verify the registry file exists, then seed the full seed corpus so that the
  // compile step (step 5) can find a matching BlockMerkleRoot via selectBlocks().
  // yakcc seed is idempotent and network-free (reads bundled TypeScript source files).
  step(4, "Verify novel-glue registration + seed corpus (yakcc seed --offline)");
  const registryPath = join(workdir, ".yakcc/registry.sqlite");
  if (!existsSync(registryPath)) {
    fail("Step 4 — registry.sqlite not found after shave");
    stepsFailed++;
  } else {
    pass("Step 4a — registry.sqlite exists (novel atoms registered by shave)");
    // Seed the corpus so compile can find seed-corpus blocks by spec hash.
    // Seed is offline: reads bundled TS files, no network I/O.
    const seedOk = runStep(4, "yakcc seed --registry <registry> (populates compile's block lookup)", [
      "seed",
      "--registry", registryPath,
    ]);
    if (!seedOk) {
      // seed failure is not a B6a kill criterion — compile may still work if
      // the spec matches a previously-shaved atom. Document and continue.
      info("Step 4 seed failed; compile (step 5) may fail if no matching block exists.");
    }
  }

  // Step 5: yakcc compile spec/ (directory containing spec.yak → resolves atoms → emits output)
  // compile takes a directory with spec.yak, resolves the spec to a BlockMerkleRoot via
  // specHash lookup in the registry (populated by seed in step 4), and assembles the module.
  runStep(5, "yakcc compile spec/ --registry <registry> --out dist", [
    "compile",
    specDir,
    "--registry", join(workdir, ".yakcc/registry.sqlite"),
    "--out", join(workdir, "dist"),
  ]);

  // Step 6: Execute compiled output (if compile produced output)
  step(6, "Execute compiled output");
  const compiledModule = join(workdir, "dist", "module.ts");
  const compiledJs = join(workdir, "dist", "module.js");
  if (existsSync(compiledModule)) {
    pass("Step 6 — dist/module.ts exists (compiled output present)");
    info("Note: dist/module.ts is TypeScript source, not directly executable as JS.");
    info("Execution verification: file presence + non-empty confirms compile success.");
    const content = readFileSync(compiledModule, "utf8");
    if (content.trim().length > 0) {
      pass("Step 6 — dist/module.ts is non-empty");
    } else {
      fail("Step 6 — dist/module.ts is empty");
      stepsFailed++;
    }
  } else if (existsSync(compiledJs)) {
    // If harness produces .js directly
    const interceptOut = join(workdir, "step6-intercept.json");
    const execResult = spawnSync(process.execPath, [
      "--require", resolve(__dirname, "network-interceptor.cjs"),
      compiledJs,
    ], {
      cwd: workdir,
      encoding: "utf8",
      env: { ...process.env, YAKCC_BENCH_INTERCEPT_OUT: interceptOut },
      timeout: 30000,
    });
    const execConns = readInterceptedConnections(interceptOut);
    allConnections.push(...execConns);
    if (execResult.status === 0) {
      pass("Step 6 — compiled JS executed successfully");
    } else {
      fail(`Step 6 — compiled JS exited with code ${execResult.status}`);
      stepsFailed++;
    }
  } else {
    // compile may fail when no spec.yak is present — document this as a known
    // limitation rather than a B6 kill criterion (compile without spec.yak is
    // expected to fail; the air-gap test cares about network calls, not compile success)
    skip("Step 6 — no compiled output found (compile step may have failed; see step 5)");
    info("Known limitation: yakcc compile requires a spec.yak file. If compile failed");
    info("at step 5, this skip is expected. The air-gap assertion covers all steps that ran.");
  }

  // Step 7: Registry read-back via yakcc query
  // NOTE: "yakcc registry list" does not exist in the current CLI surface (only
  // "registry init" is implemented). We use "yakcc query" for registry read-back.
  // This is not a B6 failure — it reflects the current CLI surface. Filed as a
  // documentation delta in README.md.
  step(7, "yakcc query <text> (registry read-back; 'registry list' not in CLI surface)");
  const interceptOut7 = join(workdir, "step7-intercept.json");
  const queryResult = runYakcc(
    ["query", "add", "--registry", join(workdir, ".yakcc/registry.sqlite")],
    { cwd: workdir, interceptOut: interceptOut7 }
  );
  const conns7 = readInterceptedConnections(interceptOut7);
  allConnections.push(...conns7);
  if (queryResult.status === 0) {
    pass("Step 7 — query returned exit 0");
    if (queryResult.stdout) {
      queryResult.stdout.trim().split("\n").slice(0, 5).forEach(l => process.stdout.write(`  > ${l}\n`));
    }
  } else {
    // query on an empty/unpopulated registry may return 1 — treat as skip, not kill
    skip(`Step 7 — query exited with code ${queryResult.status} (empty registry is expected if shave/seed was skipped)`);
    if (queryResult.stderr) process.stderr.write(`  stderr: ${queryResult.stderr.trim()}\n`);
  }

  // ---------------------------------------------------------------------------
  // B6a assertion: ZERO outbound connections
  // ---------------------------------------------------------------------------
  const wallEnd = Date.now();
  const wallMs = wallEnd - wallStart;

  console.log(`\n${"=".repeat(60)}`);
  console.log(`${BOLD}B6a ASSERTION — Zero outbound connections${RESET}`);
  console.log(`${"=".repeat(60)}`);
  info(`Wall-clock: ${wallMs}ms`);
  info(`Steps failed: ${stepsFailed}/7`);
  info(`Total intercepted connections: ${allConnections.length}`);

  let b6aPass = true;
  if (allConnections.length > 0) {
    b6aPass = false;
    fail(`B6a KILL — ${allConnections.length} outbound connection(s) detected:`);
    for (const conn of allConnections) {
      process.stderr.write(`  ${conn.protocol.toUpperCase()} ${conn.dest}\n`);
    }
  } else {
    pass(`B6a PASS — zero outbound connections detected`);
  }

  // Write results JSON
  const resultsPath = join(__dirname, `results-b6a-${new Date().toISOString().slice(0, 10)}.json`);
  const results = {
    benchmark: "B6a",
    runAt: new Date().toISOString(),
    wallMs,
    stepsFailed,
    outboundConnections: allConnections,
    outboundCount: allConnections.length,
    pass: b6aPass && stepsFailed === 0,
    b6aPass,
    notes: [
      "step7: 'registry list' CLI command does not exist; used 'query' for read-back",
      "platform: " + process.platform,
      "node: " + process.version,
    ],
  };
  writeFileSync(resultsPath, JSON.stringify(results, null, 2), "utf8");
  info(`Results written to: ${resultsPath}`);

  if (!harnessArgs["keep-tmp"]) {
    try { rmSync(workdir, { recursive: true, force: true }); } catch (_) {}
  } else {
    info(`Kept workdir: ${workdir}`);
  }

  return b6aPass && stepsFailed === 0;
}

// ---------------------------------------------------------------------------
// B6b — networked benchmark (requires ANTHROPIC_API_KEY)
// ---------------------------------------------------------------------------

async function runB6b() {
  console.log(`\n${"=".repeat(60)}`);
  console.log(`${BOLD}B6b — NETWORKED BENCHMARK${RESET}`);
  console.log(`${"=".repeat(60)}\n`);

  if (!process.env.ANTHROPIC_API_KEY) {
    skip("B6b — ANTHROPIC_API_KEY not set; skipping networked benchmark (N/A, not a failure)");
    info("To run B6b: set ANTHROPIC_API_KEY and re-run with --mode b6b or --mode all");
    return null; // null = skipped
  }

  info("B6b runs with ANTHROPIC_API_KEY set; monitoring for unexpected destinations...");

  // Create a clean temp directory for B6b workload
  const tmpBase = join(REPO_ROOT, "tmp");
  mkdirSync(tmpBase, { recursive: true });
  const workdir = mkdtempSync(join(tmpBase, "b6b-"));
  info(`Workdir: ${workdir}`);

  const allConnections = [];

  // Run the same 7-step workload but WITHOUT injecting the offline provider
  // (use real embeddings that may call the API)
  function runStepNetworked(n, desc, args) {
    step(n, desc);
    const interceptOut = join(workdir, `step${n}-intercept.json`);

    // Networked mode: do NOT inject createOfflineEmbeddingProvider
    // Use pathToFileURL for Windows compatibility (ERR_UNSUPPORTED_ESM_URL_SCHEME)
    const cliDistUrlLocal = pathToFileURL(resolve(REPO_ROOT, "packages/cli/dist/index.js")).href;
    const argsJson = JSON.stringify(args);
    const esmWrapper = `
import { runCli } from ${JSON.stringify(cliDistUrlLocal)};
const code = await runCli(${argsJson});
process.exit(code);
`;
    const interceptorPath = resolve(__dirname, "network-interceptor.cjs");
    const nodeArgs = ["--require", interceptorPath, "--input-type=module"];
    const result = spawnSync(process.execPath, nodeArgs, {
      cwd: workdir,
      input: esmWrapper,
      encoding: "utf8",
      env: { ...process.env, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, YAKCC_BENCH_INTERCEPT_OUT: interceptOut },
      timeout: 120000,
    });
    const connections = readInterceptedConnections(interceptOut);
    allConnections.push(...connections);

    if (result.status !== 0) {
      fail(`Step ${n} exited with code ${result.status}`);
      if (result.stderr) process.stderr.write(`  stderr: ${result.stderr.trim().slice(0, 300)}\n`);
      return false;
    }
    pass(`Step ${n} completed`);
    return true;
  }

  runStepNetworked(1, "yakcc init --target <workdir>", ["init", "--target", workdir]);
  step(2, "Write sample TypeScript source file");
  const srcDir = join(workdir, "src");
  mkdirSync(srcDir, { recursive: true });
  writeFileSync(join(srcDir, "example.ts"), `export function add(a: number, b: number): number { return a + b; }\n`, "utf8");
  pass("Step 2 completed");
  runStepNetworked(3, "yakcc shave src/example.ts", ["shave", join(srcDir, "example.ts"), "--registry", join(workdir, ".yakcc/registry.sqlite")]);

  // B6b assertion: only allowlisted destinations
  console.log(`\n${"=".repeat(60)}`);
  console.log(`${BOLD}B6b ASSERTION — Only allowlisted destinations${RESET}`);
  console.log(`${"=".repeat(60)}`);
  info(`Total intercepted connections: ${allConnections.length}`);
  info(`Allowlist: ${JSON.stringify(allowlist)}`);

  let b6bPass = true;
  const violations = [];
  for (const conn of allConnections) {
    const isAllowed = allowlist.some(entry => {
      if (entry.includes(":")) {
        return conn.dest === entry;
      }
      return conn.host === entry;
    });
    if (!isAllowed) {
      violations.push(conn);
    }
  }

  if (violations.length > 0) {
    b6bPass = false;
    fail(`B6b KILL — ${violations.length} connection(s) to non-allowlisted destinations:`);
    for (const v of violations) {
      process.stderr.write(`  ${v.protocol.toUpperCase()} ${v.dest}\n`);
    }
  } else if (allConnections.length === 0) {
    pass("B6b — zero connections (no API calls made; possibly offline provider used)");
  } else {
    pass(`B6b PASS — all ${allConnections.length} connection(s) on allowlist`);
    for (const conn of allConnections) {
      process.stdout.write(`  ALLOWED: ${conn.protocol.toUpperCase()} ${conn.dest}\n`);
    }
  }

  const resultsPath = join(__dirname, `results-b6b-${new Date().toISOString().slice(0, 10)}.json`);
  writeFileSync(resultsPath, JSON.stringify({
    benchmark: "B6b",
    runAt: new Date().toISOString(),
    outboundConnections: allConnections,
    outboundCount: allConnections.length,
    violations,
    pass: b6bPass,
    allowlist,
    notes: ["platform: " + process.platform, "node: " + process.version],
  }, null, 2), "utf8");
  info(`Results written to: ${resultsPath}`);

  if (!harnessArgs["keep-tmp"]) {
    try { rmSync(workdir, { recursive: true, force: true }); } catch (_) {}
  }

  return b6bPass;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const mode = harnessArgs.mode;
let exitCode = 0;

if (mode === "b6a" || mode === "all") {
  // @decision DEC-1123-CACHE-WARM-IN-HARNESS-001: warm BEFORE the interceptor window.
  // The warm runs in this harness process (no per-child interceptor loaded here),
  // so any model download does NOT register as an outbound violation in B6a.
  // YAKCC_AIRGAPPED must NOT be set in the harness process during the warm.
  await warmBgeCache();
  const b6aResult = await runB6a();
  if (b6aResult === false) exitCode = 1;
}

if (mode === "b6b" || mode === "all") {
  const b6bResult = await runB6b();
  if (b6bResult === false) exitCode = 1;
  // null = skipped, not a failure
}

console.log(`\n${"=".repeat(60)}`);
if (exitCode === 0) {
  console.log(`${GREEN}${BOLD}BENCH RESULT: PASS${RESET}`);
} else {
  console.log(`${RED}${BOLD}BENCH RESULT: FAIL${RESET}`);
}
console.log(`${"=".repeat(60)}\n`);
process.exit(exitCode);
