---
name: Feedback
about: Report a bug or rough edge you hit while using yakcc
title: ""
labels: feedback
assignees: ''
---

<!--
The more concrete the report, the faster we fix. docs/TROUBLESHOOTING.md covers common problems.
-->

## Version
<!-- Output of `yakcc --version`, or the git SHA you cloned -->


## Platform
<!-- OS + arch + Node version (e.g. macOS 14.3 arm64, Node 22.5.0) -->


## What you tried
<!-- Exact commands. Copy-paste your shell session if possible. -->

```
$ ...
```

## What you expected


## What happened


## Telemetry sample
<!--
The hook records every emission to ~/.yakcc/telemetry/<session-id>.jsonl.
Include the last ~10 lines so we can see hit/miss/atomize outcomes around the issue.

  tail -10 ~/.yakcc/telemetry/*.jsonl

These records hold hashes, scores and counts, not source or prompt text.
Redact anything you don't want public.
-->

```jsonl

```

## Error output / logs (if any)

```

```

## Severity (your read)
<!-- Pick one — your judgment, we'll adjust if needed -->

- [ ] **Crash / data loss / wrong output** — yakcc destroyed work or produced incorrect code
- [ ] **Walkthrough failure** — followed `docs/USING_YAKCC.md` and hit something that contradicts it
- [ ] **UX rough edge** — works, but worse than it should be
- [ ] **Feature request** — would like X to work; doesn't today

## Anything else
<!-- Workaround you found, related issues you noticed, context that might help -->

---

<!-- DO NOT REMOVE: helps us tag and route -->
<!-- feedback / yakcc-cli -->
