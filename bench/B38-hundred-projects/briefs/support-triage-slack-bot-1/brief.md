# Support triage bot: core logic

Write the pure logic behind a Slack bot that classifies support requests, assigns owners and escalates stale tickets.

Create `src/index.ts` (TypeScript) and export the six functions below from it. You may add other files under `src/`. Use only the standard library. No network, files, clock or randomness: every input, including the current time, is an argument. No function may modify its arguments.

Shared type: `type Priority = "low" | "normal" | "high" | "urgent"` (listed from lowest to highest).

## 1. `cleanSlackText(raw: string): string`

Turns raw Slack message text into plain text. A token is `<`, then characters other than `<` and `>`, then `>`.

- User mentions (`<@...>`) and special mentions (`<!...>`, such as `<!here>`) are removed, with or without a `|label`. Each is replaced by a space.
- A channel reference `<#ID|name>` becomes `#name`. Without a name (`<#ID>` or `<#ID|>`) it is replaced by a space.
- Any other token is a link: `<url|label>` becomes `label`; `<url>` or `<url|>` becomes `url`.
- After the tokens are handled, decode `&lt;`, `&gt;` and `&amp;`. Decode only once: `&amp;lt;` becomes the text `&lt;`. Decoded `<` and `>` are never treated as tokens.
- Finally, collapse each run of whitespace (including newlines) to one space and trim both ends.

```
cleanSlackText("<@U1> the site <https://x.io|status page> is &lt;down&gt;")
  => "the site status page is <down>"
cleanSlackText("<!here> see <#C9|billing>\n\nand <https://a.io/b>")
  => "see #billing and https://a.io/b"
```

## 2. `classifyRequest(text: string, rules: Rule[]): Classification`

```
interface Rule { category: string; keywords: string[]; priority: Priority }
interface Classification { category: string; priority: Priority; matched: string[] }
```

- Keywords are non-empty, with no leading or trailing whitespace. They are matched literally (punctuation has no special meaning) and case-insensitively.
- A keyword matches only where the character before it and the character after it are each either absent or not an ASCII letter or digit. So `bill` does not match `billing`.
- The single spaces inside a multi-word keyword match any run of whitespace in the text.
- A rule's score is the number of its distinct keywords (ignoring case) found at least once. Repeated occurrences do not add to the score.
- The highest score wins; on a tie, the earlier rule wins. `category` and `priority` come from that rule. `matched` lists its found keywords as spelled in the rule, in rule order; keywords differing only in case are listed once, using the first spelling.
- If no rule scores above 0, the result is category `"general"`, priority `"normal"`, `matched: []`.
- Urgency boost: if the text contains `urgent`, `asap` or `outage` (matched as keywords are), raise the resulting priority by one level. This happens at most once, `urgent` stays `urgent`, and it also applies to `general`. These words appear in `matched` only if they are keywords of the winning rule.

With `rules = [{category:"billing", keywords:["invoice","refund"], priority:"normal"}, {category:"auth", keywords:["password","log in"], priority:"high"}]`:

```
classifyRequest("I can't LOG   in, password rejected. Also an invoice.", rules)
  => { category: "auth", priority: "high", matched: ["password", "log in"] }
classifyRequest("Refund needed ASAP", rules)
  => { category: "billing", priority: "high", matched: ["refund"] }
```

## 3. `assignOwner(category: string, agents: Agent[]): string | null`

```
interface Agent {
  id: string; skills: string[]; openTickets: number; capacity: number;
  available: boolean; lastAssignedAt: number | null;
}
```

Returns the id of the agent who should own a new ticket.

- An agent is eligible if `available` is true and `openTickets < capacity`.
- Candidates are the eligible agents whose `skills` contain `category` (exact match). If there are none, they are the eligible agents whose `skills` contain `"*"`. If there are still none, return `null`.
- Among candidates choose the fewest `openTickets`. Break ties by: never assigned (`lastAssignedAt` is `null`) first, then the smallest `lastAssignedAt`, then the smallest `id` (ordinary `<` string comparison).

With these agents:

```
a = {id:"a", skills:["auth"], openTickets:2, capacity:5, available:true, lastAssignedAt:100}
b = {id:"b", skills:["auth"], openTickets:2, capacity:5, available:true, lastAssignedAt:50}
c = {id:"c", skills:["*"],    openTickets:0, capacity:5, available:true, lastAssignedAt:null}

assignOwner("auth", [a, b, c])    => "b"
assignOwner("billing", [a, b, c]) => "c"
```

## 4. `findEscalations(tickets: Ticket[], now: number, policy: Policy): Escalation[]`

```
interface Ticket {
  id: string; priority: Priority; status: "open" | "pending" | "resolved";
  createdAt: number; lastResponseAt: number | null; escalationLevel: number;
}
interface Policy { thresholdMinutes: Record<Priority, number>; maxLevel: number }
interface Escalation { id: string; level: number; idleMinutes: number }
```

Times are epoch milliseconds. `escalationLevel` is the level already reached (0 = never escalated).

- Only `"open"` tickets can escalate.
- `idleMinutes` is the number of whole minutes (rounded down) from `lastResponseAt`, or from `createdAt` if that is `null`, to `now`.
- The due level is `idleMinutes` divided by the threshold for the ticket's priority, rounded down, and capped at `maxLevel`.
- A ticket is returned only if its due level is greater than its `escalationLevel`; `level` is the due level.
- Order the results by priority (`urgent` first), then by `idleMinutes` (largest first), then by `id` (ascending, ordinary `<` string comparison).
- Throw a `RangeError` if any of the four thresholds is not greater than 0, even if there are no tickets.

With `policy = {thresholdMinutes:{urgent:15, high:60, normal:240, low:1440}, maxLevel:3}` and `M = 60000`:

```
findEscalations([{id:"T-1", priority:"high", status:"open", createdAt:0, lastResponseAt:null, escalationLevel:0}], 125*M, policy)
  => [{ id: "T-1", level: 2, idleMinutes: 125 }]
findEscalations([{id:"T-2", priority:"urgent", status:"open", createdAt:0, lastResponseAt:100*M, escalationLevel:1}], 125*M, policy)
  => []
```

## 5. `parseCommand(input: string): Command`

Parses the text of a `/triage` slash command (without the `/triage` itself). Words are separated by any amount of whitespace; leading and trailing whitespace is ignored. The command word is case-insensitive.

| Input | Result |
| --- | --- |
| empty, or `help` | `{ type: "help" }` |
| `assign <ticket> <user>` | `{ type: "assign", ticketId, userId }` |
| `resolve <ticket>` | `{ type: "resolve", ticketId }` |
| `snooze <ticket> <duration>` | `{ type: "snooze", ticketId, minutes }` |
| `list` or `list <priority>` | `{ type: "list", priority }`, where `priority` is `null` if omitted |

- `<ticket>` is `T-` followed by one or more digits, with `T` in either case; `ticketId` is returned with an uppercase `T`. The digits are kept as written.
- `<user>` is a Slack mention `<@ID>` or `<@ID|name>` (the name contains no spaces), where ID is `U` or `W` followed by one or more uppercase letters or digits. `userId` is the ID alone.
- `<duration>` is one or more of `Nd`, `Nh`, `Nm` (N is digits), written together in that order, each unit at most once, units in either case. A day is 24 hours. `minutes` is the total, which must be greater than 0.
- `<priority>` is case-insensitive and returned in lowercase.
- Anything else (unknown command, missing or extra words, malformed value) throws an `Error`.

```
parseCommand("assign t-42 <@U07AB|sam>") => { type: "assign", ticketId: "T-42", userId: "U07AB" }
parseCommand("  SNOOZE T-7 1d2h30m ")    => { type: "snooze", ticketId: "T-7", minutes: 1590 }
```

## 6. `formatDigest(items: DigestItem[], maxItems: number): string`

```
interface DigestItem { id: string; priority: Priority; title: string; ownerId: string | null; idleMinutes: number }
```

Builds the Slack message that lists stale tickets. Lines are joined with `\n`, with no trailing newline.

- Throw a `RangeError` if `maxItems` is not an integer of at least 1, even if `items` is empty.
- With no items, return `No stale tickets.`
- The first line is `*1 stale ticket*` or `*N stale tickets*`, counting all items.
- Then one line for each of the first `maxItems` items, in the order given: `• [PRIORITY] ID TITLE — OWNER (idle DURATION)`. The priority is uppercase and the dash is an em dash (`—`).
- `OWNER` is `<@ownerId>`, or `unassigned` when `ownerId` is `null`.
- `TITLE`: if the title's `length` exceeds 40, keep its first 39 characters and append `…` (one character). Then escape `&`, `<`, `>` as `&amp;`, `&lt;`, `&gt;`.
- `DURATION` uses days, hours and minutes, such as `1d 2h 5m`. Zero parts are omitted; a total of zero is `0m`. `idleMinutes` is a non-negative integer.
- If items were left out, add a last line `…and K more`, where K is the number left out.

```
formatDigest([
  {id:"T-1", priority:"urgent", title:"Login <broken>", ownerId:"U1", idleMinutes:125},
  {id:"T-2", priority:"low", title:"Typo", ownerId:null, idleMinutes:1440},
], 1)
  => "*2 stale tickets*\n• [URGENT] T-1 Login &lt;broken&gt; — <@U1> (idle 2h 5m)\n…and 1 more"
formatDigest([], 5)
  => "No stale tickets."
```
