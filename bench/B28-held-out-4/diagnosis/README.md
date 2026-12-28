# Set 4: the `none-passes` replay (diagnosis, not a bar)

The steward ruled on #2347 (20:45 UTC 12-28) that **whoever writes set 5 does not read this.**

`replay-none.mjs` covers the 43 `built` sessions on fit tasks whose last lookup ended `none` with the reason `none-passes`: five candidates ran, and none reproduced the session's own examples. For each one it:
1. replays every lookup's recorded input through the lookup as built;
2. runs the task's module on the session's examples and postconditions.

`replay-none.jsonl` holds one row per session:
- the lookups the module was recalled in, and its rank;
- its checks passed;
- each failed check, with its args and the session's expected value;
- the cause.

Of the steward's 31 (`fnv1a32`, `base64url-utf8`, `duration-to-ms`):
- the module was recalled, at rank 1, in all 31;
- 19 failed only on an expected value the session worked out by hand and got wrong, where the spec decides it;
- 12 failed on an example of invalid input, which the spec leaves undefined. The module returns `undefined` there, which a JSON example cannot state;
- 0 had arguments shaped differently.

Anything this suggests is judged on set 5.
