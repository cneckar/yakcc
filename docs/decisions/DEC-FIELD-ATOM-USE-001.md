# DEC-FIELD-ATOM-USE-001: a root's use is counted in sessions, and "kept" is what it is ranked by

**Status:** accepted (2026-12-31, #2457, #2793)

## The question

Which atoms are most commonly discovered and used from the registry.

## Decision

`atomUseReport` in `@yakcc/contracts` reads funnel envelopes and gives, for each registry root they
name, the number of distinct sessions in which

- a search decided `reuse` on it;
- a fetch wrote it;
- the session ended with it in the code and called (`kept`), and of those, with its text unchanged;
- the session fetched it and ended without it (`removed`);

with the number of distinct projects, and the project types, among the sessions that kept it.

1. **The unit is the session.** A root fetched five times in one session was needed once.
2. **A root is ranked by the sessions that kept it**, then by projects, then by fetches. A fetch that
   was thrown away is not use, and a module left in a file that nothing calls is not kept.
3. **Holdout sessions are left out.** yakcc did not run in them.
4. **A root shaved from the user's own code is counted in one line and never named.** The wire
   carries `own: true` for it and no id.
5. **Project types are the experiment's tag** (`context.projectType`) and are absent in ordinary use.

## Where it is read

`node scripts/field-spend-report.mjs <dir-or-file>... [--atoms N]` prints the table under the spend
report, 25 rows unless told otherwise, and `--json` carries the whole list.

## Limits

- The counts are of the sessions whose envelopes are read. A benchmark's sessions are drawn from
  tasks chosen for the pack, so its table says what those tasks reached for, not what users will.
- A root that many kept modules contain is not credited for them here: closure reach needs the
  registry's graph and is the experiment's own table (#2793).
