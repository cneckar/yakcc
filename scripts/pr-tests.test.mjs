/**
 * Tests for scripts/pr-tests.mjs (#2131): the tests a change selects, one case per watch rule, and
 * the rules that select by name. Pure: the package test lists and the files present are given.
 *
 * Run: node --test scripts/pr-tests.test.mjs (pr-tests selects it when either file changes).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LARGE_SELECTION,
  LARGE_SELECTION_HEAP_MB,
  WATCHES,
  importedPaths,
  packageImports,
  pkgOf,
  reexportsOf,
  selectTests,
  shardArg,
  shardOf,
  testCommand,
} from "./pr-tests.mjs";

/** A repository with these test files; every path named exists. */
const TESTS = {
  "packages/duc": [
    "packages/duc/src/lift.test.ts",
    "packages/duc/src/branch-line-form.test.ts",
    "packages/duc/src/exits.test.ts",
    "packages/duc/src/line-form.test.ts",
    "packages/duc/src/line-form-leniency.test.ts",
    "packages/duc/src/line-form-wide.test.ts",
    "packages/duc/src/operations.test.ts",
    "packages/duc/src/runtime-inventory.test.ts",
    "packages/duc/src/raise-c-zlib.test.ts",
    "packages/duc/src/atoms-libc.test.ts",
    "packages/duc/src/atoms-icu-case.test.ts",
    "packages/duc/src/atoms-runtime.test.ts",
    "packages/duc/src/atoms-v8.test.ts",
  ],
  "packages/compile": ["packages/compile/src/emit-root.test.ts"],
  "packages/hooks-claude-code": ["packages/hooks-claude-code/test/system-prompt.test.ts"],
};
const ALL = new Set([...Object.values(TESTS).flat(), "scripts/pr-tests.test.mjs"]);
const select = (changed, prBody = "") => {
  const { selected } = selectTests(new Set(changed), {
    prBody,
    testsOf: (pkg) => TESTS[pkg] ?? [],
    exists: (f) => ALL.has(f),
  });
  return [...selected.values()].flatMap((s) => [...s]).sort();
};

const SHAPE = [
  "packages/compile/src/emit-root.test.ts",
  "packages/duc/src/branch-line-form.test.ts",
  "packages/duc/src/exits.test.ts",
  "packages/duc/src/line-form-leniency.test.ts",
  "packages/duc/src/line-form.test.ts",
];

test("a change to the lift, the canonical form or an emitter runs the shape tests (#2131)", () => {
  for (const f of [
    "packages/duc/src/lift.ts",
    "packages/duc/src/lift-loops.ts",
    "packages/duc/src/canonical.ts",
    "packages/duc/src/emit-ts.ts",
    "packages/duc/src/emit-closure.ts",
  ]) {
    const got = select([f]);
    for (const t of SHAPE) assert.ok(got.includes(t), `${f} selects ${t}`);
    // Not the wide corpus (100 s), and not a heavy suite.
    assert.ok(!got.includes("packages/duc/src/line-form-wide.test.ts"));
    assert.ok(!got.includes("packages/duc/src/raise-c-zlib.test.ts"));
  }
  // A test of the lift is a test, not the lift: it selects itself only.
  assert.deepEqual(select(["packages/duc/src/lift.test.ts"]), ["packages/duc/src/lift.test.ts"]);
});

test("the earlier watch rules still select their tests", () => {
  // (And the runtime's stored atoms, what raising it gives: #2153 Step A.)
  assert.deepEqual(select(["packages/duc/runtime/yk.c"]), [
    "packages/duc/src/atoms-runtime.test.ts",
    "packages/duc/src/runtime-inventory.test.ts",
  ]);
  for (const f of ["packages/duc/src/root.ts", "packages/duc/src/atoms/math-roots.ts"])
    assert.ok(select([f]).includes("packages/duc/src/operations.test.ts"), f);
  assert.deepEqual(select(["docs/decisions/DEC-V3-DISCOVERY-D4-001.md"]), [
    "packages/hooks-claude-code/test/system-prompt.test.ts",
  ]);
});

test("a change to the selection runs its own tests, with node:test", () => {
  assert.deepEqual(select(["scripts/pr-tests.mjs"]), ["scripts/pr-tests.test.mjs"]);
  assert.equal(pkgOf("scripts/pr-tests.test.mjs"), "scripts");
});

test("the starter pack's differential runs its test of the test (#2348)", () => {
  const t = "bench/starter-pack/differential.test.mjs";
  const { selected } = selectTests(new Set(["bench/starter-pack/differential.mjs"]), {
    testsOf: () => [],
    exists: (f) => f === t,
  });
  assert.deepEqual([...(selected.get("scripts") ?? [])], [t]);
  assert.equal(pkgOf(t), "scripts");
});

test("by name: a source file's tests, and tests named in the PR", () => {
  assert.ok(
    select(["packages/duc/src/operations.ts"]).includes("packages/duc/src/operations.test.ts"),
  );
  assert.deepEqual(select(["docs/README.md"], "Tests: packages/duc/src/raise-c-zlib.test.ts"), [
    "packages/duc/src/raise-c-zlib.test.ts",
  ]);
  assert.deepEqual(select(["docs/README.md"]), []);
});

test("every watched test exists in the repository", async () => {
  const { existsSync } = await import("node:fs");
  const { join, dirname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  for (const w of WATCHES) for (const t of w.tests) assert.ok(existsSync(join(root, t)), t);
});

test("a change to the C front end runs the shaved libraries' text checks, not V8's or the heavy suites", () => {
  assert.deepEqual(select(["packages/duc/src/raise-c.ts"]), [
    "packages/duc/src/atoms-icu-case.test.ts",
    "packages/duc/src/atoms-libc.test.ts",
    "packages/duc/src/atoms-runtime.test.ts",
    "packages/duc/src/operations.test.ts",
  ]);
});

test("a change to the shave's statement records runs the CLI's catalog test", () => {
  const { selected } = selectTests(new Set(["packages/shave/src/names/root-graphs.ts"]), {
    testsOf: () => [],
    exists: () => true,
  });
  const got = [...selected.values()].flatMap((t) => [...t]);
  assert.ok(got.includes("packages/cli/src/commands/package-catalog.test.ts"));
  assert.ok(got.includes("packages/cli/src/commands/emit-keys.test.ts"));
});

test("a change to the lift runs the backends' corpus, the forms it lifts and the round trip", () => {
  const { selected } = selectTests(new Set(["packages/duc/src/lift.ts"]), {
    testsOf: () => [],
    exists: () => true,
  });
  const got = [...selected.values()].flatMap((t) => [...t]);
  for (const t of [
    "packages/duc/src/function-forms.test.ts",
    "packages/duc/src/corpus-lowering.test.ts",
    "packages/compile/src/emit-roundtrip.test.ts",
  ])
    assert.ok(got.includes(t), t);
  // An emitter's change does not pay for them.
  const emit = selectTests(new Set(["packages/duc/src/emit-ts.ts"]), {
    testsOf: () => [],
    exists: () => true,
  });
  const emitted = [...emit.selected.values()].flatMap((t) => [...t]);
  assert.ok(!emitted.includes("packages/duc/src/corpus-lowering.test.ts"));
});

test("a change to the lift or the TypeScript emitter runs lift-semantics", () => {
  for (const f of ["packages/duc/src/lift.ts", "packages/duc/src/emit-ts.ts"]) {
    const { selected } = selectTests(new Set([f]), { testsOf: () => [], exists: () => true });
    const got = [...selected.values()].flatMap((t) => [...t]);
    assert.ok(got.includes("packages/duc/src/lift-semantics.test.ts"), f);
  }
});

test("a change to the embedding loader or the model's cache runs the tests that load the model", () => {
  for (const f of [
    "packages/contracts/src/embeddings.ts",
    "packages/contracts/src/embedding-model-copy.ts",
  ]) {
    const { selected } = selectTests(new Set([f]), { testsOf: () => [], exists: () => true });
    const got = [...selected.values()].flatMap((t) => [...t]);
    for (const t of [
      "packages/mcp-registry/src/tools/resolve.retrieval-quality.test.ts",
      "packages/discovery-search/src/embedder.parity.test.ts",
      "packages/cli/src/commands/bootstrap.bge-roundtrip.test.ts",
      "packages/cli/src/commands/bootstrap.verify-memory.test.ts",
    ])
      assert.ok(got.includes(t), `${f} -> ${t}`);
  }
});

test("in duc, registry, contracts, compile and shave, a changed source selects the package's tests that import it (#1667 12-27 04:10)", () => {
  const files = {
    "packages/duc/src/store.test.ts":
      'import { liftAtom } from "./lift.js";\nimport { x } from "./store.js";',
    "packages/duc/src/other.test.ts": 'import { y } from "./lift-loops.js";',
    "packages/duc/src/raise-c-zlib.test.ts": 'import { liftAtom } from "./lift.js";',
    "packages/duc/test/deep.test.ts": 'const m = await import("../src/lift.js");',
    "packages/mcp-registry/src/a.test.ts": 'import { liftAtom } from "../../duc/src/lift.js";',
    "packages/registry/src/b.test.ts": 'import { open } from "./db";',
  };
  const tests = {
    "packages/duc": Object.keys(files).filter((f) => f.startsWith("packages/duc/")),
    "packages/mcp-registry": ["packages/mcp-registry/src/a.test.ts"],
    "packages/registry": ["packages/registry/src/b.test.ts"],
  };
  const pick = (changed) => {
    const { selected, why } = selectTests(new Set(changed), {
      testsOf: (pkg) => tests[pkg] ?? [],
      exists: (f) => f in files,
      readFile: (f) => files[f],
    });
    return { got: [...selected.values()].flatMap((s) => [...s]).sort(), why };
  };
  const { got, why } = pick(["packages/duc/src/lift.ts"]);
  assert.ok(got.includes("packages/duc/src/store.test.ts"));
  assert.equal(why.get("packages/duc/src/store.test.ts"), "imports src/lift.ts");
  assert.ok(got.includes("packages/duc/test/deep.test.ts"));
  // Another module whose name starts the same is not this one.
  assert.ok(!got.includes("packages/duc/src/other.test.ts"));
  // The heavy suites still run only when changed or named.
  assert.ok(!got.includes("packages/duc/src/raise-c-zlib.test.ts"));
  // A package outside the five is not searched by path.
  assert.ok(!got.includes("packages/mcp-registry/src/a.test.ts"));
  // An import without an extension resolves too.
  assert.ok(pick(["packages/registry/src/db.ts"]).got.includes("packages/registry/src/b.test.ts"));
});

test("a changed source of a foundation package selects the tests of other packages that import it through the package's name (#1667 12-27 22:10)", () => {
  const files = {
    "packages/shave/package.json": JSON.stringify({ exports: { ".": "./dist/index.js" } }),
    "packages/contracts/package.json": JSON.stringify({
      exports: { ".": "./dist/index.js", "./source-extract": "./dist/source-extract.js" },
    }),
    "packages/shave/src/index.ts": [
      'export { moduleImplementations, type Rec } from "./names/root-graphs.js";',
      'export {\n  slice as cut,\n  sliceAll,\n} from "./universalize/slicer.js";',
      'export type { Card } from "./intent/types.js";',
      "export function shave() {}",
    ].join("\n"),
    "packages/contracts/src/index.ts": 'export { hash } from "./hash.js";',
    // Names the file through the entry.
    "packages/federation/src/a.test.ts":
      'import { moduleImplementations as mi, shave } from "@yakcc/shave";',
    // Names another file of the entry.
    "packages/federation/src/b.test.ts": 'import { cut } from "@yakcc/shave";',
    // Only types: nothing runs.
    "packages/federation/src/c.test.ts": 'import type { Rec } from "@yakcc/shave";',
    // The whole module: every file the entry re-exports.
    "packages/cli/src/d.test.ts": 'import * as s from "@yakcc/shave";',
    // A subpath is its own file.
    "packages/cli/src/e.test.ts": 'import { extract } from "@yakcc/contracts/source-extract";',
    // A package outside the five is not followed.
    "packages/cli/src/f.test.ts": 'import { x } from "@yakcc/mcp-registry";',
    "packages/shave/src/raise-c-x.test.ts": 'import { moduleImplementations } from "@yakcc/shave";',
  };
  const tests = {
    "packages/federation": [
      "packages/federation/src/a.test.ts",
      "packages/federation/src/b.test.ts",
      "packages/federation/src/c.test.ts",
    ],
    "packages/cli": [
      "packages/cli/src/d.test.ts",
      "packages/cli/src/e.test.ts",
      "packages/cli/src/f.test.ts",
    ],
    "packages/shave": [],
    "packages/contracts": [],
  };
  const pick = (changed) =>
    [
      ...selectTests(new Set(changed), {
        testsOf: (pkg) => tests[pkg] ?? [],
        exists: (f) => f in files,
        readFile: (f) => {
          if (!(f in files)) throw new Error(`no ${f}`);
          return files[f];
        },
        packages: Object.keys(tests),
      }).selected.values(),
    ]
      .flatMap((x) => [...x])
      .sort();
  assert.deepEqual(pick(["packages/shave/src/names/root-graphs.ts"]), [
    "packages/cli/src/d.test.ts",
    "packages/federation/src/a.test.ts",
  ]);
  assert.deepEqual(pick(["packages/shave/src/universalize/slicer.ts"]), [
    "packages/cli/src/d.test.ts",
    "packages/federation/src/b.test.ts",
  ]);
  // A name the entry defines selects on a change to the entry.
  assert.ok(pick(["packages/shave/src/index.ts"]).includes("packages/federation/src/a.test.ts"));
  assert.deepEqual(pick(["packages/contracts/src/source-extract.ts"]), [
    "packages/cli/src/e.test.ts",
  ]);
  assert.deepEqual(pick(["packages/contracts/src/hash.ts"]), []);
});

test("reexportsOf and packageImports read names, aliases and whole-module imports, and leave types out", () => {
  const re = reexportsOf(
    "packages/shave/src/index.ts",
    'export { a, b as c, type T } from "./x.js";\nexport type { U } from "./u.js";\nexport * from "./all.js";',
  );
  assert.deepEqual(Object.fromEntries(re), {
    a: "packages/shave/src/x",
    c: "packages/shave/src/x",
    "*": ["packages/shave/src/all"],
  });
  assert.deepEqual(
    packageImports(
      'import { a as b, type T, c } from "@yakcc/duc";\nimport type { U } from "@yakcc/duc";\nimport d from "@yakcc/registry";\nconst m = await import("@yakcc/shave");',
    ),
    [
      { spec: "@yakcc/duc", names: ["a", "c"] },
      { spec: "@yakcc/registry", names: null },
      { spec: "@yakcc/shave", names: null },
    ],
  );
});

test("a change under shave's names selects the CLI emit tests that shave a fixture, found by scanning (#1667 12-27 22:10)", () => {
  const files = {
    "packages/cli/src/commands/emit-keys.test.ts": 'import { shave } from "./shave.js";',
    "packages/cli/src/commands/emit-new.test.ts": "import { shave } from './shave.js';",
    // An emit test that shaves nothing.
    "packages/cli/src/commands/emit-atom.test.ts": 'import { emitAtom } from "./emit-atom.js";',
    // A test that shaves but is not an emit test.
    "packages/cli/src/commands/query.test.ts": 'import { shave } from "./shave.js";',
    "packages/compile/src/emit-root.test.ts": "",
    "packages/compile/src/emit-roundtrip.test.ts": "",
  };
  const { selected } = selectTests(new Set(["packages/shave/src/names/static-data.ts"]), {
    testsOf: (pkg) => Object.keys(files).filter((f) => f.startsWith(`${pkg}/`)),
    exists: (f) => f in files,
    readFile: (f) => files[f],
  });
  assert.deepEqual([...(selected.get("packages/cli") ?? [])].sort(), [
    "packages/cli/src/commands/emit-keys.test.ts",
    "packages/cli/src/commands/emit-new.test.ts",
  ]);
  assert.deepEqual([...(selected.get("packages/compile") ?? [])].sort(), [
    "packages/compile/src/emit-root.test.ts",
    "packages/compile/src/emit-roundtrip.test.ts",
  ]);
});

test("a change to duc's lifter or emitters selects the CLI emit tests that shave a fixture (#1667 12-31 10:40)", () => {
  const files = {
    // Imports no duc file the change touches: it reaches them through the CLI's emit (#2877).
    "packages/cli/src/commands/emit-strict.test.ts":
      'import { strictDiagnostics } from "@yakcc/duc";\nimport { shave } from "./shave.js";',
    "packages/cli/src/commands/emit-atom.test.ts": 'import { emitAtom } from "./emit-atom.js";',
  };
  const opts = {
    testsOf: (pkg) => Object.keys(files).filter((f) => f.startsWith(`${pkg}/`)),
    exists: (f) => f in files,
    readFile: (f) => files[f],
  };
  for (const f of ["packages/duc/src/lift.ts", "packages/duc/src/emit-ts-readable.ts"]) {
    const { selected } = selectTests(new Set([f]), opts);
    assert.deepEqual(
      [...(selected.get("packages/cli") ?? [])],
      ["packages/cli/src/commands/emit-strict.test.ts"],
    );
  }
  // A test of duc, a stored atom, a fixture: not the lifter or an emitter.
  for (const f of [
    "packages/duc/src/lift.test.ts",
    "packages/duc/src/atoms/math.ts",
    "packages/duc/src/__fixtures__/runtime-library.ts",
  ]) {
    const { selected } = selectTests(new Set([f]), opts);
    assert.equal(selected.get("packages/cli"), undefined, f);
  }
});

test("any change to duc's sources selects every test of the shave, and a duc test or fixture does not (#1667 01-01 02:02)", () => {
  const files = {
    // Imports no duc file: it reaches the lift through the shave's own sources (#2904).
    "packages/shave/src/names/literal-operators.test.ts":
      'import { moduleImplementations } from "./module-implementations.js";',
    "packages/shave/src/index.test.ts": 'import { shave } from "./index.js";',
  };
  const opts = {
    testsOf: (pkg) => Object.keys(files).filter((f) => f.startsWith(`${pkg}/`)),
    exists: (f) => f in files,
    readFile: (f) => files[f],
  };
  const all = Object.keys(files).sort();
  for (const f of [
    "packages/duc/src/lift.ts",
    "packages/duc/src/const-assign.ts",
    "packages/duc/src/atoms/v8-bigint-0.ts",
    "packages/duc/src/readable/names.ts",
  ]) {
    const { selected } = selectTests(new Set([f]), opts);
    assert.deepEqual([...(selected.get("packages/shave") ?? [])].sort(), all, f);
  }
  for (const f of [
    "packages/duc/src/lift.test.ts",
    "packages/duc/src/lift.props.test.ts",
    "packages/duc/src/__fixtures__/runtime-library.ts",
    "packages/duc/src/x/__fixtures__/a.ts",
    "packages/duc/src/types.d.ts",
    "packages/duc/README.md",
    "packages/duc/scripts/test262-known.json",
  ]) {
    const { selected } = selectTests(new Set([f]), opts);
    assert.equal(selected.get("packages/shave"), undefined, f);
  }
});

test("a change to the pack's readable rows, their script or the admitted roots runs the readable mark's test (#1667 12-31 14:26)", () => {
  for (const f of [
    "bench/starter-pack/readable.json",
    "bench/starter-pack/readable.mjs",
    "bench/starter-pack/admitted.json",
  ]) {
    const { selected } = selectTests(new Set([f]), { testsOf: () => [], exists: () => true });
    const got = [...selected.values()].flatMap((s) => [...s]);
    assert.deepEqual(got, ["bench/starter-pack/readable-mark.test.mjs"], f);
  }
});

test("importedPaths resolves a test's relative imports to repository paths without extension", () => {
  assert.deepEqual(
    [
      ...importedPaths(
        "packages/duc/src/a/x.test.ts",
        'import "./y.js";\nexport * from "../z";\nrequire("../../p/q.mjs")',
      ),
    ].sort(),
    ["packages/duc/p/q", "packages/duc/src/a/y", "packages/duc/src/z"],
  );
});

test("a package's large selection runs with two workers, each fork's heap capped; a small one and the scripts as before (#2738, #2763)", () => {
  const files = (n) => Array.from({ length: n }, (_, i) => `packages/duc/src/t${i}.test.ts`);
  const [cmd, small, smallEnv] = testCommand("packages/duc", files(3));
  assert.equal(cmd, "npx");
  assert.deepEqual(small, ["vitest", "run", "src/t0.test.ts", "src/t1.test.ts", "src/t2.test.ts"]);
  assert.deepEqual(smallEnv, {});
  const [, large, largeEnv] = testCommand("packages/duc", files(LARGE_SELECTION + 1));
  assert.deepEqual(large.slice(0, 3), ["vitest", "run", "--maxWorkers=2"]);
  assert.equal(large.length, LARGE_SELECTION + 4);
  assert.deepEqual(largeEnv, { NODE_OPTIONS: `--max-old-space-size=${LARGE_SELECTION_HEAP_MB}` });
  // Two forks and vitest's own process inside a 16 GB runner.
  assert.ok(
    3 * LARGE_SELECTION_HEAP_MB <= 16 * 1024 + 2048 && 2 * LARGE_SELECTION_HEAP_MB < 14 * 1024,
  );
  const [, atLimit, atLimitEnv] = testCommand("packages/duc", files(LARGE_SELECTION));
  assert.equal(atLimit.includes("--maxWorkers=2"), false);
  assert.deepEqual(atLimitEnv, {});
  assert.deepEqual(testCommand("scripts", ["scripts/b.test.mjs", "scripts/a.test.mjs"]), [
    "node",
    ["--test", "scripts/a.test.mjs", "scripts/b.test.mjs"],
    {},
  ]);
});

test("the selection in parts: every n-th file in path order, together the selection, none in two (#2763)", () => {
  const duc = Array.from(
    { length: 97 },
    (_, i) => `packages/duc/src/t${String(i).padStart(2, "0")}.test.ts`,
  );
  const selected = new Map([
    ["packages/duc", new Set(duc)],
    ["packages/cli", new Set(["packages/cli/src/a.test.ts", "packages/cli/src/b.test.ts"])],
    ["scripts", new Set(["scripts/pr-tests.test.mjs"])],
  ]);
  const flat = (m) => [...m.values()].flatMap((s) => [...s]);
  const one = shardOf(selected, 1, 2);
  const two = shardOf(selected, 2, 2);
  const all = [...flat(one), ...flat(two)].sort();
  assert.deepEqual(all, flat(selected).sort());
  assert.equal(new Set(all).size, all.length);
  // Path order: packages/cli/src/a, packages/cli/src/b, packages/duc/src/t00, … , scripts/….
  assert.deepEqual([...one.get("packages/cli")], ["packages/cli/src/a.test.ts"]);
  assert.deepEqual([...two.get("packages/cli")], ["packages/cli/src/b.test.ts"]);
  assert.equal(one.get("packages/duc").size, 49);
  assert.equal(two.get("packages/duc").size, 48);
  assert.ok(one.get("packages/duc").has("packages/duc/src/t00.test.ts"));
  assert.ok(two.get("packages/duc").has("packages/duc/src/t01.test.ts"));
  // A part with nothing of a package leaves the package out.
  assert.deepEqual([...shardOf(new Map([["scripts", new Set(["scripts/x.test.mjs"])]]), 2, 2)], []);
  assert.deepEqual(flat(shardOf(selected, 1, 1)).sort(), flat(selected).sort());
  assert.throws(() => shardOf(selected, 3, 2), /1 <= i <= n/);
  assert.throws(() => shardOf(selected, 0, 2), /1 <= i <= n/);
  assert.deepEqual(shardArg(["node", "pr-tests.mjs", "--shard", "2/2"]), [2, 2]);
  assert.equal(shardArg(["node", "pr-tests.mjs"]), undefined);
  assert.throws(() => shardArg(["node", "pr-tests.mjs", "--shard", "half"]), /takes i\/n/);
});
