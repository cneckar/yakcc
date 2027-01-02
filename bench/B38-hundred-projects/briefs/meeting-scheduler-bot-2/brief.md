# Meeting scheduling bot: from chat request to booking

Implement the logic in `src/index.ts` (TypeScript; you may add other files under `src/`). Use only the standard library. Everything is pure: values in, values out. Do not read the clock or the machine's time zone, and do not mutate arguments. Export the seven functions below from `src/index.ts`.

## Shared definitions

```
Slot = { start: number; end: number }
```

`start` and `end` are whole minutes since 1970-01-01T00:00Z. A slot includes `start` and excludes `end`, so two slots that only touch do not overlap. `utcOffsetMinutes` is a fixed whole-minute offset: local time = UTC + offset. There is no daylight saving.

In the examples, `D = 29985120`, which is Tuesday 5 January 2027, 00:00 UTC.

## 1. `parseDuration(text: string): number | null`

Returns a number of minutes, or `null` if the text is not a valid duration. Leading and trailing whitespace and letter case are ignored. The whole text must be one of:

- **Minutes only:** a whole number followed by `m`, `min`, `mins`, `minute` or `minutes`.
- **Hours only:** a whole or decimal number (digits, optionally `.` and more digits) followed by `h`, `hr`, `hrs`, `hour` or `hours`.
- **Hours and minutes:** a whole number, an hour unit, then a whole number, then optionally a minute unit. The minute number must be 0 to 59.

Whitespace is optional between any of these parts. A bare number with no unit is invalid. The result must be a whole number from 1 to 480 inclusive, otherwise return `null`.

Examples:
- `parseDuration("45 min")` → `45`
- `parseDuration("1.5h")` → `90`
- `parseDuration("1h30")` → `90`
- `parseDuration("45")` → `null`

## 2. `parseRequest(text: string): { attendees: string[]; durationMinutes: number; title: string }`

Reads a chat message.

- **Title:** the content between the first two straight double quotes (`"`), trimmed. If there is no such pair, or the trimmed content is empty, the title is `"Meeting"`. The first quoted pair, quotes included, is treated as a single space for the attendee and duration rules. Any other or unmatched quote is an ordinary character.
- The rest of the message is split into tokens on whitespace.
- **Attendees:** remove any trailing `, ; : ! ?` or `.` characters from a token. It is a mention if what remains is `@` followed by one or more of `A-Z a-z 0-9 . _ -` and nothing else. Return the names without `@`, lowercased, without duplicates, in order of first appearance. The list may be empty.
- **Duration:** find a token equal to `for` (any case) that is followed by a valid duration. The duration is made of the next 1 to 4 tokens joined with single spaces, with trailing `, ; : ! ?` or `.` removed from the last of those tokens; it is valid if `parseDuration` accepts it. Use the longest valid run. If several `for` tokens qualify, use the first. If none does, the duration is `30`.

Examples:
- `parseRequest('book "Design review" with @Ana and @bo.li, for 1 hour 30 minutes')` → `{ attendees: ["ana", "bo.li"], durationMinutes: 90, title: "Design review" }`
- `parseRequest("sync @sam @SAM for the launch")` → `{ attendees: ["sam"], durationMinutes: 30, title: "Meeting" }`

## 3. `resolveAttendees(handles: string[], directory: Person[], requesterHandle: string): { emails: string[]; unknown: string[] }`

```
Person = { handle: string; email: string; aliases?: string[] }
```

Turns names into email addresses. All name matching ignores case. A name matches the person whose `handle` equals it (handles are unique). Only if no handle equals it, it matches by `aliases`; an alias held by people with two or more different emails matches nobody.

- The requester is resolved the same way and their email is always first. If the requester cannot be resolved, throw an `Error`.
- Then add the emails for `handles` in order. An email already in the list (ignoring case) is not added again. Emails are returned as written in the directory.
- Names that match nobody go in `unknown`, lowercased, without duplicates, in order of first appearance.

Examples, with `dir = [{handle:"me",email:"me@x.io"}, {handle:"ana",email:"Ana@x.io",aliases:["annie","al"]}, {handle:"alan",email:"alan@x.io",aliases:["al"]}]`:
- `resolveAttendees(["Annie","zed"], dir, "me")` → `{ emails: ["me@x.io","Ana@x.io"], unknown: ["zed"] }`
- `resolveAttendees(["al","me"], dir, "ana")` → `{ emails: ["Ana@x.io","me@x.io"], unknown: ["al"] }`

## 4. `rankSlots(slots: Slot[], options: { utcOffsetMinutes: number; preferredStartMinute: number; preferredEndMinute: number; limit: number }): Slot[]`

Chooses which candidate times to offer. The preferred window repeats every local day, from `preferredStartMinute` (included) to `preferredEndMinute` (excluded), in minutes after local midnight, with `0 <= start < end <= 1440`.

Order the candidates by:
1. fewest minutes of the slot lying outside the preferred window (a slot may cross local midnight; each of its minutes is judged on its own local day);
2. then slots whose local start is on the hour or half hour before those that are not;
3. then earliest `start`.

Walk that order, keeping a slot only if it does not overlap one already kept, until `limit` slots are kept or none remain. Return the kept slots in the order they were kept.

Throw a `RangeError` if `limit` is not a positive integer or any slot has `end <= start`.

Examples, with `o = {utcOffsetMinutes: 60, preferredStartMinute: 540, preferredEndMinute: 1020, limit: 2}`:
- `rankSlots([{start:D+420,end:D+450},{start:D+495,end:D+525},{start:D+540,end:D+570}], o)` → `[{start:D+540,end:D+570},{start:D+495,end:D+525}]` (10:00 local is on the hour, 09:15 is not; 08:00 is outside the window)
- `rankSlots([{start:D+600,end:D+660},{start:D+630,end:D+690},{start:D+660,end:D+720}], o)` → `[{start:D+600,end:D+660},{start:D+660,end:D+720}]`

## 5. `formatSlot(slot: Slot, utcOffsetMinutes: number): string`

Formats a slot in local time. Assume `end > start`.

- Same local date: `Tue 5 Jan, 14:00-14:30 (UTC+01:00)`.
- Different local dates: `Tue 5 Jan, 23:30 - Wed 6 Jan, 00:30 (UTC+00:00)`.
- A slot ending exactly at the local midnight that follows its start date counts as the same date, and its end is written `24:00`.

Weekdays are `Sun Mon Tue Wed Thu Fri Sat`; months are `Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec`. The day of month has no leading zero; hours and minutes have two digits. The year is not shown. The offset is `+` or `-`, two-digit hours, `:`, two-digit minutes; zero is `+00:00`. The separator is an ASCII hyphen, with spaces around it only in the two-date form.

Examples:
- `formatSlot({start:D+780,end:D+810}, 60)` → `"Tue 5 Jan, 14:00-14:30 (UTC+01:00)"`
- `formatSlot({start:D+60,end:D+120}, -90)` → `"Mon 4 Jan, 23:30 - Tue 5 Jan, 00:30 (UTC-01:30)"`

## 6. `parseReply(text: string, optionCount: number): Reply`

```
Reply = { type: "select"; index: number } | { type: "cancel" } | { type: "more" } | { type: "unknown" }
```

Interprets the user's answer to a numbered list of `optionCount` offered times. First lowercase, trim, remove trailing `.` and `!` characters, trim again, and collapse runs of whitespace to one space. The whole result must then be one of:

- `cancel`, `no`, `stop`, `never mind`, `nevermind` → cancel.
- `more`, `other`, `others`, `next` → more.
- `N`, `#N`, `option N` or `book N`, where `N` is a whole number → select option `N`.
- `first`, `second`, `third`, `fourth` or `fifth`, optionally preceded by `the `, and optionally followed by ` one` → select options 1 to 5.
- `yes` or `ok` → select option 1, only when `optionCount` is exactly 1.

Selecting option `N` gives `index = N - 1`. A selection outside 1 to `optionCount`, and anything else, is `unknown`.

Examples:
- `parseReply("Option 2!", 3)` → `{ type: "select", index: 1 }`
- `parseReply("the third one", 2)` → `{ type: "unknown" }`
- `parseReply("Never   mind.", 3)` → `{ type: "cancel" }`

## 7. `pickRoom(rooms: Room[], attendeeCount: number, slot: Slot): string | null`

```
Room = { id: string; capacity: number; busy: Slot[] }
```

Returns the id of the room to book. A room qualifies if its capacity is at least `attendeeCount` and none of its `busy` slots (in any order) overlaps `slot`. Choose the smallest capacity; break ties by the smaller `id` using plain string comparison (`<`). Return `null` if no room qualifies. Throw a `RangeError` if `attendeeCount` is not a positive integer or `slot.end <= slot.start`.

Examples, with `rooms = [{id:"big",capacity:10,busy:[]}, {id:"small",capacity:4,busy:[{start:D+600,end:D+660}]}]`:
- `pickRoom(rooms, 3, {start:D+660,end:D+690})` → `"small"`
- `pickRoom(rooms, 3, {start:D+630,end:D+690})` → `"big"`
