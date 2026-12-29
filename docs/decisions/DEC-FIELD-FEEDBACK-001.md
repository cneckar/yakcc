# DEC-FIELD-FEEDBACK-001: clients report the reuse funnel, in the benchmarks' terms

**Status:** Accepted (the owner's direction of 2026-12-13, #2027). The schema (#2028) and its emitters (the hooks and the MCP server) are built; the collector does not serve the commons' view yet (#2035).
**Issues:** #2027 (plan), #2028 to #2035
**Code:** `packages/contracts/src/field-feedback.ts` (the one registry), its conformance fixture `packages/contracts/src/__fixtures__/field-feedback-conformance.json`
**Beside:** DEC-TELEMETRY-EXPORT-ENVELOPE-003 (the edit hook's envelope, version 2, still read), DEC-CLI-NETWORK-MODES-001 (what may be sent)

---

## Decision

Every client that uses the library records what happened to each request, as events on one funnel:

```
stated -> searched -> decided -> fetched -> kept, at some cost
```

Each north star is a ratio over those events, defined once and computed by the same code for a
lab benchmark and for the field.

1. **One registry.** `EVENT_KINDS` lists every kind and, for each, its fields, their types, which
   are required, and which may be sent. Emitters, `yakcc stats` and a collector read it; nothing
   else defines an event.

   | Kind | Says |
   |---|---|
   | `session.start`, `session.end` | A session's bounds; writes made, writes and lines under a NONE, modules fetched. |
   | `prompt.cards` | The prompt hook showed candidates. |
   | `search` | A search tool ran: whether examples or a spec were given, how many candidates were recalled, ran and passed, the decision, the decided root and its closure size, the time. |
   | `fetch` | A module or atom was written into the project. |
   | `none` | Code was written under a NONE, with the reason when the model gave one. |
   | `gate.held` | The reuse gate held a write. |
   | `said` | What the model reports about a candidate, a fetched module, or the interface. |
   | `kept` | What became of a fetched module by the end: unchanged, changed or gone; called or not. |
   | `unmet` | A need nothing met: its shape (a hash, arity, effects asked), never its words. Its readable signature (`types`) stays on the machine, for `yakcc commons wanted` (#2033). |
   | `tool.error` | A yakcc tool failed, by code. |

2. **Recorded at the MCP server first.** Any client that speaks MCP is covered without a hook. A
   hook adds only what the server cannot see: the prompt, a write, the end of the session.

3. **Observed and said.** Tools record what they saw. The model can also say why, in a closed set
   of reason codes (`REASON_CODES`): nothing recalled, behaviour differs, too large, wrong shape,
   needs fixed options, not runnable, licence, unclear result, other. They line up with B22's
   causes, so the field shows the attribution the lab does. The model's own words (`said.detail`)
   stay on the machine.

4. **Context on every envelope.** The MCP client's name and version, the model id when the client
   gives one, yakcc's version, the discovery prompt's revision, the catalog's size and graph
   format, and the experiment arm. A north star is read per model and per prompt revision, which
   is how drift shows.

5. **What is sent.** `local` and `airgapped` send nothing, as for everything else; the events are
   still recorded and `yakcc stats` shows the funnel. In `global`, `wireEvent` passes only
   registered wire fields: counts, sizes, times, codes, and the id of a root that came from the
   commons or the seed. A root shaved from the user's own code is sent as `own: true`, with no id.
   No kind has a field for source text, a need's words, example values or a path, and a string on
   the wire is at most 200 characters. Sharing an unmet need's spec is a separate opt-in (#2033),
   off by default.

6. **Additive.** Envelope version 3 carries these events. A kind or a code is never reused with a
   new meaning; a retired one stays in the registry, marked. A receiver keeps kinds, codes and
   fields it does not know, provided an unknown field is a count, a flag or a short string. An
   emitter never sends an event of a kind its registry does not hold.

7. **Arms.** `context.arm` names an experiment arm. An arm changes what the interface does, never
   what is sent, and a `local` or `airgapped` project is not put in one silently (#2034).

8. **Session tags.** `context.projectType`, `context.agent` and `context.experiment` tag a
   benchmark run's sessions (#2793 P4). A runner sets them from the environment; normal use sets
   none, so they are absent. Each is an id, never text a user wrote (`SESSION_TAG_VALUE`), and a
   collector refuses an envelope whose tag is not one.

## Conformance

The fixture holds envelopes with the verdict a collector must give each. An emitter's tests check
that what it produces validates; a collector's tests run the fixture.

## Consequences

- The edit hook's version 2 events stay as they are until the funnel covers what they show.
- A new measurement is a new field or kind in the registry, with its row in the table of north
  stars in docs/BENCHMARKS.md (#2032); it needs no envelope change.
- The north stars' definitions are `METRICS` and `funnelReport` in
  `packages/contracts/src/north-stars.ts` (#2032). A metric's id is never reused with a new
  meaning. `yakcc stats --funnel`, B18, B22 stage 2 and B3 compute them with that code. The weekly
  report and its drift rule are in docs/FIELD-REPORT.md.
