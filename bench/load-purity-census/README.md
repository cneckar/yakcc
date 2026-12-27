# Load-time purity census

A held-out test of the shave's load-time purity rules (the steward, #2128, 01:00 UTC 2026-12-21).
Every rule of #2250 and #2258 was written from statements in validator, a B10 task. This census
asks whether each rule fires anywhere else.

## The packages, drawn before any was shaved

`draw.mjs` writes `list.json`: 20 npm packages whose built entry names `_interopRequireDefault` or
`_interopRequireWildcard` (Babel-style CommonJS), taken in order of dependents, excluding every
package B10 uses.

- **Order of dependents:** `npmTopDependents` of `npm-high-impact@1.14.0`, packages sorted by most
  dependents first (from ecosyste.ms's crawl of the npm registry; npm no longer serves the list).
- **B10's packages:** every package in `bench/B10-import-replacement/package-lock.json`.
- **Built entry:** the latest version's `exports["."]` (`require`, then `node`, then `default`),
  else `main`, else `index.js`, resolved as Node resolves a CommonJS file.

Of the first 230 ranked packages, 20 qualify; 188 have an entry naming neither helper, 15 have no
built entry (types and CLIs), 7 are B10's. `list.json` keeps every package looked at with why it
was taken or passed over.

## The decision, fixed before any number exists

- Per rule (each numbered rule of #2250 and #2258 separately): in how many of the 20 packages it
  discharges at least one load-time statement, and how many statements.
- Overall: of all load-time statements in the 20 packages' required modules, how many are shown to
  have no effect, and how many modules become droppable.
- A rule that fires in **fewer than 2 of the 20** packages is removed from the shave, and B10 is
  rerun without it. A rule that fires in 2 or more stays. No rule is added or widened during the
  census.
- Each package's own check runs on the sliced emit: its exports load, and one call returns what the
  unsliced package returns.

## Results (2026-12-21)

`census.mjs` wrote `census.json`; `check.mjs` wrote `check.json`.

### Per rule

A unit discharges a statement when the statement has no effect with every rule on, and has one with that unit alone off.

| Unit | Packages (of 20) | Statements | In | Decision |
|---|---:|---:|---|---|
| `interop-default` | 3 | 69 | sass-loader, less-loader, eslint-plugin-flowtype | stays |
| `interop-wildcard` | 0 | 0 | none | **removed**; back on 12-27, decided by soundness ([DEC-SHAVE-INTEROP-WILDCARD-001](../../docs/decisions/DEC-SHAVE-INTEROP-WILDCARD-001.md)) |
| `table-loop` | 0 | 0 | none | **removed** |
| `new-set` | 3 | 5 | webpack-dev-server, antd, eslint-plugin-flowtype | stays |
| `object-keys` | 2 | 2 | antd, eslint-plugin-flowtype | stays |
| `string-concat` | 0 | 0 | none | **removed** |
| `string-plus` | 1 | 1 | eslint-plugin-flowtype | **removed**; two literals are static data from 12-27 ([DEC-SHAVE-STATIC-DATA-001](../../docs/decisions/DEC-SHAVE-STATIC-DATA-001.md)) |
| `array-concat` | 0 | 0 | none | **removed** |
| `regexp-source` | 0 | 0 | none | **removed** |
| `new-regexp` | 0 | 0 | none | **removed** |
| `ecma-global` | 0 | 0 | none | **removed** |
| `exports-chain` | 5 | 112 | webpack-dev-server, babel-preset-env, sass-loader, antd, less-loader | stays |
| `literal-call` | 0 | 0 | none | **removed** |
| `pure-iife` | 0 | 0 | none | **removed** |

Ten units fire in fewer than 2 of the 20 packages and are removed from the shave, with B10 rerun without them (see the B10 README: validator ships 511 of 511 again). Both units of #2258 are among them. Four stay; `PURITY_RULES` names them, and `YAKCC_PURITY_OFF` still turns each off.

### Overall

778 modules required from the 20 built entries; 11015 top-level statements (1 module stored whole). With the 14 units on, against all 14 off:

- statements shown to have no effect: 7246 → 7435 (+189, 1.7%);
- droppable modules: 53 → 88 of 778.

| Package | Modules | Statements | No effect, off → on | Droppable, off → on | Units firing |
|---|---:|---:|---|---|---|
| babel-preset-es2015@6.24.1 | 1 | 56 | 30 → 30 | 0 → 0 | none |
| webpack-dev-server@6.4.1 | 8 | 185 | 131 → 136 | 1 → 2 | new-set 3, exports-chain 2 |
| babel-preset-env@1.7.0 | 7 | 92 | 60 → 61 | 2 → 3 | exports-chain 1 |
| sass-loader@17.2.0 | 3 | 67 | 51 → 54 | 0 → 0 | interop-default 1, exports-chain 2 |
| babel-jest@30.5.2 | 1 | 1 | 0 → 0 | 0 → 0 | none |
| babel-preset-react@6.24.1 | 1 | 13 | 7 → 7 | 0 → 0 | none |
| antd@6.7.4 | 649 | 8976 | 5676 → 5783 | 19 → 48 | new-set 1, object-keys 1, exports-chain 105 |
| babel-preset-stage-0@6.24.1 | 1 | 11 | 6 → 6 | 0 → 0 | none |
| babel-plugin-transform-runtime@6.23.0 | 2 | 10 | 8 → 8 | 1 → 1 | none |
| less-loader@13.1.3 | 3 | 43 | 31 → 34 | 0 → 0 | interop-default 1, exports-chain 2 |
| eslint-plugin-jest@29.18.2 | 1 | 21 | 13 → 13 | 0 → 0 | none |
| enzyme@3.11.0 | 14 | 428 | 314 → 314 | 0 → 0 | none |
| babel-register@6.26.0 | 2 | 61 | 42 → 42 | 0 → 0 | none |
| babel-plugin-transform-object-rest-spread@6.26.0 | 1 | 7 | 6 → 6 | 0 → 0 | none |
| babel-preset-stage-2@6.24.1 | 1 | 13 | 7 → 7 | 0 → 0 | none |
| tsup@9.0.0 | 5 | 206 | 177 → 177 | 1 → 1 | none |
| clean-webpack-plugin@4.0.0 | 1 | 9 | 8 → 8 | 0 → 0 | none |
| eslint-plugin-flowtype@8.0.3 | 74 | 784 | 668 → 738 | 29 → 33 | interop-default 67, new-set 1, object-keys 1, string-plus 1 |
| @babel/polyfill@7.12.1 | 2 | 21 | 3 → 3 | 0 → 0 | none |
| babel-plugin-transform-class-properties@6.24.1 | 1 | 11 | 8 → 8 | 0 → 0 | none |

### The check

Each package's exports load, and one call returns what the unsliced package returns: the sliced emit with every rule on, and, where it differs from the package, the same with every rule off. It runs only where a unit fires. Elsewhere the records, and so the emit, are the same either way.

| Package | Verdict | Why |
|---|---|---|
| webpack-dev-server@6.4.1 | emit refused | error: the closure is not closed: 1 hole(s): require("schema-utils") (unlinked, in 04a5adec3382) /   hole: require("schema-utils") in 956de3077985fe6a25f8a8b1f9 |
| babel-preset-env@1.7.0 | no root the package exposes in its entry |  |
| sass-loader@17.2.0 | pass | 1 root; exports load and are the same; `loader()` gives the same |
| antd@6.7.4 | shave refused | staged/antd/node_modules/@ant-design/icons: timed out (20 min) |
| less-loader@13.1.3 | emit refused | error: ts: module_48965a771b29: the operation "Closure#0e67cc94d1a82614" has no TypeScript form |
| eslint-plugin-flowtype@8.0.3 | emit does not load | Cannot find module 'eslint/package.json' |

The check runs end to end in one of the six packages where a unit fires, sass-loader, and passes there. The other five stop at limits that are not the rules': an emit gap (less-loader: a closure with no TypeScript form), a dependency still unlinked after it is shaved (webpack-dev-server: schema-utils), a peer dependency the emit does not link (eslint-plugin-flowtype: eslint), no root the package exposes (babel-preset-env), and a dependency whose shave took longer than 20 minutes (antd: @ant-design/icons). So the check shows no rule firing wrongly, on the little it reaches. It does not show they are right where it could not run.

## The emit path on the 20 (2026-12-21, after the removals)

### The call, shaped like each package's use (from 2026-12-21, 12:57 UTC)

The steward changed the measurement (#2128): two modules that throw the same `TypeError` on an empty call have not been shown to do the same work. Each of the 19 packages now gets one call shaped like its use, written once in `uses.mjs` before the rerun and not changed to make a package pass. A fix is still never written for one of the 19 by name.

- **A Babel 6 plugin or preset:** babel-core 6's `transform` of one small input with it, and the output code compared. That covers es2015, react, stage-0, stage-2, env (targets `node: "4"`), transform-runtime, object-rest-spread and class-properties.
- **babel-register:** registered, then a file it compiles is required; the hook is undone after.
- **babel-jest:** `createTransformer().process` of one file, through @babel/core 7.
- **A loader:** called with a webpack loader context on one small source; for sass-loader with `sass`, for less-loader with `less`.
- **A plugin:** constructed and applied as its README's first example does. clean-webpack-plugin (`dry: true`) is applied to a compiler that records the hooks it taps. webpack-dev-server is made from options and a real webpack compiler, and not started.
- **An ESLint plugin:** one rule run by ESLint's `Linter` on one input; eslint-plugin-jest under ESLint 9, eslint-plugin-flowtype under ESLint 8.
- **antd:** a `Button` rendered to static markup with React 18.
- **tsup:** `defineConfig` of its README's config.
- **enzyme:** which of `shallow`, `mount` and `configure` are functions. It does not load in Node 22.

What a use needs beside the package (babel-core, sass, less, eslint, webpack, React) is pinned in `uses.mjs` and installed with it. Each side's call runs in a worker thread of its own, which loads that side fresh, so a use that changes global state, such as babel-register's hook, does not reach the other side. A call that has not returned after 120 s is ended and recorded as a timeout. The first preview of es2015 spun forever: a lifter fault, fixed separately. Each use was run on the real package before any emit was compared, and returns a value there, not an error; enzyme, which does not load, is the exception.

Three columns from now on. Only the first is the count:
- **runs the same:** the call returns the same value on both sides;
- **same only on a thrown error:** both throw the same error, which is what the four starred passes below were;
- **fails:** with its group.

By the steward's reading on the old call, the count was 2 of 19 plus four that matched on an error.

The steward's step 2 (#2128, 03:55 UTC 2026-12-21). `check.mjs --path` takes every package, whether a rule fires in it or not, through the emit path with the slicing rules as they stand. The steps: shaved; a root its entry exposes; `yakcc emit` of it; the emitted module loads; its use-shaped call (`uses.mjs`) returns what the package's returns. Each package's verdict is the first step that fails (`emit-path.json`). No fix was made while measuring, and no call was changed for a package. The rows are from main at c395835f (the use-shaped calls, after cneckar/yakcc#2340), except clean-webpack-plugin, re-measured at f000fd9c after the two lift fixes it needed (cneckar/yakcc#2354, cneckar/yakcc#2359).

**3 of the 19 in scope run the same** (re-measured at c454b2fc with cneckar/yakcc#2391, which refuses at the emit an atom shaved from sloppy-mode source that does something whose meaning differs by mode). **It was 10.** The seven that left, and antd and tsup, are now refused by that rule: each names its atom and the operation.

| Column | Count | Packages |
|---|---:|---|
| **Runs the same** | **3** | sass-loader, less-loader (the emitted loader compiles the same CSS); babel-plugin-transform-runtime (babel-core 6's output through the emitted plugin equals the package's) |
| Same only on a thrown error | 0 | |
| Fails | 16 | the groups below |
| Out of scope | 1 | @babel/polyfill: its entry exports nothing, so there is nothing to emit and call; its use is its load |

| Group (cause) | Packages | Which |
|---|---:|---|
| An atom from sloppy-mode source does something whose meaning differs by mode, and the emit, which is strict, refuses it (cneckar/yakcc#2391) | 12 | Mostly core-js 2 and lodash, which Babel 6 and others ship. A write to a member of a value that may be a primitive or frozen: core-js's `core[name]` (babel-preset-react, babel-preset-stage-0, babel-plugin-transform-object-rest-spread, babel-plugin-transform-class-properties) and `O[P]` (babel-preset-stage-2), lodash's `value[symToStringTag]` (babel-preset-es2015), antd's `t.__proto__`, tsup's `paths[i]`, clean-webpack-plugin's `options[m]`, eslint-plugin-flowtype's `this.__wrapped__`. Or `this` read in a function: babel-preset-env, babel-register. Each is a real difference |
| A `require` with a computed specifier stays a hole | 1 | eslint-plugin-jest (its rules read from a directory listing). Genuinely dynamic, and stays a refusal |
| The emit refuses a closure that reads its file's `__filename` | 1 | webpack-dev-server |
| No roots: the entry is one wrapper call, a bundler's bootstrap | 1 | babel-jest |
| The package itself does not load in Node 22 | 1 | enzyme (a dependency's subpath is not in its `exports`) |

Before cneckar/yakcc#2391 (main at c395835f, and f000fd9c for clean-webpack-plugin) the count was 10: babel-preset-es2015, babel-preset-react, babel-preset-stage-0, babel-preset-stage-2, babel-plugin-transform-object-rest-spread, babel-plugin-transform-class-properties and clean-webpack-plugin also ran the same. antd and tsup met the 20-minute shave limit then; both shave within it now (cneckar/yakcc#2363). babel-preset-env, babel-register and eslint-plugin-flowtype stopped earlier, at a computed `require`.

What moved the count from the 12:57 reading (2 of 19):
- **General lifter bugs this set found**, which no B10 package hit:
  - a closure capturing a `for` header's `var` (cneckar/yakcc#2322);
  - a top-level `for (var …)` header's names (cneckar/yakcc#2334);
  - a loop body's `var` read after the loop (cneckar/yakcc#2340), which made es2015's emit spin forever;
  - a `continue` from a `catch` across a `switch` (cneckar/yakcc#2354);
  - a for-in key reassigned in a `try` (cneckar/yakcc#2359).
- **Emit:** a `finally` that jumps (cneckar/yakcc#2325), and a module atom with two records (cneckar/yakcc#2327).
- **The use-shaped calls themselves.** The Babel plugins that matched only on a thrown error now run babel-core's transform, and match.

Since the first measure: Babel's anonymous `exports.default = function …` is named after its file (NAMES_VERSION 6) and gets a root of its own. Four packages had read as "the emitted module reads `exports`": that was a bare read of `exports.default`, because the function had no graph. Of those four, babel-plugin-transform-runtime now passes; babel-register, babel-plugin-transform-object-rest-spread and babel-plugin-transform-class-properties now stop at an unlinked `require`.

A `require` made inside a function is its module's (#2128): a module record's table lists every `require("…")` in the module's text, nested functions' included (esutils' `lib/utils.js`, an IIFE of requires, had an empty table), and a function of a CommonJS module rooted outside it (Babel's `exports.default = function () { … require(…) … }`) calls its module's `require`, which the module's loader gives it; a target with no loader refuses it. After cneckar/yakcc#2292, eslint-plugin-jest stops at a `require` whose specifier is computed (its rules directory, read by name), which stays a hole.

An installed package is read as Node loads it (#2128, cneckar/yakcc#2307): the `main` and `exports` its manifest names, and all of its build output when it has no `exports` (any file can then be required by its path). schema-utils (a `bin/` beside its `dist/`), ajv and ajv-keywords (their TypeScript beside `dist/`) and `ajv/dist/standalone` had no module for what a `require` named after they were shaved; with that, webpack-dev-server reaches the `__filename` refusal and babel-preset-env's `caniuse-lite` subpath links. An unlinked `require` of a package with no module in the registry makes `yakcc emit` print the package to install and shave.

A package whose entry exports no root now gets a reason from `yakcc shave` (`no exported root in <entry>: …`), and an entry that exports nothing is out of the emit path's scope (the steward, 06:15).

B10's bars are measured on 15 tasks whose packages emit. Of the 19 held-out packages in scope, 3 emit and run the same on a call shaped like their use (10 before cneckar/yakcc#2391, which refuses sloppy-mode atoms that differ by mode).
