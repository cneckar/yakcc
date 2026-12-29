// SPDX-License-Identifier: Apache-2.0
//
// bench/B29-growth-p1/measure.mjs
//
// #2793 P1, measurement first (the steward, 16:45 UTC 12-28 on #1667): what the growth loop does
// today. The code real agent sessions wrote is shaved, session by session in a fixed order, into
// one fresh local registry that starts as a user's does (`yakcc init --local`, the starter pack).
// Before each session is shaved, its task is looked up against the registry as the sessions before
// it left it. After, each root it adds is checked for admission and run through the duplicate
// check. Nothing is sent anywhere: the registry is in `local` mode and every process runs with
// YAKCC_AIRGAP=1.
//
// Usage: node bench/B29-growth-p1/measure.mjs [--work <dir>] [--out results/run.json] [--select-only]
//          [--pack-budget]
//   (after `pnpm -r --filter '!@yakcc/website' build`)

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const BIN = join(REPO, "packages", "cli", "dist", "bin.js");
const SP = join(REPO, "bench", "starter-pack");
const { values } = parseArgs({
  options: {
    work: { type: "string" },
    out: { type: "string" },
    "select-only": { type: "boolean" },
    // Admit as the starter pack does (200 calls), as the 12-28 results were.
    "pack-budget": { type: "boolean" },
    // P1's contribution path (#2793): only an admitted root with no equivalent stored enters.
    promote: { type: "boolean" },
    // The second run (README): set 4's sessions join, by the same rule.
    "with-set-4": { type: "boolean" },
  },
});
const work = resolve(values.work ?? join(HERE, "tmp"));

// ---------------------------------------------------------------------------------------------
// The sessions: fixed by this rule before anything runs (README, "Which sessions").
// ---------------------------------------------------------------------------------------------

/** The sets whose rows carry each session's final `solution.ts` as `code`, and how many tasks each gives. */
export const SETS = [
  { set: "B18", dir: "B18-claude-code-session", tasks: "B14-module-reuse/tasks.mjs", take: 4 },
  { set: "B25", dir: "B25-held-out-lift", tasks: "B25-held-out-lift/tasks.mjs", take: 4 },
  { set: "B26", dir: "B26-held-out-2", tasks: "B26-held-out-2/tasks.mjs", take: 4 },
  { set: "B27", dir: "B27-held-out-3", tasks: "B27-held-out-3/tasks.mjs", take: 3 },
];

/** Set 4, which joins in the second run (`--with-set-4`): 4 tasks, as B18, B25 and B26 give. */
export const SET_4 = {
  set: "B28",
  dir: "B28-held-out-4",
  tasks: "B28-held-out-4/tasks.mjs",
  take: 4,
};

const rank = (id) => createHash("sha256").update(`p1:${id}`).digest("hex");

/** Code the agent wrote: the session passed, fetched nothing, and its file is not a served bundle. */
export function agentWrote(r) {
  return (
    typeof r.code === "string" &&
    r.code.trim() !== "" &&
    r.pass === true &&
    !(Array.isArray(r.fetched) && r.fetched.length > 0) &&
    !/the published package's own code/.test(r.code)
  );
}

export async function selectSessions(repo = REPO, sets = SETS) {
  const firsts = [];
  const seconds = [];
  for (const s of sets) {
    const { tasks } = await import(pathToFileURL(join(repo, "bench", s.tasks)).href);
    const files = execFileSync(
      "git",
      ["ls-files", `bench/${s.dir}/results/*.jsonl`, `bench/${s.dir}/results/**/*.jsonl`],
      { cwd: repo, encoding: "utf8" },
    )
      .trim()
      .split("\n")
      .filter(Boolean)
      .sort();
    const rows = [];
    for (const f of files)
      for (const [line, text] of readFileSync(join(repo, f), "utf8").split("\n").entries()) {
        if (!text.trim()) continue;
        let r;
        try {
          r = JSON.parse(text);
        } catch {
          continue;
        }
        if (agentWrote(r)) rows.push({ ...r, from: `${f}:${line + 1}` });
      }
    const ids = [...new Set(rows.map((r) => r.task))]
      .filter((id) => tasks.some((t) => t.id === id))
      .sort((a, b) => rank(`${s.set}/${a}`).localeCompare(rank(`${s.set}/${b}`)))
      .slice(0, s.take);
    for (const id of ids) {
      const task = tasks.find((t) => t.id === id);
      const of = rows.filter((r) => r.task === id);
      const a = of[0];
      // The second: the other arm if one passed with written code, else another seed, else the next row.
      const b =
        of.find((r) => r.arm !== a.arm) ??
        of.find((r) => r.seed !== a.seed) ??
        of.find((r) => r !== a);
      if (b === undefined) continue;
      const pick = (r) => ({
        set: s.set,
        task: id,
        rank: rank(`${s.set}/${id}`),
        arm: r.arm,
        seed: r.seed,
        model: r.model,
        from: r.from,
        code: r.code,
        spec: task.spec,
        cases: task.cases,
        fit: task.class === undefined ? "fit" : task.class,
      });
      firsts.push(pick(a));
      seconds.push(pick(b));
    }
  }
  const byRank = (x, y) => x.rank.localeCompare(y.rank);
  return [...firsts.sort(byRank), ...seconds.sort(byRank)].map((s, i) => ({
    ...s,
    n: i + 1,
    pkg: `s${String(i + 1).padStart(2, "0")}-${s.set.toLowerCase()}-${s.task}`,
  }));
}

/** The need as the held-out harnesses state it: the spec's first sentence, less "Write `…` that". */
export const needOf = (spec) =>
  spec
    .replace(/^Write `[^`]*` that /, "")
    .split(/\.\s/)[0]
    .trim();

// ---------------------------------------------------------------------------------------------

const sessions = await selectSessions(REPO, values["with-set-4"] ? [...SETS, SET_4] : SETS);
if (values["select-only"]) {
  for (const s of sessions)
    console.log(
      `${s.pkg}  ${s.arm} seed ${s.seed} ${s.model}  ${s.code.split("\n").length} lines  ${s.from}`,
    );
  process.exit(0);
}

const env = { ...process.env, YAKCC_AIRGAP: "1" };
/**
 * The experiment's admission (the steward's agreement of 19:45 UTC 12-28 on #1667): the calls the
 * differential may draw against the session's own module, where the pack draws 200. The floor of 50
 * exercising calls is the pack's. A run with `--pack-budget` admits as the pack does.
 */
const BUDGET = 2000;
/** The most tests an admitted root keeps: a sample of its agreed calls, balanced across answers. */
const STORED_TESTS = 200;
const ts = createRequire(join(REPO, "packages", "cli", "package.json"))("typescript");
const { strictTypeScript } = await import(
  pathToFileURL(join(REPO, "packages", "duc", "dist", "index.js")).href
);
const { surfaceSource, differentialParams, checkAgainstDeclaration } = await import(
  pathToFileURL(join(SP, "surface.mjs")).href
);
const { machineCheck } = await import(pathToFileURL(join(SP, "machine.mjs")).href);

rmSync(work, { recursive: true, force: true });
const project = join(work, "project");
mkdirSync(project, { recursive: true });
execFileSync("git", ["init", "-q"], { cwd: project });
const init = spawnSync(process.execPath, [BIN, "init", "--local", "--skip-hooks"], {
  cwd: project,
  env,
  encoding: "utf8",
});
if (init.status !== 0) throw new Error(`init: ${init.stderr || init.stdout}`);
const registryPath = join(project, ".yakcc", "registry.sqlite");
const toolEnv = { ...env, YAKCC_REGISTRY_PATH: registryPath };
const yakcc = (args, cwd = project) =>
  spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    env: toolEnv,
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
const firstLine = (s) => (s ?? "").trim().split("\n")[0]?.slice(0, 240);

/** One MCP tool call, in its own process with the project as its directory, as the server makes it. */
function tool(name, args) {
  const script = `
    const { ${name} } = await import(${JSON.stringify(pathToFileURL(join(REPO, "packages", "mcp-registry", "dist", "tools", name === "makeLookupTool" ? "lookup.js" : "check-duplicates.js")).href)});
    const out = await ${name}().handler(${JSON.stringify(args)}, undefined);
    process.stdout.write(JSON.stringify(out.map((c) => c.text ?? "").join("\\n")));`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: project,
    env: toolEnv,
    encoding: "utf8",
    timeout: 300_000,
    maxBuffer: 1 << 28,
  });
  try {
    return JSON.parse(run.stdout);
  } catch {
    return `ERROR ${firstLine(run.stderr) ?? run.status}`;
  }
}

/**
 * What enters the registry from one session (P1, #2793): the package's catalog rows and behavior
 * fingerprints cut down to `ids`, the roots promoted. Those two are what a later lookup and
 * duplicate check read (`listRootNames`, `listBehavior`), so a root left out cannot be found,
 * reused or matched. Its graph stays stored, content-addressed, for the roots whose closures call it.
 */
function promote(pkg, ids) {
  const script = `
    const { openRegistry } = await import(${JSON.stringify(pathToFileURL(join(REPO, "packages", "registry", "dist", "index.js")).href)});
    const [path, pkg, ids] = JSON.parse(process.argv[1]);
    const keep = new Set(ids);
    const reg = await openRegistry(path);
    try {
      const rows = await reg.listRootNames(pkg);
      await reg.replaceRootNames(pkg, rows.filter((r) => keep.has(r.id)));
      const [fragment] = (await reg.listBehavior?.(pkg)) ?? [];
      const entries = fragment === undefined ? [] : JSON.parse(fragment.entries);
      const kept = entries.filter((e) => keep.has(e.id));
      if (fragment !== undefined)
        await reg.replaceBehavior(pkg, kept.length === 0 ? null : { ...fragment, entries: JSON.stringify(kept) });
      const after = await reg.listRootNames(pkg);
      process.stdout.write(JSON.stringify({ catalog: [rows.length, after.length], behavior: [entries.length, kept.length] }));
    } finally {
      await reg.close();
    }`;
  const run = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", script, JSON.stringify([registryPath, pkg, ids])],
    { cwd: project, env: toolEnv, encoding: "utf8", timeout: 300_000 },
  );
  try {
    return JSON.parse(run.stdout);
  } catch {
    return { error: firstLine(run.stderr) ?? String(run.status) };
  }
}

/**
 * The tests an admitted root keeps: its agreed calls (the differential's log, each call's arguments
 * and outcome), each call once, at most STORED_TESTS, taken in turn from each distinct outcome so
 * the most common one cannot fill the set (#2774, #2797). In the order the calls were made.
 */
function storedTests(log) {
  const byOutcome = new Map();
  const seen = new Set();
  for (const [args, outcome] of log) {
    if (seen.has(args)) continue;
    seen.add(args);
    if (!byOutcome.has(outcome)) byOutcome.set(outcome, []);
    byOutcome.get(outcome).push({ args, outcome });
  }
  const groups = [...byOutcome.values()];
  const tests = [];
  for (let i = 0; tests.length < STORED_TESTS; i++) {
    const before = tests.length;
    for (const g of groups) if (i < g.length && tests.length < STORED_TESTS) tests.push(g[i]);
    if (tests.length === before) break;
  }
  return tests;
}

/**
 * Whether the stored root `twin` agrees with `root` on `root`'s stored tests (`agree.mjs`): the
 * twin's emitted closure, emitted here when this run did not already emit it, run on each test.
 */
function agreeOnTests(root, twin) {
  const dirOf = (id) => join(work, "emit", id.replace(/[^\w.-]+/g, "_"));
  const closure = join(dirOf(twin), "a", "closure.ts");
  if (!existsSync(closure)) {
    const e = yakcc(["emit", twin, "--target", "ts", "-o", join(dirOf(twin), "a")]);
    if (e.status !== 0) return { used: 0, agreed: 0, why: "the twin does not emit" };
  }
  const run = spawnSync(
    process.execPath,
    [join(HERE, "agree.mjs"), join(dirOf(root), "tests.json"), closure, twin.split("#").at(-1)],
    { encoding: "utf8", timeout: 120_000, env },
  );
  try {
    return JSON.parse(run.stdout.trim().split("\n").at(-1));
  } catch {
    return { used: 0, agreed: 0, why: firstLine(run.stderr) || "no result" };
  }
}

/** The differential (and the machine stage) in its own process, as emit-check.mjs runs it. */
function differential(file, name, closure, params, extraEnv) {
  const args = [join(SP, "differential.mjs"), file, name, closure];
  if (params !== undefined) args.push(params);
  const run = spawnSync(process.execPath, args, {
    encoding: "utf8",
    timeout: values["pack-budget"] ? 120_000 : 900_000,
    maxBuffer: 1 << 30,
    env: {
      ...env,
      ...(values["pack-budget"] ? {} : { YAKCC_DIFFERENTIAL_RUNS: String(BUDGET) }),
      ...extraEnv,
      YAKCC_DIFFERENTIAL_LOG: "1",
    },
  });
  if (run.error !== undefined) return { ok: false, why: `did not finish: ${run.error.code}` };
  try {
    return JSON.parse(run.stdout.trim().split("\n").at(-1));
  } catch {
    return { ok: false, why: firstLine(run.stderr) || "no result" };
  }
}

/**
 * The session's own module as a user's published one: solution.js and its declaration beside it.
 * Every top-level function is declared, with the types the agent wrote (declaration emit leaves out
 * a function the module does not export, and a helper's types are the agent's as much as solve's).
 * The session's examples, the four the lookup is given, are its test file, as a package's tests are
 * where the differential finds its examples (differential.mjs `examples()`).
 */
function publish(dir, code, examples) {
  const pub = join(dir, "pub");
  const src = join(dir, "declared");
  mkdirSync(pub, { recursive: true });
  mkdirSync(src, { recursive: true });
  writeFileSync(
    join(src, "solution.ts"),
    code.replace(/^(?!export\b)((?:async\s+)?function\b|const\b|let\b)/gm, "export $1"),
  );
  mkdirSync(join(pub, "test"), { recursive: true });
  writeFileSync(
    join(pub, "test", "examples.test.js"),
    `import { solve } from "../solution.js";\n${examples.map((e) => `solve(${e.args.map((a) => JSON.stringify(a)).join(", ")});`).join("\n")}\n`,
  );
  const program = ts.createProgram([join(src, "solution.ts")], {
    declaration: true,
    outDir: pub,
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
    skipLibCheck: true,
    noEmitOnError: false,
  });
  program.emit();
  writeFileSync(join(pub, "package.json"), '{"type":"module"}\n');
  return pub;
}

/** Each top-level function's declared parameter types, from the session's own TypeScript. */
function paramTypesOf(code) {
  const sf = ts.createSourceFile("solution.ts", code, ts.ScriptTarget.Latest, true);
  const out = new Map();
  for (const st of sf.statements) {
    const fns = [];
    if (ts.isFunctionDeclaration(st) && st.name) fns.push([st.name.text, st]);
    if (ts.isVariableStatement(st))
      for (const d of st.declarationList.declarations)
        if (
          ts.isIdentifier(d.name) &&
          d.initializer &&
          (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))
        )
          fns.push([d.name.text, d.initializer]);
    for (const [name, f] of fns)
      out.set(
        name,
        f.parameters.map((q) => (q.type ? q.type.getText(sf) : "unknown")),
      );
  }
  return out;
}

/** Root ids a text names, by package: the sessions' own (`sNN-…`) and the starter pack's. */
const sessionRootsIn = (text) => [...new Set(text.match(/\bs\d\d-[\w-]+\/[\w./-]+#[\w$]+/g) ?? [])];

const results = [];
for (const s of sessions) {
  const dir = join(project, "sessions", s.pkg);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "solution.ts"), s.code);
  const need = needOf(s.spec);
  const examples = s.cases.slice(0, 4);
  const row = {
    n: s.n,
    pkg: s.pkg,
    set: s.set,
    task: s.task,
    class: s.fit,
    arm: s.arm,
    seed: s.seed,
    model: s.model,
    from: s.from,
    lines: s.code.split("\n").length,
  };

  // 1. The lookup, before this session's code is in the registry.
  const looked = tool("makeLookupTool", { need, examples });
  row.lookup = {
    decision: /Decision\s*[—-]\s*(\w+)/.exec(looked)?.[1] ?? "?",
    sessionRoots: sessionRootsIn(looked),
    sameTaskEarlier: sessionRootsIn(looked).some((r) =>
      r.replace(/^s\d\d-/, "").startsWith(`${s.set.toLowerCase()}-${s.task}/`),
    ),
    text: looked.slice(0, 4000),
  };

  // 2. The shave.
  const t0 = Date.now();
  const shave = yakcc(["shave", dir, "--registry", registryPath]);
  row.shave = {
    status: shave.status,
    ms: Date.now() - t0,
    summary: (shave.stdout.match(/^\s*(atoms|stored|roots):.*$/gm) ?? []).map((l) => l.trim()),
    error: shave.status === 0 ? undefined : firstLine(shave.stderr || shave.stdout),
  };
  let roots = [];
  try {
    roots = JSON.parse(yakcc(["roots", s.pkg, "--json", "--all"]).stdout);
  } catch {}
  row.roots = roots.length;
  row.exported = roots.filter((r) => r.exported).length;

  // 3. Each root: admission, then the duplicate check (which records equivalent and near links).
  const pub = publish(dir, s.code, examples);
  const params = paramTypesOf(s.code);
  row.perRoot = [];
  for (const r of roots) {
    const rootId = `${s.pkg}/${r.id}`;
    const one = { root: rootId, name: r.name, exported: r.exported };
    row.perRoot.push(one);
    const out = join(work, "emit", rootId.replace(/[^\w.-]+/g, "_"));
    const emit = (d) => yakcc(["emit", rootId, "--target", "ts", "-o", d]);
    const first = emit(join(out, "a"));
    const admit = () => {
      if (first.status !== 0)
        return { stage: "emit", why: firstLine(first.stderr || first.stdout) };
      const text = readFileSync(join(out, "a", "closure.ts"), "utf8");
      const again = emit(join(out, "b"));
      if (again.status !== 0 || readFileSync(join(out, "b", "closure.ts"), "utf8") !== text)
        return { stage: "deterministic", why: "a second emit differs" };
      if (/^\s*import\b/m.test(text))
        return { stage: "imports", why: firstLine(text.match(/^\s*import\b.*$/m)?.[0]) };
      let typed;
      try {
        typed = strictTypeScript(text);
      } catch (e) {
        return { stage: "strict", why: String(e.message).slice(0, 240) };
      }
      const file = join(pub, r.id.replace(/\.ts#.*$/, ".js"));
      const surface = surfaceSource({
        pkgRoot: pub,
        pkgName: s.pkg,
        version: "0.0.0",
        file,
        name: r.name,
        contractTyped: true,
        work,
      });
      if (surface.signature === undefined)
        return { stage: "untyped surface", why: "no declaration of it" };
      const against = checkAgainstDeclaration(
        typed,
        r.name,
        surface.signature,
        join(out, "declared.ts"),
      ).error;
      if (against !== undefined)
        return { stage: "untyped surface", why: String(against).slice(0, 240) };
      const params = differentialParams(surface.signature);
      const agrees = differential(file, r.name, join(out, "a", "closure.ts"), params);
      one.exercised = agrees.exercised;
      one.calls = agrees.log?.length;
      if (agrees.loadable === false) return { stage: "not loadable", why: agrees.why };
      if (!agrees.ok) {
        const exercise = agrees.exercised !== undefined && /^exercised by/.test(agrees.why ?? "");
        return {
          stage: exercise ? "exercise" : "differential",
          why: [agrees.why, agrees.counterexample].filter(Boolean).join(": ").slice(0, 240),
        };
      }
      const machine = machineCheck((e) =>
        differential(file, r.name, join(out, "a", "closure.ts"), params, e),
      );
      if (!machine.ok) return { stage: "machine", why: machine.why.slice(0, 240) };
      const tests = storedTests(agrees.log ?? []);
      writeFileSync(join(out, "tests.json"), `${JSON.stringify(tests, null, 1)}\n`);
      one.tests = tests.length;
      one.answers = new Set(tests.map((t) => t.outcome)).size;
      return undefined;
    };
    const refused = admit();
    one.admitted = refused === undefined;
    if (refused !== undefined) one.refused = refused;

    // As an agent calls it: the function's declared parameter types, and the task's examples for `solve`.
    const dup = tool("makeCheckDuplicatesTool", {
      code: s.code,
      name: r.name,
      paramTypes: params.get(r.name) ?? [],
      description: need,
      ...(r.name === "solve" ? { examples } : {}),
      root: r.graphRoot,
    });
    let parsed;
    try {
      parsed = JSON.parse(dup);
    } catch {
      parsed = undefined;
    }
    const neighbors = (parsed?.neighbors ?? []).map((n) => ({
      id: `${n.pkg ?? ""}${n.pkg ? "/" : ""}${n.id ?? ""}`,
      verdict: n.verdict,
      agreed: n.agreed,
      ran: n.ran,
    }));
    one.duplicates = {
      error: parsed === undefined ? dup.slice(0, 300) : parsed.error,
      neighbors: neighbors.filter((n) => n.verdict === "equivalent" || n.verdict === "near"),
      recorded: parsed?.recorded?.recorded?.length ?? parsed?.recorded?.length ?? 0,
      raw: parsed === undefined ? undefined : dup.slice(0, 3000),
    };
  }

  // 4. With --promote, what enters (P1, #2793): an admitted root whose duplicate check ran and
  // found no equivalent already stored, other than itself. A root with one is linked to it (the
  // check recorded the link) and is not added as a twin; a refused one is listed with its stage.
  // An equivalent counts only if it also agrees with the root on every one of the root's own
  // stored tests that can be run (the steward's condition, 22:45 12-28): the duplicate check
  // probes with its own inputs, which can miss the answers that tell two functions apart.
  if (values.promote) {
    for (const p of row.perRoot) {
      p.equivalents = [];
      let twin;
      for (const n of p.duplicates.neighbors) {
        if (n.verdict !== "equivalent" || n.id === p.root || !p.admitted) continue;
        const a = agreeOnTests(p.root, n.id);
        p.equivalents.push({ id: n.id, ...a });
        if (a.used > 0 && a.agreed === a.used) {
          twin = n;
          break;
        }
      }
      p.promoted = p.admitted && p.duplicates.error === undefined && twin === undefined;
      if (!p.promoted)
        p.notPromoted = !p.admitted
          ? `refused at ${p.refused.stage}`
          : p.duplicates.error !== undefined
            ? "the duplicate check did not run"
            : `equivalent to ${twin.id}`;
    }
    row.promote = promote(
      s.pkg,
      row.perRoot.filter((p) => p.promoted).map((p) => p.root.slice(s.pkg.length + 1)),
    );
  }
  results.push(row);
  console.log(
    JSON.stringify({
      n: row.n,
      pkg: row.pkg,
      lookup: row.lookup.decision,
      earlier: row.lookup.sessionRoots.length,
      sameTask: row.lookup.sameTaskEarlier,
      roots: row.roots,
      admitted: row.perRoot.filter((p) => p.admitted).length,
      refused: row.perRoot.filter((p) => p.refused).map((p) => `${p.name}:${p.refused.stage}`),
      dupErrors: row.perRoot
        .filter((p) => p.duplicates.error)
        .map((p) => `${p.name}:${String(p.duplicates.error).slice(0, 80)}`),
      dups: row.perRoot.flatMap((p) =>
        p.duplicates.neighbors.map((n) => `${p.name}~${n.id}:${n.verdict}`),
      ),
      ...(row.promote ? { promote: row.promote } : {}),
    }),
  );
}

writeFileSync(
  resolve(values.out ?? join(HERE, "results", "run.json")),
  `${JSON.stringify({ commit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO, encoding: "utf8" }).trim(), sessions: results }, null, 1)}\n`,
);
