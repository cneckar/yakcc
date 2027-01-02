# B37: the card floor, chosen by replay (#2957 gap 5)

The prompt hook used to show three cards for every request, however far the library was from it.
On the owner's chess build, the pack had nothing for chess, yet it showed FNV hashes and a UUID
checker. Those cards armed the reuse gate, which held three writes. Since
DEC-MCP-PROMPT-CARD-FLOOR-001, a card is shown only when its cosine to the request is at least
`PROMPT_CARD_FLOOR` (0.62).

## The steward's rule (#2957, 06:30 UTC 01-02)

- The floor is chosen by replay on the held-out sets.
- No fit task may lose the card of its own module.
- The floor is never moved past the hits to make one prompt pass.

## What ran

No session ran. `replay.mjs` takes each prompt of held-out sets 1 to 7 (104 with the three below), in the form B18 sends it (`taskPrompt`). For each prompt it:

1. searches the index the prompt hook uses, with the find tool's own ranking, and keeps the three cards shown before the floor;
2. records each card's cosine to the prompt and its BM25 score, and the task's own module's.

**Index:** `make-registry` (`bench/B25-held-out-lift/harness/`) on pin `starter-pack-2027-01-02-332d76738507` (compressed sha256 `49865c5c…`, the pin set 8 uses). That gives 252 roots embedded by `Xenova/bge-small-en-v1.5`.

**Uncovered prompts** (`uncovered.json`):
- the chess build's prompt, as the owner typed it;
- two more, written without looking at the pack: a React to-do app and a Discord dice bot.

```
node bench/B37-card-floor/replay.mjs . bench/B25-held-out-lift/.cache/module-index.cache.json bench/B37-card-floor/results/rows.jsonl bench/B37-card-floor
node bench/B37-card-floor/floors.mjs
```

## Read

| floor | fit tasks losing their own card | in-pack fit tasks left with no card | none tasks with no card | uncovered prompts with a card | cards shown |
|---:|---:|---:|---:|---:|---:|
| none | 0 | 0 | 0 of 40 | 3 of 3 | 312 |
| 0.58 | 0 | 0 | 2 of 40 | 0 of 3 | 283 |
| 0.60 | 0 | 0 | 3 of 40 | 0 of 3 | 263 |
| **0.62** | **0** | **0** | **13 of 40** | **0 of 3** | **231** |
| 0.64 | 0 | 1 (set 5 dedent-block) | 18 of 40 | 0 of 3 | 203 |
| 0.6496 | 0 | 2 (set 5 sha1-digest, dedent-block) | 20 of 40 | 0 of 3 | 187 |

**Fit tasks.** 42 fit tasks were shown their own module's card. The lowest of those cards scored 0.6496 (set 4, crc32-latin1). No floor up to that value takes away any fit task's own card.

**Fit tasks never shown their own card** (15 of them, 4 with no module in this pack) lean on the other cards:
- the cards arm the gate, and the gate asks for the lookup that can still find the module;
- above 0.62, an in-pack fit task is left with no card at all: dedent-block at 0.64, then sha1-digest too.

**Why 0.62.** It is the highest floor that keeps every own card **and** leaves every in-pack fit task at least one card.

**What 0.62 removes.**
- 13 of the 40 none tasks get no cards. Each task's prompt is the same on every seed, so on a 30-seed run that is 390 of 1,200 none-task sessions.
- All three uncovered prompts get no cards. Their top cards scored:

  | prompt | top cosine | cards it got before the floor |
  |---|---:|---|
  | chess | 0.517 | `fnv1a64BigInt`, `listWords`, `fnv1a64` |
  | to-do app | 0.529 | |
  | dice bot | 0.555 | |

Each row of `results/rows.jsonl` holds one prompt's set, task, class and own module, with each shown card's id, cosine, BM25 score and whether it is the task's own module.

**Limits.**
- The floor is this model's. An index built by another model shows its cards as before.
- The pack and the sets are the ones measured here. Set 8, drawn after this, reads the floor as shipped.

## On the refilled pin (329 roots)

The same replay on pin `starter-pack-2027-01-02-6f71eb6ec924` (the refill, #2974: 329 roots; compressed sha256 `ef44f938…`), the pin set 8 is frozen on. Rows: `results/rows-329.jsonl`. `make-registry` was run with that asset's two sha256s set in `seed-asset.ts` locally, ahead of the pin's own PR.

| floor | fit tasks losing their own card | in-pack fit tasks left with no card | none tasks with no card | uncovered prompts with a card | cards shown |
|---:|---:|---:|---:|---:|---:|
| none | 0 | 0 | 0 of 40 | 3 of 3 | 312 |
| 0.58 | 0 | 0 | 1 of 40 | 1 of 3 | 293 |
| 0.60 | 0 | 0 | 4 of 40 | 0 of 3 | 267 |
| **0.62** | **0** | **0** | **8 of 40** | **0 of 3** | **241** |
| 0.64 | 0 | 1 (set 5 dedent-block) | 14 of 40 | 0 of 3 | 210 |
| 0.6496 | 0 | 2 (set 5 sha1-digest, dedent-block) | 15 of 40 | 0 of 3 | 197 |

- **0.62 still holds by the same rule:** it is the highest floor that keeps every fit task's own card (43 shown; the lowest still 0.6496, set 4 crc32-latin1) and leaves every in-pack fit task a card.
- The refill's 77 roots give more none tasks a card above the floor: 8 of 40 go without (13 on 252 roots).
- The three uncovered prompts still get no card (top cosines 0.517, 0.529, 0.585).
