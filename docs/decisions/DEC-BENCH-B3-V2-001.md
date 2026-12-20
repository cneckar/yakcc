# DEC-BENCH-B3-V2-001: B3 v2 measures reuse where there is something to reuse, and harm where there is not

Status: **accepted** by the owner, 2026-12-16 (#2089). Steps 1 to 3 below (choosing repositories,
choosing tasks, classing them) look at no catalog and run no session, and are done and committed
before any session runs.

## The case

B3 ran twice on 36 of this repository's own tasks: 0 hits, KILL met (#1666, #2000). Run 2's own
classing says why the number cannot answer the question asked of it: 26 of 36 tasks had nothing to
reuse, 7 wanted a sibling pattern copied, 3 an existing function. The corpus is compiler
maintenance in one unusual repository; the bars are hit rates by category over every task; and the
edit hook it measured makes no lookup on 89–92% of edits. A library of general-purpose modules has
nothing to offer most of that work, so a zero there says little about ordinary engineering, and a
non-zero would have said little more.

B3 v2 asks two questions, with two denominators:

1. **Capture.** Where real work has something a library could supply, does a session with yakcc
   end with a module it fetched still in place, called, and the work done?
2. **No harm.** Where it has nothing, does yakcc cost no more and break nothing?

## Decision

### 1. Repositories, picked by a rule fixed here

Six public application repositories on GitHub, picked in this order, the first six that pass every
check:

- the GitHub search `language:TypeScript stars:>=500 pushed:>=2026-09-13 archived:false
  license:mit license:apache-2.0`, sorted by stars, descending, read as it stands on the day step 1
  runs (the date and the result list are committed);
- an **application**, not a library: its root `package.json` is `"private": true`, or has no
  `main`, `module`, `exports` or `bin`, and the repository publishes nothing to npm under its name;
- not this repository, and not a fork, a template, a monorepo of libraries, or a list of examples
  (a repository whose `apps/` or root holds one deployable application passes; one whose top
  directories are separate example projects does not);
- at least 50 pull requests merged in the 365 days before the cutoff;
- at its newest merged commit, `pnpm install` / `npm ci` / `yarn install --frozen-lockfile` (by
  lockfile) succeeds in the bench container, and the test command in `package.json` runs to an end
  without network access beyond the package registry and without secrets. A repository that needs
  a database, a browser or a service account fails this check.

Each candidate read and the check it failed are committed with the six.

### 2. Tasks, picked by a rule fixed here

From each repository, the 10 most recent pull requests merged before **2026-12-13** that pass every
check, read newest first:

- merged to the default branch, by a person (not a bot account: dependabot, renovate, a release
  bot);
- touches application source: at least one changed `.ts`, `.tsx`, `.js`, `.jsx`, `.mjs` or `.cjs`
  file outside test files (`*.test.*`, `*.spec.*`, `__tests__/`, `test/`, `tests/`), docs, config,
  generated files, lockfiles and vendored code;
- at most 400 changed lines of such source;
- a description of at least 80 characters once a template's unfilled headings and checkboxes are
  removed;
- its parent commit installs and its test command runs (step 1's check, at that commit).

That gives 60 tasks. **If fewer than 15 of the 60 have an opportunity (section 3), each
repository's list is extended by its next passing pull requests, in the same order, five at a time
across all six, until 15 do or each list reaches 25.** The extension adds to both classes; nothing
is dropped. If 15 are not reached, the run goes ahead and the capture bar is reported on the
count there is, with its interval.

The request is the pull request's title and description, as written. The starting tree is the
parent commit. The check is the pull request's own test changes: the test files it added or
changed are laid over the session's final tree and the repository's test command runs on them.
A pull request that changes no test file has a weaker check (the test command and the type check
pass on the session's tree); those tasks are reported apart, and the pass-rate bars count only
tasks with a test check.

### 3. Opportunity, decided without yakcc

A task has a **reuse opportunity** when its merged diff, by a mechanical rule run by a committed
script (`bench/B3v2/harness/classify.mjs`, ts-morph):

- **(a) a package**: it adds an import or `require` of a third-party npm package that no
  application source imported at the parent commit, and that is not type-only, not a workspace
  package, not the project's own scope, and not on the exclusion list committed with the script
  before classing: frameworks and runtimes (`react`, `vue`, `next`, `express`, ...), UI component
  kits, and SDKs for one named service (`@aws-sdk/*`, `stripe`, `@sentry/*`, ...). The list names
  packages by kind, is written before any task's diff is read, and is not changed afterwards; or
- **(b) a self-contained helper**: it adds a function, arrow function or method of at least 15
  non-blank lines whose body names nothing imported from the project's own modules, no type the
  project declares, and not `this`.

Everything else is **none**. Each task's class, and the line of the diff that made it, are
committed before any session runs. The share of tasks with an opportunity is a result in its own
right, reported first: it is how much of real work this product can touch.

### 4. What the library holds

What a fresh `yakcc init` gives, plus the project's own code shaved at the task's parent commit
(`yakcc shave` over the repository's source). Never anything shaved, seeded or indexed because a
task needs it, and nothing from the merged diff.

### 5. Sessions

Two arms per task, one session each: **plain** (Claude Code with no yakcc) and **yakcc** (after
`yakcc init` in the checkout, in the default arm `OFFERED_ARMS` offers on the day). Both arms:
the same model, fixed in the run plan before the first session and the same for every task; the
same request, the pull request's text followed by "Make this change in this repository."; the
same tools, including running commands and tests; the same budget of turns and time. The package
registry is reachable in both, so the plain arm can add a dependency as the pull request did.
The order of the two arms per task is decided by a seeded draw committed before the run.

### 6. Measures

From the funnel events of DEC-FIELD-FEEDBACK-001, by `funnelReport` and `compareArms`, so a lab
number and a field number are the same computation:

- **kept**: a module or atom fetched in the session is, at the session's end, still in the tree,
  unchanged or changed, and called from application source (`kept` with `called: true`);
- **pass**: the task's check passes on the session's final tree;
- **cost**: the session's billed cost in dollars, as the client reports it, and its wall time.

### 7. Bars

| # | Bar | Why this value |
|---|---|---|
| 1 | **Retired as mis-aimed (#2232, 2026-12-20; see below).** ~~**Capture.** On opportunity tasks: kept on ≥ 30% of them, and the yakcc arm's pass rate no more than 0.05 below plain's. | A third of the cases where real work reached for a package or wrote a general helper is the least that would change how a team works. A capture bought with broken work is not capture.~~ |
| 2 | **No harm.** On none tasks: total cost ≤ 1.05× plain's, and pass rate within 0.05 of plain's. | Installing yakcc must be close to free where it cannot help, or no one leaves it on. B18 measured 0.83–0.96× over its suite; 1.05× allows noise, not a tax. |
| 3 | **Reported, no bar.** The share of tasks with an opportunity; kept on (a) and on (b) apart; fetched but not kept; the reasons given under a NONE (`REASON_CODES`); cost on opportunity tasks against plain. | They say where a miss is: supply, discovery, or fit. |

**KILL**: kept on under 10% of opportunity tasks, counted only once #2022's search side and #2024
(narrow roots as candidates) are merged. A run before both are in reports its numbers and cannot
meet KILL.

Pass rates and kept shares are reported with Wilson 95% intervals; with 60 to 150 tasks a
difference inside them is reported as such, not as a pass or a miss of the bar's spirit. The bars
are read as stated.

### 8. What is retired

The per-category hit-rate bars over all tasks (boilerplate ≥ 60%, glue ≥ 30%, novel ≥ 10%) and
the edit hook's substitution path as the thing measured. B3's two runs stay in BENCHMARKS.md as
measured, under their own name. The B3 v2 harness lives in `bench/B3v2/`; `bench/B3-cache-hit/`
is kept as it is.

## Order of work, once accepted

1. Step 1: pick the repositories; commit the list and every candidate's failed check.
2. Step 2: pick the tasks; commit them with their requests, parent commits and checks.
3. Step 3: write the exclusion list, then the classifier; class the tasks; commit the classes and
   the opportunity share. Post the share on #2089 before any session.
4. Build the harness on B18's session runner (`bench/B18-claude-code-session/harness/session.mjs`)
   with a dry run on one task outside the 60.
5. The run, once, and the report against the bars, misses as misses.

## Revision (#2232, 2026-12-20): the capture bar is retired as mis-aimed

The steward's ruling on #2232, on step 3's result. A helper task is one where a person wrote a new
function. 20 such functions, picked by the classifier's rule from the pull requests after the 25
used per repository and committed before any lookup (`bench/B3v2/supply/`), were looked up by
running the reference and the candidate on the same inputs: 0 have an equivalent in the bench
corpus, 2 in a published package (1 if a wrapper that keeps the app's own policy does not count),
18 are project-specific. For 18 to 19 of 20 such functions nothing published does the job, so bar
1 measured a kind of reuse that mostly does not exist. It is retired; bar 2 stands.

The claim, in the steward's words: on real work today yakcc costs about 1.17× where there is nothing to reuse, and there was something to reuse from published code for about one new helper function in ten to twenty.

Nothing more is built for supply, and no breadth by popularity (#2130). What is measured next
(#2232) is what the session itself writes that already exists: in the project, in the corpus, or in
a published package, on run 2's plain arm, with a bar of 1 in 10 fixed before the list.

## Evidence

- B3 run 1 (#1666): 0 hits in 226 edit-hook events; 89% of edits declared no function.
- B3 run 2 (#2000): 0 hits in 197 events; 30 of 36 sessions searched modules, 0 fetched one;
  classed before the run as 3 existing function, 7 sibling pattern, 26 nothing.
- B22 (#2008): of 15 narrow needs, 4 are a broad routine with fixed arguments; DEC-SPECIALIZE-001.
- The owner's direction on #2089 (2026-12-13): the benchmark has to be meaningful, not
  performative.
